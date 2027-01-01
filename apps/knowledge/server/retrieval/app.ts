import { randomUUID } from "node:crypto";

import { Clock, Duration, Effect, Layer, Option, Result, Schema } from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
} from "effect/http-api";

import { diversifyByDocument } from "../../src/search/diversify.ts";
import { fuseReciprocalRank } from "../../src/search/fusion.ts";
import type { ChannelRanking } from "../../src/search/fusion.ts";
import { roleAllowsPath, roleForHeader } from "../../src/shared/auth-token.ts";
import { Auth } from "../../src/shared/auth.ts";
import type { Logger } from "../../src/shared/log.ts";
import { RequestId, requestIdFrom } from "../../src/shared/request-id.ts";
import type { RetrievalConfig } from "./config.ts";
import { buildContract, SearchResponseSchema } from "./contract.ts";
import type {
  ApiErrorCode,
  SearchRequest,
  SearchResponse,
} from "./contract.ts";
import { renderMetricsEffect } from "./metrics.ts";
import type {
  ChannelResults,
  ChunkRecord,
  EmbeddingReport,
  RetrievalStore,
} from "./store.ts";

const READY_TIMEOUT_MS = 2000;
const corpusPaths = new Set([
  "/v1/sources",
  "/v1/sources/:sourceId/sync",
  "/v1/sync-jobs/:jobId",
]);

/** Ids in the passthrough paths stay within one path segment. */
const ID_PATTERN = /^[\w.:-]{1,128}$/u;

const roundScore = (value: number): number => Number(value.toFixed(6));

const getId = (candidate: { readonly chunk: ChunkRecord }): string =>
  candidate.chunk.chunkId;

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const pathname = (originalUrl: string): string =>
  new URL(originalUrl, "http://request.invalid").pathname;

// ── Error envelope ─────────────────────────────────────────────────────────
// Every failure the service owns is this envelope; the code is a literal so a
// caller can branch without parsing the message, and runId correlates with the
// request log line. The body is JSON without encoded schema state, so the
// synchronous constructor is the honest one.
const errorBody = (
  code: ApiErrorCode,
  message: string,
  runId: string | null
): {
  error: { code: ApiErrorCode; message: string; runId: string | null };
} => ({
  error: { code, message, runId },
});

const errorResponse = (
  code: ApiErrorCode,
  message: string,
  runId: string | null,
  status: number
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(errorBody(code, message, runId), { status });

// ── Request-scoped identity ────────────────────────────────────────────────
// The scoped token can search and manage sources in one corpus. The `/v1` surface checks bearer
// before any handler runs; auth failures are responses, not thrown errors, so
// the envelope shape stays the same as every other failure.
// slop: HttpApiMiddleware.Service builds the middleware key through a factory
// call; the runtime class is correct and the lint autofix would corrupt it.
// oxlint-disable-next-line unicorn/throw-new-error
class RequestScope extends HttpApiMiddleware.Service<
  RequestScope,
  { provides: Auth | RequestId }
>()("knowledge/RetrievalRequestScope") {}

const requestScopeLayer = (deps: AppDeps): Layer.Layer<RequestScope> =>
  Layer.succeed(RequestScope)((effect, { endpoint }) =>
    Effect.gen(function* requestScope() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const requestId = requestIdFrom(request.headers["x-request-id"]);
      const tokens = {
        admin: deps.config.token,
        search: deps.config.searchToken,
      };
      const role = roleForHeader(
        request.headers["authorization"] ?? "",
        tokens
      );
      if (role === null) {
        deps.logger.warn("unauthorized", {
          path: pathname(request.originalUrl),
          requestId,
        });
        return errorResponse(
          "unauthorized",
          "missing or invalid bearer token",
          null,
          401
        );
      }
      if (
        !roleAllowsPath(role, endpoint.path) &&
        !corpusPaths.has(endpoint.path)
      ) {
        deps.logger.warn("forbidden", {
          path: pathname(request.originalUrl),
          requestId,
        });
        return errorResponse(
          "forbidden",
          "the search token cannot use this route",
          requestId,
          403
        );
      }

      const startedAt = yield* Clock.currentTimeMillis;
      const response = yield* Effect.provideService(
        Effect.provideService(effect, RequestId, requestId),
        Auth,
        Auth.of({ role })
      );
      deps.logger.info("request", {
        durationMs: (yield* Clock.currentTimeMillis) - startedAt,
        method: request.method,
        path: pathname(request.originalUrl),
        requestId,
        status: response.status,
      });
      return response;
    })
  );

