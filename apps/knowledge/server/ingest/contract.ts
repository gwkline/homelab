import { KnowledgeSourceKind } from "@homelab/domain/knowledge";
import { z } from "@hono/zod-openapi";
import { DateTime, Option, Schema } from "effect";

import { JOB_KINDS, JOB_STATES } from "./queue.ts";
import { GITHUB_REPO_PATTERN } from "./source-url.ts";

// Patterns must match the panel's pinned knowledge API.

export const NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
export const SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export const IDEMPOTENCY_KEY_PATTERN = /^[\w.:-]{8,200}$/u;
export const CONTENT_HASH_PATTERN = /^[0-9a-f]{64}$/u;
export const CONTENT_HASH_LENGTH = 64;

// The canonical ingest contract. Boundaries decode with these Schemas; the
// Hono routes below still speak the Zod shapes until the HttpApi port takes
// them over, so both spellings live here for that handover.
const ContentHash = Schema.String.check(Schema.isPattern(CONTENT_HASH_PATTERN));
const Namespace = Schema.String.check(Schema.isPattern(NAMESPACE_PATTERN));
const RecordId = Schema.String.check(Schema.isPattern(SOURCE_ID_PATTERN));
const IdempotencyKey = Schema.String.check(
  Schema.isPattern(IDEMPOTENCY_KEY_PATTERN)
);

// A missing source URL is null; a present one has to parse, which is why the
// check is a filter rather than a max-length string.
const isAbsoluteUrl = (value: string): boolean => {
  try {
    return new URL(value).href !== "";
  } catch {
    return false;
  }
};

const AbsoluteUrl = Schema.String.check(
  Schema.makeFilter(isAbsoluteUrl, { expected: "an absolute URL" }),
  Schema.isMaxLength(2048)
);

// Provenance keeps the producing event's ISO-8601 string so the stored value
// is exactly what the source reported, not a re-encoded instant.
const isTimestamp = (value: string): boolean =>
  Option.isSome(DateTime.make(value));

const Timestamp = Schema.String.check(
  Schema.makeFilter(isTimestamp, { expected: "an ISO-8601 timestamp" })
);

const IngestProvenance = Schema.Struct({
  ingestedAt: Schema.optional(Timestamp).annotate({
    description:
      "When the producing source event ran (ISO-8601); defaults to server receive time.",
  }),
  ingestionEventId: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
  ).annotate({
    description: "Client's ingestion event id; defaults to the job id.",
  }),
}).annotate({
  description: "Provenance metadata recorded with the document version (#56).",
});

const IngestSource = Schema.Struct({
  kind: KnowledgeSourceKind,
  path: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(1024)))
  ).annotate({ description: "Source-relative path; null when meaningless." }),
  ref: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))
  ).annotate({
    description: "Branch/tag/ref for repository sources; null otherwise.",
  }),
  repo: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isPattern(GITHUB_REPO_PATTERN)))
  ).annotate({
    description:
      "Repository (owner/name) for repository sources; null otherwise.",
  }),
  sourceId: RecordId.annotate({
    description: "Stable source identity, independent of document versions.",
  }),
  url: Schema.optional(Schema.NullOr(AbsoluteUrl)).annotate({
    description:
      "Resolvable source URL under an allowed prefix; null when the source has none.",
  }),
}).annotate({ description: "Origin system of the source." });

const IngestVersion = Schema.Struct({
  commit: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))
  ).annotate({
    description:
      "Source commit this version was produced from; null when the source has none.",
  }),
  versionId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(256)
  ).annotate({
    description: "Source-side version identifier; bump on content change.",
  }),
}).annotate({ description: "Content/version identifier of the document." });

export const IngestRequestSchema = Schema.Struct({
  contentHash: ContentHash.annotate({
    description:
      "sha256 hex digest of the extracted content — the content identifier that makes re-ingest idempotent.",
  }),
  externalId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(512)
  ).annotate({
    description:
      "Stable external identity of the document inside the source (path, canonical URL, note slug).",
  }),
  idempotencyKey: Schema.optional(IdempotencyKey).annotate({
    description:
      "Client-supplied dedupe key. Defaults to a digest of (source, namespace, externalId, versionId, contentHash) so the same source event/version never enqueues twice.",
  }),
  namespace: Namespace.annotate({
    description: "Namespace/collection the document belongs to (ADR-002 D9).",
  }),
  provenance: Schema.optional(IngestProvenance),
  source: IngestSource,
  tags: Schema.optional(
    Schema.Array(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))
    ).check(Schema.isMaxLength(20))
  ).annotate({
    description: "Free-form tags carried onto the document version.",
  }),
  title: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))
  ),
  version: IngestVersion,
}).annotate({ description: "One document-ingest event." });
export type IngestRequest = typeof IngestRequestSchema.Type;

