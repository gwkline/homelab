import assert from "node:assert/strict";

import { Effect } from "effect";

import { executeBoundedStep, PersonalTaskStore } from "../src/index.ts";
import type {
  BoundedStepInput,
  PersonalTask,
  PersonalTaskStoreShape,
  StepResult,
} from "../src/index.ts";

export const owner = "fixture-owner";
export const now = new Date("2026-01-01T00:00:00Z").valueOf();
export const evidence = {
  id: "fixture-proof",
  kind: "report",
  uri: "fixture:proof",
  digest: "fixture-digest",
  recordedAt: new Date(now).toISOString(),
};
export const taskInput = {
  owner,
  sourceProvenance: { kind: "manual", sourceId: "fixture" },
  title: "Synthetic task",
  deadline: "2026-01-02T00:00:00.000Z",
  idempotencyKey: "fixture-task",
  maxStepRetries: 1,
};

const run = Effect.runPromise;

export const claimTask = (store: PersonalTaskStoreShape, task: PersonalTask) =>
  run(
    store.claimTask({
      owner: task.owner,
      taskId: task.id,
      claimantId: "fixture-claimant",
      leaseDurationMs: 1000,
    })
  );

export const claimKey = (task: PersonalTask) => {
  assert.ok(task.activeClaim);
  return {
    owner: task.owner,
    taskId: task.id,
    claimToken: task.activeClaim.claimToken,
    expectedRevision: task.revision,
  };
};

export const stepKey = (task: PersonalTask, name = "fixture-step") => ({
  ...claimKey(task),
  stepId: name,
  idempotencyKey: `fixture:${name}`,
  retrySafe: true,
});

export const execute = (
  store: PersonalTaskStoreShape,
  key: BoundedStepInput,
  handler: () => StepResult
) =>
  run(
    executeBoundedStep(key, () => Effect.sync(handler)).pipe(
      Effect.provideService(PersonalTaskStore, store)
    )
  );
