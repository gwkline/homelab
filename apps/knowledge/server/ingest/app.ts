import path from "node:path";

import { DateTime, Duration, Effect, Layer, Option, Schema } from "effect";
import type { HttpServerRequest } from "effect/http";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

import { firstMarkdownHeading } from "../../src/chunk/layout.ts";
import {
  classifyContent,
  documentIdFor as gitDocumentIdFor,
  GIT_SOURCE_KIND,
} from "../../src/git/sync.ts";
import { bearerTokenMatches } from "../../src/shared/auth-token.ts";
import type { Logger } from "../../src/shared/log.ts";
import { submitBacklogItem } from "./backlog.ts";
import type { IngestConfig } from "./config.ts";
import type { ApiErrorCodeSchema } from "./contract.ts";
import {
  BacklogRequestSchema,
  BacklogResponseSchema,
  DeleteSourceResponseSchema,
  IngestInventoryRequestSchema,
  IngestInventoryResponseSchema,
  IngestRequestSchema,
  IngestResponseSchema,
  IngestVersionRequestSchema,
  Readiness,
  SourcesResponseSchema,
} from "./contract.ts";
import { isKnowledgeExcludedPath } from "./exclude-path.ts";
import { DEFAULT_MAX_CONTENT_BYTES, sha256Hex } from "./pipeline-worker.ts";
import { PERSONAL_NAMESPACE } from "./queue.ts";
import { isAllowedSourceUrl } from "./source-url.ts";
import { sourceIsStale } from "./staleness.ts";
import type {
  IngestJobRecord,
  IngestRequestInput,
  IngestStore,
} from "./store.ts";
import {
  JobStateSchema,
  SourceNotFoundError,
  StoreUnavailableError,
} from "./store.ts";

type ApiErrorCode = typeof ApiErrorCodeSchema.Type;

// The error envelope is one shape with a closed code set, and each code maps
// to exactly one status. Spelling each status as its own schema lets the
// framework encode a failure by matching the code literal.
interface ErrorEnvelope<Code extends ApiErrorCode> {
  readonly error: {
    readonly code: Code;
    readonly message: string;
    readonly runId: string | null;
  };
}

const errorEnvelopeSchema = <Code extends ApiErrorCode>(code: Code) =>
  Schema.Struct({
    error: Schema.Struct({
      code: Schema.Literal(code),
      message: Schema.String,
      runId: Schema.NullOr(Schema.String),
    }),
  });

const UnauthorizedApiError = errorEnvelopeSchema("unauthorized").pipe(
  HttpApiSchema.status(401)
);
const InvalidRequestApiError = errorEnvelopeSchema("invalid_request").pipe(
  HttpApiSchema.status(422)
);
const NotFoundApiError = errorEnvelopeSchema("not_found").pipe(
  HttpApiSchema.status(404)
);
const InternalApiError = errorEnvelopeSchema("internal_error").pipe(
  HttpApiSchema.status(500)
);
const StoreUnavailableApiError = errorEnvelopeSchema("store_unavailable").pipe(
  HttpApiSchema.status(503)
);

const apiErrors = [
  UnauthorizedApiError,
  InvalidRequestApiError,
  NotFoundApiError,
  InternalApiError,
  StoreUnavailableApiError,
] as const;

const apiError = <Code extends ApiErrorCode>(
  code: Code,
  message: string,
  runId: string | null = null
): ErrorEnvelope<Code> => ({ error: { code, message, runId } });

const internalError = (
  message = "unexpected server error"
): ErrorEnvelope<"internal_error"> => apiError("internal_error", message);

const storeFailure = (
  cause: unknown,
  runId: string | null
): ErrorEnvelope<"store_unavailable"> | ErrorEnvelope<"internal_error"> =>
  cause instanceof StoreUnavailableError
    ? apiError("store_unavailable", "ingest store unavailable", runId)
    : apiError("internal_error", "unexpected server error", runId);

const READY_TIMEOUT_MS = 2000;
const BACKLOG_LIST_LIMIT = 200;

