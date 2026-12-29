import {
  EvidenceRef,
  makeFilePersonalTaskStore,
  makeInMemoryPersonalTaskStore,
  PersonalTask,
  SourceProvenance,
} from "@homelab/personal-tasks";
import type { PersonalTaskStoreShape } from "@homelab/personal-tasks";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";

import {
  personalItem,
  personalItemWrite,
  personalWrite,
  withPersonalStore,
} from "./owned-route.ts";

const Create = Schema.Struct({
  deadline: Schema.optionalKey(PersonalTask.fields.deadline),
  evidenceRefs: Schema.optionalKey(PersonalTask.fields.evidenceRefs),
  idempotencyKey: PersonalTask.fields.idempotencyKey,
  maxStepRetries: Schema.optionalKey(PersonalTask.fields.maxStepRetries),
  proposedCommitments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.NonEmptyString,
        summary: Schema.NonEmptyString,
      })
    )
  ),
  sourceProvenance: SourceProvenance,
  title: PersonalTask.fields.title,
});
const Claim = Schema.Struct({
  claimantId: Schema.NonEmptyString,
  expectedRevision: Schema.optionalKey(Schema.Natural),
  leaseDurationMs: Schema.Int,
});
const Confirm = Schema.Struct({ commitmentId: Schema.NonEmptyString });
const Block = Schema.Struct({
  claimToken: Schema.optionalKey(Schema.NonEmptyString),
  escalate: Schema.optionalKey(Schema.Boolean),
  expectedRevision: Schema.Natural,
  reason: Schema.NonEmptyString,
});
const Verify = Schema.Struct({
  claimToken: Schema.NonEmptyString,
  evidenceRef: Schema.optionalKey(EvidenceRef),
  expectedRevision: Schema.Natural,
});

const status = {
  ClaimConflictError: 409,
  InvalidBody: 400,
  InvalidTaskInputError: 400,
  InvalidTransitionError: 409,
  MissingEvidenceError: 400,
  PersistenceError: 503,
  ScopeDeniedError: 403,
  StaleClaimError: 409,
  StaleRevisionError: 409,
  TaskNotFoundError: 404,
  UnconfirmedCommitmentError: 409,
} as const;

const path = "/api/personal/tasks";
type Store = PersonalTaskStoreShape;

export const personalTasksRoutes = () =>
  Layer.unwrap(
    Effect.gen(function* () {
      const owned = yield* withPersonalStore("tasks", (_owner, file) =>
        Effect.sync(() =>
          file === null
            ? makeInMemoryPersonalTaskStore()
            : makeFilePersonalTaskStore(file)
        )
      );
      return HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          yield* router.add(
            "GET",
            path,
            owned((store, owner) => store.listTasks(owner), status)
          );
          yield* router.add(
            "GET",
            `${path}/:id`,
            owned(
              personalItem((store: Store, owner, taskId) =>
                store.getTask(owner, taskId)
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            path,
            owned(
              personalWrite(Create)((store: Store, owner, input) =>
                store.createTask({ ...input, owner })
              ),
              status,
              201
            )
          );
          yield* router.add(
            "POST",
            `${path}/:id/claim`,
            owned(
              personalItemWrite(Claim)((store: Store, owner, taskId, input) =>
                store.claimTask({ ...input, owner, taskId })
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/:id/confirm-commitment`,
            owned(
              personalItemWrite(Confirm)((store: Store, owner, taskId, input) =>
                store.confirmCommitment({ ...input, owner, taskId })
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/:id/block`,
            owned(
              personalItemWrite(Block)((store: Store, owner, taskId, input) =>
                store.blockTask({ ...input, owner, taskId })
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/:id/verify`,
            owned(
              personalItemWrite(Verify)((store: Store, owner, taskId, input) =>
                store.verifyTask({ ...input, owner, taskId })
              ),
              status
            )
          );
          yield* router.add(
            "POST",
            `${path}/recover`,
            owned(
              (store, owner) => store.recoverExpiredClaims({ owner }),
              status
            )
          );
        })
      );
    })
  );
