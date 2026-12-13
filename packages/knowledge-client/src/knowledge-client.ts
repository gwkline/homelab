import { KnowledgeRetrievalMode } from "@homelab/domain/knowledge";
import type {
  KnowledgeIngestJob,
  KnowledgeSearchResponse,
  KnowledgeSource,
} from "@homelab/domain/knowledge";
import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { KnowledgeClientError } from "./errors.ts";

// Mirrors the retrieval contract's deployment limits so a malformed call
// is refused before it reaches the API; the API rejects anything outside
// them anyway, and a round trip only to learn that is a wasted request.
export const KNOWLEDGE_TOP_K_MAX = 50;
export const KNOWLEDGE_QUERY_MAX = 2000;

// Source and job ids are opaque but ride URLs and log lines, so the client
// accepts exactly the grammar the API accepts instead of encoding junk.
export const KnowledgeRecordId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u)
);

// The namespace grammar the knowledge API accepts; narrower than the
// database's on purpose.
const KnowledgeNamespace = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u)
);

// A whitespace-only query names nothing to search for, so it is invalid
// rather than a request for the empty document set.
const isNonBlank = (value: string): boolean => value.trim().length > 0;

const KnowledgeQuery = Schema.NonEmptyString.check(
  Schema.makeFilter(isNonBlank, { expected: "a non-blank query" }),
  Schema.isMaxLength(KNOWLEDGE_QUERY_MAX)
);

export const KnowledgeSearchFilters = Schema.Struct({
  includeSuperseded: Schema.optionalKey(Schema.Boolean),
  sourceIds: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(50))
  ),
  tags: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(10))
  ),
});
export type KnowledgeSearchFilters = typeof KnowledgeSearchFilters.Type;

// The request half of the retrieval contract. A caller hands this much and
// the client is the boundary that proves it before building the body.
export const KnowledgeSearchRequest = Schema.Struct({
  filters: Schema.optionalKey(KnowledgeSearchFilters),
  mode: Schema.optionalKey(KnowledgeRetrievalMode),
  namespace: Schema.optionalKey(KnowledgeNamespace),
  query: KnowledgeQuery,
  topK: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(KNOWLEDGE_TOP_K_MAX)
    )
  ),
});
export type KnowledgeSearchRequest = typeof KnowledgeSearchRequest.Type;

// The knowledge boundary. `listSources` reports registered ingest sources,
// `search` runs a cited retrieval, and `syncJob`/`triggerSync` read and
// start the durable source-sync job Console and other consumers poll.
export interface KnowledgeClientService {
  readonly listSources: Effect.Effect<
    readonly KnowledgeSource[],
    KnowledgeClientError
  >;
  readonly search: (
    request: KnowledgeSearchRequest
  ) => Effect.Effect<KnowledgeSearchResponse, KnowledgeClientError>;
  readonly syncJob: (
    jobId: string
  ) => Effect.Effect<KnowledgeIngestJob, KnowledgeClientError>;
  readonly triggerSync: (
    sourceId: string
  ) => Effect.Effect<KnowledgeIngestJob, KnowledgeClientError>;
}

export class KnowledgeClient extends Context.Service<
  KnowledgeClient,
  KnowledgeClientService
>()("homelab/KnowledgeClient") {}
