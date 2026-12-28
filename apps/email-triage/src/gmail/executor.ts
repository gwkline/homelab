// Executor MCP transport: JSON-RPC over HTTP to the self-hosted Executor
// v2 in the cluster (default http://executor.agents.svc:8080/mcp).
//
// v2 Gmail tool surface (probed live 2026-12-24): tools.gmail.search
// ({query, max}) -> {threads: [{messageId, threadId, from, to, subject,
// date, snippet, unread, labels, messageCount}]}; tools.gmail.readMessage
// ({messageId}) -> the same rich shape for one message; tools.gmail.modify
// ({threadIds, removed}) -> {threads, added, removed, trashed} — the
// thread-level batchModify. UNREAD is a separate boolean, not a label;
// the verify template folds it back into the labels array so the
// pipeline's INBOX-gone / UNREAD-kept checks are unchanged.
//
// Writes do not pause under an org PAT (automatic approval mode accepts
// app approvals), but the pause path is kept: a paused write echoes its
// exact arguments, and the resume is accepted ONLY if the echo matches
// the plan's write form EXACTLY (same threadIds, removed exactly
// ["INBOX"]). A mismatch is declined (best-effort) and fails the run.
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
import { GmailTransport } from "./transport.ts";
import type { GmailTransportService, LabelsReadback } from "./transport.ts";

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
        if (isRecord(obj) && "result" in obj) {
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

// -------------------------------------------------------- executor code

// The TypeScript the Executor sandbox runs against the v2 tools.gmail
// surface. Errors are caught per row so one bad message cannot lose the
// batch; every call logs one JSON object with an ok/error/batch shape.
const searchCode = (query: string, cap: number): string => `
const r = await tools.gmail.search({ query: ${JSON.stringify(query)}, max: ${cap} });
const ids = (r.threads || []).map((t) => t.messageId).filter((x) => typeof x === "string");
console.log(JSON.stringify({ ids: ids.slice(0, ${cap}) }));
`;

const readRowsCode = (ids: readonly string[]): string => `
const ids = ${JSON.stringify(ids)};
const out = [];
for (const id of ids) {
  try {
    const r = await tools.gmail.readMessage({ messageId: id });
    out.push({ id, f: r.from || "", s: r.subject || "", sn: r.snippet || "",
               l: Array.isArray(r.labels) ? r.labels : [],
               u: r.unread === true });
  } catch (e) { out.push({ id, err: String(e).slice(0, 90) }); }
}
console.log(JSON.stringify({ batch: out }));
`;

// Map the plan's message ids to their threads first, so the write's
// paused-args echo (if a deployment ever pauses writes) can be compared
// EXACTLY against precomputed values.
const mapThreadsCode = (ids: readonly string[]): string => `
const ids = ${JSON.stringify(ids)};
const out = [];
for (const id of ids) {
  try {
    const r = await tools.gmail.readMessage({ messageId: id });
    out.push({ id, t: r.threadId || "" });
  } catch (e) { out.push({ id, err: String(e).slice(0, 90) }); }
}
console.log(JSON.stringify({ batch: out }));
`;

const batchModifyCode = (threadIds: readonly string[]): string => `
const threadIds = ${JSON.stringify(threadIds)};
const r = await tools.gmail.modify({ threadIds, removed: ["INBOX"] });
console.log(JSON.stringify(r && r.threads >= 0
  ? { ok: true, threads: r.threads, n: threadIds.length }
  : { ok: false, error: "modify failed" }));
`;

// Verification rows: labels plus a folded-in UNREAD marker so the
// pipeline's INBOX-gone / UNREAD-kept checks see v1-shaped labels.
const verifyCode = (ids: readonly string[]): string => `
const ids = ${JSON.stringify(ids)};
const out = [];
for (const id of ids) {
  try {
    const r = await tools.gmail.readMessage({ messageId: id });
    const labels = Array.isArray(r.labels) ? [...r.labels] : [];
    if (r.unread === true) { labels.push("UNREAD"); }
    out.push({ id, labels });
  } catch (e) { out.push({ id, err: String(e).slice(0, 90) }); }
}
console.log(JSON.stringify({ batch: out }));
`;

// ------------------------------------------------------------ deep equal

// Structural equality for JSON values: objects compare unordered, arrays
// and strings in order.
export const jsonEquals = (left: unknown, right: unknown): boolean => {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => jsonEquals(item, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) => Object.hasOwn(right, key) && jsonEquals(left[key], right[key])
      )
    );
  }
  return false;
};

// The exact write the plan authorizes: the same thread ids in the same
// order, removed exactly ["INBOX"], and nothing else.
export const expectedBatchModify = (
  threadIds: readonly string[]
): JsonObject => ({ removed: ["INBOX"], threadIds: [...threadIds] });

