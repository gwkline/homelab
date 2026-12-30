import { createHash } from "node:crypto";

import {
  Cause,
  Config,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Ref,
} from "effect";
import { Headers, HttpClient, HttpClientRequest } from "effect/http";

import type { GmailMessage } from "../domain.ts";
import { gmailFailure, TriageError } from "../domain.ts";
import { DEFAULT_CAP } from "../guard.ts";
import { GmailTransport } from "./transport.ts";
import type { GmailTransportService, MessagePage } from "./transport.ts";

const DEFAULT_EXECUTOR_URL = "http://executor.agents.svc:8080/mcp";
const CALL_TIMEOUT_SECONDS = 180;
// Long-lived MCP sessions degrade; rotate to a fresh session every 20
// tools/call requests (calibrated in the Python driver this replaces).
const ROTATE_EVERY_CALLS = 20;

type JsonObject = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const failure = (message: string): TriageError => gmailFailure(message);

// ---------------------------------------------------------------- tokens

// The default-profile config keeps executor settings at a two-space
// indent, so the block starts at "  executor:" and ends at the next
// two-space key. Tokens are never logged.
const bearerFromDefaultConfig = (lines: readonly string[]): string | null => {
  let inExec = false;
  for (const line of lines) {
    if (line.startsWith("  executor:")) {
      inExec = true;
      continue;
    }
    if (inExec && /^ {2}\S/u.test(line)) {
      inExec = false;
    }
    if (inExec) {
      const match = /Authorization:\s*Bearer\s+(?<token>\S+)/u.exec(line);
      if (match?.groups?.token !== undefined) {
        return match.groups.token;
      }
    }
  }
  return null;
};

// Profile configs nest executor deeper under mcp_servers, so the block
// marker is any "executor:" line without "mcp" on it, and the block ends
// at the next unindented, non-list line.
const bearerFromProfileConfig = (lines: readonly string[]): string | null => {
  let inExec = false;
  for (const line of lines) {
    if (line.includes("executor:") && !line.includes("mcp")) {
      inExec = true;
      continue;
    }
    if (inExec && line.trim() !== "" && !/^[ \t-]/u.test(line)) {
      inExec = false;
    }
    if (inExec) {
      const match = /Authorization:\s*Bearer\s+(?<token>\S+)/u.exec(line);
      if (match?.groups?.token !== undefined) {
        return match.groups.token;
      }
    }
  }
  return null;
};

/** Bearer candidates: env token first, then both config.yaml shapes. */
export const executorTokenCandidates = (
  envToken: string | undefined,
  defaultConfig: string | null,
  profileConfig: string | null
): readonly string[] => {
  const candidates: string[] = [];
  if (envToken) {
    candidates.push(envToken);
  }
  if (defaultConfig !== null) {
    const token = bearerFromDefaultConfig(defaultConfig.split("\n"));
    if (token) {
      candidates.push(token);
    }
  }
  if (profileConfig !== null) {
    const token = bearerFromProfileConfig(profileConfig.split("\n"));
    if (token) {
      candidates.push(token);
    }
  }
  return [...new Set(candidates.filter((token) => token !== ""))];
};

// ------------------------------------------------------------ SSE parsing

// Parse a JSON-RPC result body. SSE bodies are parsed by splitting on
// newline characters ONLY — never a splitlines-style split — because
// message content can contain U+2028, which a Unicode line-boundary
// split would shred mid-JSON. Keep the last data: object that carries a
// "result" key.
export const parseRpcResult = (
  raw: string,
  contentType: string
): JsonObject => {
  if (contentType.includes("event-stream")) {
    let last: JsonObject = {};
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) {
        continue;
      }
      const data = trimmed.slice(5).trim();
      if (data === "" || data === "[DONE]") {
        continue;
      }
      try {
        const obj: unknown = JSON.parse(data);
        if (isRecord(obj) && ("result" in obj || "error" in obj)) {
          last = obj;
        }
      } catch {
        // a partial or non-JSON event line: keep scanning
      }
    }
    return last;
  }
  if (raw.trim() === "") {
    return {};
  }
  try {
    const obj: unknown = JSON.parse(raw);
    return isRecord(obj) ? obj : {};
  } catch {
    return {};
  }
};

