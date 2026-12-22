import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

export const LogSearchNamespace = Schema.Literals(["", "agents", "sandbox"]);
export const LogSearchInput = Schema.Struct({
  namespace: LogSearchNamespace,
  query: Schema.String.check(Schema.isMaxLength(500)),
  service: Schema.String.check(Schema.isMaxLength(100)),
});
export type LogSearchInput = typeof LogSearchInput.Type;

export const LogSearchEntry = Schema.Struct({
  at: Schema.String,
  container: Schema.String,
  line: Schema.String,
  namespace: Schema.Literals(["agents", "sandbox"]),
  pod: Schema.String,
  service: Schema.String,
});
export type LogSearchEntry = typeof LogSearchEntry.Type;

const LogSearchResult = Schema.Union([
  Schema.TaggedStruct("available", { entries: Schema.Array(LogSearchEntry) }),
  Schema.TaggedStruct("unconfigured", {}),
  Schema.TaggedStruct("unavailable", {}),
]);
export type LogSearchResult = typeof LogSearchResult.Type;

export const LogSearchRpcs = RpcGroup.make(
  Rpc.make("SearchLogs", {
    payload: LogSearchInput.fields,
    success: LogSearchResult,
  })
);
