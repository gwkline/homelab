import type { AuditEntry } from "@homelab/api/actions";
import type {
  ReleaseChange,
  ReleaseResult,
  TrainingData,
  TrainingRun,
} from "@homelab/api/training";
import { Clock, Effect, Layer } from "effect";

import { TrainingSource } from "./training-source.ts";

type Available = Extract<TrainingData, { _tag: "available" }>;

const emailMetrics = (f1: number, archive: number, accuracy: number) =>
  [
    { better: "higher", name: "respond F1", value: f1 },
    { better: "higher", name: "archive F1", value: archive },
    { better: "higher", name: "accuracy", value: accuracy },
  ] as const;
const voiceMetrics = (email: number, text: number, loss: number) =>
  [
    { better: "higher", name: "email judge score", value: email },
    { better: "higher", name: "text judge score", value: text },
    { better: "lower", name: "validation loss", value: loss },
  ] as const;
const curve = (train: readonly number[], validation: readonly number[]) =>
  train.map((value, index) => ({
    step: (index + 1) * 40,
    train: value,
    validation: validation[index] ?? value,
  }));

const runs: readonly TrainingRun[] = [
  {
    dataset: "email corpus v3 · 373 held-out",
    gate: "passed",
    id: "email-v4",
    loss: curve([1.12, 0.74, 0.52, 0.41, 0.35], [1.18, 0.83, 0.66, 0.6, 0.58]),
    metrics: emailMetrics(0.566, 0.967, 0.938),
    model: "email-classifier",
    startedAt: "2026-12-21T02:00:00Z",
    state: "completed",
    version: "fixture-v4",
  },
  {
    dataset: "email corpus v3 + operator corrections",
    gate: "passed",
    id: "email-v5",
    loss: curve([1.05, 0.66, 0.45, 0.33, 0.27], [1.1, 0.76, 0.59, 0.51, 0.49]),
    metrics: emailMetrics(0.612, 0.971, 0.946),
    model: "email-classifier",
    startedAt: "2026-12-22T02:00:00Z",
    state: "completed",
    version: "fixture-v5",
  },
  {
    dataset: "voice corpus v8 · frozen holdout",
    gate: "passed",
    id: "voice-v3",
    loss: curve([2.1, 1.82, 1.66, 1.57, 1.51], [2.14, 1.9, 1.76, 1.71, 1.7]),
    metrics: voiceMetrics(2.57, 3.88, 1.7),
    model: "gavin-voice",
    startedAt: "2026-12-18T01:00:00Z",
    state: "completed",
    version: "v3 keeper",
  },
  {
    dataset: "voice corpus v9 · frozen holdout",
    gate: "failed",
    id: "voice-v9",
    loss: curve([2.05, 1.7, 1.49, 1.35, 1.22], [2.12, 1.86, 1.77, 1.8, 1.91]),
    metrics: voiceMetrics(2.88, 3.38, 1.91),
    model: "gavin-voice",
    startedAt: "2026-12-22T01:00:00Z",
    state: "completed",
    version: "v9 rank-32",
  },
];

const initial: Available = {
  _tag: "available",
  history: [],
  queue: [
    {
      confidence: 0.41,
      from: "Sam Rivera <sam@example.test>",
      id: "queue-1",
      predictedLabel: "archive",
      snippet: "Are you still on for Thursday? Need a yes or no by tonight.",
      subject: "Thursday dinner",
    },
    {
      confidence: 0.48,
      from: "Build Bot <builds@example.test>",
      id: "queue-2",
      predictedLabel: "respond",
      snippet: "Nightly build 1842 finished successfully. No action needed.",
      subject: "Nightly build passed",
    },
    {
      confidence: 0.55,
      from: "Library <notices@example.test>",
      id: "queue-3",
      predictedLabel: "mark-read",
      snippet: "Your hold is ready for pickup through Saturday.",
      subject: "Hold available",
    },
  ],
  releases: [
    {
      model: "email-classifier",
      previousRunId: null,
      servingRunId: "email-v4",
    },
    { model: "gavin-voice", previousRunId: null, servingRunId: "voice-v3" },
  ],
  runs,
  samples: [
    {
      id: "dinner",
      input: "Reply to this text: “Dinner on Thursday?”",
      output: "Yeah I can do Thursday, what time works for you?",
      runId: "voice-v3",
    },
    {
      id: "dinner",
      input: "Reply to this text: “Dinner on Thursday?”",
      output: "Yes, Thursday works great for me. What time were you thinking?",
      runId: "voice-v9",
    },
    {
      id: "late",
      input: "Text Grace that I’m running 15 minutes late.",
      output: "Running like 15 min late, sorry!",
      runId: "voice-v3",
    },
    {
      id: "late",
      input: "Text Grace that I’m running 15 minutes late.",
      output: "Hey Grace, running about 15 minutes late, sorry!",
      runId: "voice-v9",
    },
    {
      id: "thursday",
      input: "Thursday dinner · Are you still on for Thursday?",
      output: "archive",
      runId: "email-v4",
    },
    {
      id: "thursday",
      input: "Thursday dinner · Are you still on for Thursday?",
      output: "respond",
      runId: "email-v5",
    },
  ],
};

export const makeTrainingFixture = (audit: AuditEntry[] = []) => {
  let data = initial;
  const change = (
    actor: string,
    { action, expectedServingRunId, model, runId }: ReleaseChange,
    at: string
  ): ReleaseResult => {
    const release = data.releases.find((item) => item.model === model);
    if (release?.servingRunId !== expectedServingRunId) {
      return "conflict";
    }
    const run = data.runs.find(
      (item) => item.id === runId && item.model === model
    );
    const eligible =
      action === "rollback"
        ? runId === release.previousRunId
        : runId !== release.servingRunId &&
          run?.state === "completed" &&
          run.gate === "passed";
    if (run === undefined || !eligible) {
      return "not-eligible";
    }
    const next = {
      model,
      previousRunId: action === "promote" ? release.servingRunId : null,
      servingRunId: runId,
    };
    const entry = {
      action: action === "promote" ? "PromoteModel" : "RollbackModel",
      actor,
      at,
      id: `model-release-${data.history.length + 1}`,
      model,
      version: run.version,
    } as const;
    audit.unshift(
      { ...entry, phase: "succeeded" },
      { ...entry, phase: "requested" }
    );
    data = {
      ...data,
      history: [
        { action, actor, at, model, version: run.version },
        ...data.history,
      ],
      releases: data.releases.map((item) =>
        item.model === model ? next : item
      ),
    };
    return "applied";
  };
  return TrainingSource.of({
    change: (actor, request) =>
      Effect.map(Clock.currentTimeMillis, (now) =>
        change(actor, request, new Date(now).toISOString())
      ),
    read: Effect.sync(() => data),
  });
};

export const trainingFixture = (audit: AuditEntry[]) =>
  Layer.sync(TrainingSource, () => makeTrainingFixture(audit));
