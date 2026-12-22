import { createHash } from "node:crypto";

import { Context, Duration, Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { HostOpsError } from "./errors.ts";
import { hostOpsError } from "./errors.ts";

export interface HttpProbeResult {
  readonly ok: boolean;
  readonly status: number;
  readonly error?: string;
}

export interface HttpProbeShape {
  readonly fetchText: (url: string) => Effect.Effect<string, HostOpsError>;
  readonly probeStatus: (
    url: string,
    timeoutMs: number
  ) => Effect.Effect<HttpProbeResult>;
}

export class HttpProbe extends Context.Service<HttpProbe, HttpProbeShape>()(
  "homelab/HostOps/HttpProbe"
) {}

export const sha256Hex = (content: string | Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

export const fetchVerifiedText = (
  url: string,
  expectedSha256: string
): Effect.Effect<string, HostOpsError, HttpProbe> =>
  Effect.gen(function* fetchVerifiedTextProgram() {
    const http = yield* HttpProbe;
    const text = yield* http.fetchText(url);
    const actual = sha256Hex(text);
    if (actual !== expectedSha256.toLowerCase()) {
      return yield* hostOpsError(
        "integrity",
        `refusing to run installer: sha256 mismatch for ${url} (expected ${expectedSha256}, got ${actual})`
      );
    }
    return text;
  });

export const HttpProbeLive: Layer.Layer<
  HttpProbe,
  never,
  HttpClient.HttpClient
> = Layer.effect(
  HttpProbe,
  Effect.gen(function* httpProbeLiveProgram() {
    const client = yield* HttpClient.HttpClient;
    return HttpProbe.of({
      fetchText: (url) =>
        Effect.gen(function* fetchTextProgram() {
          const response = yield* client
            .execute(HttpClientRequest.get(url))
            .pipe(
              Effect.mapError((error) =>
                hostOpsError(
                  "network",
                  `failed to fetch ${url}: ${String(error)}`
                )
              )
            );
          if (response.status < 200 || response.status >= 300) {
            return yield* hostOpsError(
              "network",
              `failed to fetch ${url}: HTTP ${response.status}`
            );
          }
          return yield* response.text.pipe(
            Effect.mapError((error) =>
              hostOpsError(
                "network",
                `failed to read body from ${url}: ${String(error)}`
              )
            )
          );
        }),
      probeStatus: (url, timeoutMs) =>
        client.execute(HttpClientRequest.get(url)).pipe(
          Effect.timeoutOption(Duration.millis(timeoutMs)),
          Effect.map((option): HttpProbeResult => {
            if (option._tag === "None") {
              return {
                error: `timed out after ${timeoutMs}ms`,
                ok: false,
                status: 0,
              };
            }
            return {
              ok: true,
              status: option.value.status,
            };
          }),
          Effect.catchCause((cause) =>
            Effect.succeed<HttpProbeResult>({
              error: String(cause),
              ok: false,
              status: 0,
            })
          )
        ),
    });
  })
);