// The resume protocol echoes the FULL original arguments as a JSON
// string; both stringifies live outside Effect code so a malformed value
// can never throw mid-gen.
const resumeContent = (expected: JsonObject): string =>
  JSON.stringify(expected);

const echoSummary = (echoed: unknown): string =>
  JSON.stringify(echoed).slice(0, 200);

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
const logsFromResult = (
  result: JsonObject,
  code: string
): Effect.Effect<readonly JsonObject[], TriageError> =>
  Effect.gen(function* extractResultLogs() {
    const envelope = isRecord(result.result) ? result.result : {};
    const content = Array.isArray(envelope.content) ? envelope.content : [];
    const first =
      content.length > 0 && isRecord(content[0]) ? content[0] : null;
    const text =
      first !== null && typeof first.text === "string" ? first.text : "";
    if (text === "") {
      return yield* failure(
        `executor: empty result for call: ${code.slice(0, 80)}`
      );
    }
    const outcome = parseObject(text);
    let logs: readonly JsonObject[];
    if (typeof outcome?.status === "string") {
      const { execution } = outcome;
      if (!isRecord(execution)) {
        return yield* failure(`executor: execution ${outcome.status}`);
      }
      if (execution.ok !== true) {
        const error = isRecord(execution.error) ? execution.error : {};
        return yield* failure(
          `executor: execution failed: ${String(error.message).slice(0, 160)}`
        );
      }
      const entries = Array.isArray(execution.logs) ? execution.logs : [];
      logs = entries
        .map((entry) => parseObject(String(entry)))
        .filter(isRecord);
    } else {
      logs = extractLogs(text);
    }
    if (logs.length === 0) {
      return yield* failure(`executor: no [log] output: ${text.slice(-300)}`);
    }
    return logs;
  });

// A successful write answers {ok: true}; anything else with an error key
// is a rejection; silence is a failure.
const scanBatchModifyLogs = (
  logs: readonly JsonObject[]
): Effect.Effect<void, TriageError> =>
  Effect.gen(function* scanLogs() {
    for (const obj of logs) {
      if (obj.ok === true) {
        return;
      }
      if ("error" in obj) {
        return yield* failure(`batchModify rejected: ${String(obj.error)}`);
      }
    }
    return yield* failure("batchModify: no result object");
  });

