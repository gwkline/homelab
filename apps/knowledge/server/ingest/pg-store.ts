/**
 * Postgres `IngestStore`. Every value is a bind parameter, and every statement
 * is single-shot so none needs an explicit transaction.
 *
 * Rows and inputs are decoded with the store's own `Schema`s: a column the
 * database no longer returns, or a value outside a closed set, is a typed
 * error rather than a `TypeError` thrown from a mapper or a cast over it.
 */

import { Data, Effect, Result, Schema } from "effect";
import { isSqlError } from "effect/sql/SqlError";

import { deriveSourceKey, resolveGitSourceConfig } from "../../src/git/sync.ts";
import type { SqlQuery } from "../postgres.ts";
import {
  ACTIVE_SYNC_JOB_SQL,
  BACKLOG_METRICS_SQL,
  CLAIM_SQL,
  COMPLETE_SQL,
  DELETE_SOURCE_SQL,
  ENQUEUE_JOB_SQL,
  FAIL_SQL,
  HEARTBEAT_SQL,
  JOB_BY_ID_SQL,
  LIST_BACKLOG_SQL,
  LIVE_SOURCE_DOCUMENTS_SQL,
  PING_SQL,
  SUPERSEDE_DOCUMENT_CHUNKS_SQL,
  TOMBSTONE_DOCUMENT_SQL,
  PRUNE_FINISHED_SQL,
  PUBLISH_DOCUMENT_SQL,
  RECOVER_STALE_SQL,
  SOURCE_BY_ID_SQL,
  SOURCE_INSERT_IF_MISSING_SQL,
  SOURCE_LIST_SQL,
  SOURCE_UPSERT_SQL,
  STALE_RECOVERY_MESSAGE,
  deriveDocumentVersionKey,
  deriveIngestIdempotencyKey,
  documentIdFor,
  documentVersionJobId,
  newJobId,
  newSyncIdempotencyKey,
} from "./queue.ts";
import { githubSyncRepositoryUrl } from "./source-url.ts";
import type {
  BacklogFilter,
  BacklogItem,
  BacklogMetrics,
  ClaimedJob,
  ClaimRequest,
  DeleteSourceResult,
  DocumentPayload,
  DocumentVersionPayload,
  EnqueueResult,
  IngestJobRecord,
  IngestRequestInput,
  IngestSourceInput,
  IngestStore,
  JobKind,
  JobOutcome,
  JobPayload,
  JobState,
  SourceStatus,
} from "./store.ts";
import {
  BacklogItemSchema,
  ClaimRequestSchema,
  DocumentJobPayloadSchema,
  DocumentPayloadSchema,
  DocumentVersionPayloadSchema,
  DeleteSourceResultSchema,
  IngestRequestInputSchema,
  JobKindSchema,
  JobOutcomeSchema,
  JobPayloadSchema,
  JobStateSchema,
  SourceKindSchema,
  SourceNotFoundError,
  sourceKindForVersion,
  StoreUnavailableError,
} from "./store.ts";

export const PgIngestStoreOptionsSchema = Schema.Struct({
  defaultMaxAttempts: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0))
  ),
});
export type PgIngestStoreOptions = typeof PgIngestStoreOptionsSchema.Type;

// Where a decode stopped: "input" is a value a caller handed in, "row" is a
// column read back from the database. Both are typed so a caller can tell a
// bad request from an unreadable row without parsing a message.
export const IngestStoreDecodeBoundarySchema = Schema.Literals([
  "input",
  "row",
]);
export type IngestStoreDecodeBoundary =
  typeof IngestStoreDecodeBoundarySchema.Type;

export const IngestStoreDecodeError = Data.TaggedError(
  "IngestStoreDecodeError"
)<{
  readonly boundary: IngestStoreDecodeBoundary;
  readonly context: string;
  readonly message: string;
}>;
export type IngestStoreDecodeFailure = InstanceType<
  typeof IngestStoreDecodeError
>;

const NonEmptyString = Schema.String.check(Schema.isNonEmpty());

