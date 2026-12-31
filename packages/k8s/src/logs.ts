// The bounded pod log stream used by the Console detail view. It is opened
// only for one observed Pod/container identity and never returns raw lines.
import type { LogLine } from "@homelab/domain/logline";
import { LogLine as LogLineSchema } from "@homelab/domain/logline";
import type { FileSystem } from "effect";
import { Effect, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { apiRequest, connect, releasedOnFailure } from "./endpoint.ts";
import type { Connected, Endpoint } from "./endpoint.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError } from "./errors.ts";

const MAX_TAIL_LINES = 200;
const MAX_STREAM_LINES = 200;
const MAX_LINE_LENGTH = 2048;
const MAX_STREAM_BYTES = 512 * 1024;
const DNS_LABEL = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const validNamespaceOrContainer = (value: string): boolean =>
  value.length <= 63 && DNS_LABEL.test(value);
const validPodName = (value: string): boolean =>
  value.length <= 253 && value.split(".").every(validNamespaceOrContainer);

// Every request names one observed container and supplies an explicit tail,
// follow mode and previous/current selection. There are no arbitrary windows.
export const PodLogOptions = Schema.Struct({
  container: Schema.String,
  follow: Schema.Boolean,
  namespace: Schema.String,
  pod: Schema.String,
  previous: Schema.Boolean,
  tailLines: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(MAX_TAIL_LINES)
  ),
});
export type PodLogOptions = typeof PodLogOptions.Type;

type LogRequest = PodLogOptions;

const validOptions = (options: LogRequest): boolean =>
  validNamespaceOrContainer(options.namespace) &&
  validPodName(options.pod) &&
  validNamespaceOrContainer(options.container);

// This is a conservative display redactor, not a guarantee that arbitrary
// application output is safe. Kubernetes chunks are decoded before lines
// reach this function, so credentials split across network chunks are still
// matched as one value. URLs are removed because query strings often carry
// credentials that cannot be recognized reliably.
// oxlint-disable-next-line prefer-named-capture-group -- the capture is used only as a credential marker.
export const redactPodLogLine = (value: string): string =>
  /\b(?<credential>authorization|proxy-authorization|password|passwd|token|secret|api[_-]?key|client[_-]?secret)\b|\bBearer\s+\S|https?:\/\/|\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu.test(
    value
  )
    ? "[sensitive content redacted]"
    : value.slice(0, MAX_LINE_LENGTH);

const decodeOptions = (
  input: unknown
): Effect.Effect<LogRequest, KubernetesError> =>
  Schema.decodeUnknownEffect(PodLogOptions)(input).pipe(
    Effect.filterOrFail(validOptions, () =>
      kubernetesError(
        "decode",
        "the pod log request is outside its fixed bounds"
      )
    ),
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

const labelsFor = (options: LogRequest): Readonly<Record<string, string>> => ({
  container: options.container,
  namespace: options.namespace,
  pod: options.pod,
});

const lineFor = (
  raw: string,
  labels: Readonly<Record<string, string>>
): Effect.Effect<LogLine, KubernetesError> =>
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
    return line;
  });

const logPath = (options: LogRequest): string =>
  `/api/v1/namespaces/${encodeURIComponent(options.namespace)}/pods/${encodeURIComponent(options.pod)}/log`;

// The endpoint is built only from observed namespace, Pod and container
// identifiers; users cannot provide a URL or path.
const logRequest = (
  connected: Connected,
  options: LogRequest
): HttpClientRequest.HttpClientRequest => {
  const params: [string, string][] = [
    ["follow", options.follow ? "true" : "false"],
    ["timestamps", "true"],
    ["container", options.container],
    ["previous", String(options.previous)],
    ["tailLines", String(options.tailLines)],
  ];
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
  options: LogRequest
): Stream.Stream<LogLine, KubernetesError, FileSystem.FileSystem> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const connected = yield* connect(endpoint);
      const path = logPath(options);
      const labels = labelsFor(options);
      const response = yield* HttpClient.withScope(client)
        .execute(logRequest(connected, options))
        .pipe(
          Effect.mapError(() =>
            kubernetesError("watch", `cannot open the log stream for ${path}`)
          ),
          Effect.flatMap((answer) => checkedStatus(answer, path)),
          releasedOnFailure
        );
      // The status is checked above, before the body is read: the body's
      // only failures now are transport breaks, so remapping them cannot
      // hide a refusal.
      const body = HttpClientResponse.stream(Effect.succeed(response)).pipe(
        Stream.mapError(() =>
          kubernetesError("watch", `the log stream for ${path} broke`)
        )
      );
      const boundedBody = Stream.mapAccum(
        body,
        () => 0,
        (used, chunk) => {
          const remaining = MAX_STREAM_BYTES - used;
          if (remaining <= 0) {
            return [used, [new Uint8Array(0)]] as const;
          }
          const accepted =
            chunk.byteLength <= remaining ? chunk : chunk.slice(0, remaining);
          return [used + accepted.byteLength, [accepted]] as const;
        }
      ).pipe(Stream.takeWhile((chunk) => chunk.byteLength > 0));
      return boundedBody.pipe(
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
            onSuccess: (decoded) => Effect.succeed<LogLine | null>(decoded),
          })
        ),
        Stream.filter((line): line is LogLine => line !== null),
        Stream.map((line) => ({ ...line, line: redactPodLogLine(line.line) })),
        options.follow === false
          ? (stream) => stream
          : Stream.concat(
              Stream.fail(
                kubernetesError("watch", `the log stream for ${path} closed`)
              )
            )
      );
    })
  );

// The follow stream. Options are decoded once at this boundary; it has a
// fixed byte, line and duration caps and the caller's scope cancels the
// upstream request on navigation.
export const podLogs = (
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  input: unknown
): Stream.Stream<LogLine, KubernetesError, FileSystem.FileSystem> =>
  Stream.unwrap(
    Effect.map(decodeOptions(input), (options) =>
      openAttempt(client, endpoint, options).pipe(
        Stream.take(MAX_STREAM_LINES),
        Stream.interruptWhen(Effect.asVoid(Effect.sleep("5 minutes")))
      )
    )
  );
