import { Data } from "effect";

export class ReachabilityStoreError extends Data.TaggedError(
  "ReachabilityStoreError"
)<{ readonly operation: "read" | "write" }> {}
