import type { AskModelOption } from "@homelab/api/ask";
import { Effect, Redacted, Schema } from "effect";

export interface BackendConfig {
  readonly endpoint: string;
  readonly model: string;
  readonly models?: string;
  readonly apiKey?: Redacted.Redacted<string>;
}

export const endpointOf = (value: string): URL | null => {
  const url = URL.parse(value);
  return url &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    !(url.username || url.password || url.search || url.hash)
    ? url
    : null;
};

export const authHeaders = (apiKey?: Redacted.Redacted<string>) =>
  apiKey ? { authorization: `Bearer ${Redacted.value(apiKey)}` } : {};

const modelList = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Array(Schema.Struct({ id: Schema.String })),
    })
  )
);

const cleanIds = (ids: readonly string[]) => [
  ...new Set(ids.map((id) => id.trim()).filter((id) => id !== "")),
];

export const makeBackend = (
  config: BackendConfig,
  source: AskModelOption["source"],
  fetcher: typeof fetch
) => {
  const url = endpointOf(config.endpoint);
  const model = config.model.trim();
  if (!url || model === "") {
    return null;
  }
  const ids = cleanIds([model, ...(config.models?.split(",") ?? [])]);
  const discovery = new URL(url);
  const chatSuffix = /\/chat\/completions\/?$/u;
  discovery.pathname = chatSuffix.test(url.pathname)
    ? url.pathname.replace(chatSuffix, "/models")
    : "/v1/models";
  const discover = Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) =>
      Effect.gen(function* () {
        const response = yield* Effect.tryPromise({
          catch: () => "model listing request failed",
          try: () =>
            fetcher(discovery, {
              headers: authHeaders(config.apiKey),
              redirect: "error",
              signal: controller.signal,
            }),
        });
        if (!response.ok) {
          yield* Effect.tryPromise({
            catch: () => "model listing response could not be closed",
            try: () => response.body?.cancel() ?? Promise.resolve(),
          });
          return null;
        }
        const body = yield* Effect.tryPromise({
          catch: () => "model listing response could not be read",
          try: () => response.text(),
        });
        const { data } = yield* modelList(body);
        return cleanIds(data.map(({ id }) => id));
      }),
    (controller) => Effect.sync(() => controller.abort())
  ).pipe(
    Effect.timeoutOrElse({
      duration: "1500 millis",
      orElse: () => Effect.succeed(null),
    }),
    Effect.orElseSucceed(() => null)
  );
  return { config, discover, ids, model, source };
};

export const listBackend = (backend: ReturnType<typeof makeBackend>) =>
  Effect.gen(function* () {
    if (!backend) {
      return { models: [], online: false };
    }
    const discovered = yield* backend.discover;
    const online = discovered !== null;
    const ids = discovered?.length
      ? [
          ...backend.ids.filter((id) => discovered.includes(id)),
          ...discovered.filter((id) => !backend.ids.includes(id)),
        ]
      : backend.ids;
    const label = backend.source === "mac" ? "Mac MLX" : "Homelab";
    return {
      models:
        backend.source === "homelab" || online
          ? ids.map((id) => ({
              id,
              label: `${id} · ${label}`,
              source: backend.source,
            }))
          : [],
      online,
    };
  });
