import { randomUUID } from "node:crypto";

import { Context, Effect } from "effect";

import {
  ClaimConflictError,
  InvalidTaskInputError,
  InvalidTransitionError,
  MissingEvidenceError,
  StaleClaimError,
  UnconfirmedCommitmentError,
} from "./errors.ts";
import { filePersistence, memoryPersistence } from "./persistence.ts";
import type { Persistence } from "./persistence.ts";
import { stepOperations } from "./store-steps.ts";
import {
  blocked,
  checkClaim,
  checkRevision,
  findTask,
  makeTransactions,
  timestamp,
  update,
  validateEvidence,
  validateTask,
} from "./store-transaction.ts";
import type {
  ClaimKey,
  RevisionKey,
  TaskClock,
  TaskKey,
} from "./store-transaction.ts";
import { assertPersonalScope } from "./types.ts";
import type {
  CommitmentProposal,
  EvidenceRef,
  PersonalSourceApproval,
} from "./types.ts";

export interface CreateTaskInput {
  readonly owner: string;
  readonly sourceProvenance: unknown;
  readonly title: string;
  readonly deadline?: string | null;
  readonly idempotencyKey: string;
  readonly evidenceRefs?: readonly EvidenceRef[];
  readonly proposedCommitments?: readonly Pick<
    CommitmentProposal,
    "id" | "summary"
  >[];
  readonly maxStepRetries?: number;
}
interface ClaimTaskInput extends TaskKey {
  readonly claimantId: string;
  readonly leaseDurationMs: number;
  readonly expectedRevision?: number;
}
interface BlockTaskInput extends RevisionKey {
  readonly claimToken?: string;
  readonly reason: string;
  readonly escalate?: boolean;
}

const uuid = Effect.sync(randomUUID);
type Transactions = ReturnType<typeof makeTransactions>;

const blockTask = (mutate: Transactions["mutate"], input: BlockTaskInput) =>
  mutate(input, (task, now) =>
    Effect.gen(function* () {
      if (task.state === "running" || input.claimToken !== undefined) {
        if (input.claimToken === undefined) {
          return yield* new StaleClaimError();
        }
        const claim = yield* checkClaim(
          task,
          { ...input, claimToken: input.claimToken },
          now
        );
        if (claim.stepId !== null) {
          return yield* new InvalidTransitionError();
        }
      } else {
        yield* checkRevision(task, input.expectedRevision);
        if (task.state !== "pending") {
          return yield* new InvalidTransitionError();
        }
      }
      if (input.reason.trim() === "") {
        return yield* new InvalidTaskInputError();
      }
      return update(
        task,
        now,
        blocked(task, input.reason, now, input.escalate ?? false)
      );
    })
  );

const claimTask = (mutate: Transactions["mutate"], input: ClaimTaskInput) =>
  mutate(input, (task, now) =>
    Effect.gen(function* () {
      if (task.state !== "pending") {
        return yield* new ClaimConflictError();
      }
      if (input.expectedRevision !== undefined) {
        yield* checkRevision(task, input.expectedRevision);
      }
      const expiration = new Date(now).valueOf() + input.leaseDurationMs;
      if (
        !Number.isSafeInteger(input.leaseDurationMs) ||
        input.leaseDurationMs <= 0 ||
        !Number.isFinite(new Date(expiration).valueOf()) ||
        input.claimantId.trim() === ""
      ) {
        return yield* new InvalidTaskInputError();
      }
      return update(task, now, {
        activeClaim: {
          claimToken: yield* uuid,
          claimantId: input.claimantId,
          claimedAt: now,
          leaseExpiresAt: timestamp(expiration),
          stepId: null,
        },
        state: "running",
      });
    })
  );

const confirmCommitment = (
  mutate: Transactions["mutate"],
  input: TaskKey & { readonly commitmentId: string }
) =>
  mutate(input, (task, now) =>
    Effect.gen(function* () {
      const proposal = task.proposedCommitments.find(
        (entry) => entry.id === input.commitmentId
      );
      if (
        proposal === undefined ||
        (task.activeClaim !== null && task.activeClaim.stepId !== null)
      ) {
        return yield* new InvalidTransitionError();
      }
      return proposal.confirmedByOwner
        ? task
        : update(task, now, {
            proposedCommitments: task.proposedCommitments.map((entry) =>
              entry === proposal
                ? { ...entry, confirmedAt: now, confirmedByOwner: true }
                : entry
            ),
          });
    })
  );

