import { assert, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { load } from "../web/src/photos/photos-load.ts";

const response = (status: number) =>
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response(null, { status }))
    )
  );

it.effect(
  "denies bodyless 401 and 403 without turning server errors into denial",
  () =>
    Effect.gen(function* () {
      const url = "https://console.example.invalid/api/photos/operations";
      for (const status of [401, 403, 503]) {
        const result = yield* Effect.flip(
          load(response(status), url, Schema.String)
        );
        assert.deepEqual(result, {
          state: status === 503 ? "unreachable" : "denied",
        });
      }
    })
);
