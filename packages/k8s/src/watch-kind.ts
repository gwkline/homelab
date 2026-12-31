// The generic list-and-watch for any resource kind: listed rows first, still
// unconfirmed, then the watch's own snapshot (WatchList) and the live lines,
// retried with backoff on a drop or a refused watch. Moved here from live.ts
// (SP-11) so a new kind is one KindSpec — path plus decoder — and
// nothing else: every kind shares this one story.
import type { FileSystem } from "effect";
import { Cause, Clock, Effect, Schedule, Stream, Option } from "effect";
import type { HttpClient } from "effect/http";
import { HttpClientResponse } from "effect/http";

import { ListJson } from "./decode.ts";
import { apiRequest, connect } from "./endpoint.ts";
import type { Connected, Endpoint } from "./endpoint.ts";
import { isUnconfirmed, kubernetesError } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";
import { identify, noIdentities } from "./identities.ts";
import type { Identities } from "./identities.ts";
import { initialSnapshot, SNAPSHOT_MS } from "./initial-events.ts";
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

// A live change holds to the identities the snapshot was built from: one that
// contradicts them ends the attempt, and the next one reads the truth afresh.
const liveEvent = <A>(
  identities: Identities,
  item: WatchItem<A> | null,
  path: string
): Effect.Effect<ResourceEvent<A> | null, KubernetesError> => {
  if (item === null || item.type === "INITIAL_END") {
    return Effect.succeed(null);
  }
  const identified = identify(identities, item);
  if (identified._tag === "refused") {
    return Effect.fail(
      kubernetesError(
        "watch",
        `the watch stream for ${path} ${identified.reason}`
      )
    );
  }
  const { type, value } = item;
  return Effect.succeed(
    Option.isSome(value) ? { type, value: value.value } : null
  );
};

// The rows as a list has them, so that reading them never waits on a watch
// finishing its snapshot. A failed list is left to the watch to report.
const listedFirst = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>
) =>
  snapshot(client, endpoint, spec).pipe(
    Effect.timeout(SNAPSHOT_MS),
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.as(
          Effect.logWarning(`cannot list ${spec.path}: ${error.message}`),
          []
        ),
      onSuccess: (values) =>
        Effect.succeed<readonly ResourceEvent<A>[]>([
          { type: "SYNC", unconfirmed: true, values },
        ]),
    })
  );

// The watch's own snapshot, then the live lines. The stream ENDS (typed failure)
// when the server closes the watch, so the reconnect loop sees a drop.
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
  const watched = (end: number) =>
    Stream.unwrap(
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
          Stream.mapEffect((line) => eventFor(line, spec.decode))
        );
        const items = yield* Stream.toQueue(lines, { capacity: 16 });
        const identities = noIdentities();
        const initial = yield* initialSnapshot(
          items,
          spec.path,
          identities,
          end
        );
        return Stream.succeed(initial).pipe(
          Stream.concat(
            Stream.fromQueue(items).pipe(
              Stream.mapEffect((item) =>
                liveEvent(identities, item, spec.path)
              ),
              Stream.filter((event) => event !== null)
            )
          ),
          Stream.concat(
            Stream.fail(
              kubernetesError(
                "watch",
                `the watch stream for ${spec.path} closed`
              )
            )
          )
        );
      })
    );
  return Stream.unwrap(
    Effect.map(Clock.currentTimeMillis, (now) =>
      Stream.concat(
        Stream.fromIterableEffect(listedFirst(client, endpoint, spec)),
        watched(now + SNAPSHOT_MS)
      )
    )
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
    hooks,
    (event) => !isUnconfirmed(event)
  );
