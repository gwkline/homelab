import { Data } from "effect";

export class KnowledgeSearchFailure extends Data.TaggedError(
  "KnowledgeSearchFailure"
)<{
  readonly reason: "failed";
}> {}
