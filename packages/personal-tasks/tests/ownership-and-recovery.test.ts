// @effect-diagnostics asyncFunction:off -- exercises concurrent callers and Node file handles
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { expect, test, vi } from "vitest";

import {
  makeFilePersonalTaskStore,
  makeInMemoryPersonalTaskStore,
} from "../src/index.ts";
import {
  claimKey,
  claimTask,
  evidence,
  execute,
  now,
  owner,
  stepKey,
  taskInput,
} from "./fixture.ts";

const run = Effect.runPromise;

const withFile = async (check: (path: string) => Promise<void>) => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "fixture-personal-tasks-")
  );
  // slop: the fixture owns and removes its temporary directory
  try {
    await check(path.join(directory, "tasks.json"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

test("verification needs valid evidence and a commitment confirmed by the same owner", async () => {
  const store = makeInMemoryPersonalTaskStore(() => now);
  const task = await run(
    store.createTask({
      ...taskInput,
      proposedCommitments: [
        { id: "fixture-proposal", summary: "Review synthetic report" },
      ],
    })
  );
  const claimed = await claimTask(store, task);
  expect(claimed).toMatchObject({ state: "running", revision: 1 });
  await expect(run(store.verifyTask(claimKey(claimed)))).rejects.toMatchObject({
    _tag: "MissingEvidenceError",
  });
  await expect(
    run(
      store.verifyTask({
        ...claimKey(claimed),
        evidenceRef: { ...evidence, digest: "" },
      })
    )
  ).rejects.toMatchObject({ _tag: "InvalidTaskInputError" });
  await expect(
    run(store.verifyTask({ ...claimKey(claimed), evidenceRef: evidence }))
  ).rejects.toMatchObject({ _tag: "UnconfirmedCommitmentError" });
  const confirmation = {
    owner,
    taskId: task.id,
    commitmentId: "fixture-proposal",
  };
  await expect(
    run(store.confirmCommitment({ ...confirmation, owner: "other-fixture" }))
  ).rejects.toMatchObject({ _tag: "TaskNotFoundError" });
  const confirmed = await run(store.confirmCommitment(confirmation));
  expect(confirmed.proposedCommitments[0]).toMatchObject({
    confirmedByOwner: true,
    confirmedAt: new Date(now).toISOString(),
  });
  expect(await run(store.confirmCommitment(confirmation))).toEqual(confirmed);
  await expect(
    run(store.verifyTask({ ...claimKey(claimed), evidenceRef: evidence }))
  ).rejects.toMatchObject({ _tag: "StaleRevisionError" });
  expect(
    await run(
      store.verifyTask({ ...claimKey(confirmed), evidenceRef: evidence })
    )
  ).toMatchObject({
    state: "verified",
    evidenceRefs: [evidence],
    activeClaim: null,
    revision: 3,
  });
  await expect(claimTask(store, task)).rejects.toMatchObject({
    _tag: "ClaimConflictError",
  });
});

test("two file-backed claimant handles race and exactly one wins", () =>
  withFile(async (file) => {
    const first = makeFilePersonalTaskStore(file, () => now);
    const second = makeFilePersonalTaskStore(file, () => now);
    const task = await run(first.createTask(taskInput));
    const input = {
      owner,
      taskId: task.id,
      expectedRevision: task.revision,
      leaseDurationMs: 1000,
    };
    const results = await Promise.allSettled([
      run(first.claimTask({ ...input, claimantId: "fixture-a" })),
      run(second.claimTask({ ...input, claimantId: "fixture-b" })),
    ]);
    const winner = results.find((result) => result.status === "fulfilled");
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toEqual([
      expect.objectContaining({
        reason: expect.objectContaining({ _tag: "ClaimConflictError" }),
      }),
    ]);
    expect(await run(second.getTask(owner, task.id))).toEqual(winner?.value);
  }));

test("reopens after a killed claimant, rejects stale completion, and does not repeat a successful action", () =>
  withFile(async (file) => {
    let time = now;
    const clock = () => time;
    let store = makeFilePersonalTaskStore(file, clock);
    const first = await claimTask(
      store,
      await run(store.createTask(taskInput))
    );
    const finished = await execute(store, stepKey(first, "finished"), () => ({
      status: "succeeded",
      evidenceRef: evidence,
    }));
    const killed = await execute(
      store,
      stepKey(finished.task, "interrupted"),
      () => ({ status: "killed" })
    );
    expect(killed).toMatchObject({
      status: "killed",
      task: { state: "running" },
    });
    const completion = {
      ...stepKey(killed.task, "interrupted"),
      status: "succeeded" as const,
      costMicroUsd: null,
      errorReason: null,
      evidenceRef: null,
    };

    time += 1000;
    store = makeFilePersonalTaskStore(file, clock);
    await expect(
      run(store.recordStepOutcome(completion))
    ).rejects.toMatchObject({ _tag: "StaleClaimError" });
    expect(
      await run(store.recoverExpiredClaims({ owner: "other-fixture" }))
    ).toEqual([]);
    const recovered = await run(store.recoverExpiredClaims({ owner }));
    expect(recovered).toMatchObject([
      {
        state: "pending",
        activeClaim: null,
        stepAttempts: [
          { status: "succeeded" },
          { status: "failed", errorReason: "claimant_lost_mid_step" },
        ],
      },
    ]);
    expect(await run(store.recoverExpiredClaims({ owner }))).toEqual([]);
    const second = await claimTask(store, first);
    await expect(
      run(store.recordStepOutcome(completion))
    ).rejects.toMatchObject({ _tag: "StaleClaimError" });
    const skip = vi.fn(() => ({ status: "killed" as const }));
    expect(
      await execute(store, stepKey(second, "finished"), skip)
    ).toMatchObject({
      status: "already_succeeded",
      task: second,
    });
    expect(skip).not.toHaveBeenCalled();
    const resumed = await execute(
      store,
      stepKey(second, "interrupted"),
      () => ({
        status: "succeeded",
      })
    );
    expect(resumed.task.stepAttempts.map((attempt) => attempt.status)).toEqual([
      "succeeded",
      "failed",
      "succeeded",
    ]);
    expect(await run(store.verifyTask(claimKey(resumed.task)))).toMatchObject({
      state: "verified",
      evidenceRefs: [evidence],
    });
  }));

test("retries once within the cap and blocks on exhaustion", async () => {
  const store = makeInMemoryPersonalTaskStore(() => now);
  const retry = {
    status: "retryable_failure",
    reason: "fixture_retry",
  } as const;
  const task = await claimTask(store, await run(store.createTask(taskInput)));
  const succeed = vi
    .fn()
    .mockReturnValueOnce(retry)
    .mockReturnValueOnce({ status: "succeeded" });
  expect(await execute(store, stepKey(task), succeed)).toMatchObject({
    status: "succeeded",
  });
  expect(succeed).toHaveBeenCalledTimes(2);
  const failing = await claimTask(
    store,
    await run(store.createTask({ ...taskInput, idempotencyKey: "fixture-cap" }))
  );
  const fail = vi.fn(() => retry);
  expect(await execute(store, stepKey(failing), fail)).toMatchObject({
    status: "blocked",
    task: {
      state: "blocked",
      blockedReason: "RetryCapExceededError",
      activeClaim: null,
    },
  });
  expect(fail).toHaveBeenCalledTimes(2);
});

test("ambiguous outcomes and interrupted non-idempotent steps persist their review reasons", () =>
  withFile(async (file) => {
    let time = now;
    let store = makeFilePersonalTaskStore(file, () => time);
    const first = await claimTask(
      store,
      await run(store.createTask(taskInput))
    );
    const ambiguous = vi.fn(
      () =>
        ({
          status: "ambiguous",
          reason: "fixture_ambiguous",
          evidenceRef: evidence,
        }) as const
    );
    expect(await execute(store, stepKey(first), ambiguous)).toMatchObject({
      status: "blocked",
    });
    expect(ambiguous).toHaveBeenCalledTimes(1);
    const second = await claimTask(
      store,
      await run(
        store.createTask({ ...taskInput, idempotencyKey: "fixture-unsafe" })
      )
    );
    await execute(store, { ...stepKey(second), retrySafe: false }, () => ({
      status: "killed",
    }));
    time += 1000;
    store = makeFilePersonalTaskStore(file, () => time);
    const [recovered] = await run(store.recoverExpiredClaims({ owner }));
    expect(recovered).toMatchObject({
      state: "blocked",
      blockedReason: "claimant_lost_mid_step",
      stepAttempts: [{ status: "ambiguous" }],
    });
    expect(await run(store.getTask(owner, first.id))).toMatchObject({
      state: "blocked",
      blockedReason: "fixture_ambiguous",
      escalation: { owner, evidenceRefs: [evidence] },
    });
    await expect(claimTask(store, first)).rejects.toMatchObject({
      _tag: "ClaimConflictError",
    });
  }));

test("a malformed snapshot fails closed without replacing or echoing its contents", () =>
  withFile(async (file) => {
    const malformed = "fixture-invalid-snapshot";
    await writeFile(file, malformed);
    const store = makeFilePersonalTaskStore(file, () => now);
    const error = await run(store.createTask(taskInput).pipe(Effect.flip));
    expect(error._tag).toBe("PersistenceError");
    expect(String(error)).not.toContain(malformed);
    expect(await readFile(file, "utf-8")).toBe(malformed);
  }));
