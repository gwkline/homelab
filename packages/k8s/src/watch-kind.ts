// The generic list-and-watch for any resource kind: listed rows first, still
// unconfirmed, then whichever vouches for them first of the watch's own
// snapshot (WatchList) and a plain watch from the list, retried with backoff
// on a drop or a refused watch. Moved here from live.ts (SP-11) so a new kind
// is one KindSpec — path plus decoder — and nothing else: every kind shares
// this one story.
import type { FileSystem } from "effect";
import { Clock, Deferred, Effect, Option, Schedule, Stream } from "effect";
import type { HttpClient } from "effect/http";

import type { Endpoint } from "./endpoint.ts";
import { isUnconfirmed } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";
import { noIdentities } from "./identities.ts";
import type { Identities } from "./identities.ts";
import { initialSnapshot, SNAPSHOT_MS } from "./initial-events.ts";
import { snapshot } from "./list.ts";
import type { Listed } from "./list.ts";
import { applyChange, overConfirmed, valuesOf } from "./objects.ts";
import type { Objects } from "./objects.ts";
import { closed, keyOf, openWatch } from "./open-watch.ts";
import { plainWatch } from "./plain-watch.ts";
import type { Vouching } from "./plain-watch.ts";
import { defaultPolicy, withReconnect } from "./reconnect.ts";
import type { ReconnectHooks, ReconnectPolicy } from "./reconnect.ts";
import type { KindSpec } from "./registry.ts";
import type { WatchItem } from "./watch-event.ts";

const WATCH_LIST =
  "watch=true&allowWatchBookmarks=true&sendInitialEvents=true&resourceVersionMatch=NotOlderThan";

// The rows the last vouched-for watch held, across this subscription's
// attempts.
interface Confirmed<A> {
  objects: Objects<A>;
}

const liveEvent = <A>(
  identities: Identities,
  objects: Objects<A>,
  item: WatchItem<A> | null,
  path: string
): Effect.Effect<ResourceEvent<A> | null, KubernetesError> => {
  if (item === null || item.type === "INITIAL_END") {
    return Effect.succeed(null);
  }
  return Effect.map(keyOf(identities, item, path), (key) => {
    applyChange(objects, key, item);
    const { type, value } = item;
    return Option.isSome(value) ? { type, value: value.value } : null;
  });
};

// The WatchList: its own snapshot, then the live lines.
const listingWatch = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>,
  end: number,
  confirmed: Confirmed<A>,
  claim: Vouching["claim"]
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const lines = yield* openWatch(client, endpoint, spec, WATCH_LIST);
      const items = yield* Stream.toQueue(lines, { capacity: 16 });
      const identities = noIdentities();
      const objects = yield* initialSnapshot(items, spec.path, identities, end);
      if (!(yield* claim)) {
        return Stream.empty;
      }
      confirmed.objects = objects;
      return Stream.succeed<ResourceEvent<A>>({
        type: "SYNC",
        values: valuesOf(objects),
      }).pipe(
        Stream.concat(
          Stream.fromQueue(items).pipe(
            Stream.mapEffect((item) =>
              liveEvent(identities, objects, item, spec.path)
            ),
            Stream.filter((event) => event !== null)
          )
        ),
        Stream.concat(closed(spec.path))
      );
    })
  );

// Both watches at once, keeping whichever vouches for the rows first: a
// WatchList does so without waiting, but not every server sends its end, and
// the plain watch is delivering changes meanwhile.
const eitherWatch = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>,
  end: number,
  confirmed: Confirmed<A>,
  listed: Listed<A>
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const listingWon = yield* Deferred.make<true>();
      const plainWon = yield* Deferred.make<true>();
      let winner: "listing" | "plain" | undefined;
      const claim = (watch: "listing" | "plain") =>
        Effect.suspend(() => {
          winner ??= watch;
          return Effect.as(
            Deferred.succeed(
              winner === "listing" ? listingWon : plainWon,
              true
            ),
            winner === watch
          );
        });
      const vouched = () => winner !== undefined;
      const listing = listingWatch(
        client,
        endpoint,
        spec,
        end,
        confirmed,
        claim("listing")
      ).pipe(
        // Until it wins, its failure leaves the plain watch to carry on.
        Stream.catchTag("KubernetesError", (error) =>
          winner === "listing"
            ? Stream.fail(error)
            : Stream.fromEffectDrain(Effect.logWarning(error.message))
        ),
        Stream.interruptWhen(Deferred.await(plainWon))
      );
      const plain = plainWatch(client, endpoint, spec, listed, confirmed, {
        claim: claim("plain"),
        vouched,
      }).pipe(Stream.interruptWhen(Deferred.await(listingWon)));
      return Stream.merge(plain, listing);
    })
  );

// One attempt. The stream ENDS (typed failure) when the server closes the
// watch, so the reconnect loop sees a drop.
const openAttempt = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>,
  confirmed: Confirmed<A>
): Stream.Stream<ResourceEvent<A>, KubernetesError, FileSystem.FileSystem> => {
  const poll = spec.pollInterval;
  if (poll !== undefined) {
    return Stream.fromEffectSchedule(
      Effect.map(
        snapshot(client, endpoint, spec),
        ({ objects }): ResourceEvent<A> => ({
          type: "SYNC",
          values: valuesOf(objects),
        })
      ),
      Schedule.spaced(poll)
    );
  }
  return Stream.unwrap(
    Effect.gen(function* () {
      const end = (yield* Clock.currentTimeMillis) + SNAPSHOT_MS;
      // A failed list is left to the watch to report.
      const listed = yield* snapshot(client, endpoint, spec).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(`cannot list ${spec.path}: ${error.message}`)
        ),
        Effect.option
      );
      const alone = () =>
        listingWatch(
          client,
          endpoint,
          spec,
          end,
          confirmed,
          Effect.succeed(true)
        );
      if (Option.isNone(listed)) {
        return alone();
      }
      return Stream.succeed<ResourceEvent<A>>({
        type: "SYNC",
        unconfirmed: true,
        values: overConfirmed(confirmed.objects, listed.value.objects),
      }).pipe(
        Stream.concat(
          listed.value.resourceVersion
            ? eitherWatch(client, endpoint, spec, end, confirmed, listed.value)
            : alone()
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
  Stream.suspend(() => {
    const confirmed: Confirmed<A> = { objects: new Map() };
    return withReconnect(
      () => openAttempt(client, endpoint, spec, confirmed),
      reconnectPolicy,
      hooks,
      (event) => !isUnconfirmed(event)
    );
  });
