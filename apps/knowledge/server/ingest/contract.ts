import { KnowledgeSourceKind } from "@homelab/domain/knowledge";
import { DateTime, Option, Schema } from "effect";

import { GITHUB_REPO_PATTERN } from "./source-url.ts";
import { BacklogItemSchema } from "./store.ts";

export { DeleteSourceResultSchema as DeleteSourceResponseSchema } from "./store.ts";

// Patterns must match the panel's pinned knowledge API.

export const NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
export const SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export const IDEMPOTENCY_KEY_PATTERN = /^[\w.:-]{8,200}$/u;
export const CONTENT_HASH_PATTERN = /^[0-9a-f]{64}$/u;
export const CONTENT_HASH_LENGTH = 64;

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

// A personal document for the backlog: no registration step, and the
// namespace is fixed by the route rather than chosen by the caller.
export const BacklogRequestSchema = Schema.Struct({
  content: Schema.NonEmptyString.annotate({
    description: "Full document text, UTF-8, under the pipeline's byte cap.",
  }),
  externalId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(512)
  ).annotate({
    description:
      "Stable name of the document inside the source (path or note slug); resubmitting it updates the same document.",
  }),
  sourceId: RecordId.annotate({
    description:
      "Where the item came from; registered as a personal file source on first use.",
  }),
}).annotate({ description: "One personal backlog submission." });

export const IngestInventoryRequestSchema = Schema.Struct({
  externalIds: Schema.Array(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024))
  ).check(Schema.isMaxLength(20_000)),
  namespace: Namespace,
  sourceId: RecordId,
}).annotate({
  description:
    "The current path set of a file source. Documents missing from the list are tombstoned.",
});
export type IngestInventoryRequest = typeof IngestInventoryRequestSchema.Type;

export const IngestInventoryResponseSchema = Schema.Struct({
  kept: Schema.Natural,
  tombstoned: Schema.Natural,
});

export const BacklogResponseSchema = Schema.Struct({
  items: Schema.Array(BacklogItemSchema),
}).annotate({ description: "Personal backlog items, newest first." });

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
