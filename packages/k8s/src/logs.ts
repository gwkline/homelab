// The pod log follow stream: the console detail page's second live stream
// after the watch. One connection streams decoded lines; a server hang-up
// or transport drop reconnects with the shared policy, and a 401/403 fails
// through instead of being retried forever behind a backoff.
import type { LogLine } from "@homelab/domain/logline";
import { LogLine as LogLineSchema } from "@homelab/domain/logline";
import type { FileSystem } from "effect";
import { Effect, Schema, Stream } from "effect";
import type { HttpClient } from "effect/http";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { apiRequest, connect } from "./endpoint.ts";
import type { Connected, Endpoint } from "./endpoint.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError } from "./errors.ts";
import { defaultPolicy, withReconnectTuned } from "./reconnect.ts";
import type { ReconnectHooks, ReconnectPolicy } from "./reconnect.ts";

// The options a caller may ask for. Absent options stay absent so the API
// keeps its own defaults; an impossible one (a negative window or tail) is
// a decode issue at this boundary, not a value clamped into plausibility.
export const PodLogOptions = Schema.Struct({
  container: Schema.optional(Schema.String),
  namespace: Schema.String,
  pod: Schema.String,
  sinceSeconds: Schema.optional(Schema.Natural),
  tailLines: Schema.optional(Schema.Natural),
});
export type PodLogOptions = typeof PodLogOptions.Type;

type LogRequest = PodLogOptions;

const decodeOptions = (
  input: unknown
): Effect.Effect<LogRequest, KubernetesError> =>
  Schema.decodeUnknownEffect(PodLogOptions)(input).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "decode",
        "the pod log options did not match the request contract"
      )
    )
  );

// A line arrives as an RFC3339 timestamp, one space, then the text. The
// split is the boundary's job: the timestamp becomes milliseconds and the
// remainder is the line exactly as the container wrote it.
const TimestampedLine = Schema.Struct({
  at: Schema.DateFromString,
  line: Schema.String,
});

const labelsFor = (options: LogRequest): Readonly<Record<string, string>> =>
  options.container === undefined
    ? { namespace: options.namespace, pod: options.pod }
    : {
        container: options.container,
        namespace: options.namespace,
        pod: options.pod,
      };

interface DecodedLine {
  readonly line: LogLine;
  // The raw timestamp is kept for the reconnect: it carries nanoseconds
  // that the domain line's milliseconds cannot, so resuming from it cannot
  // skip a line written in the same millisecond as the last one shown.
  readonly timestamp: string;
}

const lineFor = (
  raw: string,
  labels: Readonly<Record<string, string>>
): Effect.Effect<DecodedLine, KubernetesError> =>
  Effect.gen(function* () {
    const space = raw.indexOf(" ");
    if (space <= 0) {
      return yield* kubernetesError(
        "decode",
        "a pod log line carried no timestamp"
      );
    }
    const timestamp = raw.slice(0, space);
    const parsed = yield* Schema.decodeEffect(TimestampedLine)({
      at: timestamp,
      line: raw.slice(space + 1),
    }).pipe(
      Effect.mapError(() =>
        kubernetesError("decode", "a pod log line carried an invalid timestamp")
      )
    );
    // The domain line is the viewer's shape too: a negative time is not a
    // log line, so it fails here rather than being hidden by a clamp.
    const line = yield* Schema.decodeEffect(LogLineSchema)({
      at: parsed.at.getTime(),
      labels,
      line: parsed.line,
    }).pipe(
      Effect.mapError(() =>
        kubernetesError(
          "decode",
          "a pod log line carried a reading the domain cannot represent"
        )
      )
    );
    return { line, timestamp };
  });

const logPath = (options: LogRequest): string =>
  `/api/v1/namespaces/${encodeURIComponent(options.namespace)}/pods/${encodeURIComponent(options.pod)}/log`;

