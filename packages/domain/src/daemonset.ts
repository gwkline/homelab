import { Schema } from "effect";

// A DaemonSet replaces its pods in exactly one of two ways: RollingUpdate
// cycles them node by node, onDelete leaves the replacement to an operator.
export const DaemonSetUpdateStrategyType = Schema.Literals([
  "RollingUpdate",
  "OnDelete",
]);
export type DaemonSetUpdateStrategyType =
  typeof DaemonSetUpdateStrategyType.Type;

// Condition status is the API's tri-state, not a boolean: a controller that
// cannot decide reports Unknown, and folding that into False would claim a
// failure the cluster never reported.
export const DaemonSetConditionStatus = Schema.Literals([
  "True",
  "False",
  "Unknown",
]);
export type DaemonSetConditionStatus = typeof DaemonSetConditionStatus.Type;

// A condition's type is deliberately open: upstream defines no valid types
// for a DaemonSet condition yet (the API type is a bare string with a TODO),
// so there is no closed set to pin here. Its status is closed, which is the
// part the panel branches on.
export const DaemonSetCondition = Schema.Struct({
  lastTransitionTime: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  status: DaemonSetConditionStatus,
  type: Schema.String,
});
export type DaemonSetCondition = typeof DaemonSetCondition.Type;

// An IntOrString carries an absolute count as a number or a percentage as a
// string ("25%"). Both are what the API sends; coercing either into one shape
// would lose the percentage and invent a count.
const IntOrString = Schema.Union([Schema.Natural, Schema.String]);

// The strategy the API defaults to RollingUpdate and fills in when omitted.
// The rolling numbers only exist for RollingUpdate, so the block is optional.
export const DaemonSetUpdateStrategy = Schema.Struct({
  rollingUpdate: Schema.optional(
    Schema.Struct({
      maxSurge: Schema.optional(IntOrString),
      maxUnavailable: Schema.optional(IntOrString),
    })
  ),
  type: DaemonSetUpdateStrategyType,
});
export type DaemonSetUpdateStrategy = typeof DaemonSetUpdateStrategy.Type;

// The containers whose images the list and detail pages name. Everything
// else in the pod template is the pod schema's concern.
export const DaemonSetContainer = Schema.Struct({
  image: Schema.String,
  name: Schema.String,
});
export type DaemonSetContainer = typeof DaemonSetContainer.Type;

// Counts and generations are non-negative whole numbers. A negative or
// fractional reading is not a usable number, so it is an issue rather than
// something to clamp into range.
const Count = Schema.Natural;
const Generation = Schema.Natural;

// A DaemonSet as the API returns it. The k8s boundary decodes the watch body
// into this, so the panel never sees a raw object and every state it branches
// on has a closed set of values.
export const DaemonSet = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    generation: Generation,
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    name: Schema.String,
    namespace: Schema.String,
    resourceVersion: Schema.optional(Schema.String),
    uid: Schema.optional(Schema.String),
  }),
  spec: Schema.Struct({
    minReadySeconds: Schema.optional(Count),
    revisionHistoryLimit: Schema.optional(Count),
    selector: Schema.Struct({
      matchLabels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
    template: Schema.Struct({
      metadata: Schema.optional(
        Schema.Struct({
          labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
        })
      ),
      spec: Schema.Struct({
        containers: Schema.Array(DaemonSetContainer),
      }),
    }),
    updateStrategy: DaemonSetUpdateStrategy,
  }),
  // A DaemonSet the controller has not observed yet has no status at all;
  // once it does, the four scheduled/ready counters are always written,
  // while the rollout counters stay absent until the controller reports them.
  status: Schema.optional(
    Schema.Struct({
      collisionCount: Schema.optional(Count),
      conditions: Schema.optional(Schema.Array(DaemonSetCondition)),
      currentNumberScheduled: Count,
      desiredNumberScheduled: Count,
      numberAvailable: Schema.optional(Count),
      numberMisscheduled: Count,
      numberReady: Count,
      numberUnavailable: Schema.optional(Count),
      observedGeneration: Schema.optional(Generation),
      updatedNumberScheduled: Schema.optional(Count),
    })
  ),
});
export type DaemonSet = typeof DaemonSet.Type;
