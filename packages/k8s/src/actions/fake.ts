import { Effect, Layer } from "effect";

import { KubernetesActions } from "./actions.ts";
import { actionErrorForStatus } from "./errors.ts";
import type { ActionError } from "./errors.ts";
import {
  decodeCreatedJob,
  decodeCreateJobInput,
  decodeCronJobActionInput,
  decodeDeleteAnswer,
  decodeDeleteJobInput,
  decodeUpdatedCronJob,
} from "./schemas.ts";
import type {
  CronJobActionInput,
  CreateJobInput,
  DeleteJobInput,
} from "./schemas.ts";

// The test layer for the action boundary: a later page test scripts the
// answer each action should receive, and the fake decodes it through the
// same schemas and status mapping the live layer uses. `calls` lets the
// test read back what the page asked for, including its dry-run choice.
// Pages can therefore prove their success, refused and forbidden states
// without a cluster.

export type ActionsCall =
  | { readonly action: "createJob"; readonly input: CreateJobInput }
  | { readonly action: "deleteJob"; readonly input: DeleteJobInput }
  | { readonly action: "suspendCronJob"; readonly input: CronJobActionInput }
  | { readonly action: "resumeCronJob"; readonly input: CronJobActionInput };

interface FakeActionsAnswer {
  readonly body: unknown;
  readonly status: number;
}

export type FakeActionsHandler = (
  call: ActionsCall
) => Effect.Effect<FakeActionsAnswer, ActionError>;

const answerOf = <A>(
  calls: ActionsCall[],
  handler: FakeActionsHandler,
  call: ActionsCall,
  decode: (body: unknown) => Effect.Effect<A, ActionError>,
  action: string
): Effect.Effect<A, ActionError> =>
  Effect.gen(function* () {
    calls.push(call);
    const answer = yield* handler(call);
    if (answer.status < 200 || answer.status >= 300) {
      return yield* actionErrorForStatus(answer.status, action);
    }
    return yield* decode(answer.body);
  });

export const KubernetesActionsFake = (
  handler: FakeActionsHandler,
  calls: ActionsCall[] = []
): Layer.Layer<KubernetesActions> =>
  Layer.succeed(KubernetesActions)(
    KubernetesActions.of({
      createJob: (input) =>
        Effect.gen(function* () {
          const decoded = yield* decodeCreateJobInput(input);
          return yield* answerOf(
            calls,
            handler,
            { action: "createJob", input: decoded },
            decodeCreatedJob,
            "creating a job"
          );
        }),
      deleteJob: (input) =>
        Effect.gen(function* () {
          const decoded = yield* decodeDeleteJobInput(input);
          return yield* answerOf(
            calls,
            handler,
            { action: "deleteJob", input: decoded },
            decodeDeleteAnswer,
            "deleting a job"
          );
        }),
      resumeCronJob: (input) =>
        Effect.gen(function* () {
          const decoded = yield* decodeCronJobActionInput(input);
          return yield* answerOf(
            calls,
            handler,
            { action: "resumeCronJob", input: decoded },
            decodeUpdatedCronJob,
            "resuming a cronjob"
          );
        }),
      suspendCronJob: (input) =>
        Effect.gen(function* () {
          const decoded = yield* decodeCronJobActionInput(input);
          return yield* answerOf(
            calls,
            handler,
            { action: "suspendCronJob", input: decoded },
            decodeUpdatedCronJob,
            "suspending a cronjob"
          );
        }),
    })
  );