// ── Search ─────────────────────────────────────────────────────────────────
// The failures are tagged values rather than Error classes: the handler's
// recovery branches on `_tag`, and nothing outside this file should catch them.
interface SearchTimeout {
  readonly _tag: "SearchTimeout";
}

interface StoreUnavailable {
  readonly _tag: "StoreUnavailable";
  readonly reason: string;
}

interface ResponseInvalid {
  readonly _tag: "ResponseInvalid";
  readonly reason: string;
}

const searchTimeout = (): SearchTimeout => ({ _tag: "SearchTimeout" });

const storeUnavailable = (reason: string): StoreUnavailable => ({
  _tag: "StoreUnavailable",
  reason,
});

const responseInvalid = (reason: string): ResponseInvalid => ({
  _tag: "ResponseInvalid",
  reason,
});

type SearchFailure = SearchTimeout | StoreUnavailable | ResponseInvalid;

const decodeRequest = (
  contract: ReturnType<typeof buildContract>,
  value: unknown
): SearchRequest | null => {
  const decoded = Schema.decodeUnknownResult(contract.searchRequest)(value);
  return Result.isSuccess(decoded) ? decoded.success : null;
};

const decodeBody = (
  contract: ReturnType<typeof buildContract>,
  text: string
): SearchRequest | null => {
  const json = Schema.decodeUnknownResult(
    Schema.fromJsonString(Schema.Unknown)
  )(text);
  return Result.isSuccess(json) ? decodeRequest(contract, json.success) : null;
};

const fetchChannels = (
  store: RetrievalStore,
  mode: RetrievalConfig["defaultMode"],
  filters: {
    readonly includeSuperseded: boolean;
    readonly pathPrefixes: readonly string[];
    readonly sourceIds: readonly string[];
    readonly tags: readonly string[];
  },
  limitPerChannel: number,
  namespace: string,
  namespaces: readonly string[],
  query: string
): Effect.Effect<ChannelResults, StoreUnavailable> =>
  Effect.gen(function* fetchChannelsEffect() {
    const embed = store.embedQuery?.bind(store);
    const queryEmbedding =
      mode === "bm25" || embed === undefined
        ? null
        : yield* Effect.tryPromise({
            catch: (error) => storeUnavailable(reasonOf(error)),
            try: () => Promise.resolve(embed(query)),
          });
    return yield* Effect.tryPromise({
      catch: (error) => storeUnavailable(reasonOf(error)),
      try: () =>
        store.search({
          filters,
          limitPerChannel,
          namespace,
          namespaces,
          query,
          queryEmbedding,
        }),
    });
  });

const buildResponse = (
  config: RetrievalConfig,
  channels: ChannelResults,
  mode: SearchResponse["mode"],
  namespace: string,
  runId: string,
  topK: number
): Effect.Effect<SearchResponse, ResponseInvalid> =>
  Effect.gen(function* buildResponseEffect() {
    const rankings: ChannelRanking[] = [];
    if (mode !== "vector") {
      rankings.push({
        candidates: channels.bm25.map(getId),
        channel: "bm25",
      });
    }
    if (mode !== "bm25") {
      rankings.push({
        candidates: channels.vector.map(getId),
        channel: "vector",
      });
    }
    const chunks = new Map<string, ChunkRecord>(
      [...channels.bm25, ...channels.vector].map(
        (candidate) => [getId(candidate), candidate.chunk] as const
      )
    );
    const ranking = yield* fuseReciprocalRank(rankings, {
      k: config.rrfK,
    }).pipe(Effect.mapError((error) => responseInvalid(error.message)));
    const fused = ranking.flatMap((candidate) => {
      const chunk = chunks.get(candidate.chunkId);
      return chunk === undefined ? [] : [{ ...candidate, chunk }];
    });
    const channelScore = (
      rank: number | undefined
    ): { rank: number; score: number } | null =>
      rank === undefined
        ? null
        : { rank, score: roundScore(1 / (config.rrfK + rank)) };

    return yield* Schema.decodeUnknownEffect(SearchResponseSchema)({
      mode,
      namespace,
      results: diversifyByDocument(
        fused,
        (candidate) => candidate.chunk.documentId,
        topK
      ).map((fusedCandidate, index) => {
        const { chunk } = fusedCandidate;
        return {
          anchors: chunk.anchors,
          chunkId: chunk.chunkId,
          documentId: chunk.documentId,
          namespace: chunk.namespace,
          provenance: chunk.provenance,
          scores: {
            bm25: channelScore(fusedCandidate.ranks["bm25"]),
            fused: {
              rank: index + 1,
              score: roundScore(fusedCandidate.score),
            },
            vector: channelScore(fusedCandidate.ranks["vector"]),
          },
          source: chunk.source,
          tags: chunk.tags,
          text: chunk.text,
          title: chunk.title,
          version: {
            commit: chunk.version.commit,
            createdAt: chunk.version.createdAt,
            status: chunk.version.status,
            versionId: chunk.version.versionId,
          },
        };
      }),
      runId,
      topK,
      totalCandidates: fused.length,
    }).pipe(Effect.mapError((issue) => responseInvalid(issue.message)));
  });

