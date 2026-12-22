import {
  KnowledgeAnchor,
  KnowledgeIngestJob,
  KnowledgeSourceList,
  KnowledgeRetrievalMode,
  KnowledgeSourceRefKind,
  KnowledgeVersionStatus,
} from "@homelab/domain/knowledge";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { ActionCaller } from "./actions.ts";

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

const corpusFailure = [
  Schema.TaggedStruct("unconfigured", {}),
  Schema.TaggedStruct("denied", {}),
  Schema.TaggedStruct("unavailable", {}),
  Schema.TaggedStruct("notFound", {}),
] as const;

export const KnowledgeSourcesResult = Schema.Union([
  Schema.TaggedStruct("available", {
    canSync: Schema.Boolean,
    sources: KnowledgeSourceList.fields.sources,
  }),
  ...corpusFailure,
]);
export const KnowledgeJobResult = Schema.Union([
  Schema.TaggedStruct("available", { job: KnowledgeIngestJob }),
  Schema.TaggedStruct("unknownOutcome", {}),
  ...corpusFailure,
]);
const ListKnowledgeSources = Rpc.make("ListKnowledgeSources", {
  success: KnowledgeSourcesResult,
}).middleware(ActionCaller);
const SyncKnowledgeSource = Rpc.make("SyncKnowledgeSource", {
  payload: {
    confirmed: Schema.Literal(true),
    sourceId: KnowledgeIngestJob.fields.sourceId,
  },
  success: KnowledgeJobResult,
}).middleware(ActionCaller);
const GetKnowledgeJob = Rpc.make("GetKnowledgeJob", {
  payload: { jobId: KnowledgeIngestJob.fields.jobId },
  success: KnowledgeJobResult,
});

export const KnowledgeRpcs = RpcGroup.make(
  SearchKnowledge,
  ListKnowledgeSources,
  SyncKnowledgeSource,
  GetKnowledgeJob
);