/** Normalize a validated body into the storage input (nullish → null). */
const ingestInputFromBody = (
  body: typeof IngestRequestSchema.Type,
  receivedAt: string
): IngestRequestInput => ({
  contentHash: body.contentHash,
  externalId: body.externalId,
  idempotencyKey: body.idempotencyKey ?? null,
  namespace: body.namespace,
  provenance: {
    ingestedAt: body.provenance?.ingestedAt ?? receivedAt,
    ingestionEventId: body.provenance?.ingestionEventId ?? null,
  },
  source: {
    kind: body.source.kind,
    path: body.source.path ?? null,
    ref: body.source.ref ?? null,
    repo: body.source.repo ?? null,
    sourceId: body.source.sourceId,
    url: body.source.url ?? null,
  },
  tags: body.tags ?? [],
  title: body.title ?? null,
  version: {
    commit: body.version.commit ?? null,
    versionId: body.version.versionId,
  },
});

// The job record carries an idempotency key the panel never reads; the
// response schema drops it, and `duplicate` appears only on enqueue answers.
const jobBody = (
  job: IngestJobRecord,
  duplicate?: boolean
): Record<string, unknown> => ({
  attempts: job.attempts,
  chunksIngested: job.chunksIngested,
  ...(duplicate === undefined ? {} : { duplicate }),
  documentsIngested: job.documentsIngested,
  enqueuedAt: job.enqueuedAt,
  error: job.error,
  finishedAt: job.finishedAt,
  jobId: job.jobId,
  kind: job.kind,
  maxAttempts: job.maxAttempts,
  namespace: job.namespace,
  priority: job.priority,
  provenance: job.provenance,
  sourceId: job.sourceId,
  startedAt: job.startedAt,
  status: job.status,
});

export interface AppDeps {
  config: IngestConfig;
  store: IngestStore;
  logger: Logger;
}

export interface IngestApp {
  readonly dispose: () => Promise<void>;
  readonly request: (
    path: string,
    init?: RequestInit
  ) => Promise<globalThis.Response>;
}

// Network policy limits reachability; this constant-time bearer check is the
// application-layer gate, and a missing or wrong token is the same answer.
const authorize = (
  request: HttpServerRequest.HttpServerRequest,
  token: string
): Effect.Effect<void, ErrorEnvelope<"unauthorized">> => {
  const header = request.headers["authorization"] ?? "";
  return bearerTokenMatches(header, token)
    ? Effect.void
    : Effect.fail(apiError("unauthorized", "missing or invalid bearer token"));
};

// JSON parsing stays inside the schema layer: the body is text at the HTTP
// boundary and `fromJsonString` narrows it once, so invalid JSON and a body
// that fails the contract reach the same 422.
const decodeJsonBody = <A>(
  request: HttpServerRequest.HttpServerRequest,
  schema: Schema.ConstraintCodec<A, unknown, never, unknown>
): Effect.Effect<
  A,
  ErrorEnvelope<"invalid_request"> | ErrorEnvelope<"internal_error">
> =>
  Effect.gen(function* decodeRequestBody() {
    const text = yield* request.text.pipe(
      Effect.mapError(() => internalError("request body could not be read"))
    );
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
      text
    ).pipe(
      Effect.mapError(() =>
        apiError("invalid_request", "request failed schema validation")
      )
    );
  });