const resolveSearchNamespaces = (
  body: SearchRequest,
  config: RetrievalConfig,
  role: string,
  requestId: string | null
):
  | {
      readonly namespace: string;
      readonly namespaces: readonly string[];
    }
  | HttpServerResponse.HttpServerResponse => {
  if (body.namespace !== undefined && body.namespaces !== undefined) {
    return errorResponse(
      "invalid_request",
      "pass namespace or namespaces, not both",
      requestId,
      422
    );
  }
  const requested = body.namespaces ?? [
    body.namespace ?? config.defaultNamespace,
  ];
  if (requested.includes("*") && requested.length > 1) {
    return errorResponse(
      "invalid_request",
      "namespaces '*' must be the only entry",
      requestId,
      422
    );
  }
  const searchAll = requested.length === 1 && requested[0] === "*";
  const namespaces = searchAll ? [] : requested;
  const namespace = searchAll
    ? (requested[0] ?? config.defaultNamespace)
    : (namespaces[0] ?? config.defaultNamespace);
  if (
    role === "search" &&
    (searchAll || namespaces.some((name) => name !== config.searchNamespace))
  ) {
    return errorResponse(
      "forbidden",
      "the search token cannot access this namespace",
      requestId,
      403
    );
  }
  return { namespace, namespaces };
};

const handleSearch = (
  deps: AppDeps,
  contract: ReturnType<typeof buildContract>,
  request: HttpServerRequest.HttpServerRequest
): Effect.Effect<
  SearchResponse | HttpServerResponse.HttpServerResponse,
  never,
  Auth
