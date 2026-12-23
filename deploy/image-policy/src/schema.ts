import { Schema } from "effect";

// The chart installs one workload mutating webhook. Both the configuration
// and the webhook carry this name, so the helper can target the exact object
// it was written for instead of every webhook Helm happens to render.
export const CONFIGURATION_NAME = "policy.sigstore.dev";
export const WORKLOAD_WEBHOOK_NAME = "policy.sigstore.dev";
export const CONFIGURATION_KIND = "MutatingWebhookConfiguration";

// The status-only exclusion. Kubernetes treats an omitted subResource as an
// ordinary admission request, so the condition has to admit it; only an
// explicit `status` subresource is excluded. Sending status updates to the
// image webhook strands dead pods behind stale Ready flags.
export const STATUS_EXCLUSION_NAME = "exclude-status-updates";
export const STATUS_EXCLUSION_EXPRESSION =
  "!has(request.subResource) || request.subResource != 'status'";

// Kubernetes admits exactly these two values. A missing policy reads as
// fail-open, which is why the field is optional and the check rejects
// everything except the explicit Fail.
export const FailurePolicies = Schema.Literals(["Fail", "Ignore"]);
export type FailurePolicy = typeof FailurePolicies.Type;

// An existing match condition is kept byte-for-byte, including fields this
// tool does not know about, so the schema only names what it must read.
export const MatchConditionSchema = Schema.StructWithRest(
  Schema.Struct({
    expression: Schema.optionalKey(Schema.String),
    name: Schema.String,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);
export type MatchCondition = typeof MatchConditionSchema.Type;

// Rules, namespace selector, client config and everything else the chart
// renders travel through the rest record untouched.
export const MutatingWebhookSchema = Schema.StructWithRest(
  Schema.Struct({
    failurePolicy: Schema.optionalKey(FailurePolicies),
    matchConditions: Schema.optionalKey(
      Schema.NullOr(Schema.Array(MatchConditionSchema))
    ),
    name: Schema.String,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);
export type MutatingWebhook = typeof MutatingWebhookSchema.Type;

export const MutatingWebhookConfigurationSchema = Schema.StructWithRest(
  Schema.Struct({
    kind: Schema.Literal(CONFIGURATION_KIND),
    metadata: Schema.StructWithRest(Schema.Struct({ name: Schema.String }), [
      Schema.Record(Schema.String, Schema.Unknown),
    ]),
    webhooks: Schema.optionalKey(Schema.Array(MutatingWebhookSchema)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);
export type MutatingWebhookConfiguration =
  typeof MutatingWebhookConfigurationSchema.Type;

// Helm renders many documents besides this configuration. The probe keeps
// every field optional and preserves the rest, so a document that is not the
// workload configuration decodes as "not for us" instead of being rejected.
export const WorkloadConfigurationProbeSchema = Schema.StructWithRest(
  Schema.Struct({
    kind: Schema.optionalKey(Schema.String),
    metadata: Schema.optionalKey(
      Schema.StructWithRest(
        Schema.Struct({ name: Schema.optionalKey(Schema.String) }),
        [Schema.Record(Schema.String, Schema.Unknown)]
      )
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);
export type WorkloadConfigurationProbe =
  typeof WorkloadConfigurationProbeSchema.Type;
