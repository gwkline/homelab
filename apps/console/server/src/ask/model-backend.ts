import type {
  AskBackendStatus,
  AskHealthStatus,
  AskModelOption,
} from "@homelab/api/ask";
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
const decodeHealthCompletion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      choices: Schema.NonEmptyArray(
        Schema.Struct({
          message: Schema.Struct({
            content: Schema.optional(Schema.NullOr(Schema.String)),
          }),
        })
      ),
    })
  )
);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const cleanIds = (ids: readonly string[]) => [
  ...new Set(ids.map((id) => id.trim()).filter((id) => id !== "")),
];

interface Discovery {
  readonly ids: readonly string[];
  readonly status: AskBackendStatus;
}

const discoveryFailure = (status: number): AskBackendStatus => {
  if (status === 401 || status === 403) {
    return "rejected";
  }
  if (status === 404 || status === 405 || status === 501) {
    return "unsupported";
  }
  return "error";
};

const checkHealth = (
  url: URL,
  model: string,
  apiKey: BackendConfig["apiKey"],
  fetcher: typeof fetch
): Effect.Effect<AskHealthStatus> =>
  Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) =>
      Effect.gen(function* () {
        const body = yield* encodeJson({
          max_tokens: 1,
          messages: [{ content: "ping", role: "user" }],
          model,
        }).pipe(Effect.orDie);
        const response = yield* Effect.tryPromise({
          catch: () => "inference health request failed",
          try: () =>
            fetcher(url, {
              body,
              headers: {
                ...authHeaders(apiKey),
                "content-type": "application/json",
              },
              method: "POST",
              redirect: "manual",
              signal: controller.signal,
            }),
        }).pipe(Effect.orElseSucceed(() => null));
        if (response === null) {
          return "unreachable" as const;
        }
        if (!response.ok) {
          return response.status === 401 || response.status === 403
            ? ("rejected" as const)
            : ("error" as const);
        }
        const completion = yield* Effect.tryPromise({
          catch: () => "inference health response could not be read",
          try: () => response.text(),
        }).pipe(
          Effect.flatMap(decodeHealthCompletion),
          Effect.orElseSucceed(() => null)
        );
        return completion === null
          ? ("invalid" as const)
          : ("healthy" as const);
      }),
    (controller) => Effect.sync(() => controller.abort())
  ).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.succeed("unreachable" as const),
    })
  );

export const makeBackend = Effect.fnUntraced(function* (
  config: BackendConfig,
  source: AskModelOption["source"],
  fetcher: typeof fetch
) {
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
  const probe: Effect.Effect<Discovery> = Effect.acquireUseRelease(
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
        }).pipe(Effect.orElseSucceed(() => null));
        if (response === null) {
          return { ids: [], status: "unreachable" as const };
        }
        if (!response.ok) {
          yield* Effect.tryPromise({
            catch: () => "model listing response could not be closed",
            try: () => response.body?.cancel() ?? Promise.resolve(),
          }).pipe(Effect.ignore);
          return { ids: [], status: discoveryFailure(response.status) };
        }
        const body = yield* Effect.tryPromise({
          catch: () => "model listing response could not be read",
          try: () => response.text(),
        }).pipe(Effect.orElseSucceed(() => null));
        if (body === null) {
          return { ids: [], status: "invalid" as const };
        }
        const decoded = yield* modelList(body).pipe(
          Effect.orElseSucceed(() => null)
        );
        return decoded === null
          ? { ids: [], status: "invalid" as const }
          : {
              ids: cleanIds(decoded.data.map(({ id }) => id)),
              status: "listed" as const,
            };
      }),
    (controller) => Effect.sync(() => controller.abort())
  ).pipe(
    Effect.timeoutOrElse({
      duration: "1500 millis",
      orElse: () => Effect.succeed({ ids: [], status: "unreachable" as const }),
    })
  );
  const discover = probe.pipe(
    Effect.map((result) => (result.status === "listed" ? result.ids : null))
  );
  const health = yield* Effect.cachedWithTTL(
    checkHealth(url, model, config.apiKey, fetcher),
    "30 seconds"
  );
  return { config, discover, health, ids, model, probe, source };
});

type Backend = Effect.Success<ReturnType<typeof makeBackend>>;

export const backendHealth = (backend: Backend) =>
  backend?.health ?? Effect.succeed("unconfigured" as const);

export const listBackend = (backend: Backend) =>
  Effect.gen(function* () {
    if (!backend) {
      return {
        health: "unconfigured" as const,
        models: [],
        online: false,
        status: "unconfigured" as const,
      };
    }
    const [{ ids: discovered, status }, health] = yield* Effect.all(
      [backend.probe, backend.health],
      { concurrency: 2 }
    );
    const ids = [...new Set([...backend.ids, ...discovered])];
    const label = backend.source === "mac" ? "Mac MLX" : "Homelab";
    return {
      health,
      models: ids.map((id) => ({
        id,
        label: `${id} · ${label}`,
        source: backend.source,
      })),
      online: status === "listed",
      status,
    };
  });
