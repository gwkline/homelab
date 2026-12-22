import type {
  KnowledgeSearchInput,
  KnowledgeSearchResult,
} from "@homelab/api/knowledge";
import { KnowledgeSearchResponse as RetrievalResponse } from "@homelab/domain/knowledge";
import type { KnowledgeHit } from "@homelab/domain/knowledge";
import {
  Config,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect";

import { KnowledgeSearchFailure } from "./knowledge-search-errors.ts";
import { safeGithubHref } from "./knowledge-source-link.ts";

const SEARCH_TIMEOUT_MS = 5000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_SEARCHES = 2;
const SEARCH_PATH = "/v1/search";

export interface SearchConfig {
  readonly apiBase: string | undefined;
  readonly namespace: string | undefined;
  readonly token: string | undefined;
}

export type KnowledgeSearchFetch = (
  url: string,
  init: RequestInit
) => Promise<Response>;

export const baseUrl = (value: string | undefined): string | null => {
  if (value === undefined || !URL.canParse(value)) {
    return null;
  }
  const parsed = new URL(value);
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    (parsed.pathname !== "" && parsed.pathname !== "/")
  ) {
    return null;
  }
  return parsed.origin;
};

const projectHit = (hit: KnowledgeHit) => ({
  anchors: hit.anchors
    .slice(0, 8)
    .map((anchor) =>
      anchor.type === "heading"
        ? { ...anchor, value: anchor.value.slice(0, 200) }
        : anchor
    ),
  fusedRank: hit.scores.fused.rank,
  fusedScore: hit.scores.fused.score,
  namespace: hit.namespace,
  sourceHref: safeGithubHref(hit),
  sourceId: hit.source.sourceId.slice(0, 200),
  sourceKind: hit.source.kind,
  sourcePath: hit.source.path?.slice(0, 500) ?? null,
  text: hit.text.slice(0, 3000),
  title: hit.title.slice(0, 240),
  versionCommit: hit.version.commit,
  versionStatus: hit.version.status,
});

export const readBoundedBody = (
  response: Response
): Effect.Effect<unknown, KnowledgeSearchFailure> => {
  const { body, headers } = response;
  const declaredLength = Number(headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    return Effect.fail(new KnowledgeSearchFailure({ reason: "failed" }));
  }
  if (body === null) {
    return Effect.fail(new KnowledgeSearchFailure({ reason: "failed" }));
  }
  const collected = Stream.runFoldEffect(
    Stream.fromReadableStream({
      evaluate: () => body,
      onError: () => new KnowledgeSearchFailure({ reason: "failed" }),
    }),
    () => ({ bytes: 0, chunks: new Array<Uint8Array>() }),
    (state, chunk) => {
      if (state.bytes + chunk.byteLength > MAX_RESPONSE_BYTES) {
        return Effect.fail(new KnowledgeSearchFailure({ reason: "failed" }));
      }
      state.chunks.push(chunk);
      state.bytes += chunk.byteLength;
      return Effect.succeed(state);
    }
  );
  return Effect.flatMap(collected, ({ chunks, bytes }) => {
    const joined = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const decoded = Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(
      new TextDecoder("utf-8", { fatal: true }).decode(joined)
    );
    return decoded._tag === "Failure"
      ? Effect.fail(new KnowledgeSearchFailure({ reason: "failed" }))
      : Effect.succeed(decoded.success);
  });
};

const unconfigured = (): KnowledgeSearchResult => ({ _tag: "unconfigured" });
const unavailable = (): KnowledgeSearchResult => ({ _tag: "unavailable" });

export const makeKnowledgeSearch =
  (
    config: SearchConfig,
    fetcher: KnowledgeSearchFetch = globalThis.fetch,
    timeoutMs = SEARCH_TIMEOUT_MS
  ) =>
  (input: KnowledgeSearchInput): Effect.Effect<KnowledgeSearchResult> => {
    if (input.query.trim().length === 0) {
      return Effect.succeed({ _tag: "idle" });
    }
    const base = baseUrl(config.apiBase);
    const { namespace } = config;
    const { token } = config;
    if (
      base === null ||
      namespace === undefined ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(namespace) ||
      token === undefined ||
      token.length === 0
    ) {
      return Effect.succeed(unconfigured());
    }
    const request = {
      mode: input.mode,
      namespace,
      query: input.query,
      topK: input.topK,
    };
    const body = JSON.stringify(request);
    const attempt = Effect.flatMap(
      Effect.tryPromise({
        catch: () => new KnowledgeSearchFailure({ reason: "failed" }),
        try: (signal) =>
          fetcher(`${base}${SEARCH_PATH}`, {
            body,
            headers: {
              accept: "application/json",
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            method: "POST",
            redirect: "error",
            signal,
          }),
      }),
      (response) => {
        if (response.status < 200 || response.status >= 300) {
          return Effect.succeed(
            response.status === 401 || response.status === 403
              ? ({ _tag: "denied" } as const)
              : unavailable()
          );
        }
        return Effect.flatMap(readBoundedBody(response), (raw) => {
          const parsed = Schema.decodeUnknownResult(RetrievalResponse)(raw);
          if (
            parsed._tag === "Failure" ||
            parsed.success.namespace !== namespace
          ) {
            return Effect.succeed(unavailable());
          }
          const safeResponse = {
            hits: parsed.success.results.slice(0, input.topK).map(projectHit),
            mode: parsed.success.mode,
            namespace,
            totalCandidates: parsed.success.totalCandidates,
          };
          return Effect.succeed({
            _tag: "available" as const,
            response: safeResponse,
          } satisfies KnowledgeSearchResult);
        });
      }
    );
    return Effect.match(
      Effect.timeoutOption(
        Effect.orElseSucceed(attempt, () => unavailable()),
        Duration.millis(Math.min(timeoutMs, SEARCH_TIMEOUT_MS))
      ),
      {
        onFailure: () => unavailable(),
        onSuccess: (result) =>
          Option.isNone(result) ? unavailable() : result.value,
      }
    );
  };

export class KnowledgeSearchService extends Context.Service<
  KnowledgeSearchService,
  ReturnType<typeof makeKnowledgeSearch>
>()("console/KnowledgeSearch") {}

export const knowledgeConfig = Effect.gen(function* () {
  const apiBase = yield* Config.option(
    Config.String("CONSOLE_KNOWLEDGE_API_BASE")
  );
  const namespace = yield* Config.option(
    Config.String("CONSOLE_KNOWLEDGE_NAMESPACE")
  );
  const token = yield* Config.option(
    Config.String("CONSOLE_KNOWLEDGE_API_TOKEN")
  );
  return {
    apiBase: Option.getOrUndefined(apiBase),
    namespace: Option.getOrUndefined(namespace),
    token: Option.getOrUndefined(token),
  };
});

export const KnowledgeSearchLive: Layer.Layer<
  KnowledgeSearchService,
  Config.ConfigError
> = Layer.effect(
  KnowledgeSearchService,
  Effect.gen(function* () {
    const config = yield* knowledgeConfig;
    const semaphore = yield* Semaphore.make(MAX_SEARCHES);
    const search = makeKnowledgeSearch(config);
    return (input: KnowledgeSearchInput) => semaphore.withPermit(search(input));
  })
);