> =>
  Effect.gen(function* handleSearchEffect() {
    const { role } = yield* Auth;
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const startedAt = yield* Clock.currentTimeMillis;
    const text = yield* request.text.pipe(
      Effect.match({
        onFailure: () => null,
        onSuccess: (value) => value,
      })
    );
    if (text === null) {
      return errorResponse(
        "invalid_request",
        "request body failed validation",
        requestId,
        422
      );
    }
    const body = decodeBody(contract, text);
    if (body === null) {
      deps.logger.warn("request validation failed", {
        path: "/v1/search",
        requestId,
      });
      return errorResponse(
        "invalid_request",
        "request body failed validation",
        requestId,
        422
      );
    }
    const query = body.query.trim();
    if (query.length === 0) {
      return errorResponse(
        "invalid_request",
        "query must not be blank",
        requestId,
        422
      );
    }

    const requestedMode = body.mode ?? deps.config.defaultMode;
    // Without a real embedding model the vector channel is noise.
    const mode = deps.store.vectorSearch === false ? "bm25" : requestedMode;
    const resolved = resolveSearchNamespaces(
      body,
      deps.config,
      role,
      requestId
    );
    if (!("namespaces" in resolved)) {
      return resolved;
    }
    const { namespace, namespaces } = resolved;
    const topK = body.topK ?? deps.config.defaultTopK;
    const runId = `run_${randomUUID()}`;
    // Diversify needs a wider channel window so one long document cannot
    // consume every candidate before the per-document cap runs.
    const limitPerChannel = topK * deps.config.channelWindowFactor * 2;
    const filters = {
      includeSuperseded: body.filters?.includeSuperseded ?? false,
      pathPrefixes: body.filters?.pathPrefixes ?? [],
      sourceIds: body.filters?.sourceIds ?? [],
      tags: body.filters?.tags ?? [],
    };

    const program: Effect.Effect<SearchResponse, SearchFailure> = Effect.gen(
      function* searchProgram() {
        const maybeChannels = yield* Effect.timeoutOption(
          fetchChannels(
            deps.store,
            mode,
            filters,
            limitPerChannel,
            namespace,
            namespaces,
            query
          ),
          Duration.millis(deps.config.requestTimeoutMs)
        );
        const channels = yield* Option.match(maybeChannels, {
          onNone: () => Effect.fail(searchTimeout()),
          onSome: (value) => Effect.succeed(value),
        });
        const payload = yield* buildResponse(
          deps.config,
          channels,
          mode,
          namespace,
          runId,
          topK
        );
        deps.logger.info("search", {
          candidates: payload.totalCandidates,
          durationMs: (yield* Clock.currentTimeMillis) - startedAt,
          mode,
          namespace,
          queryLength: query.length,
          requestId,
          requestedMode,
          results: payload.results.length,
          runId,
          topK,
          ...(deps.config.logQueries ? { query } : {}),
        });
        return payload;
      }
    );

    return yield* program.pipe(
      Effect.catchTags({
        ResponseInvalid: (error) =>
          Effect.sync(() => {
            deps.logger.error("response contract violation", {
              reason: error.reason,
              requestId,
              runId,
            });
            return errorResponse(
              "internal_error",
              "retrieval produced an invalid response",
              runId,
              500
            );
          }),
        SearchTimeout: () =>
          Effect.gen(function* searchTimedOut() {
            deps.logger.warn("search timeout", {
              durationMs: (yield* Clock.currentTimeMillis) - startedAt,
              mode,
              requestId,
              runId,
            });
            return errorResponse(
              "timeout",
              `retrieval exceeded ${deps.config.requestTimeoutMs}ms`,
              runId,
              504
            );
          }),
        StoreUnavailable: (error) =>
          Effect.sync(() => {
            deps.logger.error("store failure", {
              reason: error.reason,
              requestId,
              runId,
            });
            return errorResponse(
              "store_unavailable",
              "retrieval store unavailable",
              runId,
              503
            );
          }),
      })
    );
  });

// ── Ingest passthrough ─────────────────────────────────────────────────────
// The panel and MCP use one knowledge base URL, so the ingest routes are
// proxied verbatim with the service's own ingest token; caller tokens are never
// forwarded. The upstream status and body are returned unchanged.
interface Upstream {
  readonly body?: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly namespace?: string;
}

const corpusScope = Effect.gen(function* resolveCorpusScope() {
  const { role } = yield* Auth;
  return (config: RetrievalConfig) =>
    role === "admin" ? undefined : config.searchNamespace;
});

const missingCorpusScope = (requestId: string) =>
  errorResponse("forbidden", "no corpus scope is configured", requestId, 403);

const passthrough = (
  deps: AppDeps,
  requestId: string,
  upstream: Upstream
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* passthroughEffect() {
    if (deps.config.ingestBaseUrl === null) {
      return errorResponse(
        "store_unavailable",
        "knowledge ingest API is not configured",
        requestId,
        503
      );
    }
    const scope =
      upstream.namespace === undefined
        ? ""
        : `/corpora/${encodeURIComponent(upstream.namespace)}`;
    const path = upstream.path.replace("/v1/", `/v1${scope}/`);
    const url = `${deps.config.ingestBaseUrl.replace(/\/+$/u, "")}${path}`;
    const attempt = Effect.tryPromise({
      catch: (error) => reasonOf(error),
      try: () =>
        fetch(url, {
          ...(upstream.body === undefined ? {} : { body: upstream.body }),
          headers: {
            accept: "application/json",
            ...(upstream.body === undefined
              ? {}
              : { "content-type": "application/json" }),
            authorization: `Bearer ${deps.config.ingestToken ?? deps.config.token}`,
          },
          method: upstream.method,
          redirect: "error",
        }),
    }).pipe(
      Effect.match({
        onFailure: (reason) => reason,
        onSuccess: (value) => value,
      })
    );
    const maybe = yield* Effect.timeoutOption(
      attempt,
      Duration.millis(deps.config.ingestTimeoutMs)
    );
    if (Option.isNone(maybe)) {
      return errorResponse(
        "timeout",
        `ingest passthrough exceeded ${deps.config.ingestTimeoutMs}ms`,
        requestId,
        504
      );
    }
    const result = maybe.value;
    if (typeof result === "string") {
      deps.logger.warn("ingest passthrough failed", { reason: result });
      return errorResponse(
        "store_unavailable",
        "ingest passthrough failed",
        requestId,
        503
      );
    }
    return HttpServerResponse.fromWeb(result);
  });