// Extract the JSON objects the executed code logged. Executor v1
// prefixed each console.log line with "[log] "; v2 returns the raw
// console output, one JSON object per line. Both formats are parsed;
// non-JSON lines are skipped.
export const extractLogs = (text: string): readonly JsonObject[] => {
  const out: JsonObject[] = [];
  const chunks = text.split("[log] ").slice(1);
  if (chunks.length > 0) {
    for (const chunk of chunks) {
      const stripped = chunk.trim();
      for (const candidate of [stripped, stripped.split("\n")[0] ?? ""]) {
        try {
          const obj: unknown = JSON.parse(candidate);
          if (isRecord(obj)) {
            out.push(obj);
            break;
          }
        } catch {
          continue;
        }
      }
    }
    return out;
  }
  // v2: unprefixed console output
  for (const line of text.split("\n")) {
    const stripped = line.trim();
    if (stripped === "") {
      continue;
    }
    try {
      const obj: unknown = JSON.parse(stripped);
      if (isRecord(obj)) {
        out.push(obj);
      }
    } catch {
      // a non-JSON console line: skip
    }
  }
  return out;
};

// ------------------------------------------------------------ the layer

interface Session {
  readonly calls: number;
  readonly sessionId: string | null;
  readonly token: string;
}

const describeHttpError = (error: unknown): string => {
  if (isRecord(error) && typeof error._tag === "string") {
    const { _tag, status } = error;
    return typeof status === "number" ? `${_tag} (status ${status})` : _tag;
  }
  return "request failed";
};

const parseObject = (text: string): JsonObject | null => {
  try {
    const obj: unknown = JSON.parse(text);
    return isRecord(obj) ? obj : null;
  } catch {
    return null;
  }
};

// The logged objects of a tools/call result. v2's execute answers one JSON
// envelope in content[0].text, {status, execution: {ok, logs, error}}, with
// one logs entry per console.log call; other text is the console output.
const authCodes = new Set([
  "accountnotconnected",
  "authenticationrequired",
  "connectionnotauthorized",
  "forbidden",
  "invalidgrant",
  "unauthenticated",
  "unauthorized",
]);

const authCode = (value: unknown) =>
  typeof value === "string" &&
  authCodes.has(value.replaceAll("_", "").toLowerCase());

const executionFailure = (error: unknown) => {
  const { code, kind, status } = isRecord(error) ? error : {};
  const httpCode = typeof code === "number" && code >= 400 && code < 600;
  const httpStatus = typeof status === "number" ? status : undefined;
  const responseStatus = httpStatus ?? (httpCode ? code : undefined);
  return gmailFailure("executor execution failed", {
    auth:
      status === 401 ||
      status === 403 ||
      code === 401 ||
      code === 403 ||
      authCode(code) ||
      authCode(kind) ||
      authCode(status),
    ...(responseStatus === undefined ? {} : { status: responseStatus }),
  });
};

const executionLogs = (
  outcome: JsonObject,
  isError: boolean,
  standaloneExport: boolean
): Effect.Effect<readonly JsonObject[], TriageError> =>
  Effect.gen(function* readExecution() {
    const { execution } = outcome;
    if (!isRecord(execution)) {
      if (standaloneExport) {
        return yield* failure(`executor: execution ${String(outcome.status)}`);
      }
      return yield* executionFailure(outcome.error);
    }
    if (execution.ok !== true || isError) {
      if (standaloneExport && isRecord(execution.error)) {
        return yield* failure(
          `executor: execution failed: ${String(execution.error.message).slice(0, 160)}`
        );
      }
      return yield* executionFailure(execution.error);
    }
    const entries = Array.isArray(execution.logs) ? execution.logs : [];
    return entries.map((entry) => parseObject(String(entry))).filter(isRecord);
  });

