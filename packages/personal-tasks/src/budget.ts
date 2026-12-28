import { Effect } from "effect";

import {
  BudgetExceededError,
  DisallowedAdapterError,
  UnknownCostError,
} from "./errors.ts";
import type { EscalationRequest, PersonalTask, StepAttempt } from "./types.ts";

export const DEFAULT_MODEL_BUDGET_MICRO_USD = 0;

export interface ModelBudgetPolicy {
  readonly allowlistedAdapters: readonly string[];
  readonly perJobCapMicroUsd: number;
  readonly periodCapMicroUsd: number;
}

export const defaultModelBudgetPolicy: ModelBudgetPolicy = {
  allowlistedAdapters: [],
  perJobCapMicroUsd: DEFAULT_MODEL_BUDGET_MICRO_USD,
  periodCapMicroUsd: DEFAULT_MODEL_BUDGET_MICRO_USD,
};

export type CostQuote =
  | { readonly known: true; readonly costMicroUsd: number }
  | { readonly known: false };

export interface SpendRequest {
  readonly adapterId: string;
  readonly ownerApproved: boolean;
}

export interface CostMeter {
  readonly estimateCostMicroUsd: (request: SpendRequest) => CostQuote;
  readonly meterActualCostMicroUsd: (request: SpendRequest) => CostQuote;
}

export interface BudgetState {
  readonly jobCostMicroUsd: number;
  readonly periodCostMicroUsd: number;
}

export const isKnownCost = (amount: number) =>
  Number.isSafeInteger(amount) && amount >= 0;

export const readCost = (measure: () => CostQuote) =>
  Effect.try({
    catch: () => new UnknownCostError(),
    try: measure,
  }).pipe(
    Effect.flatMap((quote) =>
      quote.known && isKnownCost(quote.costMicroUsd)
        ? Effect.succeed(quote.costMicroUsd)
        : Effect.fail(new UnknownCostError())
    )
  );

export const authorizeModelSpend = (
  policy: ModelBudgetPolicy,
  meter: CostMeter,
  state: BudgetState,
  request: SpendRequest
) =>
  Effect.gen(function* () {
    if (
      !request.ownerApproved ||
      !policy.allowlistedAdapters.includes(request.adapterId)
    ) {
      return yield* new DisallowedAdapterError();
    }
    const cost = yield* readCost(() => meter.estimateCostMicroUsd(request));
    if (
      !isKnownCost(policy.perJobCapMicroUsd) ||
      !isKnownCost(policy.periodCapMicroUsd) ||
      !isKnownCost(state.jobCostMicroUsd) ||
      !isKnownCost(state.periodCostMicroUsd) ||
      cost > policy.perJobCapMicroUsd - state.jobCostMicroUsd ||
      cost > policy.periodCapMicroUsd - state.periodCostMicroUsd
    ) {
      return yield* new BudgetExceededError();
    }
    return cost;
  });

export interface ModelSpend {
  readonly policy: ModelBudgetPolicy;
  readonly meter: CostMeter;
  readonly request: SpendRequest;
}

export const computeCostPerVerifiedSuccess = (
  attempts: readonly Pick<StepAttempt, "costMicroUsd">[],
  verifiedSuccesses: number
) => {
  const totalAttemptCostMicroUsd = attempts.reduce(
    (total, attempt) => total + (attempt.costMicroUsd ?? 0),
    0
  );
  if (verifiedSuccesses === 0) {
    return {
      reason: "zero_verified_successes",
      status: "unavailable",
      totalAttemptCostMicroUsd,
      verifiedSuccesses,
    } as const;
  }
  return {
    costPerVerifiedSuccessMicroUsd:
      totalAttemptCostMicroUsd / verifiedSuccesses,
    status: "available",
    totalAttemptCostMicroUsd,
    verifiedSuccesses,
  } as const;
};

export const buildManualEscalation = ({
  task,
  reason,
  now,
}: {
  readonly task: PersonalTask;
  readonly reason: string;
  readonly now: string;
}): EscalationRequest => ({
  evidenceRefs: task.evidenceRefs,
  owner: task.owner,
  reason,
  requestedAt: now,
  taskId: task.id,
});
