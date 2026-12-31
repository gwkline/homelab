// The generic list-and-watch for any resource kind: the fresh snapshot
// first, then the live lines, retried with backoff on a drop or a refused
// watch. The API server sends the snapshot on the watch itself (WatchList);
// only polled kinds list, and a refused list fails through. Moved here from live.ts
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
import type { WatchItem } from "./watch-event.ts";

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

const listOnce = (
  client: HttpClient.HttpClient,
  connected: Connected,
  path: string
): Effect.Effect<readonly unknown[], KubernetesError> =>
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
    Effect.map((listed) => listed.items)
  );

// A polled kind's whole reading.
const snapshot = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>
) =>
  Effect.gen(function* () {
    const connected = yield* connect(endpoint);
    const items = yield* listOnce(client, connected, spec.path);
    // One undecodable item in the snapshot is skipped with a warning,
    // exactly like the watch path: a malformed object must never fail
    // the attempt, because a transient list failure would re-list
    // forever against the same object.
    const decoded: A[] = [];
    for (const item of items) {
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
    return decoded;
  });

const WATCH_LIST =
  "watch=true&allowWatchBookmarks=true&sendInitialEvents=true&resourceVersionMatch=NotOlderThan";

const openWatch = (
  client: HttpClient.HttpClient,
  connected: Connected,
  path: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, KubernetesError> => {
  const unopened = () =>
    kubernetesError("watch", `cannot open the watch connection for ${path}`);
  return apiRequest(connected, `${path}?${WATCH_LIST}`).pipe(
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

// Everything up to the end marker. The leading additions are the snapshot;
// whatever changed while it was being sent follows it. A server that never
// sends the marker, such as one that ignores WatchList, publishes nothing.
const initialEvents = <A>(
  items: Queue.Dequeue<WatchItem<A>, KubernetesError | Cause.Done>,
  path: string
) => {
  const unfinished = (how: string) =>
    Effect.fail(
      kubernetesError(
        "watch",
        `the watch stream for ${path} ${how} before its initial events ended`
      )
    );
  return Effect.gen(function* () {
    const values: A[] = [];
    const changes: ResourceEvent<A>[] = [];
    let item = yield* Queue.take(items);
    while (item.type !== "INITIAL_END") {
      if (item.type === "ADDED" && changes.length === 0) {
        values.push(item.value);
      } else {
        changes.push(item);
      }
      item = yield* Queue.take(items);
    }
    const sync: ResourceEvent<A> = { type: "SYNC", values };
    return [sync, ...changes];
  }).pipe(
    Effect.catchIf(Cause.isDone, () => unfinished("closed")),
    Effect.timeoutOption(REQUEST_TIMEOUT),
    Effect.flatMap((result) =>
      result._tag === "None"
        ? unfinished("stalled")
        : Effect.succeed(result.value)
    )
  );
};

// One watch attempt, scoped to its connection: the fresh snapshot first,
// then the live lines. The stream ENDS (typed failure) when the server
// closes the watch, so the reconnect loop sees a drop.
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
        (values): ResourceEvent<A> => ({ type: "SYNC", values })
      ),
      Schedule.spaced(poll)
    );
  }
  return Stream.unwrap(
    Effect.gen(function* () {
      const connected = yield* connect(endpoint);
      const response = yield* openWatch(client, connected, spec.path);
      const lines = response.stream.pipe(
        Stream.mapError(() =>
          kubernetesError("watch", `the watch stream for ${spec.path} broke`)
        ),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line.trim() !== ""),
        Stream.mapEffect((line) => eventFor(line, spec.decode)),
        Stream.filter((item) => item !== null)
      );
      const items = yield* Stream.toQueue(lines, { capacity: 16 });
      const initial = yield* initialEvents(items, spec.path);
      return Stream.fromIterable(initial).pipe(
        Stream.concat(
          Stream.filter(
            Stream.fromQueue(items),
            (item) => item.type !== "INITIAL_END"
          )
        ),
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
