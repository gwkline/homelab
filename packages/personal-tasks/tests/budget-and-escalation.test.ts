// @effect-diagnostics asyncFunction:off -- exercises concurrent Promise-facing callers
import { Effect } from "effect";
import { expect, test, vi } from "vitest";

import {
  computeCostPerVerifiedSuccess,
  DEFAULT_MODEL_BUDGET_MICRO_USD,
  defaultModelBudgetPolicy,
  makeInMemoryPersonalTaskStore,
} from "../src/index.ts";
import type { CostQuote, ModelBudgetPolicy } from "../src/index.ts";
import {
  claimTask,
  evidence,
  execute,
  now,
  owner,
  stepKey,
  taskInput,
} from "./fixture.ts";

const run = Effect.runPromise;
const adapterId = "fixture-low-cost";
const request = { adapterId, ownerApproved: true };
const policy: ModelBudgetPolicy = {
  allowlistedAdapters: [adapterId],
  perJobCapMicroUsd: 10,
  periodCapMicroUsd: 20,
};
const quote = (costMicroUsd: number): CostQuote => ({
  known: true,
  costMicroUsd,
});
const meter = (estimated = quote(4), actual = quote(3)) => ({
  estimateCostMicroUsd: vi.fn(() => estimated),
  meterActualCostMicroUsd: vi.fn(() => actual),
});
const success = () => ({ status: "succeeded", evidenceRef: evidence }) as const;

test("the default budget is zero and does not permit adapter calls", async () => {
  expect(DEFAULT_MODEL_BUDGET_MICRO_USD).toBe(0);
  expect(defaultModelBudgetPolicy).toEqual({
    allowlistedAdapters: [],
    perJobCapMicroUsd: 0,
    periodCapMicroUsd: 0,
  });
  const store = makeInMemoryPersonalTaskStore(() => now);
  const task = await claimTask(store, await run(store.createTask(taskInput)));
  const fake = meter();
  const handler = vi.fn(success);
  expect(
    await execute(
      store,
      { ...stepKey(task), model: { meter: fake, request } },
      handler
    )
  ).toMatchObject({
    status: "blocked",
    task: { blockedReason: "DisallowedAdapterError", stepAttempts: [] },
  });
  expect(fake.estimateCostMicroUsd).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
});

