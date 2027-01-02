import { reachabilityChecks } from "@homelab/api/reachability";
import type {
  ProbeOutcome,
  ProbeResult,
  ReachabilityCheck,
  ReachabilityCheckId,
} from "@homelab/api/reachability";
import { Clock, Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

const Text = Schema.NonEmptyString;

// A test of a response body against the JSON its route must answer.
const answers = (schema: Schema.ConstraintDecoder<unknown>) => {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema));
  return (body: string) => Option.isSome(decode(body));
};

const isT3 = answers(
  Schema.Struct({
    capabilities: Schema.Record(Schema.String, Schema.Unknown),
    environmentId: Text,
    label: Text,
    platform: Schema.Struct({ arch: Text, os: Text }),
    serverVersion: Text,
  })
);
const isExecutor = answers(Schema.Struct({ status: Schema.Literal("ok") }));
const isDiscovery = answers(
  Schema.Struct({ homelab: Schema.Literal("listed") })
);
const isInference = answers(
  Schema.Struct({ homelab: Schema.Literal("healthy") })
);

const expected: Record<ReachabilityCheckId, (body: string) => boolean> = {
  "chat-discovery": isDiscovery,
  "chat-inference": isInference,
  "console-ready": (body) => /^ok machines=\d+$/u.test(body.trim()),
  "executor-health": isExecutor,
  "t3code-desktop-environment": isT3,
  "t3code-environment": isT3,
  "work-t3code-desktop-environment": isT3,
  "work-t3code-environment": isT3,
};

export const classify = (
  checkId: ReachabilityCheckId,
  status: number,
  contentType: string,
  body: string
): ProbeOutcome => {
  if (status === 401 || status === 403 || (status >= 300 && status < 400)) {
    return "auth-required";
  }
  // Console answers 503 when any model is down, with the homelab's own
  // result still in the body.
  if (checkId === "chat-inference" && isInference(body)) {
    return "ok";
  }
  if (status >= 500) {
    return "server-error";
  }
  if (status === 200 && contentType.includes("text/html")) {
    return "html-fallback";
  }
  return status === 200 && expected[checkId](body)
    ? "ok"
    : "unexpected-response";
};

const TLS_CODE = /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/u;

const causeCodes = (error: unknown): string =>
  typeof error === "object" && error !== null
    ? [
        "code" in error ? String(error.code) : "",
        "reason" in error ? causeCodes(error.reason) : "",
        "cause" in error ? causeCodes(error.cause) : "",
      ].join(" ")
    : "";

export const probe = (
  { id, path }: ReachabilityCheck,
  origin: string,
  timeout = "8 seconds" as const
): Effect.Effect<ProbeResult, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const started = yield* Clock.currentTimeMillis;
    const outcome = yield* client.get(new URL(path, origin)).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (body) =>
          classify(
            id,
            response.status,
            response.headers["content-type"] ?? "",
            body
          )
        )
      ),
      // A redirect is a sign-in wall, not something to follow elsewhere.
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "manual",
      }),
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.succeed("timeout" as const),
      }),
      Effect.catch((error) =>
        Effect.succeed(
          TLS_CODE.test(causeCodes(error))
            ? ("tls-error" as const)
            : ("unreachable" as const)
        )
      )
    );
    const finished = yield* Clock.currentTimeMillis;
    return {
      checkId: id,
      latencyMs: finished - started,
      outcome,
    };
  });

// Every route failing to connect says more about this machine's network
// than about each service.
export const judgeVantage = (
  results: readonly ProbeResult[]
): readonly ProbeResult[] =>
  results.length > 1 &&
  results.every(
    ({ outcome }) => outcome === "unreachable" || outcome === "timeout"
  )
    ? results.map(({ checkId }) => ({
        checkId,
        latencyMs: null,
        outcome: "vantage-unavailable",
      }))
    : results;

export const probeAll = (
  origins: Partial<Record<ReachabilityCheckId, string>>
) =>
  Effect.forEach(
    reachabilityChecks.flatMap((check) => {
      const origin = origins[check.id];
      return origin === undefined ? [] : [{ check, origin }];
    }),
    ({ check, origin }) => probe(check, origin),
    { concurrency: 4 }
  ).pipe(Effect.map(judgeVantage));