// Source aggregates are selected as text; integer columns arrive as numbers.
const Count = Schema.Union([
  Schema.Natural,
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0)
  ),
]);
const PositiveCount = Schema.Union([
  Schema.Int.check(Schema.isGreaterThan(0)),
  Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
]);

// `timestamptz` is a `Date` through the driver; a value that went through
// `json_build_object` is the ISO string it serialised to. Neither is
// re-encoded here, so an ISO string stays exactly what the source reported.
const Timestamp = Schema.Union([Schema.Date, Schema.String]);
const NullableTimestamp = Schema.NullOr(Timestamp);

const BacklogMetricsRow = Schema.Struct({
  depth: Count,
  last_success_seconds: Schema.NullOr(Schema.Finite),
  oldest_outstanding_seconds: Schema.NullOr(Schema.Finite),
});

const JobRowSchema = Schema.Struct({
  attempts: Count,
  enqueued_at: Timestamp,
  error: Schema.NullOr(Schema.String),
  finished_at: NullableTimestamp,
  id: NonEmptyString,
  idempotency_key: Schema.String,
  kind: JobKindSchema,
  max_attempts: PositiveCount,
  namespace: Schema.String,
  payload: Schema.Unknown,
  priority: Schema.Int,
  result: Schema.NullOr(Schema.Unknown),
  source_id: Schema.String,
  started_at: NullableTimestamp,
  status: JobStateSchema,
});

const ClaimedRowSchema = Schema.Struct({
  attempts: Count,
  id: NonEmptyString,
  kind: JobKindSchema,
  max_attempts: PositiveCount,
  namespace: Schema.String,
  payload: Schema.Unknown,
  source_id: Schema.String,
  started_at: Timestamp,
});

const SourceRowSchema = Schema.Struct({
  kind: SourceKindSchema,
  namespace: Schema.String,
  path: Schema.NullOr(Schema.String),
  ref: Schema.NullOr(Schema.String),
  repo: Schema.NullOr(Schema.String),
  source_id: NonEmptyString,
  url: Schema.NullOr(Schema.String),
});

const SourceErrorRowSchema = Schema.Struct({
  at: NullableTimestamp,
  message: Schema.String,
});

const CurrentJobRowSchema = Schema.Struct({
  jobId: Schema.String,
  startedAt: NullableTimestamp,
  status: Schema.String,
});

const SourceListRowSchema = Schema.Struct({
  chunk_count: Count,
  current_job: Schema.NullOr(Schema.Unknown),
  document_count: Count,
  kind: Schema.String,
  last_error: Schema.NullOr(Schema.Unknown),
  last_sync_at: NullableTimestamp,
  namespace: Schema.String,
  path: Schema.NullOr(Schema.String),
  ref: Schema.NullOr(Schema.String),
  repo: Schema.NullOr(Schema.String),
  source_id: NonEmptyString,
  url: Schema.NullOr(Schema.String),
});

const FailRowSchema = Schema.Struct({ status: JobStateSchema });

const iso = (value: Date | string): string =>
  typeof value === "string" ? value : value.toISOString();

const decode = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown,
  boundary: IngestStoreDecodeBoundary,
  context: string
): Result.Result<S["Type"], IngestStoreDecodeFailure> =>
  Result.mapError(
    Schema.decodeUnknownResult(schema)(value),
    (issue) =>
      new IngestStoreDecodeError({
        boundary,
        context,
        message: issue.message,
      })
  );

