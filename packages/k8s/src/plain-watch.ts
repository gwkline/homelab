// An ordinary watch from a list's resourceVersion delivers every change at
// once, but opening it proves nothing: an ERROR can still follow. The rows are
// confirmed by the first bookmark or change it sends, never by time.
import { Effect, Option, Stream } from "effect";
import type { HttpClient } from "effect/http";

import type { Endpoint } from "./endpoint.ts";
import { kubernetesError } from "./errors.ts";
import type { ResourceEvent } from "./errors.ts";
import { SNAPSHOT_MS } from "./initial-events.ts";
import type { Listed } from "./list.ts";
import { applyChange, overConfirmed, valuesOf } from "./objects.ts";
import type { Objects } from "./objects.ts";
import { closed, keyOf, openWatch } from "./open-watch.ts";
import type { KindSpec } from "./registry.ts";
import type { WatchItem } from "./watch-event.ts";

// Which of an attempt's two watches vouched for its rows first.
export interface Vouching {
  // False if the other watch already has.
  readonly claim: Effect.Effect<boolean>;
  readonly vouched: () => boolean;
}

export const plainWatch = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  spec: KindSpec<A>,
  { identities, objects, resourceVersion }: Listed<A>,
  confirmed: { objects: Objects<A> },
  { claim, vouched }: Vouching
) => {
  let proven = false;
  const none: readonly ResourceEvent<A>[] = [];
  const prove = Effect.gen(function* () {
    proven = yield* claim;
    if (!proven) {
      return none;
    }
    confirmed.objects = objects;
    return [{ type: "SYNC", values: valuesOf(objects) } as const];
  });
  const step = (item: WatchItem<A> | null) =>
    Effect.gen(function* () {
      if (item === null || item.type === "INITIAL_END") {
        return proven ? none : yield* prove;
      }
      const key = yield* keyOf(identities, item, spec.path);
      const { ref, type, value } = item;
      const events: readonly ResourceEvent<A>[] = Option.isSome(value)
        ? [{ type, value: value.value }]
        : none;
      if (proven) {
        applyChange(objects, key, item);
        return events;
      }
      // A change naming nothing could have come from anywhere, and so cannot
      // vouch for the rows; it still shows.
      if (!ref.name && !ref.uid) {
        applyChange(objects, key, item);
        const values = overConfirmed(confirmed.objects, objects);
        return vouched()
          ? none
          : [{ type: "SYNC", unconfirmed: true, values } as const];
      }
      const before = yield* prove;
      if (before.length === 0) {
        return none;
      }
      applyChange(objects, key, item);
      return [...before, ...events];
    });
  // A watch that has proved nothing by then is replaced by a new list.
  const unproven = Effect.sleep(SNAPSHOT_MS).pipe(
    Effect.andThen(
      Effect.suspend(() =>
        vouched()
          ? Effect.never
          : Effect.fail(
              kubernetesError(
                "watch",
                `the watch stream for ${spec.path} never confirmed its list`
              )
            )
      )
    )
  );
  return Stream.unwrap(
    Effect.map(
      openWatch(
        client,
        endpoint,
        spec,
        `watch=true&allowWatchBookmarks=true&resourceVersion=${resourceVersion}`
      ),
      (items) =>
        items.pipe(
          Stream.mapEffect(step),
          Stream.flattenIterable,
          Stream.concat(closed(spec.path)),
          Stream.interruptWhen(unproven)
        )
    )
  );
};