test.each([{ known: false } as const, quote(-1), quote(Number.NaN)])(
  "unknown or invalid estimates escalate without spending (%j)",
  async (estimate) => {
    const store = makeInMemoryPersonalTaskStore(() => now);
    const task = await claimTask(
      store,
      await run(store.createTask({ ...taskInput, evidenceRefs: [evidence] }))
    );
    const fake = meter(estimate);
    const handler = vi.fn(success);
    expect(
      await execute(
        store,
        { ...stepKey(task), model: { policy, meter: fake, request } },
        handler
      )
    ).toMatchObject({
      status: "blocked",
      task: {
        blockedReason: "UnknownCostError",
        stepAttempts: [],
        escalation: {
          taskId: task.id,
          owner,
          evidenceRefs: [evidence],
          reason: "UnknownCostError",
        },
      },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(fake.meterActualCostMicroUsd).not.toHaveBeenCalled();
  }
);

test("an otherwise eligible request still needs explicit owner approval", async () => {
  const store = makeInMemoryPersonalTaskStore(() => now);
  const task = await claimTask(store, await run(store.createTask(taskInput)));
  const handler = vi.fn(success);
  expect(
    await execute(
      store,
      {
        ...stepKey(task),
        model: {
          policy,
          meter: meter(),
          request: { ...request, ownerApproved: false },
        },
      },
      handler
    )
  ).toMatchObject({
    status: "blocked",
    task: { blockedReason: "DisallowedAdapterError" },
  });
  expect(handler).not.toHaveBeenCalled();
});

test("allowlisted attempts settle to actual cost, including a failure, and the per-job cap blocks a later step", async () => {
  const store = makeInMemoryPersonalTaskStore(() => now);
  const task = await claimTask(store, await run(store.createTask(taskInput)));
  const fake = meter();
  const model = { policy, meter: fake, request };
  const handler = vi
    .fn()
    .mockReturnValueOnce({
      status: "retryable_failure",
      reason: "fixture_retry",
    })
    .mockImplementation(success);
  const finished = await execute(store, { ...stepKey(task), model }, handler);
  expect(finished).toMatchObject({
    status: "succeeded",
    task: {
      stepAttempts: [
        { status: "failed", costMicroUsd: 3 },
        { status: "succeeded", costMicroUsd: 3 },
      ],
    },
  });
  expect(fake.estimateCostMicroUsd).toHaveBeenCalledTimes(2);
  expect(fake.meterActualCostMicroUsd).toHaveBeenCalledTimes(2);
  const denied = vi.fn(success);
  expect(
    await execute(
      store,
      {
        ...stepKey(finished.task, "another-step"),
        model: { ...model, meter: meter(quote(5)) },
      },
      denied
    )
  ).toMatchObject({
    status: "blocked",
    task: {
      blockedReason: "BudgetExceededError",
      escalation: { evidenceRefs: [evidence] },
    },
  });
  expect(denied).not.toHaveBeenCalled();
});

test("running reservations race across jobs; the period cap allows just one and resets next month", async () => {
  let time = now;
  const store = makeInMemoryPersonalTaskStore(() => time);
  const first = await claimTask(store, await run(store.createTask(taskInput)));
  const second = await claimTask(
    store,
    await run(
      store.createTask({
        ...taskInput,
        idempotencyKey: "second",
        evidenceRefs: [evidence],
      })
    )
  );
  const model = {
    policy: { ...policy, periodCapMicroUsd: 10 },
    meter: meter(quote(7), quote(7)),
    request,
  };
  const handler = vi.fn(() => ({ status: "killed" }) as const);
  const results = await Promise.all([
    execute(store, { ...stepKey(first), model }, handler),
    execute(store, { ...stepKey(second), model }, handler),
  ]);
  expect(handler).toHaveBeenCalledTimes(1);
  expect(results.map((result) => result.status).toSorted()).toEqual([
    "blocked",
    "killed",
  ]);
  expect(
    results.find((result) => result.status === "blocked")?.task.blockedReason
  ).toBe("BudgetExceededError");
  expect(
    results.find((result) => result.status === "killed")?.task.stepAttempts[0]
  ).toMatchObject({
    status: "running",
    modelReservationMicroUsd: 7,
    costMicroUsd: null,
  });
  time += 1000;
  expect(await run(store.recoverExpiredClaims({ owner }))).toHaveLength(1);
  const later = await claimTask(
    store,
    await run(
      store.createTask({
        ...taskInput,
        idempotencyKey: "later",
        evidenceRefs: [evidence],
      })
    )
  );
  expect(
    await execute(store, { ...stepKey(later), model }, success)
  ).toMatchObject({
    status: "blocked",
    task: {
      escalation: { evidenceRefs: [evidence], reason: "BudgetExceededError" },
    },
  });
  time = new Date("2026-02-01T00:00:00Z").valueOf();
  const nextMonth = await claimTask(
    store,
    await run(store.createTask({ ...taskInput, idempotencyKey: "new-month" }))
  );
  expect(
    await execute(store, { ...stepKey(nextMonth), model }, success)
  ).toMatchObject({ status: "succeeded" });
});

test.each([
  [{ known: false } as const, "UnknownCostError", null],
  [quote(5), "BudgetExceededError", 5],
] as const)(
  "blocks model reconciliation failures (%j)",
  async (actual, reason, amount) => {
    const store = makeInMemoryPersonalTaskStore(() => now);
    const task = await claimTask(store, await run(store.createTask(taskInput)));
    expect(
      await execute(
        store,
        {
          ...stepKey(task),
          model: { policy, meter: meter(quote(4), actual), request },
        },
        success
      )
    ).toMatchObject({
      status: "blocked",
      task: {
        blockedReason: reason,
        stepAttempts: [
          {
            status: "ambiguous",
            costMicroUsd: amount,
            modelReservationMicroUsd: 4,
          },
        ],
        escalation: { evidenceRefs: [evidence], reason },
      },
    });
  }
);

test("cost per verified success includes failed and ambiguous attempts, and zero successes is unavailable", () => {
  const attempts = [
    { status: "failed", costMicroUsd: 5 },
    { status: "ambiguous", costMicroUsd: 2 },
    { status: "succeeded", costMicroUsd: 3 },
    { status: "ambiguous", costMicroUsd: null },
  ];
  expect(computeCostPerVerifiedSuccess(attempts, 2)).toEqual({
    status: "available",
    costPerVerifiedSuccessMicroUsd: 5,
    totalAttemptCostMicroUsd: 10,
    verifiedSuccesses: 2,
  });
  expect(computeCostPerVerifiedSuccess(attempts, 0)).toEqual({
    status: "unavailable",
    reason: "zero_verified_successes",
    totalAttemptCostMicroUsd: 10,
    verifiedSuccesses: 0,
  });
  expect(computeCostPerVerifiedSuccess([], 0)).toMatchObject({
    status: "unavailable",
    totalAttemptCostMicroUsd: 0,
  });
});