// Inline-content publish: the extractor sends the document text itself and
// the server derives the identity git-source would have.
export const IngestVersionRequestSchema = Schema.Struct({
  content: Schema.NonEmptyString.annotate({
    description:
      "Full extracted document text, UTF-8; the pipeline's byte cap rejects an oversized body before enqueueing.",
  }),
  externalId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(1024)
  ).annotate({
    description:
      "Stable source-relative path of the document; also selects the chunker format and the derived title.",
  }),
  namespace: Namespace.annotate({
    description:
      "Namespace the document belongs to; must match the registered source's namespace.",
  }),
  sourceId: RecordId.annotate({
    description:
      "Registered source identity the version is published under; unknown ids are refused.",
  }),
}).annotate({ description: "One inline document version." });
export type IngestVersionRequest = typeof IngestVersionRequestSchema.Type;

// Error envelope shared with server/retrieval/contract.ts; runId correlates
// with the request log line.
export const ApiErrorCodeSchema = Schema.Literals([
  "invalid_request",
  "unauthorized",
  "not_found",
  "internal_error",
  "store_unavailable",
]);
export type ApiErrorCode = typeof ApiErrorCodeSchema.Type;

export const ApiErrorSchema = Schema.Struct({
  error: Schema.Struct({
    code: ApiErrorCodeSchema,
    message: Schema.String,
    runId: Schema.NullOr(Schema.String),
  }),
}).annotate({
  description:
    "Consistent error envelope; runId correlates with the request log line.",
});
export type ApiError = typeof ApiErrorSchema.Type;

// Response shapes come from the domain package so the API and the console
// cannot drift apart on the job or source fields.
export {
  KnowledgeIngestJob as IngestResponseSchema,
  KnowledgeIngestJob as SyncJobResponseSchema,
  KnowledgeIngestJob as SyncTriggerResponseSchema,
  KnowledgeSourceList as SourcesResponseSchema,
} from "@homelab/domain/knowledge";

export const Readiness = Schema.Struct({
  backend: Schema.Literals(["memory", "postgres"]),
  checks: Schema.Struct({
    database: Schema.Literals(["up", "down"]),
  }),
  status: Schema.Literals(["ok", "unavailable"]),
}).annotate({
  description:
    "Readiness: 200 only when the backing store answers; the check name distinguishes database unavailability.",
});

// The Hono app still binds Zod schemas to its OpenAPI routes. These are the
// same shapes the Schemas above declare, kept until the HttpApi replaces it.
export const errorSchema = z
  .object({
    error: z.object({
      code: z.enum([
        "invalid_request",
        "unauthorized",
        "not_found",
        "internal_error",
        "store_unavailable",
      ]),
      message: z.string(),
      runId: z.string().nullable(),
    }),
  })
  .describe(
    "Consistent error envelope; runId correlates with the request log line."
  );

export const errorBody = (
  code: ApiErrorCode,
  message: string,
  runId: string | null
): z.infer<typeof errorSchema> => ({ error: { code, message, runId } });

const sourceKindSchema = z
  .enum(["github", "file", "url", "web"])
  .describe("Origin system of the source.");

export const ingestRequestSchema = z.object({
  contentHash: z
    .string()
    .regex(CONTENT_HASH_PATTERN)
    .describe(
      "sha256 hex digest of the extracted content — the content identifier that makes re-ingest idempotent."
    ),
  externalId: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe(
      "Stable external identity of the document inside the source (path, canonical URL, note slug)."
    ),
  idempotencyKey: z
    .string()
    .regex(IDEMPOTENCY_KEY_PATTERN)
    .optional()
    .describe(
      "Client-supplied dedupe key. Defaults to a digest of (source, namespace, externalId, versionId, contentHash) so the same source event/version never enqueues twice."
    ),
  namespace: z
    .string()
    .regex(NAMESPACE_PATTERN)
    .describe("Namespace/collection the document belongs to (ADR-002 D9)."),
  provenance: z
    .object({
      ingestedAt: z.iso
        .datetime({ offset: true })
        .optional()
        .describe(
          "When the producing source event ran (ISO-8601); defaults to server receive time."
        ),
      ingestionEventId: z
        .string()
        .min(1)
        .max(256)
        .optional()
        .describe("Client's ingestion event id; defaults to the job id."),
    })
    .optional()
    .describe("Provenance metadata recorded with the document version (#56)."),
  source: z.object({
    kind: sourceKindSchema,
    path: z
      .string()
      .max(1024)
      .nullish()
      .describe("Source-relative path; null when meaningless."),
    ref: z
      .string()
      .max(256)
      .nullish()
      .describe("Branch/tag/ref for repository sources; null otherwise."),
    repo: z
      .string()
      .regex(GITHUB_REPO_PATTERN)
      .nullish()
      .describe(
        "Repository (owner/name) for repository sources; null otherwise."
      ),
    sourceId: z
      .string()
      .regex(SOURCE_ID_PATTERN)
      .describe("Stable source identity, independent of document versions."),
    url: z
      .url()
      .max(2048)
      .nullish()
      .describe(
        "Resolvable https source URL under an allowed prefix (https://github.com/ by default); null when the source has none."
      ),
  }),
  tags: z
    .array(z.string().min(1).max(64))
    .max(20)
    .optional()
    .describe("Free-form tags carried onto the document version."),
  title: z.string().min(1).max(512).optional(),
  version: z
    .object({
      commit: z
        .string()
        .max(256)
        .nullish()
        .describe(
          "Source commit this version was produced from; null when the source has none."
        ),
      versionId: z
        .string()
        .min(1)
        .max(256)
        .describe("Source-side version identifier; bump on content change."),
    })
    .describe("Content/version identifier of the ingested document."),
});

