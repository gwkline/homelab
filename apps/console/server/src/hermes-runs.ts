import { HermesSessionId, maxHermesPrompt } from "@homelab/api/actions";
import type { HermesRun, HermesTask } from "@homelab/api/actions";
import { Config, Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { actionFailure } from "./action-kube-transport.ts";
import { discardBody } from "./upstream-body.ts";

const Timestamp = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThan(253_402_300_800)
);
const Session = Schema.Struct({
  _lineage_root_id: Schema.optionalKey(HermesSessionId),
  ended_at: Schema.optionalKey(Schema.NullOr(Timestamp)),
  id: HermesSessionId,
  last_active: Schema.optionalKey(Timestamp),
  preview: Schema.optionalKey(Schema.NullOr(Schema.String)),
  source: Schema.String,
  started_at: Timestamp,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const Sessions = Schema.Struct({ data: Schema.Array(Session) });
const Messages = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      content: Schema.Unknown,
      role: Schema.String,
      tool_calls: Schema.optionalKey(Schema.Unknown),
    })
  ),
});
const Started = Schema.Struct({ run_id: HermesSessionId });
const RunStatus = Schema.Struct({
  created_at: Schema.optionalKey(Timestamp),
  output: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.String,
  updated_at: Schema.optionalKey(Timestamp),
});
const finished = new Set(["completed", "failed", "cancelled", "interrupted"]);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const textExcerpt = (content: unknown, length: number): string | null =>
  typeof content === "string" && content.trim()
    ? content.trim().slice(0, length)
    : null;
const byRecency = (a: typeof Session.Type, b: typeof Session.Type) =>
  (b.last_active ?? b.started_at) - (a.last_active ?? a.started_at);

const transport = (
  client: HttpClient.HttpClient,
  base: string,
  key: Redacted.Redacted<string> | undefined
) =>
  Effect.fnUntraced(function* <
    S extends Schema.Codec<unknown, unknown, never, never>,
  >(request: HttpClientRequest.HttpClientRequest, schema: S) {
    if (key === undefined || !Redacted.value(key).trim()) {
      return yield* actionFailure("unavailable");
    }
    const writing = request.method === "POST";
    return yield* Effect.gen(function* () {
      const response = yield* client
        .execute(
          request.pipe(
            HttpClientRequest.prependUrl(base),
            HttpClientRequest.bearerToken(key),
            HttpClientRequest.acceptJson
          )
        )
        .pipe(
          Effect.mapError(() =>
            actionFailure(writing ? "unknown-outcome" : "unavailable")
          )
        );
      if (response.status === 404 || response.status === 409) {
        yield* discardBody(response);
        return yield* actionFailure("conflict");
      }
      if (response.status !== (writing ? 202 : 200)) {
        yield* discardBody(response);
        return yield* actionFailure(
          writing && response.status >= 500 ? "unknown-outcome" : "unavailable"
        );
      }
      return yield* response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(schema)),
        Effect.mapError(() =>
          actionFailure(writing ? "unknown-outcome" : "unavailable")
        )
      );
    }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeoutOption("4 seconds"),
      Effect.flatMap((result) =>
        result._tag === "Some"
          ? Effect.succeed(result.value)
          : actionFailure(writing ? "unknown-outcome" : "unavailable")
      )
    );
  });

type HermesTransport = ReturnType<typeof transport>;
const recentSessions = ({ data }: typeof Sessions.Type) =>
  data.toSorted(byRecency).slice(0, 10);
const endOf = (
  session: typeof Session.Type,
  run: typeof RunStatus.Type | null
) => {
  if (run === null) {
    return session.ended_at ?? null;
  }
  return finished.has(run.status)
    ? (run.updated_at ?? session.ended_at ?? null)
    : null;
};
const getRunStatus = (send: HermesTransport, id: string) =>
  /^run_[0-9a-f]{32}$/u.test(id)
    ? send(HttpClientRequest.get(`/v1/runs/${id}`), RunStatus).pipe(
        Effect.orElseSucceed(() => null)
      )
    : Effect.succeed(null);

