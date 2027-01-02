import { Schema } from "effect";

import {
  PERSONAL_NAMESPACE,
  STALE_RECOVERY_MESSAGE,
  deriveDocumentVersionKey,
  deriveIngestIdempotencyKey,
  documentIdFor,
  documentVersionJobId,
  newJobId,
  newSyncIdempotencyKey,
} from "./queue.ts";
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
  JobOutcome,
  JobPayload,
  JobState,
  SourceStatus,
} from "./store.ts";
import {
  ClaimRequestSchema,
  DocumentPayloadSchema,
  DocumentVersionPayloadSchema,
  IngestRequestInputSchema,
  JobOutcomeSchema,
  SourceNotFoundError,
  sourceKindForVersion,
} from "./store.ts";

// Public methods are the store's boundary: inputs are decoded against the
// same schemas the queue and the Postgres store use, so a malformed call is
// an issue here instead of a silently odd row.
const decodeIngestRequest = Schema.decodeUnknownSync(IngestRequestInputSchema);
const decodeDocumentVersion = Schema.decodeUnknownSync(
  DocumentVersionPayloadSchema
);
const decodeDocumentPayload = Schema.decodeUnknownSync(DocumentPayloadSchema);
const decodeClaimRequest = Schema.decodeUnknownSync(ClaimRequestSchema);
const decodeOutcome = Schema.decodeUnknownSync(JobOutcomeSchema);

// The clock is a function, not data, so it declares its own guard. Tests
// inject one to drive leases and backoff without waiting on wall time.
const ClockSchema = Schema.declare<() => Date>(
  (input): input is () => Date => typeof input === "function"
);

export const MemoryStoreOptionsSchema = Schema.Struct({
  maxAttempts: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  now: Schema.optionalKey(ClockSchema),
});
export type MemoryStoreOptions = typeof MemoryStoreOptionsSchema.Type;

interface JobRow {
  attempts: number;
  availableAt: Date;
  enqueuedAt: Date;
  error: string | null;
  finishedAt: Date | null;
  heartbeatAt: Date | null;
  idempotencyKey: string;
  jobId: string;
  kind: JobPayload["kind"];
  maxAttempts: number;
  namespace: string;
  payload: JobPayload;
  priority: number;
  result: JobOutcome | null;
  sourceId: string;
  startedAt: Date | null;
  status: JobState;
  workerId: string | null;
}

interface SourceRow {
  kind: IngestSourceInput["kind"];
  namespace: string;
  path: string | null;
  ref: string | null;
  repo: string | null;
  sourceId: string;
  url: string | null;
}

interface DocumentRow {
  chunkCount: number;
  contentHash: string;
  documentId: string;
  externalId: string;
  namespace: string;
  provenance: { ingestedAt: string; ingestionEventId: string | null };
  publishedAt: Date;
  sourceId: string;
  title: string | null;
  versionId: string;
}

const iso = (date: Date | null): string | null =>
  date === null ? null : date.toISOString();

const toRecord = (row: JobRow): IngestJobRecord => {
  const document =
    row.kind === "document" && row.payload.kind === "document"
      ? row.payload.document
      : null;
  return {
    attempts: row.attempts,
    chunksIngested: row.result?.chunksIngested ?? null,
    documentsIngested: row.result?.documentsIngested ?? null,
    enqueuedAt: row.enqueuedAt.toISOString(),
    error: row.error,
    finishedAt: iso(row.finishedAt),
    idempotencyKey: row.idempotencyKey,
    jobId: row.jobId,
    kind: row.kind,
    maxAttempts: row.maxAttempts,
    namespace: row.namespace,
    priority: row.priority,
    provenance: document === null ? null : { ...document.provenance },
    sourceId: row.sourceId,
    startedAt: iso(row.startedAt),
    status: row.status,
  };
};

/**
 * Finished jobs keep their metadata but not the document text they carried.
 * A terminal job is never claimed again, so replacing the text with an empty
 * string releases it without inventing a reading a caller could observe.
 */
