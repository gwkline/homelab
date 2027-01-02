import { BoardRequest, List, Thread } from "@homelab/api/board";
import { ByteSize, Config, Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { callerAuth, tailnetCallerFrom } from "./auth/caller.ts";
import { operatorActors } from "./operator-actors.ts";

const reply = (status: number, body: unknown = {}) =>
  HttpServerResponse.jsonUnsafe(body, {
    headers: { "cache-control": "private, no-store" },
    status,
  });

// Only these operations cross the Console boundary. No forwarded headers,
// arbitrary Board paths, attachments or claim credentials reach the browser.
const outbound = ({ operation }: typeof BoardRequest.Type) => {
  switch (operation.kind) {
    case "list": {
      return HttpClientRequest.get("/tasks?state=all&latest=true&limit=100");
    }
    case "thread": {
      return HttpClientRequest.get(`/messages/${operation.id}?limit=100`);
    }
    case "create": {
      return HttpClientRequest.post("/tasks").pipe(
        HttpClientRequest.bodyJsonUnsafe({
          channel: operation.channel,
          text: operation.text,
        })
      );
    }
    default: {
      return HttpClientRequest.post("/messages").pipe(
        HttpClientRequest.bodyJsonUnsafe({
          re: operation.id,
          text: operation.text,
        })
      );
    }
  }
};

export const boardRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const actors = yield* operatorActors;
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* Config.String("CONSOLE_BOARD_URL").pipe(
      Config.withDefault("")
    );
    return HttpRouter.use((router) =>
      router.add("POST", "/api/board", (request) =>
        Effect.gen(function* () {
          const caller = yield* tailnetCallerFrom(auth, request.headers).pipe(
            Effect.option
          );
          if (caller._tag === "None" || !actors.has(caller.value.name)) {
            return reply(403);
          }
          if (!endpoint) {
            return reply(503);
          }
          const input = yield* request.json.pipe(
            Effect.provideService(
              HttpServerRequest.MaxBodySize,
              ByteSize.kibibytes(24)
            ),
            Effect.flatMap(Schema.decodeUnknownEffect(BoardRequest)),
            Effect.option
          );
          if (input._tag === "None") {
            return reply(400);
          }
          const { operation, scope } = input.value;
          const response = yield* outbound(input.value).pipe(
            HttpClientRequest.prependUrl(endpoint),
            HttpClientRequest.setHeaders({
              "x-console-actor": caller.value.name,
              "x-console-board": scope,
            }),
            client.execute
          );
          if (response.status === 400 || response.status === 404) {
            return reply(response.status);
          }
          if (response.status !== 200 && response.status !== 201) {
            return reply(503);
          }
          if (operation.kind === "list") {
            return reply(
              200,
              yield* Schema.decodeUnknownEffect(List)(yield* response.json)
            );
          }
          if (operation.kind === "thread") {
            return reply(
              200,
              yield* Schema.decodeUnknownEffect(Thread)(yield* response.json)
            );
          }
          return reply(201);
        }).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "error",
          }),
          Effect.timeout("12 seconds"),
          Effect.orElseSucceed(() => reply(503))
        )
      )
    );
  })
).pipe(Layer.provide(FetchHttpClient.layer));
