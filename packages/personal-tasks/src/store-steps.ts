import { Effect } from "effect";

import { authorizeModelSpend, isKnownCost } from "./budget.ts";
import type { ModelSpend } from "./budget.ts";
import {
  InvalidTaskInputError,
  InvalidTransitionError,
  RetryCapExceededError,
} from "./errors.ts";
import {
  blocked,
  checkClaim,
  expires,
  findTask,
  update,
  validateEvidence,
} from "./store-transaction.ts";
import type { ClaimKey, makeTransactions } from "./store-transaction.ts";
import type { EvidenceRef, PersonalTask, StepAttempt } from "./types.ts";

export interface StepKey extends ClaimKey {
  readonly stepId: string;
  readonly idempotencyKey: string;
}
interface StepStartInput extends StepKey {
  readonly retrySafe: boolean;
  readonly model?: ModelSpend;
}
interface StepOutcomeInput extends StepKey {
  readonly status: "succeeded" | "failed" | "ambiguous";
  readonly costMicroUsd: number | null;
  readonly errorReason: string | null;
  readonly evidenceRef: EvidenceRef | null;
  readonly blockReason?: string;
  readonly escalate?: boolean;
}
const budgetCharge = (attempt: StepAttempt) =>
  attempt.modelReservationMicroUsd === null
    ? 0
    : (attempt.costMicroUsd ?? attempt.modelReservationMicroUsd);
const sumCharges = (attempts: readonly StepAttempt[]) =>
  attempts.reduce((sum, attempt) => sum + budgetCharge(attempt), 0);

type Transactions = ReturnType<typeof makeTransactions>;

const recordStepOutcome = (
  mutate: Transactions["mutate"],
  input: StepOutcomeInput
) =>
  mutate(input, (task, now) =>
    Effect.gen(function* () {
      const claim = yield* checkClaim(task, input, now);
      const attempt = task.stepAttempts.find(
        (entry) => entry.status === "running"
      );
      if (
        claim.stepId !== input.stepId ||
        attempt === undefined ||
        attempt.stepId !== input.stepId ||
        attempt.idempotencyKey !== input.idempotencyKey
      ) {
        return yield* new InvalidTransitionError();
      }
      if (
        (input.costMicroUsd !== null && !isKnownCost(input.costMicroUsd)) ||
        (input.errorReason !== null && input.errorReason.trim() === "") ||
        input.blockReason?.trim() === ""
      ) {
        return yield* new InvalidTaskInputError();
      }
      const evidence = yield* validateEvidence(input.evidenceRef);
      const next = update(task, now, {
        activeClaim: { ...claim, stepId: null },
        evidenceRefs:
          evidence === null
            ? task.evidenceRefs
            : [...task.evidenceRefs, evidence],
        stepAttempts: task.stepAttempts.map((entry) =>
          entry === attempt
            ? {
                ...entry,
                costMicroUsd: input.costMicroUsd,
                errorReason: input.errorReason,
                evidenceRef: evidence,
                finishedAt: now,
                status: input.status,
              }
            : entry
        ),
      });
      const reason =
        input.blockReason ??
        (input.status === "ambiguous"
          ? (input.errorReason ?? "ambiguous_outcome")
          : undefined);
      return reason === undefined
        ? next
        : blocked(
            next,
            reason,
            now,
            input.escalate ?? input.status === "ambiguous"
          );
    })
  );

const recordStepStart = (
  transaction: Transactions["transaction"],
  input: StepStartInput
) =>
  transaction((records, now) =>
    Effect.gen(function* () {
      const task = yield* findTask(records, input);
      const claim = yield* checkClaim(task, input, now);
      if (claim.stepId !== null) {
        return yield* new InvalidTransitionError();
      }
      if (input.stepId.trim() === "" || input.idempotencyKey.trim() === "") {
        return yield* new InvalidTaskInputError();
      }
      const attempts = task.stepAttempts.filter(
        (attempt) => attempt.idempotencyKey === input.idempotencyKey
      );
      if (
        attempts.some(
          (attempt) =>
            attempt.stepId !== input.stepId ||
            attempt.retrySafe !== input.retrySafe
        ) ||
        task.stepAttempts.some(
          (attempt) =>
            attempt.stepId === input.stepId &&
            attempt.idempotencyKey !== input.idempotencyKey
        )
      ) {
        return yield* new InvalidTransitionError();
      }
      if (attempts.some((attempt) => attempt.status === "succeeded")) {
        return {
          value: {
            alreadySucceeded: true,
            reservationMicroUsd: null,
            task,
          },
        };
      }
      if (
        attempts.length > task.maxStepRetries ||
        (attempts.length > 0 && !input.retrySafe)
      ) {
        return yield* new RetryCapExceededError();
      }
      const reservation =
        input.model === undefined
          ? null
          : yield* authorizeModelSpend(
              input.model.policy,
              input.model.meter,
              {
                jobCostMicroUsd: sumCharges(task.stepAttempts),
                periodCostMicroUsd: sumCharges(
                  records
                    .filter((record) => record.owner === input.owner)
                    .flatMap((record) => record.stepAttempts)
                    .filter(
                      (attempt) =>
                        attempt.startedAt.slice(0, 7) === now.slice(0, 7)
                    )
                ),
              },
              input.model.request
            );
      const next = update(task, now, {
        activeClaim: { ...claim, stepId: input.stepId },
        stepAttempts: [
          ...task.stepAttempts,
          {
            attempt: attempts.length + 1,
            costMicroUsd: null,
            errorReason: null,
            evidenceRef: null,
            finishedAt: null,
            idempotencyKey: input.idempotencyKey,
            modelReservationMicroUsd: reservation,
            retrySafe: input.retrySafe,
            startedAt: now,
            status: "running",
            stepId: input.stepId,
          },
        ],
      });
      return {
        next: records.map((record) => (record === task ? next : record)),
        value: {
          alreadySucceeded: false,
          reservationMicroUsd: reservation,
          task: next,
        },
      };
    })
  );

export const stepOperations = ({
  mutate,
  transaction,
}: ReturnType<typeof makeTransactions>) => ({
  recordStepOutcome: (input: StepOutcomeInput) =>
    recordStepOutcome(mutate, input),

  recordStepStart: (input: StepStartInput) =>
    recordStepStart(transaction, input),

  recoverExpiredClaims: ({ owner }: { readonly owner: string }) =>
    transaction((records, now) => {
      const recovered: PersonalTask[] = [];
      const next = records.map((task) => {
        if (
          task.owner !== owner ||
          task.state !== "running" ||
          !expires(task, now)
        ) {
          return task;
        }
        const running = task.stepAttempts.find(
          (attempt) => attempt.status === "running"
        );
        const reason = "claimant_lost_mid_step";
        const pending = update(task, now, {
          activeClaim: null,
          state: "pending",
          stepAttempts: task.stepAttempts.map((attempt) =>
            attempt === running
              ? {
                  ...attempt,
                  errorReason: reason,
                  finishedAt: now,
                  status: attempt.retrySafe ? "failed" : "ambiguous",
                }
              : attempt
          ),
        });
        let updated = pending;
        if (running !== undefined && !running.retrySafe) {
          updated = blocked(pending, reason, now, true);
        } else if (
          running !== undefined &&
          running.attempt > task.maxStepRetries
        ) {
          updated = blocked(pending, "RetryCapExceededError", now, true);
        }
        recovered.push(updated);
        return updated;
      });
      return Effect.succeed(
        recovered.length === 0
          ? { value: recovered }
          : { next, value: recovered }
      );
    }),
});
