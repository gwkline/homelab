import { Effect, Stream } from "effect";
import type { HttpClientResponse } from "effect/http";

// An answer nobody reads keeps its connection until the garbage collector
// reaches it. Opening the body and closing it at once aborts the request, so
// a refused answer gives the connection back now.
export const discardBody = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.scoped(Stream.toPull(response.stream)).pipe(Effect.asVoid);