const handleInventory = (
  deps: AppDeps,
  request: HttpServerRequest.HttpServerRequest
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* handleInventoryEffect() {
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const raw = yield* request.text.pipe(
      Effect.match({
        onFailure: () => null,
        onSuccess: (value) => value,
      })
    );
    if (raw === null) {
      return errorResponse(
        "invalid_request",
        "request body could not be read",
        requestId,
        422
      );
    }
    return yield* passthrough(deps, requestId, {
      body: raw,
      method: "POST",
      path: "/v1/ingest/inventory",
    });
  });

const handlePublish = (
  deps: AppDeps,
  request: HttpServerRequest.HttpServerRequest
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* handlePublishEffect() {
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const raw = yield* request.text.pipe(
      Effect.match({
        onFailure: () => null,
        onSuccess: (value) => value,
      })
    );
    if (raw === null) {
      return errorResponse(
        "invalid_request",
        "request body could not be read",
        requestId,
        422
      );
    }
    return yield* passthrough(deps, requestId, {
      body: raw,
      method: "POST",
      path: "/v1/ingest/version",
    });
  });

const handleBacklogSubmit = (
  deps: AppDeps,
  request: HttpServerRequest.HttpServerRequest
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* handleBacklogSubmitEffect() {
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const raw = yield* request.text.pipe(
      Effect.match({
        onFailure: () => null,
        onSuccess: (value) => value,
      })
    );
    if (raw === null) {
      return errorResponse(
        "invalid_request",
        "request body could not be read",
        requestId,
        422
      );
    }
    return yield* passthrough(deps, requestId, {
      body: raw,
      method: "POST",
      path: "/v1/backlog",
    });
  });

const handleBacklogList = (
  deps: AppDeps,
  request: HttpServerRequest.HttpServerRequest
) =>
  passthrough(deps, requestIdFrom(request.headers["x-request-id"]), {
    method: "GET",
    path: `/v1/backlog${new URL(request.originalUrl, "http://request.invalid").search}`,
  });

const handleSources = (
  deps: AppDeps,
  request: HttpServerRequest.HttpServerRequest
) =>
  Effect.gen(function* handleSourcesEffect() {
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const namespace = (yield* corpusScope)(deps.config);
    if (namespace === null) {
      return missingCorpusScope(requestId);
    }
    return yield* passthrough(deps, requestId, {
      method: "GET",
      ...(namespace === undefined ? {} : { namespace }),
      path: "/v1/sources",
    });
  });

const handleSyncSource = (
  deps: AppDeps,
  request: HttpServerRequest.HttpServerRequest,
  sourceId: string
) =>
  Effect.gen(function* handleSyncSourceEffect() {
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const namespace = (yield* corpusScope)(deps.config);
    if (namespace === null) {
      return missingCorpusScope(requestId);
    }
    if (!ID_PATTERN.test(sourceId)) {
      return errorResponse(
        "invalid_request",
        "invalid source id",
        requestId,
        422
      );
    }
    return yield* passthrough(deps, requestId, {
      method: "POST",
      ...(namespace === undefined ? {} : { namespace }),
      path: `/v1/sources/${encodeURIComponent(sourceId)}/sync`,
    });
  });

const handleSyncJob = (
  deps: AppDeps,
  request: HttpServerRequest.HttpServerRequest,
  jobId: string
) =>
  Effect.gen(function* handleSyncJobEffect() {
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const namespace = (yield* corpusScope)(deps.config);
    if (namespace === null) {
      return missingCorpusScope(requestId);
    }
    if (!ID_PATTERN.test(jobId)) {
      return errorResponse("invalid_request", "invalid job id", requestId, 422);
    }
    return yield* passthrough(deps, requestId, {
      method: "GET",
      ...(namespace === undefined ? {} : { namespace }),
      path: `/v1/sync-jobs/${encodeURIComponent(jobId)}`,
    });
  });

// ── Operational endpoints ──────────────────────────────────────────────────
const StatusOk = Schema.Struct({ status: Schema.Literals(["ok"]) });

const unavailable = (): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe({ status: "unavailable" }, { status: 503 });