const messagesReader =
  (send: HermesTransport) => (id: string, order: "oldest" | "latest") =>
    send(
      HttpClientRequest.get(`/api/sessions/${id}/messages`).pipe(
        HttpClientRequest.setUrlParams({
          include_compacted: order === "oldest" ? "true" : "false",
          limit: "8",
          order,
        })
      ),
      Messages
    );

const promptReader =
  (messages: ReturnType<typeof messagesReader>) => (id: string) =>
    messages(id, "oldest").pipe(
      Effect.map(({ data }) => {
        const content = data.find(({ role }) => role === "user")?.content;
        return typeof content === "string" &&
          content.length <= maxHermesPrompt &&
          content.trim()
          ? content
          : null;
      })
    );

export const hermesRuns = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const base = yield* Config.String("CONSOLE_HERMES_URL").pipe(
    Config.withDefault("http://hermes-api.agents.svc:8642")
  );
  const key = yield* Config.Redacted("CONSOLE_HERMES_API_KEY").pipe(
    Config.option
  );
  const send = transport(
    client,
    base,
    key._tag === "Some" ? key.value : undefined
  );
  const messages = messagesReader(send);
  const getPrompt = promptReader(messages);
  const recent = () =>
    send(HttpClientRequest.get("/api/sessions?limit=10"), Sessions).pipe(
      Effect.map(recentSessions)
    );
  const inspect = sessionInspector(send, messages, getPrompt);
  const list = () =>
    recent().pipe(
      Effect.flatMap((sessions) =>
        Effect.forEach(sessions, inspect, { concurrency: 5 })
      )
    );
  const resolve = Effect.fnUntraced(function* (task: HermesTask) {
    if (task._tag === "New") {
      return task.prompt.trim();
    }
    const sessions = yield* recent();
    if (!sessions.some(({ id }) => id === task.id)) {
      return yield* actionFailure("conflict");
    }
    const prompt = yield* getPrompt(task.id);
    if (prompt === null || prompt !== task.prompt) {
      return yield* actionFailure("conflict");
    }
    return prompt;
  });
  const start = (prompt: string, requestId: string) =>
    send(
      HttpClientRequest.post("/v1/runs").pipe(
        HttpClientRequest.setHeader("Idempotency-Key", requestId),
        HttpClientRequest.bodyJsonUnsafe({ input: prompt })
      ),
      Started
    ).pipe(Effect.map(({ run_id }) => run_id));
  return { list, resolve, start };
});

const sessionInspector = (
  send: HermesTransport,
  messages: ReturnType<typeof messagesReader>,
  getPrompt: ReturnType<typeof promptReader>
) =>
  Effect.fnUntraced(function* (session: typeof Session.Type) {
    const { id } = session;
    const [prompt, latest, run] = yield* Effect.all(
      [
        getPrompt(id).pipe(Effect.orElseSucceed(() => null)),
        messages(id, "latest").pipe(Effect.orElseSucceed(() => null)),
        getRunStatus(send, session._lineage_root_id ?? id),
      ],
      { concurrency: "unbounded" }
    );
    const reply = latest?.data
      .toReversed()
      .find(
        ({ content, role, tool_calls }) =>
          role === "assistant" &&
          typeof content === "string" &&
          (!Array.isArray(tool_calls) || tool_calls.length === 0)
      );
    const end = endOf(session, run);
    return {
      endedAt: end === null ? null : iso(end),
      id,
      prompt,
      source: session.source.slice(0, 80),
      startedAt: iso(run?.created_at ?? session.started_at),
      status:
        run?.status.slice(0, 80) ??
        (typeof session.ended_at === "number" ? "ended" : "open"),
      summary: textExcerpt(run?.output ?? reply?.content, 600),
      task:
        textExcerpt(session.title ?? prompt ?? session.preview, 160) ??
        "Untitled session",
    } satisfies HermesRun;
  });
