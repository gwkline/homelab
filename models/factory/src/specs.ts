import { Schema } from "effect";

export const TaskIdSchema = Schema.Literals([
  "gavin-voice",
  "email-classifier",
  "gavin-review",
]);
export const Backend = Schema.Literals(["mlx", "cuda"]);
export const NonEmpty = Schema.String.check(Schema.isMinLength(1));
export const Probability = Schema.Finite.check(
  Schema.isBetween({ maximum: 1, minimum: 0 })
);
export const EpochMs = Schema.Int.check(
  Schema.isBetween({ maximum: 8.64e15, minimum: 0 })
);
export const Positive = Schema.Finite.check(Schema.isGreaterThan(0));
const Samples = Schema.Int.check(Schema.isGreaterThanOrEqualTo(2));

export const HardwareSchema = Schema.Struct({
  backend: Backend,
  minMemoryGb: Positive,
});

const gateFields = {
  kind: Schema.Literals(["proportion", "bounded-mean"]),
  metric: NonEmpty,
  minLowerBound: Probability,
  minSamples: Samples,
};

const FrozenGate = Schema.Struct({
  ...gateFields,
  from: EpochMs,
  holdout: NonEmpty,
  through: EpochMs,
}).check(
  Schema.makeFilter(
    ({ from, through }) =>
      from < through || "Expected an ordered holdout window"
  )
);

const RollingGate = Schema.Struct({ ...gateFields, windowHours: Positive });

const StageRequirements = Schema.Struct({
  minHours: Positive,
  minSamples: Samples,
});

export const TaskSpecSchema = Schema.Struct({
  baselineComparison: Schema.Struct({
    metric: NonEmpty,
    minDelta: Schema.Finite.check(
      Schema.isBetween({ maximum: 1, minimum: -1 })
    ),
  }),
  description: NonEmpty,
  frozenGates: Schema.NonEmptyArray(FrozenGate),
  hardware: HardwareSchema,
  id: TaskIdSchema,
  labelRules: Schema.NonEmptyArray(
    Schema.Struct({ label: NonEmpty, rule: NonEmpty })
  ),
  registry: Schema.Struct({
    lineage: Schema.Tuple([
      Schema.Literal("datasetDigest"),
      Schema.Literal("specDigest"),
      Schema.Literal("gitSha"),
    ]),
    namespace: NonEmpty,
    visibility: Schema.Literal("private"),
  }),
  rollingGates: Schema.NonEmptyArray(RollingGate),
  rollout: Schema.Struct({
    canary: StageRequirements,
    shadow: StageRequirements,
    stages: Schema.Tuple([
      Schema.Literal("shadow"),
      Schema.Literal("canary"),
      Schema.Literal("promote"),
    ]),
  }),
  sources: Schema.NonEmptyArray(
    Schema.Struct({
      id: NonEmpty,
      location: NonEmpty,
      purpose: Schema.Literals(["training", "frozen", "rolling"]),
    })
  ),
}).check(
  Schema.makeFilter((spec) => {
    if (
      !spec.rollingGates.some(
        ({ metric }) => metric === spec.baselineComparison.metric
      )
    ) {
      return "Baseline metric must have a rolling gate";
    }
    return (
      spec.frozenGates.every(({ holdout }) =>
        spec.sources.some(
          ({ id, purpose }) => id === holdout && purpose === "frozen"
        )
      ) || "Each holdout must name a frozen source"
    );
  })
);

export type TaskId = typeof TaskIdSchema.Type;
export type TaskSpec = typeof TaskSpecSchema.Type;
export type Hardware = typeof HardwareSchema.Type;
export const decodeTaskSpec = Schema.decodeUnknownEffect(TaskSpecSchema);
