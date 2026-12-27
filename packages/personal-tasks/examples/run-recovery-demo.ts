import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";

import {
  executeBoundedStep,
  makeFilePersonalTaskStore,
  PersonalTaskStore,
} from "../src/index.ts";

const directory = await mkdtemp(path.join(tmpdir(), "personal-task-demo-"));
const run = Effect.runPromise;
// slop: the CLI owns and removes its temporary directory
try {
  const file = path.join(directory, "tasks.json");
  let now = new Date("2025-01-01T00:00:00Z").valueOf();
  const clock = () => now;
  const owner = "fixture-owner";
  const firstStore = makeFilePersonalTaskStore(file, clock);
  const task = await run(
    firstStore.createTask({
      idempotencyKey: "report",
      maxStepRetries: 1,
      owner,
      sourceProvenance: { kind: "manual", sourceId: "fixture" },
      title: "Verify a synthetic report",
    })
  );
  const key = { owner, taskId: task.id };
  const first = await run(
    firstStore.claimTask({ ...key, claimantId: "first", leaseDurationMs: 1000 })
  );
  assert.ok(first.activeClaim);
  const step = {
    ...key,
    claimToken: first.activeClaim.claimToken,
    expectedRevision: first.revision,
    idempotencyKey: "check:report",
    retrySafe: true,
    stepId: "check",
  };
  const killed = await run(
    executeBoundedStep(step, () => Effect.succeed({ status: "killed" })).pipe(
      Effect.provideService(PersonalTaskStore, firstStore)
    )
  );
  assert.equal(killed.status, "killed");
  now += 1000;

  const restarted = makeFilePersonalTaskStore(file, clock);
  const [recovered] = await run(restarted.recoverExpiredClaims({ owner }));
  assert.equal(recovered?.state, "pending");
  const second = await run(
    restarted.claimTask({ ...key, claimantId: "second", leaseDurationMs: 1000 })
  );
  assert.ok(second.activeClaim);
  const stale = await run(
    restarted
      .recordStepOutcome({
        ...step,
        costMicroUsd: null,
        errorReason: null,
        evidenceRef: null,
        expectedRevision: killed.task.revision,
        status: "succeeded",
      })
      .pipe(Effect.flip)
  );
  assert.equal(stale._tag, "StaleClaimError");
  const claim = {
    ...step,
    claimToken: second.activeClaim.claimToken,
    expectedRevision: second.revision,
  };
  const resumed = await run(
    executeBoundedStep(claim, () =>
      Effect.succeed({
        evidenceRef: {
          digest: "fixture-digest",
          id: "fixture-report",
          kind: "report",
          recordedAt: new Date(now).toISOString(),
          uri: "fixture:report",
        },
        status: "succeeded",
      })
    ).pipe(Effect.provideService(PersonalTaskStore, restarted))
  );
  const verified = await run(
    restarted.verifyTask({ ...claim, expectedRevision: resumed.task.revision })
  );
  assert.equal(verified.state, "verified");
  process.stdout.write(
    "Recovered an interrupted step, rejected the stale claimant, and verified with synthetic evidence.\n"
  );
} finally {
  await rm(directory, { force: true, recursive: true });
}