const describe = (error: unknown): string => {
  if (isSqlError(error) && error.reason.cause instanceof Error) {
    return error.reason.cause.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : "database request failed";
};

// The driver can throw synchronously or reject; one adapter turns both into
// the store's own availability error so no raw driver value leaves here.
const runQuery = async (
  query: SqlQuery,
  text: string,
  params: unknown[]
): Promise<readonly Record<string, unknown>[]> => {
  try {
    return await Effect.runPromise(query(text, params));
  } catch (error) {
    throw new StoreUnavailableError({
      message: `ingest store unavailable: ${describe(error)}`,
    });
  }
};

/** String field of a document-version provenance object; null when absent. */
const provenanceRef = (
  provenance: Record<string, unknown> | null
): string | null => {
  if (provenance === null) {
    return null;
  }
  const value = provenance["ref"];
  return typeof value === "string" && value.length > 0 ? value : null;
};

const toSourceInput = (row: {
  kind: IngestSourceInput["kind"];
  path: string | null;
  ref: string | null;
  repo: string | null;
  source_id: string;
  url: string | null;
}): IngestSourceInput => ({
  kind: row.kind,
  path: row.path,
  ref: row.ref,
  repo: row.repo,
  sourceId: row.source_id,
  url: row.url,
});

const recordFromRow = (
  row: unknown,
  context: string
): Result.Result<IngestJobRecord, IngestStoreDecodeFailure> => {
  const decoded = decode(JobRowSchema, row, "row", context);
  if (Result.isFailure(decoded)) {
    return Result.fail(decoded.failure);
  }
  const job = decoded.success;
  let provenance: IngestJobRecord["provenance"] = null;
  if (job.kind === "document") {
    const payload = decode(
      DocumentJobPayloadSchema,
      job.payload,
      "row",
      `${context} payload`
    );
    if (Result.isFailure(payload)) {
      return Result.fail(payload.failure);
    }
    const { document } = payload.success;
    ({ provenance } = document);
  }
  let outcome: JobOutcome | null = null;
  if (job.result !== null) {
    const decodedResult = decode(
      JobOutcomeSchema,
      job.result,
      "row",
      `${context} result`
    );
    if (Result.isFailure(decodedResult)) {
      return Result.fail(decodedResult.failure);
    }
    outcome = decodedResult.success;
  }
  return Result.succeed({
    attempts: job.attempts,
    chunksIngested: outcome?.chunksIngested ?? null,
    documentsIngested: outcome?.documentsIngested ?? null,
    enqueuedAt: iso(job.enqueued_at),
    error: job.error,
    finishedAt: job.finished_at === null ? null : iso(job.finished_at),
    idempotencyKey: job.idempotency_key,
    jobId: job.id,
    kind: job.kind,
    maxAttempts: job.max_attempts,
    namespace: job.namespace,
    priority: job.priority,
    provenance,
    sourceId: job.source_id,
    startedAt: job.started_at === null ? null : iso(job.started_at),
    status: job.status,
  });
};

const sourceStatusFromRow = (
  row: unknown,
  index: number
): Result.Result<SourceStatus, IngestStoreDecodeFailure> => {
  const context = `source row ${index}`;
  const decoded = decode(SourceListRowSchema, row, "row", context);
  if (Result.isFailure(decoded)) {
    return Result.fail(decoded.failure);
  }
  const source = decoded.success;
  let lastError: SourceStatus["lastError"] = null;
  if (source.last_error !== null) {
    const decodedError = decode(
      SourceErrorRowSchema,
      source.last_error,
      "row",
      `${context} last error`
    );
    if (Result.isFailure(decodedError)) {
      return Result.fail(decodedError.failure);
    }
    lastError = {
      at:
        decodedError.success.at === null ? null : iso(decodedError.success.at),
      message: decodedError.success.message,
    };
  }
  let currentJob: SourceStatus["currentJob"] = null;
  if (source.current_job !== null) {
    const decodedJob = decode(
      CurrentJobRowSchema,
      source.current_job,
      "row",
      `${context} current job`
    );
    if (Result.isFailure(decodedJob)) {
      return Result.fail(decodedJob.failure);
    }
    currentJob = {
      jobId: decodedJob.success.jobId,
      startedAt:
        decodedJob.success.startedAt === null
          ? null
          : iso(decodedJob.success.startedAt),
      status: decodedJob.success.status,
    };
  }
  return Result.succeed({
    chunkCount: source.chunk_count,
    currentJob,
    documentCount: source.document_count,
    kind: source.kind,
    lastError,
    lastSyncAt: source.last_sync_at === null ? null : iso(source.last_sync_at),
    namespace: source.namespace,
    path: source.path,
    ref: source.ref,
    repo: source.repo,
    sourceId: source.source_id,
    url: source.url,
  });
};

export class PgIngestStore implements IngestStore {
  readonly backend = "postgres" as const;

  private readonly query: SqlQuery;
  private readonly options: PgIngestStoreOptions;

  constructor(query: SqlQuery, options: PgIngestStoreOptions = {}) {
    this.query = query;
    this.options = options;
  }

  private maxAttempts(): Result.Result<number, IngestStoreDecodeFailure> {
    return Result.map(
      decode(
        PgIngestStoreOptionsSchema,
        this.options,
        "input",
        "store options"
      ),
      (options) => options.defaultMaxAttempts ?? 5
    );
  }

  async ping(): Promise<void> {
    await runQuery(this.query, PING_SQL, []);
  }

  async enqueueIngest(request: IngestRequestInput): Promise<EnqueueResult> {
    const decoded = decode(
      IngestRequestInputSchema,
      request,
      "input",
      "ingest request"
    );
    if (Result.isFailure(decoded)) {
      throw decoded.failure;
    }
    const input = decoded.success;
    await this.upsertSource(input.source, input.namespace);
    return await this.enqueueJob({
      idempotencyKey: input.idempotencyKey ?? deriveIngestIdempotencyKey(input),
      kind: "document",
      namespace: input.namespace,
      payload: (jobId) => ({
        document: {
          contentHash: input.contentHash,
          externalId: input.externalId,
          namespace: input.namespace,
          provenance: {
            ingestedAt: input.provenance.ingestedAt,
            ingestionEventId: input.provenance.ingestionEventId ?? jobId,
          },
          source: { ...input.source },
          tags: [...input.tags],
          title: input.title,
          version: { ...input.version },
        },
        kind: "document",
      }),
      sourceId: input.source.sourceId,
    });
  }

  async enqueueSourceSync(
    sourceId: string,
    namespace?: string
  ): Promise<EnqueueResult> {
    const decodedId = decode(NonEmptyString, sourceId, "input", "source id");
    if (Result.isFailure(decodedId)) {
      throw decodedId.failure;
    }
    const id = decodedId.success;
    const [sourceRow] = await runQuery(this.query, SOURCE_BY_ID_SQL, [id]);
    if (sourceRow === undefined) {
      throw new SourceNotFoundError(`unknown source: ${id}`);
    }
    const decodedSource = decode(
      SourceRowSchema,
      sourceRow,
      "row",
      `source ${id}`
    );
    if (Result.isFailure(decodedSource)) {
      throw decodedSource.failure;
    }
    const source = decodedSource.success;
    if (
      namespace !== undefined &&
      (source.namespace !== namespace || source.kind !== "github")
    ) {
      throw new SourceNotFoundError(`unknown source: ${id}`);
    }
    const [activeRow] = await runQuery(this.query, ACTIVE_SYNC_JOB_SQL, [
      id,
      source.namespace,
    ]);
    if (activeRow !== undefined) {
      const record = recordFromRow(activeRow, "active sync job");
      if (Result.isFailure(record)) {
        throw record.failure;
      }
      return { duplicate: true, job: record.success };
    }
    return await this.enqueueJob({
      idempotencyKey: newSyncIdempotencyKey(id),
      kind: "source_sync",
      namespace: source.namespace,
      payload: () => ({
        kind: "source_sync",
        sync: { source: toSourceInput(source) },
      }),
      sourceId: id,
    });
  }

  private async upsertSource(
    source: IngestSourceInput,
    namespace: string
  ): Promise<void> {
    await runQuery(this.query, SOURCE_UPSERT_SQL, [
      source.sourceId,
      source.kind,
      namespace,
      source.repo,
      source.ref,
      source.url,
      source.path,
    ]);
  }

  async enqueueDocumentVersion(
    payload: DocumentVersionPayload,
    sourceId: string,
    options: { requireRegisteredSource?: boolean } = {}
  ): Promise<EnqueueResult> {
    const decodedPayload = decode(
      DocumentVersionPayloadSchema,
      payload,
      "input",
      "document version"
    );
    if (Result.isFailure(decodedPayload)) {
      throw decodedPayload.failure;
    }
    const decodedId = decode(NonEmptyString, sourceId, "input", "source id");
    if (Result.isFailure(decodedId)) {
      throw decodedId.failure;
    }
    const version = decodedPayload.success;
    const id = decodedId.success;
    // Register a minimal source row if absent so the source list shows counts.
    if (!options.requireRegisteredSource) {
      await runQuery(this.query, SOURCE_INSERT_IF_MISSING_SQL, [
        id,
        sourceKindForVersion(version.source),
        version.namespace,
        null,
        provenanceRef(version.provenance),
        version.url ?? null,
        version.source === "file" ? null : version.externalId,
      ]);
    }
    return await this.enqueueJob({
      idempotencyKey: deriveDocumentVersionKey(version),
      jobId: documentVersionJobId(version),
      kind: "document-version",
      namespace: version.namespace,
      payload: () => ({
        documentVersion: { ...version },
        kind: "document-version",
      }),
      requireRegisteredSource: options.requireRegisteredSource ?? false,
      sourceId: id,
    });
  }

  private async enqueueJob(input: {
    idempotencyKey: string;
    /** Explicit job id (idempotent re-emits reuse it); default is fresh. */
    jobId?: string;
    kind: JobKind;
    namespace: string;
    payload: (jobId: string) => JobPayload;
    requireRegisteredSource?: boolean;
    sourceId: string;
  }): Promise<EnqueueResult> {
    const maxAttempts = this.maxAttempts();
    if (Result.isFailure(maxAttempts)) {
      throw maxAttempts.failure;
    }
    const jobId = input.jobId ?? newJobId();
    const rows = await runQuery(this.query, ENQUEUE_JOB_SQL, [
      jobId,
      input.kind,
      input.idempotencyKey,
      input.sourceId,
      input.namespace,
      JSON.stringify(input.payload(jobId)),
      0,
      maxAttempts.success,
      input.requireRegisteredSource ?? false,
    ]);
    const [row] = rows;
    if (row === undefined) {
      if (input.requireRegisteredSource) {
        throw new SourceNotFoundError(`unknown source: ${input.sourceId}`);
      }
      throw new StoreUnavailableError({
        message: `ingest job insert returned no row for idempotency key ${JSON.stringify(
          input.idempotencyKey
        )}`,
      });
    }
    const record = recordFromRow(row, "enqueue");
    if (Result.isFailure(record)) {
      throw record.failure;
    }
    return { duplicate: row["duplicate"] === true, job: record.success };
  }

  async getJob(jobId: string): Promise<IngestJobRecord | null> {
    const rows = await runQuery(this.query, JOB_BY_ID_SQL, [jobId]);
    const [row] = rows;
    if (row === undefined) {
      return null;
    }
    const record = recordFromRow(row, jobId);
    if (Result.isFailure(record)) {
      throw record.failure;
    }
    return record.success;
  }

  async getSource(
    sourceId: string
  ): Promise<(IngestSourceInput & { namespace: string }) | null> {
    const rows = await runQuery(this.query, SOURCE_BY_ID_SQL, [sourceId]);
    const [row] = rows;
    if (row === undefined) {
      return null;
    }
    const decoded = decode(SourceRowSchema, row, "row", `source ${sourceId}`);
    if (Result.isFailure(decoded)) {
      throw decoded.failure;
    }
    return {
      ...toSourceInput(decoded.success),
      namespace: decoded.success.namespace,
    };
  }

  async applySourceInventory(
    sourceId: string,
    namespace: string,
    externalIds: readonly string[]
  ): Promise<{ kept: number; tombstoned: number }> {
    const source = await this.getSource(sourceId);
    if (source === null || source.namespace !== namespace) {
      throw new SourceNotFoundError(`unknown source: ${sourceId}`);
    }
    if (source.kind !== "file") {
      throw new SourceNotFoundError(`unknown source: ${sourceId}`);
    }
    const keep = new Set(externalIds);
    const rows = await runQuery(this.query, LIVE_SOURCE_DOCUMENTS_SQL, [
      sourceId,
      namespace,
    ]);
    let kept = 0;
    let tombstoned = 0;
    for (const row of rows) {
      const { external_id: externalId, id } = row;
      if (typeof id !== "string" || typeof externalId !== "string") {
        throw new StoreUnavailableError({
          message: "live source document row did not decode",
        });
      }
      if (keep.has(externalId)) {
        kept += 1;
        continue;
      }
      // Sequential tombstones keep one inventory from opening a transaction
      // per document while still dropping each missing path immediately.
      // oxlint-disable-next-line no-await-in-loop -- each tombstone is independent
      await runQuery(this.query, TOMBSTONE_DOCUMENT_SQL, [id]);
      // oxlint-disable-next-line no-await-in-loop -- chunks leave search with the document
      await runQuery(this.query, SUPERSEDE_DOCUMENT_CHUNKS_SQL, [id]);
      tombstoned += 1;
    }
    return { kept, tombstoned };
  }

  async deleteSource(
    sourceId: string,
    namespace?: string
  ): Promise<DeleteSourceResult> {
    const source = await this.getSource(sourceId);
    if (
      source === null ||
      (namespace !== undefined && namespace !== source.namespace)
    ) {
      throw new SourceNotFoundError(`unknown source: ${sourceId}`);
    }
    const repositoryUrl =
      source.kind === "github" ? githubSyncRepositoryUrl(source) : null;
    const resolved =
      repositoryUrl === null
        ? null
        : await Effect.runPromise(
            Effect.result(
              resolveGitSourceConfig({
                namespace: source.namespace,
                ref: source.ref ?? "main",
                repositoryUrl,
              })
            )
          );
    const manifestKey =
      resolved !== null && Result.isSuccess(resolved)
        ? deriveSourceKey(resolved.success)
        : null;
    const [row] = await runQuery(this.query, DELETE_SOURCE_SQL, [
      sourceId,
      source.namespace,
      source.url,
      source.ref,
      manifestKey,
      source.repo,
    ]);
    if (row === undefined) {
      throw new SourceNotFoundError(`unknown source: ${sourceId}`);
    }
    const result = decode(
      DeleteSourceResultSchema,
      {
        deleted: true,
        documentsTombstoned: row["documents_tombstoned"],
        sourceId: row["source_id"],
      },
      "row",
      "source deletion"
    );
    if (Result.isFailure(result)) {
      throw result.failure;
    }
    return result.success;
  }

  async listSources(namespace?: string): Promise<SourceStatus[]> {
    const rows = await runQuery(this.query, SOURCE_LIST_SQL, [
      namespace ?? null,
    ]);
    const sources: SourceStatus[] = [];
    for (const [index, row] of rows.entries()) {
      const source = sourceStatusFromRow(row, index);
      if (Result.isFailure(source)) {
        throw source.failure;
      }
      sources.push(source.success);
    }
    return sources;
  }

  async backlogMetrics(): Promise<BacklogMetrics> {
    const [row] = await runQuery(this.query, BACKLOG_METRICS_SQL, []);
    const result = decode(BacklogMetricsRow, row, "row", "backlog metrics");
    if (Result.isFailure(result)) {
      throw result.failure;
    }
    return {
      depth: result.success.depth,
      lastSuccessSeconds: result.success.last_success_seconds,
      oldestOutstandingSeconds: result.success.oldest_outstanding_seconds,
    };
  }

  async listBacklog(filter: BacklogFilter): Promise<BacklogItem[]> {
    const rows = await runQuery(this.query, LIST_BACKLOG_SQL, [
      filter.sourceId ?? null,
      filter.externalId ?? null,
      filter.status ?? null,
      filter.limit,
    ]);
    return rows.map((row, index) => {
      const item = decode(
        BacklogItemSchema,
        {
          attempts: row["attempts"],
          contentHash: row["content_hash"],
          error: row["error"],
          externalId: row["path"] ?? row["external_id"],
          finishedAt:
            row["finished_at"] === null
              ? null
              : new Date(row["finished_at"] as Date | string).toISOString(),
          jobId: row["id"],
          sourceId: row["source_id"],
          status: row["status"],
          submittedAt: new Date(
            row["enqueued_at"] as Date | string
          ).toISOString(),
        },
        "row",
        `backlog row ${index}`
      );
      if (Result.isFailure(item)) {
        throw item.failure;
      }
      return item.success;
    });
  }

  async pruneFinished(retentionDays: number): Promise<number> {
    const rows = await runQuery(this.query, PRUNE_FINISHED_SQL, [
      retentionDays,
    ]);
    return rows.length;
  }

  async recoverStale(leaseSeconds: number): Promise<number> {
    const rows = await runQuery(this.query, RECOVER_STALE_SQL, [
      leaseSeconds,
      STALE_RECOVERY_MESSAGE,
    ]);
    return rows.length;
  }

  async claim(request: ClaimRequest): Promise<ClaimedJob[]> {
    const decodedRequest = decode(
      ClaimRequestSchema,
      request,
      "input",
      "claim request"
    );
    if (Result.isFailure(decodedRequest)) {
      throw decodedRequest.failure;
    }
    const rows = await runQuery(this.query, CLAIM_SQL, [
      decodedRequest.success.workerId,
      decodedRequest.success.limit,
    ]);
    const claimed: ClaimedJob[] = [];
    for (const [index, row] of rows.entries()) {
      const context = `claim row ${index}`;
      const decodedRow = decode(ClaimedRowSchema, row, "row", context);
      if (Result.isFailure(decodedRow)) {
        throw decodedRow.failure;
      }
      const claimedRow = decodedRow.success;
      const payload = decode(
        JobPayloadSchema,
        claimedRow.payload,
        "row",
        `${context} payload`
      );
      if (Result.isFailure(payload)) {
        throw payload.failure;
      }
      claimed.push({
        attempts: claimedRow.attempts,
        jobId: claimedRow.id,
        kind: claimedRow.kind,
        maxAttempts: claimedRow.max_attempts,
        namespace: claimedRow.namespace,
        payload: payload.success,
        sourceId: claimedRow.source_id,
        startedAt: iso(claimedRow.started_at),
      });
    }
    return claimed;
  }

  async heartbeat(workerId: string, jobIds: string[]): Promise<void> {
    if (jobIds.length === 0) {
      return;
    }
    await runQuery(this.query, HEARTBEAT_SQL, [jobIds, workerId]);
  }

  async complete(
    workerId: string,
    jobId: string,
    outcome: JobOutcome
  ): Promise<boolean> {
    const decodedOutcome = decode(
      JobOutcomeSchema,
      outcome,
      "input",
      "job outcome"
    );
    if (Result.isFailure(decodedOutcome)) {
      throw decodedOutcome.failure;
    }
    const rows = await runQuery(this.query, COMPLETE_SQL, [
      jobId,
      JSON.stringify(decodedOutcome.success),
      workerId,
    ]);
    return rows.length > 0;
  }

  async fail(
    workerId: string,
    jobId: string,
    error: string,
    retryDelaySeconds: number
  ): Promise<JobState | null> {
    const rows = await runQuery(this.query, FAIL_SQL, [
      jobId,
      error,
      retryDelaySeconds,
      workerId,
    ]);
    const [row] = rows;
    if (row === undefined) {
      return null;
    }
    const decoded = decode(FailRowSchema, row, "row", `fail ${jobId}`);
    if (Result.isFailure(decoded)) {
      throw decoded.failure;
    }
    return decoded.success.status;
  }

  async publishDocumentVersion(
    payload: DocumentPayload,
    chunkCount: number
  ): Promise<boolean> {
    const decodedPayload = decode(
      DocumentPayloadSchema,
      payload,
      "input",
      "document payload"
    );
    if (Result.isFailure(decodedPayload)) {
      throw decodedPayload.failure;
    }
    const document = decodedPayload.success;
    const rows = await runQuery(this.query, PUBLISH_DOCUMENT_SQL, [
      documentIdFor(
        document.namespace,
        document.source.sourceId,
        document.externalId,
        document.version.versionId
      ),
      document.namespace,
      document.source.sourceId,
      document.externalId,
      document.version.versionId,
      document.contentHash,
      document.title,
      document.version.commit,
      chunkCount,
      JSON.stringify(document.provenance),
    ]);
    return rows.length > 0;
  }
}