const handleReady = (
  deps: AppDeps
): Effect.Effect<
  typeof StatusOk.Type | HttpServerResponse.HttpServerResponse
> =>
  Effect.gen(function* handleReadyEffect() {
    // ping is bound to the store, never called destructured: the pg
    // store's ping reads its own this.pool, and a detached copy reads
    // undefined — a regression the live-database boot-order suite
    // caught when the mirrored suite's stateless fake could not.
    const boundPing =
      deps.store.ping === undefined ? null : deps.store.ping.bind(deps.store);
    if (boundPing === null) {
      return { status: "ok" as const };
    }
    const attempt = Effect.tryPromise({
      catch: (error) => reasonOf(error),
      try: () => boundPing(),
    }).pipe(
      Effect.match({
        onFailure: (reason) => reason,
        onSuccess: () => null,
      })
    );
    const maybe = yield* Effect.timeoutOption(
      attempt,
      Duration.millis(READY_TIMEOUT_MS)
    );
    return yield* Option.match(maybe, {
      onNone: () =>
        Effect.sync(() => {
          deps.logger.warn("readiness check failed", { reason: "timeout" });
          return unavailable();
        }),
      onSome: (result) =>
        Effect.sync(() => {
          if (typeof result === "string") {
            deps.logger.warn("readiness check failed", { reason: result });
            return unavailable();
          }
          return { status: "ok" as const };
        }),
    });
  });

const reportUnavailable = (): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text("embedding report unavailable\n", { status: 503 });

const handleMetrics = (
  deps: AppDeps
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* handleMetricsEffect() {
    const vectorSearch = deps.store.vectorSearch !== false;
    const reportFn = deps.store.embeddingReport;
    let report: EmbeddingReport | null = null;
    if (reportFn !== undefined) {
      const fetched = yield* Effect.tryPromise({
        catch: (error) => reasonOf(error),
        try: () => reportFn(),
      }).pipe(
        Effect.match({
          onFailure: (reason) => reason,
          onSuccess: (value) => value,
        })
      );
      if (typeof fetched === "string") {
        deps.logger.warn("metrics unavailable", { reason: fetched });
        return reportUnavailable();
      }
      report = fetched;
    }
    const staleFn = deps.store.sourceStalenessReport;
    let staleness: { sources: number; stale: number } | null = null;
    if (staleFn !== undefined) {
      const fetchedStale = yield* Effect.tryPromise({
        catch: (error) => reasonOf(error),
        try: () => staleFn(),
      }).pipe(
        Effect.match({
          onFailure: (reason) => reason,
          onSuccess: (value) => value,
        })
      );
      if (typeof fetchedStale === "string") {
        deps.logger.warn("metrics unavailable", { reason: fetchedStale });
        return reportUnavailable();
      }
      staleness = fetchedStale;
    }
    const rendered = yield* renderMetricsEffect(
      vectorSearch,
      report,
      staleness
    ).pipe(
      Effect.match({
        onFailure: () => null,
        onSuccess: (text) => text,
      })
    );
    if (rendered === null) {
      deps.logger.warn("metrics unavailable", {});
      return reportUnavailable();
    }
    return HttpServerResponse.text(rendered, {
      contentType: "text/plain; version=0.0.4; charset=utf-8",
    });
  });

// ── Assembly ───────────────────────────────────────────────────────────────
export interface AppDeps {
  config: RetrievalConfig;
  store: RetrievalStore;
  logger: Logger;
}

export interface RetrievalApp {
  readonly dispose: () => Promise<void>;
  readonly request: (
    path: string,
    init?: RequestInit
  ) => Promise<globalThis.Response>;
}

