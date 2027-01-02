import { BoardRequest, List, Scope, Thread } from "@homelab/api/board";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { Command, UiSchema } from "effect/ui";

export const Message = UiSchema.TaggedEnum({
  Back: {},
  Cancel: {},
  Changed: {
    field: Schema.Literals(["channel", "text", "search"]),
    value: Schema.String,
  },
  Confirm: {},
  Failed: { reason: Schema.String },
  Listed: { list: List },
  Open: { id: Schema.String },
  Refresh: {},
  Review: {},
  Saved: {},
  Switch: { scope: Scope },
  Viewed: { thread: Thread },
});

const unavailable = "Board unavailable. Refresh to check for updates.";
export class BoardCommand extends Command.Service<BoardCommand>()(
  "board/Request",
  { args: BoardRequest.fields, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.map(HttpClient.HttpClient, (client) => ({ operation, scope }) => {
      const reading = operation.kind === "list" || operation.kind === "thread";
      return Effect.gen(function* () {
        const response = yield* HttpClientRequest.post("/api/board").pipe(
          HttpClientRequest.bodyJsonUnsafe({ operation, scope }),
          client.execute
        );
        if (response.status === 403) {
          return Message.Failed({
            reason: "Only Console operators can access this board.",
          });
        }
        if (response.status === 400) {
          return Message.Failed({
            reason:
              "Check the channel and message. Use up to 4,000 characters.",
          });
        }
        if (response.status === 404) {
          return Message.Failed({ reason: "This thread is unavailable." });
        }
        if (response.status === 201 && !reading) {
          return Message.Saved();
        }
        if (response.status !== 200) {
          return yield* Effect.fail("unavailable");
        }
        const body = yield* response.json;
        return operation.kind === "list"
          ? Message.Listed({
              list: yield* Schema.decodeUnknownEffect(List)(body),
            })
          : Message.Viewed({
              thread: yield* Schema.decodeUnknownEffect(Thread)(body),
            });
      }).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          cache: "no-store",
          credentials: "same-origin",
          redirect: "error",
        }),
        Effect.timeout("15 seconds"),
        Effect.orElseSucceed(() =>
          Message.Failed({
            reason: reading
              ? unavailable
              : "Post unconfirmed. Refresh before trying again.",
          })
        )
      );
    })
  );
}
export const BoardClient = BoardCommand.layer.pipe(
  Layer.provide(FetchHttpClient.layer)
);
