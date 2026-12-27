import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

const Access = Schema.Struct({ state: Schema.Literal("manual") });

export type TravelAccess = "manual" | "denied" | "unavailable";

export const travelAccess = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    if (response.status === 403) {
      return "denied";
    }
    const ok = yield* HttpClientResponse.filterStatusOk(response);
    const { state } = yield* HttpClientResponse.schemaBodyJson(Access)(ok);
    return state;
  }).pipe(
    Effect.timeout("15 seconds"),
    Effect.orElseSucceed((): TravelAccess => "unavailable")
  );
