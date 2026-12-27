import type { ReleaseChange } from "@homelab/api/training";
import { Schema } from "effect";

export const promote: ReleaseChange = {
  action: "promote",
  confirmation: true,
  expectedServingRunId: "current",
  model: "email-classifier",
  runId: "candidate",
};

export const rollback: ReleaseChange = {
  ...promote,
  action: "rollback",
  expectedServingRunId: "candidate",
  runId: "current",
};

export const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

// slop: decode the synthetic switch request synchronously at the HTTP fixture boundary.
export const decodeSwitch = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      expectedVersion: Schema.String,
      targetVersion: Schema.String,
    })
  )
);

export const testOutcomes = {
  denominators: {
    actualResponds: 65,
    autoArchivedProxies: 10,
    confirmedOutcomes: 65,
    eligiblePredictions: 70,
    scoredRespondPredictions: 65,
  },
  falseArchives: 1,
  inboxReductionCount: 9,
  inboxReductionDenominator: 70,
  inboxReductionRate: 9 / 70,
  inboxRestorations: 1,
  missedReplies: 2,
};