export type IngestRequestBody = z.infer<typeof ingestRequestSchema>;

/**
 * Inline-content publish: the extractor sends the document text itself and
 * the server derives the same identity git-source would have (documentId,
 * `source: "git"` label, path-keyed format/title), so an API-published doc is
 * the same corpus row a git sync would have written.
 */
export const ingestVersionRequestSchema = z.object({
  content: z
    .string()
    .min(1)
    .describe(
      "Full extracted document text, UTF-8; capped at the pipeline content limit so oversized bodies fail before enqueueing."
    ),
  externalId: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .describe(
      "Stable source-relative path of the document; also selects the chunker format and the derived title."
    ),
  namespace: z
    .string()
    .regex(NAMESPACE_PATTERN)
    .describe(
      "Namespace the document belongs to; must match the registered source's namespace."
    ),
  sourceId: z
    .string()
    .regex(SOURCE_ID_PATTERN)
    .describe(
      "Registered source identity the version is published under; unknown ids are refused."
    ),
});

export type IngestVersionRequestBody = z.infer<
  typeof ingestVersionRequestSchema
>;

const provenanceResponseSchema = z.object({
  ingestedAt: z.string(),
  ingestionEventId: z.string().nullable(),
});

const jobResponseSchema = z
  .object({
    attempts: z.number().int().min(0),
    chunksIngested: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe("Chunk count reported by the worker; null until succeeded."),
    documentsIngested: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe("Document versions published; null until succeeded."),
    duplicate: z
      .boolean()
      .optional()
      .describe(
        "Present on enqueue responses: true when an existing job matched the idempotency key."
      ),
    enqueuedAt: z.string(),
    error: z.string().nullable(),
    finishedAt: z.string().nullable(),
    jobId: z.string(),
    kind: z.enum(JOB_KINDS),
    maxAttempts: z.number().int().min(1),
    namespace: z.string(),
    priority: z.number().int(),
    provenance: provenanceResponseSchema
      .nullable()
      .describe("Resolved #56 provenance block; null for source_sync jobs."),
    sourceId: z.string(),
    startedAt: z.string().nullable(),
    status: z.enum(JOB_STATES),
  })
  .describe(
    "Ingestion job record. States: pending, running, succeeded, retryable, dead."
  );

export const ingestResponseSchema = jobResponseSchema.describe(
  "202 with a fresh job, or 200 with the pre-existing job when the idempotency key matched."
);

export const syncJobResponseSchema = jobResponseSchema;

export const syncTriggerResponseSchema = jobResponseSchema.describe(
  "202 with a fresh sync job, or 200 with the already-active sync job for the source."
);

const sourceStatusSchema = z.object({
  chunkCount: z.number().int().min(0),
  currentJob: z
    .object({
      jobId: z.string(),
      startedAt: z.string().nullable(),
      status: z.string(),
    })
    .nullable(),
  documentCount: z.number().int().min(0),
  kind: z.string(),
  lastError: z
    .object({
      at: z.string().nullable(),
      message: z.string(),
    })
    .nullable(),
  lastSyncAt: z.string().nullable(),
  namespace: z.string(),
  path: z.string().nullable(),
  ref: z.string().nullable(),
  repo: z.string().nullable(),
  sourceId: z.string(),
  url: z.string().nullable(),
});

export const sourcesResponseSchema = z.object({
  sources: z.array(sourceStatusSchema).describe("Registered sources."),
});

export const readinessSchema = z
  .object({
    backend: z.enum(["memory", "postgres"]),
    checks: z.object({
      database: z.enum(["up", "down"]),
    }),
    status: z.enum(["ok", "unavailable"]),
  })
  .describe(
    "Readiness: 200 only when the backing store answers; the check name distinguishes database unavailability."
  );