const logsFromResult = (
  result: JsonObject,
  exportCode?: string
): Effect.Effect<readonly JsonObject[], TriageError> =>
  Effect.gen(function* extractResultLogs() {
    if ("error" in result) {
      return yield* executionFailure(result.error);
    }
    const envelope = isRecord(result.result) ? result.result : {};
    const content = Array.isArray(envelope.content) ? envelope.content : [];
    const first =
      content.length > 0 && isRecord(content[0]) ? content[0] : null;
    const text =
      first !== null && typeof first.text === "string" ? first.text : "";
    if (text === "") {
      return yield* failure(
        exportCode === undefined
          ? "executor: empty result"
          : `executor: empty result for call: ${exportCode.slice(0, 80)}`
      );
    }
    const outcome = parseObject(text);
    let logs: readonly JsonObject[];
    if (typeof outcome?.status === "string") {
      logs = yield* executionLogs(
        outcome,
        envelope.isError === true,
        exportCode !== undefined
      );
    } else if (envelope.isError === true) {
      return yield* executionFailure(outcome?.error ?? outcome);
    } else {
      logs = extractLogs(text);
    }
    if (logs.length === 0) {
      return yield* failure(
        exportCode === undefined
          ? "executor: no result output"
          : `executor: no [log] output: ${text.slice(-300)}`
      );
    }
    return logs;
  });

const completedRow = (result: JsonObject | null) => {
  const execution = result?.execution;
  if (!isRecord(execution)) {
    return Effect.fail(executionFailure(result?.error ?? result));
  }
  if (
    result?.status !== "completed" ||
    result.truncated === true ||
    execution.ok !== true ||
    execution.truncated === true
  ) {
    return Effect.fail(executionFailure(execution.error));
  }
  const { logs } = execution;
  const row =
    Array.isArray(logs) && logs.length === 1 && typeof logs[0] === "string"
      ? parseObject(logs[0])
      : null;
  if (!row) {
    return Effect.fail(failure("executor invalid output"));
  }
  return "error" in row
    ? Effect.fail(executionFailure(row.error))
    : Effect.succeed(row);
};