const dropContent = (row: JobRow): void => {
  if (row.payload.kind === "document-version") {
    row.payload = {
      documentVersion: { ...row.payload.documentVersion, content: "" },
      kind: "document-version",
    };
  }
};

const DAY_MS = 86_400_000;

const documentKey = (payload: DocumentPayload): string =>
  `${payload.namespace}|${payload.source.sourceId}|${payload.externalId}|${payload.version.versionId}`;

const isActive = (row: JobRow): boolean =>
  row.status === "pending" ||
  row.status === "running" ||
  row.status === "retryable";

const claimOrder = (a: JobRow, b: JobRow): number => {
  if (b.priority !== a.priority) {
    return b.priority - a.priority;
  }
  if (a.enqueuedAt.getTime() !== b.enqueuedAt.getTime()) {
    return a.enqueuedAt.getTime() - b.enqueuedAt.getTime();
  }
  return a.jobId.localeCompare(b.jobId);
};

const sourceStatus = (
  source: SourceRow,
  documents: Map<string, DocumentRow>,
  jobs: Map<string, JobRow>
): SourceStatus => {
  const sourceJobs = [...jobs.values()]
    .filter(
      (job) =>
        job.sourceId === source.sourceId && job.namespace === source.namespace
    )
    .toSorted((a, b) => a.enqueuedAt.getTime() - b.enqueuedAt.getTime());
  const sourceDocs = [...documents.values()].filter(
    (doc) =>
      doc.sourceId === source.sourceId && doc.namespace === source.namespace
  );
  const active = sourceJobs.toReversed().find(isActive);
  const lastErrorRow = sourceJobs
    .toReversed()
    .find(
      (job) =>
        job.status === "dead" && job.error !== null && job.finishedAt !== null
    );
  const lastSync = sourceJobs
    .toReversed()
    .find((job) => job.status === "succeeded" && job.finishedAt !== null);
  return {
    chunkCount: sourceDocs.reduce((sum, doc) => sum + doc.chunkCount, 0),
    currentJob: active
      ? {
          jobId: active.jobId,
          startedAt: iso(active.startedAt),
          status: active.status,
        }
      : null,
    documentCount: sourceDocs.length,
    kind: source.kind,
    lastError: lastErrorRow
      ? {
          at: iso(lastErrorRow.finishedAt),
          message: lastErrorRow.error ?? "",
        }
      : null,
    lastSyncAt: iso(lastSync?.finishedAt ?? null),
    namespace: source.namespace,
    path: source.path,
    ref: source.ref,
    repo: source.repo,
    sourceId: source.sourceId,
    url: source.url,
  };
};

/**
 * In-process mirror of the Postgres queue semantics, for tests and local dev.
 * Each operation is synchronous, which gives the atomicity SKIP LOCKED
 * provides in Postgres. Not durable.
 */