// The first request carries the caller's options: the container to read,
// the backfill window, and the tail bound. A reconnect must not replay that
// backfill, so it resumes from the last line's own timestamp instead; the
// tail bound only makes sense for the first read.
const logRequest = (
  connected: Connected,
  options: LogRequest,
  lastTimestamp: string | null
): HttpClientRequest.HttpClientRequest => {
  const params: [string, string][] = [
    ["follow", "true"],
    ["timestamps", "true"],
  ];
  if (options.container !== undefined) {
    params.push(["container", options.container]);
  }
  if (lastTimestamp === null) {
    if (options.sinceSeconds !== undefined) {
      params.push(["sinceSeconds", String(options.sinceSeconds)]);
    }
    if (options.tailLines !== undefined) {
      params.push(["tailLines", String(options.tailLines)]);
    }
  } else {
    params.push(["sinceTime", lastTimestamp]);
  }
  return HttpClientRequest.setUrlParams(
    apiRequest(connected, logPath(options)),
    params
  );
};

// Every response is checked before its body is read: a 401/403 must surface
// as itself, never as an empty stream or a decode failure.
const checkedStatus = (
  response: HttpClientResponse.HttpClientResponse,
  path: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, KubernetesError> => {
  const { status } = response;
  if (status < 200 || status >= 300) {
    return Effect.fail(
      kubernetesError(
        "watch",
        `the API server answered ${status} for ${path}`,
        status
      )
    );
  }
  return Effect.succeed(response);
};

// One follow attempt, scoped to its connection. A clean server close is a
// drop: the stream ends in a typed failure so the reconnect loop reopens it
// rather than treating the end as a finished log.
const openAttempt = (
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  options: LogRequest,
  lastTimestamp: () => string | null,
  setLastTimestamp: (timestamp: string) => void
): Stream.Stream<LogLine, KubernetesError, FileSystem.FileSystem> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const connected = yield* connect(endpoint);
      const path = logPath(options);
      const labels = labelsFor(options);
      const response = yield* client
        .execute(logRequest(connected, options, lastTimestamp()))
        .pipe(
          Effect.mapError(() =>
            kubernetesError("watch", `cannot open the log stream for ${path}`)
          ),
          Effect.flatMap((answer) => checkedStatus(answer, path))
        );
      // The status is checked above, before the body is read: the body's
      // only failures now are transport breaks, so remapping them cannot
      // hide a refusal.
      return HttpClientResponse.stream(Effect.succeed(response)).pipe(
        Stream.mapError(() =>
          kubernetesError("watch", `the log stream for ${path} broke`)
        ),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line.trim() !== ""),
        // One malformed line is skipped with a warning, exactly like a
        // malformed watch object: a bad line must not end or loop the tail.
        Stream.mapEffect((line) =>
          Effect.matchEffect(lineFor(line, labels), {
            onFailure: (error) =>
              Effect.as(
                Effect.logWarning(
                  `skipping an undecodable pod log line: ${error.message}`
                ),
                null
              ),
            onSuccess: (decoded) => Effect.succeed<DecodedLine | null>(decoded),
          })
        ),
        Stream.filter((line): line is DecodedLine => line !== null),
        Stream.tap((decoded) =>
          Effect.sync(() => {
            setLastTimestamp(decoded.timestamp);
          })
        ),
        Stream.map((decoded) => decoded.line),
        Stream.concat(
          Stream.fail(
            kubernetesError("watch", `the log stream for ${path} closed`)
          )
        )
      );
    })
  );

// The follow stream. Options are decoded once at this boundary; the stream
// then reconnects forever on drops, resuming from the last line, and gives
// up when the API refuses the read.
export const podLogs = (
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  input: unknown,
  hooks?: ReconnectHooks | undefined,
  policy: ReconnectPolicy = defaultPolicy
): Stream.Stream<LogLine, KubernetesError, FileSystem.FileSystem> =>
  Stream.unwrap(
    Effect.map(decodeOptions(input), (options) => {
      let lastTimestamp: string | null = null;
      return withReconnectTuned(
        () =>
          openAttempt(
            client,
            endpoint,
            options,
            () => lastTimestamp,
            (timestamp) => {
              lastTimestamp = timestamp;
            }
          ),
        policy,
        hooks
      );
    })
  );
