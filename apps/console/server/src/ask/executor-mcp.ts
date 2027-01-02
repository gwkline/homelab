import { Effect, Option, Redacted, Ref, Schema } from "effect";

const ROTATE_EVERY_CALLS = 20;
const DEFAULT_TIMEOUT = "20 seconds";

type JsonObject = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

const objectFromJson = (raw: string): JsonObject | null => {
  const decoded = decodeJson(raw);
  return Option.isSome(decoded) && isRecord(decoded.value)
    ? decoded.value
    : null;
};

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
      const obj = objectFromJson(data);
      if (obj && ("result" in obj || "error" in obj)) {
        last = obj;
      }
    }
    return last;
  }
  if (raw.trim() === "") {
    return {};
  }
  return objectFromJson(raw) ?? {};
};

const McpTool = Schema.Struct({
  annotations: Schema.optional(
    Schema.Struct({
      destructiveHint: Schema.optional(Schema.Boolean),
      readOnlyHint: Schema.optional(Schema.Boolean),
    })
  ),
  description: Schema.optional(Schema.String),
  inputSchema: Schema.optional(Schema.Unknown),
  name: Schema.String,
});
export type McpTool = typeof McpTool.Type;

const ListResult = Schema.Struct({
  tools: Schema.Array(McpTool),
});
const decodeList = Schema.decodeUnknownEffect(ListResult);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export interface ExecutorConfig {
  readonly clientId: string;
  readonly token: Redacted.Redacted<string>;
  readonly url: string;
}

interface Session {
  readonly calls: number;
  readonly ready: boolean;
  readonly sessionId: string | null;
}

export interface ExecutorClient {
  readonly call: (
    name: string,
    args: unknown
  ) => Effect.Effect<{ readonly content: string; readonly ok: boolean }>;
  readonly list: () => Effect.Effect<readonly McpTool[]>;
}

const endpointOf = (value: string): URL | null => {
  const url = URL.parse(value);
  return url &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    !(url.username || url.password || url.hash)
    ? url
    : null;
};

const toolText = (result: JsonObject): { content: string; ok: boolean } => {
  if ("error" in result) {
    const error = isRecord(result.error) ? result.error : {};
    const message =
      typeof error.message === "string"
        ? error.message
        : "Executor call failed";
    return { content: message.slice(0, 8000), ok: false };
  }
  const envelope = isRecord(result.result) ? result.result : {};
  const content = Array.isArray(envelope.content) ? envelope.content : [];
  const texts = content.flatMap((entry) =>
    isRecord(entry) && typeof entry.text === "string" ? [entry.text] : []
  );
  const structured =
    envelope.structuredContent === undefined
      ? ""
      : JSON.stringify(envelope.structuredContent);
  const body = texts.join("\n").trim() || structured;
  return {
    content: (body || "Executor returned an empty result.").slice(0, 8000),
    ok: envelope.isError !== true && body !== "",
  };
};

export const connectExecutor = Effect.fnUntraced(function* (
  config: ExecutorConfig,
  fetcher: typeof fetch = globalThis.fetch
) {
  const url = endpointOf(config.url);
  if (!url || Redacted.value(config.token).trim() === "") {
    return null;
  }
  const session = yield* Ref.make<Session>({
    calls: 0,
    ready: false,
    sessionId: null,
  });

  const rpc = (method: string, params?: unknown) =>
    Effect.gen(function* () {
      const current = yield* Ref.get(session);
      const payload: JsonObject = { id: 1, jsonrpc: "2.0", method };
      if (params !== undefined) {
        payload.params = params;
      }
      const body = yield* encodeJson(payload);
      const headers: Record<string, string> = {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${Redacted.value(config.token)}`,
        "content-type": "application/json",
      };
      if (config.clientId.trim() !== "") {
        headers["x-executor-client-id"] = config.clientId.trim();
      }
      if (current.sessionId !== null) {
        headers["mcp-session-id"] = current.sessionId;
      }
      const response = yield* Effect.tryPromise({
        catch: () => "executor request failed",
        try: () =>
          fetcher(url, {
            body,
            headers,
            method: "POST",
            redirect: "error",
          }),
      });
      if (!response.ok) {
        yield* Effect.tryPromise({
          catch: () => "executor response could not be closed",
          try: () => response.body?.cancel() ?? Promise.resolve(),
        }).pipe(Effect.ignore);
        return yield* Effect.fail("executor request rejected");
      }
      const raw = yield* Effect.tryPromise({
        catch: () => "executor response could not be read",
        try: () => response.text(),
      });
      const sessionId = response.headers.get("mcp-session-id");
      if (sessionId) {
        yield* Ref.update(session, (value) => ({ ...value, sessionId }));
      }
      return parseRpcResult(raw, response.headers.get("content-type") ?? "");
    }).pipe(
      Effect.timeoutOrElse({
        duration: DEFAULT_TIMEOUT,
        orElse: () => Effect.fail("executor request timed out"),
      })
    );

  const handshake = Effect.gen(function* () {
    yield* Ref.update(session, (current) => ({
      ...current,
      ready: false,
      sessionId: null,
    }));
    yield* rpc("initialize", {
      capabilities: {},
      clientInfo: { name: "console", version: "1.0" },
      protocolVersion: "2025-06-18",
    });
    yield* rpc("notifications/initialized").pipe(Effect.ignore);
    yield* Ref.update(session, (current) => ({ ...current, ready: true }));
  });

  const ensure = Effect.gen(function* () {
    const current = yield* Ref.get(session);
    if (!current.ready) {
      yield* handshake;
    }
  });

  return {
    call: (name, args) =>
      ensure.pipe(
        Effect.flatMap(() =>
          Effect.gen(function* () {
            const { calls } = yield* Ref.updateAndGet(session, (current) => ({
              ...current,
              calls: current.calls + 1,
            }));
            if (calls % ROTATE_EVERY_CALLS === 0) {
              yield* handshake;
            }
            const result = yield* rpc("tools/call", {
              arguments: isRecord(args) ? args : {},
              name,
            });
            return toolText(result);
          })
        ),
        Effect.orElseSucceed(() => ({
          content: `Executor tool ${name} failed.`,
          ok: false,
        }))
      ),
    list: () =>
      ensure.pipe(
        Effect.flatMap(() =>
          rpc("tools/list", {}).pipe(
            Effect.flatMap((result) => {
              if ("error" in result) {
                return Effect.succeed([]);
              }
              return decodeList(result.result).pipe(
                Effect.map(({ tools }) => tools),
                Effect.orElseSucceed(() => [])
              );
            })
          )
        ),
        Effect.orElseSucceed(() => [])
      ),
  } satisfies ExecutorClient;
});