const createTask = (
  transaction: Transactions["transaction"],
  approvals: readonly PersonalSourceApproval[],
  input: CreateTaskInput
) =>
  Effect.gen(function* () {
    const provenance = yield* assertPersonalScope(
      input.owner,
      input.sourceProvenance,
      approvals
    );
    return yield* transaction((records, now) =>
      Effect.gen(function* () {
        const existing = records.find(
          (task) =>
            task.owner === input.owner &&
            task.idempotencyKey === input.idempotencyKey
        );
        if (existing !== undefined) {
          return { value: existing };
        }
        const commitments = input.proposedCommitments ?? [];
        if (
          new Set(commitments.map((proposal) => proposal.id)).size !==
          commitments.length
        ) {
          return yield* new InvalidTaskInputError();
        }
        const task = yield* validateTask({
          activeClaim: null,
          blockedReason: null,
          createdAt: now,
          deadline: input.deadline ?? null,
          escalation: null,
          evidenceRefs: input.evidenceRefs ?? [],
          id: yield* uuid,
          idempotencyKey: input.idempotencyKey,
          maxStepRetries: input.maxStepRetries ?? 0,
          owner: input.owner,
          proposedCommitments: commitments.map(({ id, summary }) => ({
            confirmedAt: null,
            confirmedByOwner: false,
            id,
            proposedAt: now,
            summary,
          })),
          revision: 0,
          sourceProvenance: provenance,
          state: "pending",
          stepAttempts: [],
          title: input.title,
          updatedAt: now,
        });
        return { next: [...records, task], value: task };
      })
    );
  });

const verifyTask = (
  mutate: Transactions["mutate"],
  input: ClaimKey & { readonly evidenceRef?: EvidenceRef }
) =>
  mutate(input, (task, now) =>
    Effect.gen(function* () {
      const claim = yield* checkClaim(task, input, now);
      if (claim.stepId !== null) {
        return yield* new InvalidTransitionError();
      }
      const evidence = yield* validateEvidence(input.evidenceRef ?? null);
      const evidenceRefs =
        evidence === null
          ? task.evidenceRefs
          : [...task.evidenceRefs, evidence];
      if (evidenceRefs.length === 0) {
        return yield* new MissingEvidenceError();
      }
      if (
        task.proposedCommitments.some((proposal) => !proposal.confirmedByOwner)
      ) {
        return yield* new UnconfirmedCommitmentError();
      }
      return update(task, now, {
        activeClaim: null,
        evidenceRefs,
        state: "verified",
      });
    })
  );

const store = (
  persistence: Persistence,
  clock: TaskClock | undefined,
  approvals: readonly PersonalSourceApproval[]
) => {
  const { mutate, transaction } = makeTransactions(persistence, clock);
  return {
    blockTask: (input: BlockTaskInput) => blockTask(mutate, input),

    claimTask: (input: ClaimTaskInput) => claimTask(mutate, input),

    confirmCommitment: (input: TaskKey & { readonly commitmentId: string }) =>
      confirmCommitment(mutate, input),

    createTask: (input: CreateTaskInput) =>
      createTask(transaction, approvals, input),

    getTask: (owner: string, taskId: string) =>
      transaction((tasks) =>
        findTask(tasks, { owner, taskId }).pipe(
          Effect.map((value) => ({ value }))
        )
      ),

    listTasks: (owner: string) =>
      transaction((tasks) =>
        Effect.succeed({ value: tasks.filter((task) => task.owner === owner) })
      ),

    ...stepOperations({ mutate, transaction }),

    verifyTask: (input: ClaimKey & { readonly evidenceRef?: EvidenceRef }) =>
      verifyTask(mutate, input),
  };
};

export type PersonalTaskStoreShape = ReturnType<typeof store>;
export class PersonalTaskStore extends Context.Service<
  PersonalTaskStore,
  PersonalTaskStoreShape
>()("homelab/PersonalTaskStore") {}

export const makeInMemoryPersonalTaskStore = (
  clock?: TaskClock,
  approvals: readonly PersonalSourceApproval[] = []
): PersonalTaskStoreShape =>
  store(memoryPersistence(), clock, structuredClone(approvals));

export const makeFilePersonalTaskStore = (
  filePath: string,
  clock?: TaskClock,
  approvals: readonly PersonalSourceApproval[] = []
): PersonalTaskStoreShape =>
  store(filePersistence(filePath), clock, structuredClone(approvals));
