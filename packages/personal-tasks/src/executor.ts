import { Effect } from "effect";

import { defaultModelBudgetPolicy, readCost } from "./budget.ts";
import type {
  CostMeter,
  ModelBudgetPolicy,
  ModelSpend,
  SpendRequest,
} from "./budget.ts";
import type { StepKey } from "./store-steps.ts";
import { PersonalTaskStore } from "./store.ts";
import type { PersonalTaskStoreShape } from "./store.ts";
import type { EvidenceRef } from "./types.ts";

export interface BoundedStepInput extends StepKey {
  readonly retrySafe: boolean;
  readonly model?: {
    readonly policy?: ModelBudgetPolicy;
    readonly meter: CostMeter;
    readonly request: SpendRequest;
  };
}

export type StepResult =
  | { readonly status: "succeeded"; readonly evidenceRef?: EvidenceRef }
  | {
      readonly status: "retryable_failure" | "ambiguous";
      readonly reason: string;
      readonly evidenceRef?: EvidenceRef;
    }
  | { readonly status: "killed" };

type CompletedStep = Exclude<StepResult, { readonly status: "killed" }>;

const costIssue = (reserved: number | null, actual: number | null) => {
  if (reserved === null) {
    return;
  }
  if (actual === null) {
    return "UnknownCostError";
  }
  return actual > reserved ? "BudgetExceededError" : undefined;
};

const outcomeStatus = (
  result: CompletedStep,
  meterReason: string | undefined
) => {
  if (result.status === "ambiguous" || meterReason !== undefined) {
    return "ambiguous";
  }
  return result.status === "succeeded" ? "succeeded" : "failed";
};

const manualReviewReason = (
  result: CompletedStep,
  meterReason: string | undefined,
  retrySafe: boolean,
  retryExhausted: boolean
) => {
  if (result.status === "ambiguous") {
    return result.reason;
  }
  if (meterReason !== undefined) {
    return meterReason;
  }
  if (result.status === "retryable_failure") {
    if (!retrySafe) {
      return result.reason;
    }
    if (retryExhausted) {
      return "RetryCapExceededError";
    }
  }
};

const settleAttempt = (
  store: PersonalTaskStoreShape,
  key: StepKey & { readonly retrySafe: boolean },
  starting: Effect.Success<
    ReturnType<PersonalTaskStoreShape["recordStepStart"]>
  >,
  model: ModelSpend | undefined,
  result: CompletedStep,
  attemptNumber: number
) =>
  Effect.gen(function* () {
    const actual =
      model === undefined
        ? null
        : yield* readCost(() =>
            model.meter.meterActualCostMicroUsd(model.request)
          ).pipe(
            Effect.catchTag("UnknownCostError", () => Effect.succeed(null))
          );
    const meterReason = costIssue(starting.reservationMicroUsd, actual);
    const blockReason = manualReviewReason(
      result,
      meterReason,
      key.retrySafe,
      attemptNumber > starting.task.maxStepRetries
    );
    return yield* store.recordStepOutcome({
      ...key,
      costMicroUsd: actual,
      errorReason:
        result.status === "succeeded" ? (meterReason ?? null) : result.reason,
      evidenceRef: result.evidenceRef ?? null,
      expectedRevision: starting.task.revision,
      status: outcomeStatus(result, meterReason),
      ...(blockReason === undefined ? {} : { blockReason, escalate: true }),
    });
  });

export const executeBoundedStep = <R>(
  input: BoundedStepInput,
  run: (attempt: {
    readonly number: number;
    readonly idempotencyKey: string;
  }) => Effect.Effect<StepResult, never, R>
) =>
  Effect.gen(function* () {
    const store = yield* PersonalTaskStore;
    const { model: modelInput, ...step } = input;
    const model =
      modelInput === undefined
        ? undefined
        : {
            ...modelInput,
            policy: modelInput.policy ?? defaultModelBudgetPolicy,
          };
    let { expectedRevision } = input;
    while (true) {
      const key = { ...step, expectedRevision };
      const starting = yield* store
        .recordStepStart({
          ...key,
          ...(model === undefined ? {} : { model }),
        })
        .pipe(
          Effect.catchTags({
            BudgetExceededError: ({ _tag }) => Effect.succeed(_tag),
            DisallowedAdapterError: ({ _tag }) => Effect.succeed(_tag),
            RetryCapExceededError: ({ _tag }) => Effect.succeed(_tag),
            UnknownCostError: ({ _tag }) => Effect.succeed(_tag),
          })
        );
      if (typeof starting === "string") {
        const task = yield* store.blockTask({
          ...key,
          escalate: true,
          reason: starting,
        });
        return { status: "blocked", task } as const;
      }
      if (starting.alreadySucceeded) {
        return { status: "already_succeeded", task: starting.task } as const;
      }
      const attemptNumber = starting.task.stepAttempts.filter(
        (attempt) => attempt.idempotencyKey === key.idempotencyKey
      ).length;
      const result = yield* run({
        idempotencyKey: key.idempotencyKey,
        number: attemptNumber,
      });
      if (result.status === "killed") {
        return { status: "killed", task: starting.task } as const;
      }
      const task = yield* settleAttempt(
        store,
        key,
        starting,
        model,
        result,
        attemptNumber
      );
      if (task.state === "blocked") {
        return { status: "blocked", task } as const;
      }
      if (result.status === "succeeded") {
        return { status: "succeeded", task } as const;
      }
      expectedRevision = task.revision;
    }
  });