const executorSession = Effect.fnUntraced(function* executorSession(
  http: HttpClient.HttpClient,
  url: string,
  token: string,
  standaloneExport = false
) {
  const session = yield* Ref.make<Session>({
    calls: 0,
    sessionId: null,
    token,
  });

  // Raw JSON-RPC exchange: returns the body text and content type and
  // records any Mcp-Session-Id the server hands back. Never decodes
  // the body — notifications/initialized answers with an empty 202.
  const rpc = (
    method: string,
    params?: unknown
  ): Effect.Effect<
    { contentType: string; raw: string; sessionId: string | null },
    TriageError
  > =>
    Effect.gen(function* call() {
      const current = yield* Ref.get(session);
      const payload: JsonObject = { id: 1, jsonrpc: "2.0", method };
      if (params !== undefined) {
        payload.params = params;
      }
      const headers: Record<string, string> = {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${current.token}`,
        "content-type": "application/json",
      };
      if (current.sessionId !== null) {
        headers["mcp-session-id"] = current.sessionId;
      }
      const base = HttpClientRequest.make("POST")(url).pipe(
        HttpClientRequest.setHeaders(headers)
      );
      const request = yield* HttpClientRequest.bodyJson(base, payload).pipe(
        Effect.mapError(() => failure("executor: request encode failed"))
      );
      const response = yield* http.execute(request).pipe(
        Effect.timeout(`${CALL_TIMEOUT_SECONDS} seconds`),
        Effect.mapError((error) => {
          const message =
            error._tag === "TimeoutError"
              ? `executor ${method} timed out after ${CALL_TIMEOUT_SECONDS}s`
              : `executor ${method} ${describeHttpError(error)}`;
          return failure(message);
        })
      );
      if (response.status < 200 || response.status >= 300) {
        return yield* gmailFailure("executor request rejected", {
          auth: response.status === 401 || response.status === 403,
        });
      }
      const raw = yield* response.text.pipe(
        Effect.mapError(() => failure(`executor ${method}: body read failed`))
      );
      const contentType = Option.getOrElse(
        Headers.get(response.headers, "content-type"),
        () => ""
      );
      const sessionId = Option.getOrUndefined(
        Headers.get(response.headers, "mcp-session-id")
      );
      return { contentType, raw, sessionId: sessionId ?? null };
    });

  // MCP handshake: initialize, capture the Mcp-Session-Id header and
  // echo it on later calls; then notifications/initialized (empty 202
  // body — never JSON-decoded).
  const handshake = Effect.fnUntraced(function* handshake() {
    yield* Ref.update(session, (current) => ({ ...current, sessionId: null }));
    const init = yield* rpc("initialize", {
      capabilities: {},
      clientInfo: { name: "email-triage", version: "1.0" },
      protocolVersion: "2025-06-18",
    });
    parseRpcResult(init.raw, init.contentType);
    if (init.sessionId !== null) {
      yield* Ref.update(session, (current) => ({
        ...current,
        sessionId: init.sessionId,
      }));
    }
    yield* rpc("notifications/initialized");
  });

  // tools/call with session rotation: long-lived MCP sessions degrade,
  // so rotate to a fresh handshake every 20 calls.
  const callRaw = (
    name: string,
    args: JsonObject,
    reserveNextCall = false
  ): Effect.Effect<JsonObject, TriageError> =>
    Effect.gen(function* toolsCall() {
      const { calls } = yield* Ref.updateAndGet(session, (current) => {
        const next = current.calls + 1;
        // Count the current call at the rotation boundary if the following call needs this session.
        const rotateEarly =
          reserveNextCall && (next + 1) % ROTATE_EVERY_CALLS === 0;
        return { ...current, calls: rotateEarly ? next + 1 : next };
      });
      if (calls % ROTATE_EVERY_CALLS === 0) {
        yield* handshake();
      }
      const answer = yield* rpc("tools/call", { arguments: args, name });
      return parseRpcResult(answer.raw, answer.contentType);
    });

  // Execute TS; fail on any {error: ...} result object the code logged
  // (a batch/ids payload or an ok result never is one).
  const runCode = (
    code: string
  ): Effect.Effect<readonly JsonObject[], TriageError> =>
    callRaw("execute", { code }).pipe(
      Effect.flatMap((result) =>
        logsFromResult(result, standaloneExport ? code : undefined)
      ),
      Effect.flatMap((logs) => {
        for (const obj of logs) {
          if ("error" in obj) {
            if (standaloneExport) {
              if ("batch" in obj || "ids" in obj || "ok" in obj) {
                continue;
              }
              return Effect.fail(failure(String(obj.error).slice(0, 160)));
            }
            return Effect.fail(executionFailure(obj.error));
          }
        }
        return Effect.succeed(logs);
      })
    );

  yield* handshake();
  const runCompleted = (
    code: string,
    { reserveNextCall = false }: { reserveNextCall?: boolean } = {}
  ) =>
    Effect.gen(function* completed() {
      const response = yield* callRaw("execute", { code }, reserveNextCall);
      if ("error" in response) {
        return yield* executionFailure(response.error);
      }
      const { result: envelope } = response;
      if (
        !isRecord(envelope) ||
        !Array.isArray(envelope.content) ||
        envelope.content.length !== 1
      ) {
        return yield* failure("executor invalid content");
      }
      const [item] = envelope.content;
      const result =
        isRecord(item) && typeof item.text === "string"
          ? parseObject(item.text)
          : null;
      if (envelope.isError === true) {
        const execution = result?.execution;
        return yield* executionFailure(
          isRecord(execution) ? execution.error : (result?.error ?? result)
        );
      }
      const row = yield* completedRow(result);
      if (!("value" in row)) {
        return yield* failure("executor missing output");
      }
      return row.value;
    });
  return { callRaw, runCode, runCompleted };
});

// The standalone export keeps its existing token discovery. The worker
// instead uses only the token whose inventory it verified.
export const connectExecutor = Effect.gen(function* connect() {
  const url = yield* Config.String("EXECUTOR_URL").pipe(
    Config.withDefault(DEFAULT_EXECUTOR_URL)
  );
  const envToken = yield* Config.option(Config.String("EXECUTOR_TOKEN"));
  const home = yield* Config.String("HOME").pipe(Config.withDefault(""));
  const fs = yield* FileSystem.FileSystem;
  const http = yield* HttpClient.HttpClient;
  const readOptional = (path: string): Effect.Effect<string | null> =>
    fs.exists(path).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap((exists) =>
        exists
          ? fs.readFileString(path).pipe(Effect.orElseSucceed(() => null))
          : Effect.succeed(null)
      )
    );
  const defaultConfig = yield* readOptional(`${home}/.hermes/config.yaml`);
  const profileConfig = yield* readOptional(
    `${home}/.hermes/profiles/homelab/config.yaml`
  );
  const candidates = executorTokenCandidates(
    envToken._tag === "Some" ? envToken.value : undefined,
    defaultConfig,
    profileConfig
  );
  if (candidates.length === 0) {
    return yield* failure(
      "no executor token found in env or config.yaml files"
    );
  }
  let lastFailure = "";
  for (const token of candidates) {
    const connected = yield* Effect.exit(
      executorSession(http, url, token, true)
    );
    if (Exit.isSuccess(connected)) {
      return connected.value;
    }
    const squashed = Cause.squash(connected.cause);
    lastFailure =
      squashed instanceof TriageError
        ? squashed.message.slice(0, 100)
        : "handshake failed";
  }

  return yield* failure(
    `executor unreachable with ${candidates.length} token(s) (${lastFailure})`
  );
});

export const findBatch = (
  logs: readonly JsonObject[]
): readonly JsonObject[] => {
  for (const obj of logs) {
    if (Array.isArray(obj.batch)) {
      return obj.batch.filter(isRecord);
    }
  }
  return [];
};

const configured = (key: string) =>
  Config.String(key).pipe(Config.withDefault(""));

const executorUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash
      ? parsed
      : null;
  } catch {
    return null;
  }
};

const getScope = Effect.fnUntraced(
  function* getScope(
    http: HttpClient.HttpClient,
    origin: string,
    path: string,
    token: string
  ) {
    const response = yield* http
      .execute(
        HttpClientRequest.make("GET")(`${origin}${path}`).pipe(
          HttpClientRequest.setHeaders({
            accept: "application/json",
            authorization: `Bearer ${token}`,
          })
        )
      )
      .pipe(Effect.mapError(() => failure("executor scope request failed")));
    if (response.status === 401 || response.status === 403) {
      return yield* gmailFailure("executor scope authorization denied", {
        auth: true,
      });
    }
    if (response.status !== 200) {
      return null;
    }
    const body = yield* response.text.pipe(
      Effect.mapError(() => failure("executor scope response unavailable"))
    );
    return parseObject(body);
  },
  Effect.timeout("20 seconds"),
  Effect.mapError((error) =>
    error instanceof TriageError
      ? error
      : failure("executor scope request timed out")
  )
);

const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const hasMailLink = (
  inventory: JsonObject | null,
  id: string,
  email: string
) => {
  const { accounts, apps, links } = inventory ?? {};
  if (
    !Array.isArray(accounts) ||
    !Array.isArray(apps) ||
    !Array.isArray(links)
  ) {
    return false;
  }
  const gmailApps = apps.filter((app) => isRecord(app) && app.slug === "gmail");
  const [gmail] = gmailApps;
  if (gmailApps.length !== 1 || !isRecord(gmail) || !nonempty(gmail.id)) {
    return false;
  }
  const gmailLinks = links.filter(
    (link) => isRecord(link) && link.app === gmail.id
  );
  if (gmailLinks.length !== 1 || gmailLinks[0]?.account !== id) {
    return false;
  }
  const matching = accounts.filter(
    (account) => isRecord(account) && account.id === id
  );
  const [account] = matching;
  return (
    matching.length === 1 &&
    isRecord(account) &&
    account.method === "oauth" &&
    isRecord(account.health) &&
    isRecord(account.health.info) &&
    account.health.info.email === email
  );
};

const searchCode = (account: string, query: string, max: number) =>
  `const filters = ${JSON.stringify({ account, max, query })};
try {
  const r = await tools.gmail.search(filters);
  const threads = Array.isArray(r.threads) ? r.threads.map((t) => t && ({
    account: t.account, date: t.date, from: t.from, labels: t.labels,
    messageCount: t.messageCount, messageId: t.messageId, snippet: t.snippet,
    subject: t.subject, unread: t.unread,
  })) : null;
  console.log(JSON.stringify({ threads }));
} catch (error) {
  console.log(JSON.stringify({ error: { code: error?.code, kind: error?.kind, status: error?.status } }));
}`;

const summary = (raw: unknown) => {
  if (!isRecord(raw)) {
    return null;
  }
  const {
    date,
    from,
    labels,
    messageCount,
    messageId,
    snippet,
    subject,
    unread,
  } = raw;
  const time = typeof date === "string" ? Date.parse(date) : Number.NaN;
  if (
    !nonempty(messageId) ||
    typeof from !== "string" ||
    typeof subject !== "string" ||
    typeof snippet !== "string" ||
    typeof unread !== "boolean" ||
    !Array.isArray(labels) ||
    !labels.every((label): label is string => typeof label === "string") ||
    typeof messageCount !== "number" ||
    !Number.isSafeInteger(messageCount) ||
    messageCount < 1 ||
    !Number.isFinite(time) ||
    time < 1000
  ) {
    return null;
  }
  const eligible = unread && labels.includes("INBOX");
  if (eligible && !nonempty(from)) {
    return null;
  }
  const message: GmailMessage | null = eligible
    ? {
        from,
        id: messageId,
        labelIds: [...new Set([...labels, "UNREAD"])],
        snippet,
        subject,
      }
    : null;
  return {
    id: messageId,
    message,
    multiMessage: messageCount > 1,
    time,
  };
};

const scanCheckpoint = (
  full: boolean,
  oldestInRange: number | null,
  before: number | null,
  gap: boolean
) => {
  if (!full) {
    return { incomplete: gap, next: null };
  }
  if (oldestInRange === null) {
    // Thread summaries do not reveal the matching older message's time.
    // End this incomplete sweep rather than inventing a checkpoint.
    return { incomplete: true, next: null };
  }
  const second = Math.floor(oldestInRange / 1000);
  const saturated = before !== null && second + 1 >= before;
  // Without a tie-break, crossing a saturated second leaves a coverage gap.
  const incomplete = gap || saturated;
  const boundary = saturated ? second : second + 1;
  return { incomplete, next: `${boundary}:${incomplete ? "partial" : "scan"}` };
};

const pageFromSearch = (
  logs: readonly JsonObject[],
  cap: number,
  before: number | null,
  gap: boolean,
  email: string
) => {
  const threads = logs[0]?.threads;
  if (logs.length !== 1 || !Array.isArray(threads) || threads.length > cap) {
    return null;
  }
  if (threads.some((thread) => isRecord(thread) && thread.account !== email)) {
    return "scope" as const;
  }
  const seen = new Set<string>();
  const messages = new Map<string, GmailMessage>();
  let previous: number | null = null;
  let oldestInRange: number | null = null;
  let multiMessage = 0;
  for (const thread of threads) {
    const row = summary(thread);
    if (
      !row ||
      seen.has(row.id) ||
      (previous !== null && row.time > previous)
    ) {
      return null;
    }
    const overlap = before !== null && row.time >= before * 1000;
    if (overlap && !row.multiMessage) {
      return null;
    }
    if (!overlap) {
      oldestInRange = row.time;
    }
    seen.add(row.id);
    previous = row.time;
    multiMessage += Number(row.multiMessage);
    if (row.message !== null) {
      messages.set(row.id, row.message);
    }
  }
  const full = threads.length === cap;
  const page: MessagePage = {
    coverage: {
      backlogRemaining: full,
      multiMessage,
      returned: threads.length,
      skipped: threads.length - messages.size,
    },
    dedupe: true,
    ids: [...messages.keys()],
    ...scanCheckpoint(full, oldestInRange, before, gap),
  };
  return { messages, page };
};

const bindingFor = (
  origin: string,
  organization: string,
  account: string,
  email: string
) =>
  createHash("sha256")
    .update(JSON.stringify(["executor", origin, organization, account, email]))
    .digest("hex");

const unsupported = Effect.fail(
  failure("executor Gmail operation unavailable")
);

export const executorMailbox = Effect.gen(function* executorMailbox() {
  const http = yield* HttpClient.HttpClient;
  const url = executorUrl(
    yield* Config.String("EXECUTOR_URL").pipe(
      Config.withDefault(DEFAULT_EXECUTOR_URL)
    )
  );
  const token = yield* configured("EXECUTOR_TOKEN");
  const email = yield* configured("TRIAGE_PERSONAL_ACCOUNT");
  const account = yield* configured("TRIAGE_PERSONAL_ACCOUNT_ID");
  const personalOnly = yield* configured("TRIAGE_PERSONAL_ONLY");
  const verify = () =>
    Effect.gen(function* verifyScope() {
      if (
        url === null ||
        !nonempty(token) ||
        !nonempty(email) ||
        !nonempty(account) ||
        personalOnly !== "true"
      ) {
        return null;
      }
      const context = yield* getScope(http, url.origin, "/api/context", token);
      const organization = context?.organization;
      if (
        !nonempty(organization) ||
        organization === "." ||
        organization === ".."
      ) {
        return null;
      }
      const inventory = yield* getScope(
        http,
        url.origin,
        `/api/organizations/${encodeURIComponent(organization)}/inventory`,
        token
      );
      if (!hasMailLink(inventory, account, email)) {
        return null;
      }
      return {
        account,
        binding: bindingFor(url.origin, organization, account, email),
        connect: executorSession(http, url.href, token),
        email,
      };
    });
  return verify;
});

export const ExecutorGmail = Layer.effect(
  GmailTransport,
  Effect.gen(function* buildExecutorGmail() {
    const verifyMailbox = yield* executorMailbox;
    const evaluation = yield* configured("TRIAGE_PERSONAL_EVALUATION");
    const verified =
      yield* Ref.make<Effect.Success<ReturnType<typeof verifyMailbox>>>(null);
    const session = yield* Ref.make<Effect.Success<
      ReturnType<typeof executorSession>
    > | null>(null);
    const summaries = yield* Ref.make(new Map<string, GmailMessage>());

    const verify: GmailTransportService["verify"] = (mode) =>
      Effect.gen(function* verifyScope() {
        yield* Ref.set(verified, null);
        yield* Ref.set(session, null);
        yield* Ref.set(summaries, new Map());
        if (
          mode === "write" ||
          (mode === "evaluation" && evaluation !== "yes")
        ) {
          return null;
        }
        const mailbox = yield* verifyMailbox();
        yield* Ref.set(verified, mailbox);
        return mailbox?.binding ?? null;
      });

    const listPage: GmailTransportService["listPage"] = (cursor, limit) =>
      Effect.gen(function* listExecutorPage() {
        yield* Ref.set(summaries, new Map());
        const mailbox = yield* Ref.get(verified);
        if (
          mailbox === null ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > DEFAULT_CAP
        ) {
          return yield* unsupported;
        }
        const match =
          cursor === null
            ? null
            : /^(?<epoch>[1-9]\d*):(?<status>scan|partial)$/u.exec(cursor);
        const before = cursor === null ? null : Number(match?.groups?.epoch);
        if (before !== null && !Number.isSafeInteger(before)) {
          return yield* failure("executor Gmail invalid cursor");
        }
        const connected = (yield* Ref.get(session)) ?? (yield* mailbox.connect);
        yield* Ref.set(session, connected);
        const query =
          before === null
            ? "is:unread in:inbox"
            : `is:unread in:inbox before:${before}`;
        const logs = yield* connected.runCode(
          searchCode(mailbox.account, query, limit)
        );
        const result = pageFromSearch(
          logs,
          limit,
          before,
          match?.groups?.status === "partial",
          mailbox.email
        );
        if (result === "scope") {
          return yield* gmailFailure(
            "executor Gmail response scope unverified",
            {
              scope: true,
            }
          );
        }
        if (!result) {
          return yield* failure("executor Gmail invalid search response");
        }
        yield* Ref.set(summaries, result.messages);
        return result.page;
      });

    return {
      batchModify: () => unsupported,
      canWrite: false,
      labelsFor: () => unsupported,
      listPage,
      metadata: (ids) =>
        Effect.gen(function* messageSummaries() {
          const messages = yield* Ref.get(summaries);
          const rows = [];
          for (const id of ids) {
            const row = messages.get(id);
            if (!row) {
              return yield* unsupported;
            }
            rows.push(row);
          }
          return rows;
        }),
      verify,
    } satisfies GmailTransportService;
  })
);
