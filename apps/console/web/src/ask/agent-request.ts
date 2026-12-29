import { agentPath } from "@homelab/api/hermes-agent";
import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import type { HttpClient } from "effect/http";

export const agentRequest = <A>(
  client: HttpClient.HttpClient,
  suffix: string,
  schema: Schema.Decoder<A>,
  input?: unknown
): Effect.Effect<A, number> =>
  (input === undefined
    ? client.get(`${agentPath}${suffix}`)
    : client.execute(
        HttpClientRequest.post(`${agentPath}${suffix}`).pipe(
          HttpClientRequest.bodyJsonUnsafe(input)
        )
      )
  ).pipe(
    Effect.mapError(() => 503),
    Effect.flatMap((response) =>
      response.status === 200
        ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(
            Effect.mapError(() => 503)
          )
        : Effect.fail(response.status)
    ),
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(503),
    }),
    Effect.withTracerEnabled(false)
  );

export const agentQuerySettings = {
  error: Schema.Finite,
  idleTimeToLive: "0 seconds",
  persist: false,
  refetchInterval: "10 seconds",
  staleTime: "0 seconds",
} as const;