const buildApi = (contract: ReturnType<typeof buildContract>) => {
  const search = HttpApiEndpoint.post("search", "/v1/search", {
    payload: contract.searchRequest,
    success: SearchResponseSchema,
  });
  const sources = HttpApiEndpoint.get("sources", "/v1/sources", {
    success: Schema.Unknown,
  });
  const syncSource = HttpApiEndpoint.post(
    "syncSource",
    "/v1/sources/:sourceId/sync",
    { params: { sourceId: Schema.String }, success: Schema.Unknown }
  );
  const syncJob = HttpApiEndpoint.get("syncJob", "/v1/sync-jobs/:jobId", {
    params: { jobId: Schema.String },
    success: Schema.Unknown,
  });
  const publishVersion = HttpApiEndpoint.post(
    "publishVersion",
    "/v1/ingest/version",
    { success: Schema.Unknown }
  );
  const publishInventory = HttpApiEndpoint.post(
    "publishInventory",
    "/v1/ingest/inventory",
    { success: Schema.Unknown }
  );
  const submitBacklog = HttpApiEndpoint.post("submitBacklog", "/v1/backlog", {
    success: Schema.Unknown,
  });
  const listBacklog = HttpApiEndpoint.get("listBacklog", "/v1/backlog", {
    success: Schema.Unknown,
  });
  const health = HttpApiEndpoint.get("health", "/healthz", {
    success: StatusOk,
  });
  const ready = HttpApiEndpoint.get("ready", "/readyz", { success: StatusOk });
  const metrics = HttpApiEndpoint.get("metrics", "/metrics", {
    success: Schema.String.pipe(HttpApiSchema.asText()),
  });

  const retrieval = HttpApiGroup.make("retrieval")
    .add(
      search,
      sources,
      syncSource,
      syncJob,
      publishVersion,
      publishInventory,
      submitBacklog,
      listBacklog
    )
    .middleware(RequestScope);
  const ops = HttpApiGroup.make("ops").add(health, ready, metrics);
  return HttpApi.make("knowledge-retrieval").add(retrieval).add(ops);
};

const handleUnknown = (
  deps: AppDeps,
  request: HttpServerRequest.HttpServerRequest
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.sync(() => {
    const requestId = requestIdFrom(request.headers["x-request-id"]);
    const role = roleForHeader(request.headers["authorization"] ?? "", {
      admin: deps.config.token,
      search: deps.config.searchToken,
    });
    const path = pathname(request.originalUrl);
    if (role === null) {
      return errorResponse(
        "unauthorized",
        "missing or invalid bearer token",
        null,
        401
      );
    }
    if (!roleAllowsPath(role, path)) {
      return errorResponse(
        "forbidden",
        "the search token cannot use this route",
        requestId,
        403
      );
    }
    return errorResponse(
      "not_found",
      `${request.method} ${path} is not a defined route`,
      requestId,
      404
    );
  });

export const retrievalRoutes = (deps: AppDeps) => {
  const contract = buildContract(deps.config);
  const api = buildApi(contract);

  const handlers = Layer.mergeAll(
    HttpApiBuilder.group(api, "retrieval", (groupHandlers) =>
      groupHandlers
        .handleRaw("search", ({ request }) =>
          handleSearch(deps, contract, request)
        )
        .handle("sources", ({ request }) => handleSources(deps, request))
        .handle("syncSource", ({ params, request }) =>
          handleSyncSource(deps, request, params.sourceId)
        )
        .handle("syncJob", ({ params, request }) =>
          handleSyncJob(deps, request, params.jobId)
        )
        .handleRaw("publishVersion", ({ request }) =>
          handlePublish(deps, request)
        )
        .handleRaw("publishInventory", ({ request }) =>
          handleInventory(deps, request)
        )
        .handleRaw("submitBacklog", ({ request }) =>
          handleBacklogSubmit(deps, request)
        )
        .handle("listBacklog", ({ request }) =>
          handleBacklogList(deps, request)
        )
    ),
    HttpApiBuilder.group(api, "ops", (groupHandlers) =>
      groupHandlers
        .handle("health", () => Effect.succeed({ status: "ok" as const }))
        .handle("ready", () => handleReady(deps))
        .handle("metrics", () => handleMetrics(deps))
    )
  );

  // Auth guards the whole `/v1` surface, including paths that no endpoint
  // declares; a search-token caller must be refused before the router's 404.
  const catchAll = HttpRouter.use((router) =>
    router.add("*", "/v1/*", (request) => handleUnknown(deps, request))
  );

  return Layer.mergeAll(
    HttpApiBuilder.layer(api, { openapiPath: "/openapi.json" }).pipe(
      Layer.provide(handlers),
      Layer.provide(requestScopeLayer(deps))
    ),
    catchAll
  );
};

export const createApp = (deps: AppDeps): RetrievalApp => {
  const web = HttpRouter.toWebHandler(
    retrievalRoutes(deps).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true }
  );
  return {
    dispose: web.dispose,
    request: (path, init) =>
      web.handler(new Request(new URL(path, "http://localhost"), init)),
  };
};
