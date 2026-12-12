/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its
   decoded type under one name; the redeclaration is the API, not a typo. */
import { Schema } from "effect";

// A probe outcome is a value, not an error: for a target the policy refuses,
// a refused or timed-out connection is exactly the answer the smoke test
// wants. Only "Open" means bytes got through.
export const TcpOutcome = Schema.Union([
  Schema.TaggedStruct("Open", {}),
  Schema.TaggedStruct("Timeout", {}),
  Schema.TaggedStruct("Failed", { code: Schema.String }),
]);
export type TcpOutcome = typeof TcpOutcome.Type;

export const DnsOutcome = Schema.Union([
  Schema.TaggedStruct("Resolved", {}),
  Schema.TaggedStruct("Failed", { code: Schema.String }),
]);
export type DnsOutcome = typeof DnsOutcome.Type;

export const HttpsOutcome = Schema.Union([
  Schema.TaggedStruct("Responded", { status: Schema.Int }),
  Schema.TaggedStruct("Failed", { reason: Schema.String }),
]);
export type HttpsOutcome = typeof HttpsOutcome.Type;