export const createMemoryIngestStore = (
  options: MemoryStoreOptions = {}
): IngestStore => {
  const decodedOptions = Schema.decodeUnknownSync(MemoryStoreOptionsSchema)(
    options
  );
  const documents = new Map<string, DocumentRow>();
  const jobs = new Map<string, JobRow>();
  const sources = new Map<string, SourceRow>();
  const now = decodedOptions.now ?? ((): Date => new Date());
  const defaultMaxAttempts = decodedOptions.maxAttempts ?? 5;

  const upsertSource = (source: IngestSourceInput, namespace: string): void => {
    sources.set(source.sourceId, {
      kind: source.kind,
      namespace,
      path: source.path,
      ref: source.ref,
      repo: source.repo,
      sourceId: source.sourceId,
      url: source.url,
    });
  };

  const insertJob = (input: {
    idempotencyKey: string;
    /** Explicit job id (idempotent re-emits reuse it); default is fresh. */
    jobId?: string;
    kind: JobPayload["kind"];
    maxAttempts: number;
    namespace: string;
    payload: (jobId: string) => JobPayload;
    sourceId: string;
  }): JobRow => {
    const nowDate = now();
    const jobId = input.jobId ?? newJobId();
    const row: JobRow = {
      attempts: 0,
      availableAt: nowDate,
      enqueuedAt: nowDate,
      error: null,
      finishedAt: null,
      heartbeatAt: null,
      idempotencyKey: input.idempotencyKey,
      jobId,
      kind: input.kind,
      maxAttempts: input.maxAttempts,
      namespace: input.namespace,
      payload: input.payload(jobId),
      priority: 0,
      result: null,
      sourceId: input.sourceId,
      startedAt: null,
      status: "pending",
      workerId: null,
    };
    jobs.set(jobId, row);
    return row;
  };

  const store: IngestStore = {
    applySourceInventory(
      sourceId: string,
      namespace: string,
      externalIds: readonly string[]
    ): Promise<{ kept: number; tombstoned: number }> {
      const source = sources.get(sourceId);
      if (source?.namespace !== namespace) {
        return Promise.reject(
          new SourceNotFoundError(`unknown source: ${sourceId}`)
        );
      }
      if (source.kind !== "file") {
        return Promise.reject(
          new SourceNotFoundError(`unknown source: ${sourceId}`)
        );
      }
      const keep = new Set(externalIds);
      const live = new Set<string>();
      for (const doc of documents.values()) {
        if (doc.sourceId === sourceId && doc.namespace === namespace) {
          live.add(doc.externalId);
        }
      }
      let tombstoned = 0;
      for (const [key, doc] of documents) {
        if (
          doc.sourceId === sourceId &&
          doc.namespace === namespace &&
          !keep.has(doc.externalId)
        ) {
          documents.delete(key);
          tombstoned += 1;
        }
      }
      const kept = [...live].filter((externalId) =>
        keep.has(externalId)
      ).length;
      return Promise.resolve({ kept, tombstoned });
    },

    backend: "memory",

    backlogMetrics(): Promise<BacklogMetrics> {
      let depth = 0;
      let lastSuccessSeconds: number | null = null;
      let oldestOutstandingSeconds: number | null = null;
      for (const row of jobs.values()) {
        if (
          row.payload.kind !== "document-version" ||
          row.namespace !== PERSONAL_NAMESPACE
        ) {
          continue;
        }
        if (
          row.status === "pending" ||
          row.status === "running" ||
          row.status === "retryable"
        ) {
          depth += 1;
          const enqueued = row.enqueuedAt.getTime() / 1000;
          oldestOutstandingSeconds = Math.min(
            oldestOutstandingSeconds ?? enqueued,
            enqueued
          );
        } else if (row.status === "succeeded" && row.finishedAt !== null) {
          const finished = row.finishedAt.getTime() / 1000;
          lastSuccessSeconds = Math.max(
            lastSuccessSeconds ?? finished,
            finished
          );
        }
      }
      return Promise.resolve({
        depth,
        lastSuccessSeconds,
        oldestOutstandingSeconds,
      });
    },

    claim(request: ClaimRequest): Promise<ClaimedJob[]> {
      const decoded = decodeClaimRequest(request);
      const nowDate = now();
      const claimable = [...jobs.values()]
        .filter(
          (row) =>
            (row.status === "pending" || row.status === "retryable") &&
            row.availableAt.getTime() <= nowDate.getTime()
        )
        .toSorted(claimOrder)
        .slice(0, decoded.limit);
      const claimed: ClaimedJob[] = claimable.map((row) => {
        row.status = "running";
        row.attempts += 1;
        row.workerId = decoded.workerId;
        row.startedAt ??= nowDate;
        row.heartbeatAt = nowDate;
        return {
          attempts: row.attempts,
          jobId: row.jobId,
          kind: row.kind,
          maxAttempts: row.maxAttempts,
          namespace: row.namespace,
          payload: structuredClone(row.payload),
          sourceId: row.sourceId,
          startedAt: (row.startedAt ?? nowDate).toISOString(),
        };
      });
      return Promise.resolve(claimed);
    },

    complete(
      workerId: string,
      jobId: string,
      outcome: JobOutcome
    ): Promise<boolean> {
      const row = jobs.get(jobId);
      if (!row || row.status !== "running" || row.workerId !== workerId) {
        return Promise.resolve(false);
      }
      row.status = "succeeded";
      row.result = { ...decodeOutcome(outcome) };
      row.error = null;
      row.finishedAt = now();
      dropContent(row);
      row.workerId = null;
      return Promise.resolve(true);
    },

    deleteSource(
      sourceId: string,
      namespace?: string
    ): Promise<DeleteSourceResult> {
      const source = sources.get(sourceId);
      if (
        source === undefined ||
        (namespace !== undefined && namespace !== source.namespace)
      ) {
        return Promise.reject(
          new SourceNotFoundError(`unknown source: ${sourceId}`)
        );
      }
      const tombstoned = new Set<string>();
      for (const [key, doc] of documents) {
        if (doc.namespace === source.namespace && doc.sourceId === sourceId) {
          tombstoned.add(doc.externalId);
          documents.delete(key);
        }
      }
      const finishedAt = now();
      for (const [jobId, row] of jobs) {
        if (row.sourceId !== sourceId || row.namespace !== source.namespace) {
          continue;
        }
        const backlog =
          row.kind === "document-version" &&
          row.namespace === PERSONAL_NAMESPACE;
        if (row.status === "succeeded" || row.status === "dead" || backlog) {
          jobs.delete(jobId);
        } else if (row.status === "pending" || row.status === "retryable") {
          row.status = "dead";
          row.error = "source deleted";
          row.finishedAt = finishedAt;
          row.idempotencyKey = `retired_${jobId}`;
          dropContent(row);
        }
      }
      sources.delete(sourceId);
      return Promise.resolve({
        deleted: true,
        documentsTombstoned: tombstoned.size,
        sourceId,
      });
    },

    enqueueDocumentVersion(
      payload: DocumentVersionPayload,
      sourceId: string,
      enqueueOptions: { requireRegisteredSource?: boolean } = {}
    ): Promise<EnqueueResult> {
      const decoded = decodeDocumentVersion(payload);
      if (
        enqueueOptions.requireRegisteredSource &&
        sources.get(sourceId)?.namespace !== decoded.namespace
      ) {
        return Promise.reject(
          new SourceNotFoundError(`unknown source: ${sourceId}`)
        );
      }
      const idempotencyKey = deriveDocumentVersionKey(decoded);
      for (const row of jobs.values()) {
        if (row.idempotencyKey === idempotencyKey) {
          return Promise.resolve({ duplicate: true, job: toRecord(row) });
        }
      }
      // Register a minimal source row if absent so the source list shows counts.
      if (!sources.has(sourceId)) {
        const provenanceRef = decoded.provenance?.["ref"];
        sources.set(sourceId, {
          kind: sourceKindForVersion(decoded.source),
          namespace: decoded.namespace,
          path: null,
          ref: typeof provenanceRef === "string" ? provenanceRef : null,
          repo: null,
          sourceId,
          url: decoded.url ?? null,
        });
      }
      const jobId = documentVersionJobId(decoded);
      const row = insertJob({
        idempotencyKey,
        ...(jobs.get(jobId)?.idempotencyKey === `retired_${jobId}`
          ? {}
          : { jobId }),
        kind: "document-version",
        maxAttempts: defaultMaxAttempts,
        namespace: decoded.namespace,
        payload: () => ({
          documentVersion: { ...decoded },
          kind: "document-version",
        }),
        sourceId,
      });
      return Promise.resolve({ duplicate: false, job: toRecord(row) });
    },

    enqueueIngest(request: IngestRequestInput): Promise<EnqueueResult> {
      const decoded = decodeIngestRequest(request);
      const idempotencyKey =
        decoded.idempotencyKey ?? deriveIngestIdempotencyKey(decoded);
      for (const row of jobs.values()) {
        if (row.idempotencyKey === idempotencyKey) {
          return Promise.resolve({ duplicate: true, job: toRecord(row) });
        }
      }
      upsertSource(decoded.source, decoded.namespace);
      const row = insertJob({
        idempotencyKey,
        kind: "document",
        maxAttempts: defaultMaxAttempts,
        namespace: decoded.namespace,
        payload: (jobId) => ({
          document: {
            contentHash: decoded.contentHash,
            externalId: decoded.externalId,
            namespace: decoded.namespace,
            provenance: {
              ingestedAt: decoded.provenance.ingestedAt,
              ingestionEventId: decoded.provenance.ingestionEventId ?? jobId,
            },
            source: { ...decoded.source },
            tags: [...decoded.tags],
            title: decoded.title,
            version: { ...decoded.version },
          },
          kind: "document",
        }),
        sourceId: decoded.source.sourceId,
      });
      return Promise.resolve({ duplicate: false, job: toRecord(row) });
    },

    enqueueSourceSync(
      sourceId: string,
      namespace?: string
    ): Promise<EnqueueResult> {
      const source = sources.get(sourceId);
      if (
        !source ||
        (namespace !== undefined &&
          (source.namespace !== namespace || source.kind !== "github"))
      ) {
        return Promise.reject(
          new SourceNotFoundError(`unknown source: ${sourceId}`)
        );
      }
      for (const row of jobs.values()) {
        if (
          row.kind === "source_sync" &&
          row.sourceId === sourceId &&
          row.namespace === source.namespace &&
          isActive(row)
        ) {
          return Promise.resolve({ duplicate: true, job: toRecord(row) });
        }
      }
      const row = insertJob({
        idempotencyKey: newSyncIdempotencyKey(sourceId),
        kind: "source_sync",
        maxAttempts: defaultMaxAttempts,
        namespace: source.namespace,
        payload: () => ({
          kind: "source_sync",
          sync: { source: { ...source } },
        }),
        sourceId,
      });
      return Promise.resolve({ duplicate: false, job: toRecord(row) });
    },

    fail(
      workerId: string,
      jobId: string,
      error: string,
      retryDelaySeconds: number
    ): Promise<JobState | null> {
      const row = jobs.get(jobId);
      if (!row || row.status !== "running" || row.workerId !== workerId) {
        return Promise.resolve(null);
      }
      row.error = error;
      row.workerId = null;
      if (row.attempts >= row.maxAttempts) {
        row.status = "dead";
        row.finishedAt = now();
        dropContent(row);
      } else {
        row.status = "retryable";
        row.availableAt = new Date(now().getTime() + retryDelaySeconds * 1000);
      }
      return Promise.resolve(row.status);
    },

    getJob(jobId: string): Promise<IngestJobRecord | null> {
      const row = jobs.get(jobId);
      return Promise.resolve(row ? toRecord(row) : null);
    },

    getSource(
      sourceId: string
    ): Promise<(IngestSourceInput & { namespace: string }) | null> {
      const row = sources.get(sourceId);
      return Promise.resolve(row ? { ...row } : null);
    },

    heartbeat(workerId: string, jobIds: string[]): Promise<void> {
      const nowDate = now();
      for (const jobId of jobIds) {
        const row = jobs.get(jobId);
        if (row && row.status === "running" && row.workerId === workerId) {
          row.heartbeatAt = nowDate;
        }
      }
      return Promise.resolve();
    },

    listBacklog(filter: BacklogFilter): Promise<BacklogItem[]> {
      const items: BacklogItem[] = [];
      // Insertion order is submission order; walk it backwards for newest first.
      for (const row of [...jobs.values()].toReversed()) {
        if (
          row.payload.kind !== "document-version" ||
          row.namespace !== PERSONAL_NAMESPACE
        ) {
          continue;
        }
        const { externalId, provenance } = row.payload.documentVersion;
        if (
          (filter.sourceId !== undefined && row.sourceId !== filter.sourceId) ||
          (filter.externalId !== undefined &&
            externalId !== filter.externalId) ||
          (filter.status !== undefined && row.status !== filter.status)
        ) {
          continue;
        }
        const path = provenance?.["path"];
        const contentHash = provenance?.["contentHash"];
        items.push({
          attempts: row.attempts,
          contentHash: typeof contentHash === "string" ? contentHash : null,
          error: row.error,
          externalId: typeof path === "string" ? path : externalId,
          finishedAt: iso(row.finishedAt),
          jobId: row.jobId,
          sourceId: row.sourceId,
          status: row.status,
          submittedAt: row.enqueuedAt.toISOString(),
        });
      }
      return Promise.resolve(items.slice(0, filter.limit));
    },

    listSources(namespace?: string): Promise<SourceStatus[]> {
      const rows = [...sources.values()]
        .filter(
          (source) => namespace === undefined || source.namespace === namespace
        )
        .toSorted((a, b) => a.sourceId.localeCompare(b.sourceId));
      return Promise.resolve(
        rows.map((source) => sourceStatus(source, documents, jobs))
      );
    },

    ping: () => Promise.resolve(),

    pruneFinished(retentionDays: number): Promise<number> {
      const cutoff = now().getTime() - retentionDays * DAY_MS;
      const latest = new Map<string, JobRow>();
      for (const row of jobs.values()) {
        if (row.finishedAt === null) {
          continue;
        }
        const key = `${row.sourceId}|${row.status}`;
        const kept = latest.get(key);
        if (
          kept === undefined ||
          kept.finishedAt === null ||
          row.finishedAt > kept.finishedAt
        ) {
          latest.set(key, row);
        }
      }
      const keep = new Set(latest.values());
      let pruned = 0;
      for (const [jobId, row] of jobs) {
        if (
          (row.status === "succeeded" || row.status === "dead") &&
          row.finishedAt !== null &&
          row.finishedAt.getTime() < cutoff &&
          !keep.has(row) &&
          !(
            row.kind === "document-version" &&
            row.namespace === PERSONAL_NAMESPACE
          )
        ) {
          jobs.delete(jobId);
          pruned += 1;
        }
      }
      return Promise.resolve(pruned);
    },

    publishDocumentVersion(
      payload: DocumentPayload,
      chunkCount: number
    ): Promise<boolean> {
      const decoded = decodeDocumentPayload(payload);
      const key = documentKey(decoded);
      if (documents.has(key)) {
        return Promise.resolve(false);
      }
      documents.set(key, {
        chunkCount,
        contentHash: decoded.contentHash,
        documentId: documentIdFor(
          decoded.namespace,
          decoded.source.sourceId,
          decoded.externalId,
          decoded.version.versionId
        ),
        externalId: decoded.externalId,
        namespace: decoded.namespace,
        provenance: { ...decoded.provenance },
        publishedAt: now(),
        sourceId: decoded.source.sourceId,
        title: decoded.title,
        versionId: decoded.version.versionId,
      });
      return Promise.resolve(true);
    },

    recoverStale(leaseSeconds: number): Promise<number> {
      const nowDate = now();
      const cutoff = nowDate.getTime() - leaseSeconds * 1000;
      let recovered = 0;
      for (const row of jobs.values()) {
        if (row.status !== "running" || row.heartbeatAt === null) {
          continue;
        }
        if (row.heartbeatAt.getTime() >= cutoff) {
          continue;
        }
        row.status = row.attempts >= row.maxAttempts ? "dead" : "pending";
        if (row.status === "dead") {
          row.finishedAt = nowDate;
          dropContent(row);
        }
        row.workerId = null;
        row.error = STALE_RECOVERY_MESSAGE;
        row.heartbeatAt = null;
        recovered += 1;
      }
      return Promise.resolve(recovered);
    },
  };
  return store;
};
