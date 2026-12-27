import {
  PersonalDeskResponse,
  PersonalItem,
  PersonalItemStatus,
  personalApi,
} from "@homelab/api/personal";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { Command } from "effect/ui";

import { Draft, Message } from "./personal-model.ts";
import type { DeskReading, SaveResult } from "./personal-model.ts";

const Reason = Schema.Struct({ reason: Schema.String });
const unavailable = "The personal desk could not be loaded.";
const unconfirmed =
  "Could not confirm the change. Refresh the desk before trying again.";

const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
    })
  );

const reasonOf = (body: unknown, fallback: string) =>
  Schema.decodeUnknownEffect(Reason)(body).pipe(
    Effect.map(({ reason }) => reason),
    Effect.orElseSucceed(() => fallback)
  );

const readPersonalDesk: Effect.Effect<
  DeskReading,
  never,
  HttpClient.HttpClient
> = Effect.gen(function* () {
  const response = yield* send(HttpClientRequest.get(personalApi.desk));
  const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
  const snapshot = yield* Schema.decodeUnknownEffect(PersonalDeskResponse)(
    body
  ).pipe(Effect.option);
  if (response.status === 200 && Option.isSome(snapshot)) {
    const desk = snapshot.value;
    return { desk, reason: desk.reason ?? null, state: desk.state };
  }
  const state: DeskReading["state"] =
    response.status === 422 || response.status === 200
      ? "invalid"
      : "unavailable";
  const fallback =
    state === "invalid"
      ? "The personal desk returned invalid data."
      : unavailable;
  const desk =
    Option.isSome(snapshot) && snapshot.value.state === state
      ? snapshot.value
      : null;
  return { desk, reason: yield* reasonOf(body, fallback), state };
}).pipe(
  Effect.timeout("15 seconds"),
  Effect.orElseSucceed(() => ({
    desk: null,
    reason: unavailable,
    state: "unavailable" as const,
  }))
);

const savePersonalItem = (
  request: HttpClientRequest.HttpClientRequest,
  success: number
): Effect.Effect<SaveResult, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const response = yield* send(request);
    if (response.status === success) {
      yield* HttpClientResponse.schemaBodyJson(PersonalItem)(response);
      return { state: "saved" as const };
    }
    const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
    if (response.status === 400 || response.status === 404) {
      return {
        reason: yield* reasonOf(body, "The personal item is invalid."),
        state: "input-invalid" as const,
      };
    }
    if (response.status === 422) {
      return {
        reason: yield* reasonOf(body, "The personal desk store is invalid."),
        state: "invalid" as const,
      };
    }
    return {
      reason: yield* reasonOf(body, unconfirmed),
      state: "unavailable" as const,
    };
  }).pipe(
    Effect.timeout("15 seconds"),
    Effect.orElseSucceed(() => ({
      reason: unconfirmed,
      state: "unavailable" as const,
    }))
  );

const itemPath = (id: string) =>
  personalApi.item.replace(":id", () => encodeURIComponent(id));

const addPersonalItem = (draft: Draft) =>
  savePersonalItem(
    HttpClientRequest.post(personalApi.items).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        counterparty: draft.counterparty.trim() || null,
        dueDate: draft.dueDate.trim() || null,
        kind: draft.kind,
        note: draft.note.trim() || null,
        sourceScope: "manual",
        status: draft.status,
        title: draft.title,
      })
    ),
    201
  );

const changePersonalItem = Effect.fnUntraced(function* (
  id: string,
  status: PersonalItemStatus | null
) {
  const body =
    status === null
      ? { reviewedAt: DateTime.formatIso(yield* DateTime.now) }
      : { status };
  return yield* savePersonalItem(
    HttpClientRequest.patch(itemPath(id)).pipe(
      HttpClientRequest.bodyJsonUnsafe(body)
    ),
    200
  );
});

const Operation = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read") }),
  Schema.Struct({ draft: Draft, kind: Schema.Literal("add") }),
  Schema.Struct({
    id: Schema.String,
    kind: Schema.Literal("change"),
    status: Schema.NullOr(PersonalItemStatus),
  }),
]);

export class PersonalRequest extends Command.Service<PersonalRequest>()(
  "personal/Request",
  { args: { operation: Operation }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ operation }) =>
          Effect.gen(function* () {
            switch (operation.kind) {
              case "read": {
                const reading = yield* readPersonalDesk;
                return Message.DeskRead({ reading });
              }
              case "add": {
                const result = yield* addPersonalItem(operation.draft);
                return Message.Saved({ created: true, result });
              }
              default: {
                const result = yield* changePersonalItem(
                  operation.id,
                  operation.status
                );
                return Message.Saved({ created: false, result });
              }
            }
          }).pipe(Effect.provideService(HttpClient.HttpClient, client))
    )
  );
}

export const PersonalClientLive = PersonalRequest.layer.pipe(
  Layer.provide(FetchHttpClient.layer)
);