// A connected MCP session against the Executor: raw tools/call plus the
// sandbox-code runner that parses what the code logged.
export const connectExecutor = Effect.gen(function* connect() {
  const url = yield* Config.String("EXECUTOR_URL").pipe(
    Config.withDefault(DEFAULT_EXECUTOR_URL)
  );
  const envToken = yield* Config.option(Config.String("EXECUTOR_TOKEN"));
  const home = yield* Config.String("HOME").pipe(Config.withDefault(""));
  const fs = yield* FileSystem.FileSystem;
  const http = yield* HttpClient.HttpClient;

  const session = yield* Ref.make<Session>({
    calls: 0,
    sessionId: null,
    token: "",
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
    args: JsonObject
  ): Effect.Effect<JsonObject, TriageError> =>
    Effect.gen(function* toolsCall() {
      const { calls } = yield* Ref.updateAndGet(session, (current) => ({
        ...current,
        calls: current.calls + 1,
      }));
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
      Effect.flatMap((result) => logsFromResult(result, code)),
      Effect.flatMap((logs) => {
        for (const obj of logs) {
          if (
            "error" in obj &&
            !("batch" in obj) &&
            !("ids" in obj) &&
            !("ok" in obj)
          ) {
            return Effect.fail(failure(String(obj.error).slice(0, 160)));
          }
        }
        return Effect.succeed(logs);
      })
    );

  // Connect: try every candidate token until one handshakes; the
  // bearer is never printed.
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
    yield* Ref.update(session, (current) => ({ ...current, token }));
    const connected = yield* Effect.exit(handshake());
    if (Exit.isSuccess(connected)) {
      break;
    }
    const squashed = Cause.squash(connected.cause);
    lastFailure =
      squashed instanceof TriageError
        ? squashed.message.slice(0, 100)
        : "handshake failed";
    if (candidates.indexOf(token) === candidates.length - 1) {
      return yield* failure(
        `executor unreachable with ${candidates.length} token(s) ` +
          `(${lastFailure})`
      );
    }
  }

  return { callRaw, runCode };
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

export const ExecutorGmail = Layer.effect(
  GmailTransport,
  Effect.gen(function* buildExecutorTransport() {
    const { callRaw, runCode } = yield* connectExecutor;

    const service: GmailTransportService = {
      // ONE modify removing INBOX from the plan's threads, through the
      // executor's elicitation pause if one occurs. The pause echoes the
      // exact paused arguments; accept the resume ONLY if the echo
      // matches the plan's write form EXACTLY. A mismatch is DECLINED
      // (fail closed) and failed, never retried blind. One resume per
      // write call.
      batchModify: (ids) =>
        Effect.gen(function* executorBatchModify() {
          if (ids.length === 0) {
            return;
          }
          // Resolve message ids -> thread ids first (reads only), so the
          // write form is fully known before any mutation.
          const mapLogs = yield* runCode(mapThreadsCode(ids));
          const rows = findBatch(mapLogs);
          const threadIds: string[] = [];
          const unmapped: string[] = [];
          for (const row of rows) {
            const id = typeof row.id === "string" ? row.id : "";
            if (typeof row.t === "string" && row.t !== "") {
              threadIds.push(row.t);
            } else {
              unmapped.push(id);
            }
          }
          if (unmapped.length > 0 || threadIds.length !== ids.length) {
            return yield* failure(
              `batchModify: could not map ${unmapped.length} of ` +
                `${ids.length} messages to threads`
            );
          }
          const expected = expectedBatchModify(threadIds);
          const code = batchModifyCode(threadIds);
          const result = yield* callRaw("execute", { code });
          const structured = isRecord(result.result)
            ? result.result.structuredContent
            : undefined;
          if (!(
            isRecord(structured) &&
            structured.status === "waiting_for_interaction"
          )) {
            // no pause (org PATs auto-approve app writes) — scan the
            // logs directly
            const logs = yield* logsFromResult(result, code);
            return yield* scanBatchModifyLogs(logs);
          }
          const interaction = isRecord(structured.interaction)
            ? structured.interaction
            : {};
          const executionId =
            typeof structured.executionId === "string"
              ? structured.executionId
              : "";
          if (executionId === "") {
            return yield* failure("batchModify paused without an executionId");
          }
          const echoed = interaction.args;
          if (!jsonEquals(echoed, expected)) {
            // fail closed: decline the paused write (best-effort), never
            // accept it and never retry a mismatched write.
            yield* callRaw("resume", {
              action: "decline",
              content: "{}",
              executionId,
            }).pipe(Effect.ignore);
            return yield* gmailFailure(
              "batchModify paused with unexpected args (echo != plan; " +
                `declined): ${echoSummary(echoed)}`,
              { declined: true }
            );
          }
          // one resume per write call: the execution continues and the
          // [log] lines arrive in the resume result.
          const resume = yield* callRaw("resume", {
            action: "accept",
            content: resumeContent(expected),
            executionId,
          });
          const logs = yield* logsFromResult(resume, code);
          return yield* scanBatchModifyLogs(logs);
        }),
      labelsFor: (ids) =>
        Effect.gen(function* executorLabelsFor() {
          if (ids.length === 0) {
            return [];
          }
          const logs = yield* runCode(verifyCode(ids));
          const out: LabelsReadback[] = [];
          for (const row of findBatch(logs)) {
            const id = typeof row.id === "string" ? row.id : "";
            if ("err" in row) {
              out.push({ err: String(row.err).slice(0, 90), id });
              continue;
            }
            out.push({
              id,
              labels: Array.isArray(row.labels)
                ? row.labels.filter(
                    (label): label is string => typeof label === "string"
                  )
                : [],
            });
          }
          return out;
        }),

      listIds: (query, cap) =>
        Effect.gen(function* executorListIds() {
          const logs = yield* runCode(searchCode(query, cap));
          for (const obj of logs) {
            if (Array.isArray(obj.ids)) {
              return obj.ids
                .filter((id): id is string => typeof id === "string")
                .slice(0, cap);
            }
          }
          return [];
        }),
      metadata: (ids) =>
        Effect.gen(function* executorMetadata() {
          if (ids.length === 0) {
            return [];
          }
          const logs = yield* runCode(readRowsCode(ids));
          const entries: GmailMessage[] = [];
          const failed: string[] = [];
          for (const row of findBatch(logs)) {
            const id = typeof row.id === "string" ? row.id : "";
            if ("err" in row) {
              failed.push(id);
              continue;
            }
            entries.push({
              from: typeof row.f === "string" ? row.f : "",
              id,
              labelIds: Array.isArray(row.l)
                ? row.l.filter(
                    (label): label is string => typeof label === "string"
                  )
                : [],
              snippet: typeof row.sn === "string" ? row.sn : "",
              subject: typeof row.s === "string" ? row.s : "",
            });
          }
          if (failed.length > 0) {
            return yield* failure(
              `${failed.length} metadata gets failed: ${failed
                .slice(0, 5)
                .join(",")}`
            );
          }
          return entries;
        }),
    };

    return service;
  })
);
