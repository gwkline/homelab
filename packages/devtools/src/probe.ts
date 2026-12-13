import { Duration, Effect, Option, Result } from "effect";
import { HttpClientRequest } from "effect/http";
import type { HttpClient } from "effect/http";

import type { ProbeResult } from "./source.ts";

// The reason string is what the card shows; keeping it short avoids
// dumping a transport stack into the UI while still naming the failure.
const REASON_LENGTH = 80;

// A probe is a GET with a redirect left alone: a login redirect is an answer
// (and not a healthy one), not something to follow to another host. A
// network failure is returned as data, never a typed error, because the
// evaluator treats it as "not probed" rather than an outage.
export const probeHealth = (
  client: HttpClient.HttpClient,
  url: string,
  timeoutMs: number
): Effect.Effect<ProbeResult> =>
  HttpClientRequest.get(url).pipe(
    client.execute,
    Effect.map((response): ProbeResult =>
      response.status < 400
        ? { kind: "ok", status: response.status }
        : { kind: "http-error", status: response.status }
    ),
    Effect.result,
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.map((outcome) => {
      if (Option.isNone(outcome)) {
        const timeout: ProbeResult = { kind: "network", reason: "timeout" };
        return timeout;
      }
      if (Result.isFailure(outcome.value)) {
        const network: ProbeResult = {
          kind: "network",
          reason: outcome.value.failure.message.slice(0, REASON_LENGTH),
        };
        return network;
      }
      return outcome.value.success;
    })
  );
