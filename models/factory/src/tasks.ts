import { Schema } from "effect";

import { TaskSpecSchema } from "./specs.ts";
import type { TaskId, TaskSpec } from "./specs.ts";

const validate = Schema.decodeUnknownSync(TaskSpecSchema);

interface TaskDefinition {
  readonly id: TaskId;
  readonly description: string;
  readonly training: string;
  readonly rolling: string;
  readonly labelRules: TaskSpec["labelRules"];
  readonly hardware: TaskSpec["hardware"];
  readonly metric: string;
  readonly kind: TaskSpec["rollingGates"][number]["kind"];
  readonly minLowerBound: number;
}

const define = (definition: TaskDefinition): TaskSpec => {
  const {
    id,
    description,
    training,
    rolling,
    labelRules,
    hardware,
    metric,
    kind,
    minLowerBound,
  } = definition;
  const holdout = `${id}-holdout-v1`;
  const gate = { kind, metric, minLowerBound, minSamples: 30 };
  return validate({
    baselineComparison: { metric, minDelta: -0.05 },
    description,
    frozenGates: [
      {
        ...gate,
        from: Date.UTC(2026, 0, 1),
        holdout,
        through: Date.UTC(2026, 5, 30, 23, 59, 59, 999),
      },
    ],
    hardware,
    id,
    labelRules,
    registry: {
      lineage: ["datasetDigest", "specDigest", "gitSha"],
      namespace: `personal-models/${id}`,
      visibility: "private",
    },
    rollingGates: [{ ...gate, windowHours: 14 * 24 }],
    rollout: {
      canary: { minHours: 168, minSamples: 50 },
      shadow: { minHours: 72, minSamples: 30 },
      stages: ["shadow", "canary", "promote"],
    },
    sources: [
      { id: "training", location: training, purpose: "training" },
      {
        id: holdout,
        location: `private://holdouts/${holdout}`,
        purpose: "frozen",
      },
      { id: "outcomes", location: rolling, purpose: "rolling" },
    ],
  });
};

export const taskSpecs: Readonly<Record<TaskId, TaskSpec>> = {
  "email-classifier": define({
    description: "Predict how Gavin will handle inbound mail.",
    hardware: { backend: "cuda", minMemoryGb: 8 },
    id: "email-classifier",
    kind: "proportion",
    labelRules: [
      {
        label: "respond",
        rule: "A human reply was observed in the thread within the outcome window.",
      },
      {
        label: "archive",
        rule: "The message was human-archived without a reply by the end of the window.",
      },
      {
        label: "mark-read",
        rule: "The message was read, still in the inbox, and unanswered at the end of the window.",
      },
    ],
    metric: "respond-recall",
    minLowerBound: 0.8,
    rolling: "postgres://model_outcomes",
    training: "postgres://model_outcomes",
  }),
  "gavin-review": define({
    description: "Review changes against Gavin's review rubric.",
    hardware: { backend: "mlx", minMemoryGb: 24 },
    id: "gavin-review",
    kind: "bounded-mean",
    labelRules: [
      {
        label: "rubric-score",
        rule: "Score findings against adjudicated review criteria on a 0–1 scale.",
      },
    ],
    metric: "rubric-score",
    minLowerBound: 0.65,
    rolling: "private://reviews/adjudicated-findings",
    training: "private://reviews/human-reviewed-changes",
  }),
  "gavin-voice": define({
    description: "Draft replies in Gavin's voice.",
    hardware: { backend: "mlx", minMemoryGb: 24 },
    id: "gavin-voice",
    kind: "proportion",
    labelRules: [
      { label: "chosen", rule: "Use the final human-edited draft." },
      {
        label: "rejected",
        rule: "Use the original model draft for substantive edits only.",
      },
    ],
    metric: "draft-accepted",
    minLowerBound: 0.7,
    rolling: "postgres://model_draft_edits",
    training: "private://mail/approved-replies",
  }),
};
