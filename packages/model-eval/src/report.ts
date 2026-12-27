import { Schema } from "effect";

import { ModelIdentity, TokenCount } from "./contract.ts";
import { ModelAdapterErrorKind } from "./errors.ts";

const DurationMs = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const EvalCaseResult = Schema.Struct({
  caseId: Schema.NonEmptyString,
  detail: Schema.Literals([
    "matched",
    "unexpected-result",
    "unexpected-error",
    "adapter-defect",
  ]),
  durationMs: DurationMs,
  errorKind: Schema.NullOr(ModelAdapterErrorKind),
  passed: Schema.Boolean,
});
export type EvalCaseResult = typeof EvalCaseResult.Type;

export const EvalReport = Schema.Struct({
  cases: Schema.Array(EvalCaseResult),
  durationMs: DurationMs,
  failed: TokenCount,
  passed: TokenCount,
  provenance: ModelIdentity,
  suiteId: Schema.NonEmptyString,
  suiteVersion: Schema.NonEmptyString,
  total: TokenCount,
});
export type EvalReport = typeof EvalReport.Type;
