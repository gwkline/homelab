import type {
  AddItem,
  EvidenceRef,
  ItemDatePatch,
  PriceObservation,
} from "@homelab/personal-tracker/types";
import { TrackerItem } from "@homelab/personal-tracker/types";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Command } from "effect/ui";

import type { Problem } from "./records-client.ts";
import { Mutation, readRecord, writeRecord } from "./records-client.ts";
import { Decisions, Message } from "./tracker-model.ts";

const trackerPath = "/api/personal/tracker";
const itemsPath = `${trackerPath}/items`;
const itemPath = (id: string, action: string) =>
  `${itemsPath}/${encodeURIComponent(id)}/${action}`;
const itemPost = (id: string, action: string, body?: unknown): Mutation => ({
  ...(body === undefined ? {} : { body }),
  method: "POST",
  path: itemPath(id, action),
});

export const trackerMutations = {
  close: (id: string) => itemPost(id, "close"),
  confirmRefund: (id: string, evidenceRef: EvidenceRef) =>
    itemPost(id, "confirm-refund", { evidenceRef }),
  create: (body: AddItem): Mutation => ({
    body,
    method: "POST",
    path: itemsPath,
    status: 201,
  }),
  dates: (id: string, body: ItemDatePatch): Mutation => ({
    body,
    method: "PATCH",
    path: itemPath(id, "dates"),
  }),
  observe: (id: string, body: PriceObservation) =>
    itemPost(id, "observations", body),
  snooze: (id: string, until: string) => itemPost(id, "snooze", { until }),
};

const Operation = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read") }),
  Schema.Struct({
    created: Schema.Boolean,
    kind: Schema.Literal("write"),
    mutation: Mutation,
  }),
]);

export const runTrackerOperation = (
  operation: typeof Operation.Type
): Effect.Effect<typeof Message.Type, Problem, HttpClient.HttpClient> =>
  operation.kind === "read"
    ? Effect.all(
        {
          decisions: readRecord(`${trackerPath}/decisions`, Decisions),
          items: readRecord(trackerPath, Schema.Array(TrackerItem)),
        },
        { concurrency: "unbounded" }
      ).pipe(Effect.map((data) => Message.Loaded({ data })))
    : writeRecord(operation.mutation).pipe(
        Effect.as(Message.Mutated({ created: operation.created }))
      );

export class TrackerRequest extends Command.Service<TrackerRequest>()(
  "personal/TrackerRequest",
  { args: { operation: Operation }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ operation }) =>
          runTrackerOperation(operation).pipe(
            Effect.match({
              onFailure: (problem) => Message.Failed({ problem }),
              onSuccess: (message) => message,
            }),
            Effect.provideService(HttpClient.HttpClient, client)
          )
    )
  );
}

export const TrackerClientLive = TrackerRequest.layer.pipe(
  Layer.provide(FetchHttpClient.layer)
);
