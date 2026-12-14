import {
  KnowledgeAnchor,
  KnowledgeRetrievalMode,
  KnowledgeSourceRefKind,
  KnowledgeVersionStatus,
} from "@homelab/domain/knowledge";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

const SearchQuery = Schema.String.check(Schema.isMaxLength(500));

export const KnowledgeSearchInput = Schema.Struct({
  mode: KnowledgeRetrievalMode,
  query: SearchQuery,
  topK: Schema.Literals([5, 10, 20]),
});
export type KnowledgeSearchInput = typeof KnowledgeSearchInput.Type;

export const KnowledgeSearchHit = Schema.Struct({
  anchors: Schema.Array(KnowledgeAnchor),
  fusedRank: Schema.Int.check(Schema.isGreaterThan(0)),
  fusedScore: Schema.Finite,
  namespace: Schema.String,
  sourceHref: Schema.NullOr(Schema.String),
  sourceId: Schema.String,
  sourceKind: KnowledgeSourceRefKind,
  sourcePath: Schema.NullOr(Schema.String),
  text: Schema.String.check(Schema.isMaxLength(3000)),
  title: Schema.String.check(Schema.isMaxLength(240)),
  versionCommit: Schema.NullOr(Schema.String),
  versionStatus: KnowledgeVersionStatus,
});
export type KnowledgeSearchHit = typeof KnowledgeSearchHit.Type;

export const KnowledgeSearchResponse = Schema.Struct({
  hits: Schema.Array(KnowledgeSearchHit),
  mode: KnowledgeRetrievalMode,
  namespace: Schema.String,
  totalCandidates: Schema.Natural,
});
export type KnowledgeSearchResponse = typeof KnowledgeSearchResponse.Type;

export const KnowledgeSearchResult = Schema.Union([
  Schema.TaggedStruct("idle", {}),
  Schema.TaggedStruct("available", { response: KnowledgeSearchResponse }),
  Schema.TaggedStruct("unconfigured", {}),
  Schema.TaggedStruct("denied", {}),
  Schema.TaggedStruct("unavailable", {}),
]);
export type KnowledgeSearchResult = typeof KnowledgeSearchResult.Type;

const SearchKnowledge = Rpc.make("SearchKnowledge", {
  payload: KnowledgeSearchInput.fields,
  success: KnowledgeSearchResult,
}).annotate(Rpc.TracingEnabled, "none");

export const KnowledgeRpcs = RpcGroup.make(SearchKnowledge);
