import { PersonalTask } from "@homelab/personal-tasks/types";
import type { EvidenceRef } from "@homelab/personal-tasks/types";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Command } from "effect/ui";

import type { Problem } from "./records-client.ts";
import { Mutation, readRecord, writeRecord } from "./records-client.ts";
import { Message, Tasks } from "./tasks-model.ts";

const tasksPath = "/api/personal/tasks";
const taskPath = (id: string) => `${tasksPath}/${encodeURIComponent(id)}`;
const taskPost = (
  task: PersonalTask,
  action: string,
  body: unknown
): Mutation => ({
  body,
  method: "POST",
  path: `${taskPath(task.id)}/${action}`,
});

export const consoleClaimant = "console";
const leaseDurationMs = 30 * 60 * 1000;

export const taskMutations = {
  block: (task: PersonalTask, reason: string) =>
    taskPost(task, "block", {
      expectedRevision: task.revision,
      reason,
      ...(task.activeClaim === null
        ? {}
        : { claimToken: task.activeClaim.claimToken }),
    }),
  claim: (task: PersonalTask) =>
    taskPost(task, "claim", {
      claimantId: consoleClaimant,
      expectedRevision: task.revision,
      leaseDurationMs,
    }),
  confirm: (task: PersonalTask, commitmentId: string) =>
    taskPost(task, "confirm-commitment", { commitmentId }),
  create: (
    title: string,
    deadline: string,
    summary: string,
    idempotencyKey: string
  ): Mutation => ({
    body: {
      idempotencyKey,
      sourceProvenance: { kind: "manual", sourceId: "console" },
      title,
      ...(deadline ? { deadline } : {}),
      ...(summary
        ? { proposedCommitments: [{ id: idempotencyKey, summary }] }
        : {}),
    },
    method: "POST",
    path: tasksPath,
    status: 201,
  }),
  recover: { method: "POST", path: `${tasksPath}/recover` } satisfies Mutation,
  verify: (task: PersonalTask, claimToken: string, evidenceRef?: EvidenceRef) =>
    taskPost(task, "verify", {
      claimToken,
      expectedRevision: task.revision,
      ...(evidenceRef === undefined ? {} : { evidenceRef }),
    }),
};

const Operation = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("list") }),
  Schema.Struct({ id: Schema.String, kind: Schema.Literal("detail") }),
  Schema.Struct({
    created: Schema.Boolean,
    kind: Schema.Literal("write"),
    mutation: Mutation,
  }),
]);

export const runTaskOperation = (
  operation: typeof Operation.Type
): Effect.Effect<typeof Message.Type, Problem, HttpClient.HttpClient> => {
  switch (operation.kind) {
    case "list": {
      return readRecord(tasksPath, Tasks).pipe(
        Effect.map((tasks) => Message.Listed({ tasks }))
      );
    }
    case "detail": {
      return readRecord(taskPath(operation.id), PersonalTask).pipe(
        Effect.map((task) => Message.TaskRead({ task }))
      );
    }
    default: {
      return writeRecord(operation.mutation).pipe(
        Effect.as(Message.Mutated({ created: operation.created }))
      );
    }
  }
};

export class TasksRequest extends Command.Service<TasksRequest>()(
  "personal/TasksRequest",
  { args: { operation: Operation }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ operation }) =>
          runTaskOperation(operation).pipe(
            Effect.match({
              onFailure: (problem) => Message.Failed({ problem }),
              onSuccess: (message) => message,
            }),
            Effect.provideService(HttpClient.HttpClient, client)
          )
    )
  );
}

export const TasksClientLive = TasksRequest.layer.pipe(
  Layer.provide(FetchHttpClient.layer)
);