const jsonResponse = (
  status: number,
  body: unknown
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(body, { status });

// The response contract is decoded before it is written, so a store row that
// drifts from the domain shape is a server fault rather than a bad response.
const jobResponse = (
  job: IngestJobRecord,
  status: number,
  duplicate?: boolean
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  ErrorEnvelope<"internal_error">
> =>
  Effect.gen(function* encodeJobResponse() {
    const body = yield* Schema.decodeUnknownEffect(IngestResponseSchema)(
      jobBody(job, duplicate)
    ).pipe(
      Effect.mapError(() =>
        internalError("ingest job failed response schema validation")
      )
    );
    return jsonResponse(status, body);
  });

const listSourcesResponse = (
  store: IngestStore,
  namespace: string | undefined
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  ErrorEnvelope<"store_unavailable"> | ErrorEnvelope<"internal_error">
> =>
  Effect.gen(function* encodeSourcesResponse() {
    const sources = yield* Effect.tryPromise({
      catch: (cause) => storeFailure(cause, null),
      try: () => store.listSources(namespace),
    });
    const body = yield* Schema.decodeUnknownEffect(SourcesResponseSchema)({
      sources: sources.map((source) => ({
        ...source,
        stale: sourceIsStale(source),
      })),
    }).pipe(
      Effect.mapError(() =>
        internalError("source list failed response schema validation")
      )
    );
    return jsonResponse(200, body);
  });

const readyResponse = (
  store: IngestStore
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* encodeReadinessResponse() {
    const ping = yield* Effect.tryPromise({
      catch: () => "down" as const,
      try: () => store.ping(),
    }).pipe(
      Effect.timeoutOption(Duration.millis(READY_TIMEOUT_MS)),
      Effect.orElseSucceed(() => Option.none())
    );
    const up = Option.isSome(ping);
    const value = up
      ? { backend: store.backend, checks: { database: "up" }, status: "ok" }
      : {
          backend: store.backend,
          checks: { database: "down" },
          status: "unavailable",
        };
    const body = yield* Schema.decodeUnknownEffect(Readiness)(value).pipe(
      Effect.mapError(() =>
        internalError("readiness failed response schema validation")
      ),
      Effect.orElseSucceed(() => value)
    );
    return jsonResponse(up ? 200 : 503, body);
  });

const Liveness = Schema.Struct({ status: Schema.Literal("ok") });

const liveness: typeof Liveness.Type = { status: "ok" };

const IngestAccepted = IngestResponseSchema.pipe(HttpApiSchema.status(202));
const IngestDuplicate = IngestResponseSchema.pipe(HttpApiSchema.status(200));
const Corpus = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u)
);

const IngestGroup = HttpApiGroup.make("ingestion").add(
  HttpApiEndpoint.post("ingest", "/v1/ingest", {
    error: apiErrors,
    payload: IngestRequestSchema,
    success: [IngestAccepted, IngestDuplicate],
  }),
  HttpApiEndpoint.post("ingestVersion", "/v1/ingest/version", {
    error: apiErrors,
    payload: IngestVersionRequestSchema,
    success: [IngestAccepted, IngestDuplicate],
  }),
  HttpApiEndpoint.post("ingestInventory", "/v1/ingest/inventory", {
    error: apiErrors,
    payload: IngestInventoryRequestSchema,
    success: IngestInventoryResponseSchema,
  }),
  HttpApiEndpoint.post("submitBacklog", "/v1/backlog", {
    error: apiErrors,
    payload: BacklogRequestSchema,
    success: [IngestAccepted, IngestDuplicate],
  }),
  HttpApiEndpoint.get("listBacklog", "/v1/backlog", {
    error: apiErrors,
    query: { status: Schema.optional(JobStateSchema) },
    success: BacklogResponseSchema,
  }),
  HttpApiEndpoint.get("getSyncJob", "/v1/sync-jobs/:jobId", {
    error: apiErrors,
    params: { jobId: Schema.String },
    success: IngestResponseSchema,
  }),
  HttpApiEndpoint.get("listSources", "/v1/sources", {
    error: apiErrors,
    success: SourcesResponseSchema,
  }),
  HttpApiEndpoint.post("triggerSync", "/v1/sources/:sourceId/sync", {
    error: apiErrors,
    params: { sourceId: Schema.String },
    success: [IngestAccepted, IngestDuplicate],
  }),
  HttpApiEndpoint.delete("deleteSource", "/v1/sources/:sourceId", {
    error: apiErrors,
    params: { sourceId: Schema.String },
    success: DeleteSourceResponseSchema,
  }),
  HttpApiEndpoint.delete(
    "deleteCorpusSource",
    "/v1/corpora/:namespace/sources/:sourceId",
    {
      error: apiErrors,
      params: { namespace: Corpus, sourceId: Schema.String },
      success: DeleteSourceResponseSchema,
    }
  ),
  HttpApiEndpoint.get(
    "getCorpusJob",
    "/v1/corpora/:namespace/sync-jobs/:jobId",
    {
      error: apiErrors,
      params: { jobId: Schema.String, namespace: Corpus },
      success: IngestResponseSchema,
    }
  ),
  HttpApiEndpoint.get("listCorpusSources", "/v1/corpora/:namespace/sources", {
    error: apiErrors,
    params: { namespace: Corpus },
    success: SourcesResponseSchema,
  }),
  HttpApiEndpoint.post(
    "triggerCorpusSync",
    "/v1/corpora/:namespace/sources/:sourceId/sync",
    {
      error: apiErrors,
      params: { namespace: Corpus, sourceId: Schema.String },
      success: [IngestAccepted, IngestDuplicate],
    }
  ),
  HttpApiEndpoint.get("health", "/healthz", { success: Liveness }),
  HttpApiEndpoint.get("readiness", "/readyz", { success: Readiness }),
  HttpApiEndpoint.get("metrics", "/metrics", {
    success: Schema.String.pipe(HttpApiSchema.asText()),
  })
);

const IngestApi = HttpApi.make("knowledge-ingest").add(IngestGroup);

export const ingestRoutes = (deps: AppDeps) => {
  const { config, store, logger } = deps;

  const getJob = Effect.fnUntraced(function* readJob(
    request: HttpServerRequest.HttpServerRequest,
    jobId: string,
    namespace?: string
  ) {
    yield* authorize(request, config.token);
    const job = yield* Effect.tryPromise({
      catch: (cause) => storeFailure(cause, null),
      try: () => store.getJob(jobId),
    });
    if (
      job === null ||
      (namespace !== undefined && job.namespace !== namespace)
    ) {
      return yield* Effect.fail(apiError("not_found", `no job ${jobId}`));
    }
    return yield* jobResponse(job, 200);
  });
  const listSources = Effect.fnUntraced(function* readSources(
    request: HttpServerRequest.HttpServerRequest,
    namespace?: string
  ) {
    yield* authorize(request, config.token);
    return yield* listSourcesResponse(store, namespace);
  });
  const triggerSync = Effect.fnUntraced(function* enqueueSync(
    request: HttpServerRequest.HttpServerRequest,
    sourceId: string,
    namespace?: string
  ) {
    yield* authorize(request, config.token);
    const { duplicate, job } = yield* Effect.tryPromise({
      catch: (cause) =>
        cause instanceof SourceNotFoundError
          ? apiError("not_found", `unknown source ${sourceId}`)
          : storeFailure(cause, null),
      try: () => store.enqueueSourceSync(sourceId, namespace),
    });
    return yield* jobResponse(job, duplicate ? 200 : 202, duplicate);
  });

  const deleteSource = Effect.fnUntraced(function* removeSource(
    request: HttpServerRequest.HttpServerRequest,
    sourceId: string,
    namespace?: string
  ) {
    yield* authorize(request, config.token);
    return yield* Effect.tryPromise({
      catch: (cause) =>
        cause instanceof SourceNotFoundError
          ? apiError("not_found", `unknown source ${sourceId}`)
          : storeFailure(cause, null),
      try: () => store.deleteSource(sourceId, namespace),
    });
  });

  const GroupLayer = HttpApiBuilder.group(IngestApi, "ingestion", (handlers) =>
    handlers
      .handleRaw("ingest", ({ request }) =>
        Effect.gen(function* ingestRequest() {
          yield* authorize(request, config.token);
          const body = yield* decodeJsonBody(request, IngestRequestSchema);
          if (body.externalId.trim() === "") {
            return yield* Effect.fail(
              apiError("invalid_request", "externalId must not be blank")
            );
          }
          const receivedAt = DateTime.formatIso(yield* DateTime.now);
          const input = ingestInputFromBody(body, receivedAt);
          if (
            input.source.url !== null &&
            !isAllowedSourceUrl(input.source.url, config.sourceUrlPrefixes)
          ) {
            logger.warn("source url refused", {
              sourceId: input.source.sourceId,
            });
            return yield* Effect.fail(
              apiError(
                "invalid_request",
                `source url must be https under ${config.sourceUrlPrefixes.join(", ")}`
              )
            );
          }
          const { duplicate, job } = yield* Effect.tryPromise({
            catch: (cause) => storeFailure(cause, null),
            try: () => store.enqueueIngest(input),
          });
          logger.info("ingest accepted", {
            duplicate,
            jobId: job.jobId,
            namespace: job.namespace,
            sourceId: job.sourceId,
            status: job.status,
          });
          return yield* jobResponse(job, duplicate ? 200 : 202, duplicate);
        })
      )
      .handleRaw("ingestVersion", ({ request }) =>
        Effect.gen(function* ingestVersionRequest() {
          yield* authorize(request, config.token);
          const body = yield* decodeJsonBody(
            request,
            IngestVersionRequestSchema
          );
          if (body.externalId.trim() === "") {
            return yield* Effect.fail(
              apiError("invalid_request", "externalId must not be blank")
            );
          }
          if (isKnowledgeExcludedPath(body.externalId)) {
            logger.warn("ingest version refused: path is not knowledge", {
              path: body.externalId,
              sourceId: body.sourceId,
            });
            return yield* Effect.fail(
              apiError(
                "invalid_request",
                "tools and source files are not indexed as knowledge"
              )
            );
          }
          const contentBytes = Buffer.byteLength(body.content, "utf-8");
          if (contentBytes > DEFAULT_MAX_CONTENT_BYTES) {
            logger.warn("ingest version refused: content over cap", {
              bytes: contentBytes,
              sourceId: body.sourceId,
            });
            return yield* Effect.fail(
              apiError(
                "invalid_request",
                `content is over the ${DEFAULT_MAX_CONTENT_BYTES} byte cap`
              )
            );
          }
          const source = yield* Effect.tryPromise({
            catch: (cause) => storeFailure(cause, null),
            try: () => store.getSource(body.sourceId),
          });
          if (source === null) {
            logger.warn("ingest version for unknown source", {
              sourceId: body.sourceId,
            });
            return yield* Effect.fail(
              apiError("not_found", `no source ${body.sourceId}`)
            );
          }
          if (source.namespace !== body.namespace) {
            logger.warn("ingest version namespace mismatch", {
              sourceId: body.sourceId,
            });
            return yield* Effect.fail(
              apiError(
                "invalid_request",
                `namespace ${body.namespace} does not match source ${body.sourceId} (namespace ${source.namespace})`
              )
            );
          }
          const contentHash = sha256Hex(body.content);
          const documentId = gitDocumentIdFor(body.namespace, body.externalId);
          const { duplicate, job } = yield* Effect.tryPromise({
            catch: (cause) => storeFailure(cause, null),
            try: () =>
              store.enqueueDocumentVersion(
                {
                  content: body.content,
                  documentId,
                  externalId: body.externalId,
                  format: classifyContent(body.externalId).contentKind,
                  namespace: body.namespace,
                  provenance: { contentHash, path: body.externalId },
                  source: GIT_SOURCE_KIND,
                  title:
                    firstMarkdownHeading(body.content) ??
                    path.basename(body.externalId),
                  url: null,
                  versionId: `${documentId}-c${contentHash.slice(0, 12)}`,
                },
                body.sourceId
              ),
          });
          logger.info("ingest version accepted", {
            duplicate,
            jobId: job.jobId,
            namespace: job.namespace,
            sourceId: job.sourceId,
            status: job.status,
          });
          return yield* jobResponse(job, duplicate ? 200 : 202, duplicate);
        })
      )
      .handleRaw("ingestInventory", ({ request }) =>
        Effect.gen(function* ingestInventoryRequest() {
          yield* authorize(request, config.token);
          const body = yield* decodeJsonBody(
            request,
            IngestInventoryRequestSchema
          );
          const source = yield* Effect.tryPromise({
            catch: (cause) => storeFailure(cause, null),
            try: () => store.getSource(body.sourceId),
          });
          if (source === null) {
            return yield* Effect.fail(
              apiError("not_found", `no source ${body.sourceId}`)
            );
          }
          if (source.namespace !== body.namespace) {
            return yield* Effect.fail(
              apiError(
                "invalid_request",
                `namespace ${body.namespace} does not match source ${body.sourceId} (namespace ${source.namespace})`
              )
            );
          }
          if (source.kind !== "file") {
            return yield* Effect.fail(
              apiError(
                "invalid_request",
                `source ${body.sourceId} is not a file source; git sync tombstones deleted paths`
              )
            );
          }
          const result = yield* Effect.tryPromise({
            catch: (cause) =>
              cause instanceof SourceNotFoundError
                ? apiError("not_found", `unknown source ${body.sourceId}`)
                : storeFailure(cause, null),
            try: () =>
              store.applySourceInventory(
                body.sourceId,
                body.namespace,
                body.externalIds
              ),
          });
          logger.info("ingest inventory applied", {
            kept: result.kept,
            namespace: body.namespace,
            sourceId: body.sourceId,
            tombstoned: result.tombstoned,
          });
          return jsonResponse(200, result);
        })
      )
      .handleRaw("submitBacklog", ({ request }) =>
        Effect.gen(function* backlogRequest() {
          yield* authorize(request, config.token);
          const body = yield* decodeJsonBody(request, BacklogRequestSchema);
          if (body.externalId.trim() === "") {
            return yield* Effect.fail(
              apiError("invalid_request", "externalId must not be blank")
            );
          }
          if (
            Buffer.byteLength(body.content, "utf-8") > DEFAULT_MAX_CONTENT_BYTES
          ) {
            return yield* Effect.fail(
              apiError(
                "invalid_request",
                `content is over the ${DEFAULT_MAX_CONTENT_BYTES} byte cap`
              )
            );
          }
          const source = yield* Effect.tryPromise({
            catch: (cause) => storeFailure(cause, null),
            try: () => store.getSource(body.sourceId),
          });
          if (
            source !== null &&
            (source.namespace !== PERSONAL_NAMESPACE || source.kind !== "file")
          ) {
            return yield* Effect.fail(
              apiError(
                "invalid_request",
                `source ${body.sourceId} is not a personal backlog source`
              )
            );
          }
          const { duplicate, job } = yield* Effect.tryPromise({
            catch: (cause) => storeFailure(cause, null),
            try: () => submitBacklogItem(store, body),
          });
          logger.info("backlog item accepted", {
            duplicate,
            jobId: job.jobId,
            sourceId: job.sourceId,
            status: job.status,
          });
          return yield* jobResponse(job, duplicate ? 200 : 202, duplicate);
        })
      )
      .handle("listBacklog", ({ query, request }) =>
        Effect.gen(function* backlogList() {
          yield* authorize(request, config.token);
          const items = yield* Effect.tryPromise({
            catch: (cause) => storeFailure(cause, null),
            try: () =>
              store.listBacklog({
                limit: BACKLOG_LIST_LIMIT,
                ...(query.status === undefined ? {} : { status: query.status }),
              }),
          });
          return jsonResponse(200, { items });
        })
      )
      .handle("getSyncJob", ({ params, request }) =>
        getJob(request, params.jobId)
      )
      .handle("listSources", ({ request }) => listSources(request))
      .handle("deleteSource", ({ params, request }) =>
        deleteSource(request, params.sourceId)
      )
      .handle("deleteCorpusSource", ({ params, request }) =>
        deleteSource(request, params.sourceId, params.namespace)
      )
      .handle("triggerSync", ({ params, request }) =>
        triggerSync(request, params.sourceId)
      )
      .handle("getCorpusJob", ({ params, request }) =>
        getJob(request, params.jobId, params.namespace)
      )
      .handle("listCorpusSources", ({ params, request }) =>
        listSources(request, params.namespace)
      )
      .handle("triggerCorpusSync", ({ params, request }) =>
        triggerSync(request, params.sourceId, params.namespace)
      )
      .handle("health", () => Effect.succeed(liveness))
      .handle("readiness", () => readyResponse(store))
      .handleRaw("metrics", () =>
        Effect.tryPromise(() => store.backlogMetrics()).pipe(
          Effect.match({
            onFailure: () =>
              HttpServerResponse.text("backlog metrics unavailable\n", {
                status: 503,
              }),
            onSuccess: (metrics) =>
              HttpServerResponse.text(
                [
                  "# TYPE knowledge_backlog_depth gauge",
                  `knowledge_backlog_depth ${metrics.depth}`,
                  "# TYPE knowledge_backlog_oldest_outstanding_timestamp_seconds gauge",
                  `knowledge_backlog_oldest_outstanding_timestamp_seconds ${metrics.oldestOutstandingSeconds ?? 0}`,
                  "# TYPE knowledge_backlog_last_success_timestamp_seconds gauge",
                  `knowledge_backlog_last_success_timestamp_seconds ${metrics.lastSuccessSeconds ?? 0}`,
                  "",
                ].join("\n"),
                { contentType: "text/plain; version=0.0.4; charset=utf-8" }
              ),
          })
        )
      )
  );

  return Layer.mergeAll(
    HttpApiBuilder.layer(IngestApi, { openapiPath: "/openapi.json" }).pipe(
      Layer.provide(GroupLayer)
    ),
    // Unmatched paths and methods answer the same envelope as every refusal.
    HttpRouter.add("*", "/*", (request: HttpServerRequest.HttpServerRequest) =>
      Effect.succeed(
        jsonResponse(
          404,
          apiError(
            "not_found",
            `${request.method} ${new URL(request.originalUrl, "http://request.invalid").pathname} is not a defined route`
          )
        )
      )
    )
  );
};

export const createApp = (deps: AppDeps): IngestApp => {
  const web = HttpRouter.toWebHandler(
    ingestRoutes(deps).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true }
  );

  return {
    dispose: web.dispose,
    request: (requestPath, init) =>
      web.handler(new Request(new URL(requestPath, "http://localhost"), init)),
  };
};
