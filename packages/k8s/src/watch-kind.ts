// The generic list-and-watch for any resource kind: the fresh snapshot
// first, then the live lines, retried with backoff on a drop or a refused
// watch and failing through on a refused list. Moved here from live.ts
// (SP-11) so a new kind is one KindSpec — path plus decoder — and
// nothing else: every kind shares this one story.
import type { FileSystem } from "effect";
import { Cause, Effect, Queue, Schedule, Stream } from "effect";
import type { HttpClient } from "effect/http";
import { HttpClientResponse } from "effect/http";

import { ListJson } from "./decode.ts";
import { apiRequest, connect } from "./endpoint.ts";
import type { Connected, Endpoint } from "./endpoint.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";
import { defaultPolicy, withReconnect } from "./reconnect.ts";
import type { ReconnectHooks, ReconnectPolicy } from "./reconnect.ts";
import type { KindSpec } from "./registry.ts";
import { eventFor } from "./watch-event.ts";

const REQUEST_TIMEOUT = "10 seconds";

// Every response is checked: a 401/403 must surface as itself, never as
// an empty list or a decode failure.
const checkedStatus = (
  response: HttpClientResponse.HttpClientResponse,
  kind: "list" | "watch",
  path: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, KubernetesError> => {
  const { status } = response;
  if (status < 200 || status >= 300) {
    return Effect.fail(
      kubernetesError(
        kind,
        `the API server answered ${status} for ${path}`,
        status
      )
    );
  }
  return Effect.succeed(response);
};

interface ListResult {
  readonly resourceVersion: string;
  readonly items: readonly unknown[];
}

const listOnce = (
  client: HttpClient.HttpClient,
  connected: Connected,
  path: string
): Effect.Effect<ListResult, KubernetesError> =>
  apiRequest(connected, path).pipe(
    client.execute,
    // Before the timeout check: a timeout must stay a timeout, not be
    // relabelled as unreachable by the transport-error mapping below.
    Effect.mapError(() =>
      kubernetesError("list", `cannot reach the API server listing ${path}`)
    ),
    Effect.timeoutOption(REQUEST_TIMEOUT),
    Effect.flatMap((result) => {
      if (result._tag === "None") {
        return Effect.fail(
          kubernetesError("list", `timed out listing ${path}`)
        );
      }
      return Effect.succeed(result.value);
    }),
    Effect.flatMap((response) => checkedStatus(response, "list", path)),
    Effect.flatMap((response) =>
      HttpClientResponse.schemaBodyJson(ListJson)(response).pipe(
        Effect.mapError(() =>
          kubernetesError("decode", `malformed JSON listing ${path}`)
        )
      )
    ),
    Effect.map((listed) => ({
      items: listed.items,
      resourceVersion: listed.metadata.resourceVersion ?? "0",
    }))
  );

// One watch attempt, scoped to its connection: the fresh snapshot first,
// then the live lines. The stream ENDS (typed failure) when the server
// closes the watch, so the reconnect loop sees a drop.
const snapshot = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>
) =>
  Effect.gen(function* () {
    const connected = yield* connect(endpoint);
    const listed = yield* listOnce(client, connected, spec.path);
    // One undecodable item in the snapshot is skipped with a warning,
    // exactly like the watch path: a malformed object must never fail
    // the attempt, because a transient list failure would re-list
    // forever against the same object.
    const decoded: A[] = [];
    for (const item of listed.items) {
      const outcome = yield* Effect.exit(spec.decode(item));
      if (outcome._tag === "Success") {
        decoded.push(outcome.value);
      } else {
        const failure = outcome.cause;
        const message = Cause.squash(failure);
        yield* Effect.logWarning(
          `skipping an undecodable object in the ${spec.path} snapshot: ${message}`
        );
      }
    }
    return { connected, decoded, resourceVersion: listed.resourceVersion };
  });

// An expired resourceVersion is accepted and then answered with an ERROR
// envelope. A quiet watch sends nothing, so the wait is bounded: an error
// after it follows a published snapshot.
const REJECTION_WINDOW = "500 millis";

const openWatch = (
  client: HttpClient.HttpClient,
  connected: Connected,
  path: string,
  resourceVersion: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, KubernetesError> => {
  const unopened = () =>
    kubernetesError("watch", `cannot open the watch connection for ${path}`);
  return apiRequest(
    connected,
    `${path}?watch=true&resourceVersion=${resourceVersion}`
  ).pipe(
    client.execute,
    Effect.mapError(unopened),
    Effect.timeoutOption(REQUEST_TIMEOUT),
    Effect.flatMap((result) =>
      result._tag === "None"
        ? Effect.fail(unopened())
        : checkedStatus(result.value, "watch", path)
    )
  );
};

const openAttempt = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>
): Stream.Stream<ResourceEvent<A>, KubernetesError, FileSystem.FileSystem> => {
  const poll = spec.pollInterval;
  if (poll !== undefined) {
    return Stream.fromEffectSchedule(
      Effect.map(
        snapshot(client, endpoint, spec),
        ({ decoded }): ResourceEvent<A> => ({
          type: "SYNC",
          values: decoded,
        })
      ),
      Schedule.spaced(poll)
    );
  }
  return Stream.unwrap(
    Effect.gen(function* () {
      const { connected, decoded, resourceVersion } = yield* snapshot(
        client,
        endpoint,
        spec
      );
      // Accepted before the snapshot is emitted: a role may list and not
      // watch, and that list must not read as live.
      const response = yield* openWatch(
        client,
        connected,
        spec.path,
        resourceVersion
      );
      const lines = response.stream.pipe(
        Stream.mapError(() =>
          kubernetesError("watch", `the watch stream for ${spec.path} broke`)
        ),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line.trim() !== ""),
        Stream.mapEffect((line) => eventFor(line, spec.decode)),
        Stream.filter((event) => event !== null)
      );
      const events = yield* Stream.toQueue(lines, { capacity: 16 });
      yield* Queue.peek(events).pipe(
        Effect.timeoutOption(REJECTION_WINDOW),
        Effect.catchTag("Done", () =>
          Effect.fail(
            kubernetesError(
              "watch",
              `the watch stream for ${spec.path} closed before any event`
            )
          )
        )
      );
      return Stream.succeed<ResourceEvent<A>>({
        type: "SYNC",
        values: decoded,
      }).pipe(
        Stream.concat(Stream.fromQueue(events)),
        Stream.concat(
          Stream.fail(
            kubernetesError("watch", `the watch stream for ${spec.path} closed`)
          )
        )
      );
    })
  );
};

// The one watch every kind answers. The stream never ends on transient
// failures; each attempt begins after the measured backoff, and a
// permission refusal fails through instead of hiding behind it.
export const watchKind = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>,
  hooks?: ReconnectHooks | undefined,
  reconnectPolicy: ReconnectPolicy = defaultPolicy
): Stream.Stream<ResourceEvent<A>, KubernetesError, FileSystem.FileSystem> =>
  withReconnect(
    () => openAttempt(client, endpoint, spec),
    reconnectPolicy,
    hooks
  );
