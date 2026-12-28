import { Clock, Effect, Schema } from "effect";

import { buildManualEscalation } from "./budget.ts";
import {
  InvalidTaskInputError,
  StaleClaimError,
  StaleRevisionError,
  TaskNotFoundError,
} from "./errors.ts";
import type { Persistence } from "./persistence.ts";
import { EvidenceRef, PersonalTask } from "./types.ts";

export type TaskClock = () => number;

export interface TaskKey {
  readonly owner: string;
  readonly taskId: string;
}
export interface RevisionKey extends TaskKey {
  readonly expectedRevision: number;
}
export interface ClaimKey extends RevisionKey {
  readonly claimToken: string;
}
const taskInputError = () => new InvalidTaskInputError();
export const validateTask = (task: PersonalTask) =>
  Schema.decodeEffect(PersonalTask)(task).pipe(Effect.mapError(taskInputError));
export const validateEvidence = (evidence: EvidenceRef | null) =>
  Schema.decodeEffect(Schema.NullOr(EvidenceRef))(evidence).pipe(
    Effect.mapError(taskInputError)
  );

export const timestamp = (ms: number) => new Date(ms).toISOString();
export const expires = (task: PersonalTask, now: string) =>
  task.activeClaim !== null &&
  new Date(task.activeClaim.leaseExpiresAt).valueOf() <=
    new Date(now).valueOf();

export const findTask = (
  tasks: readonly PersonalTask[],
  key: TaskKey
): Effect.Effect<PersonalTask, TaskNotFoundError> => {
  const task = tasks.find(
    (record) => record.id === key.taskId && record.owner === key.owner
  );
  return task === undefined
    ? Effect.fail(new TaskNotFoundError())
    : Effect.succeed(task);
};

export const checkRevision = (task: PersonalTask, revision: number) =>
  task.revision === revision
    ? Effect.void
    : Effect.fail(new StaleRevisionError());

export const checkClaim = (task: PersonalTask, key: ClaimKey, now: string) => {
  const claim = task.activeClaim;
  if (
    task.state !== "running" ||
    claim === null ||
    claim.claimToken !== key.claimToken ||
    expires(task, now)
  ) {
    return Effect.fail(new StaleClaimError());
  }
  return checkRevision(task, key.expectedRevision).pipe(Effect.as(claim));
};

export const blocked = (
  task: PersonalTask,
  reason: string,
  now: string,
  escalate: boolean
): PersonalTask => ({
  ...task,
  activeClaim: null,
  blockedReason: reason,
  escalation: escalate ? buildManualEscalation({ now, reason, task }) : null,
  state: "blocked",
});

export const update = (
  task: PersonalTask,
  now: string,
  patch: Partial<PersonalTask>
): PersonalTask => ({
  ...task,
  ...patch,
  revision: task.revision + 1,
  updatedAt: now,
});

export const makeTransactions = (
  persistence: Persistence,
  clock: TaskClock | undefined
) => {
  const getTime =
    clock === undefined ? Clock.currentTimeMillis : Effect.sync(clock);
  const transaction = <A, E>(
    operation: (
      tasks: readonly PersonalTask[],
      now: string
    ) => Effect.Effect<
      { readonly value: A; readonly next?: readonly PersonalTask[] },
      E
    >
  ) =>
    persistence.lock.withPermit(
      Effect.gen(function* () {
        const tasks = yield* persistence.read;
        const result = yield* operation(tasks, timestamp(yield* getTime));
        if (result.next !== undefined) {
          yield* persistence.write(result.next);
        }
        return structuredClone(result.value);
      }).pipe(Effect.uninterruptible)
    );

  const mutate = <E>(
    input: TaskKey,
    change: (
      task: PersonalTask,
      now: string,
      records: readonly PersonalTask[]
    ) => Effect.Effect<PersonalTask, E>
  ) =>
    transaction((records, now) =>
      Effect.gen(function* () {
        const task = yield* findTask(records, input);
        const next = yield* change(task, now, records);
        return next === task
          ? { value: task }
          : {
              next: records.map((record) => (record === task ? next : record)),
              value: next,
            };
      })
    );

  return { mutate, transaction };
};
