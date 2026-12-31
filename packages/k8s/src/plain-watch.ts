// An ordinary watch from a list's resourceVersion delivers every change at
// once, but opening it proves nothing: an ERROR can still follow. The rows are
// confirmed by the first line that meets confirmation.ts, never by time.
import { Effect, Option, Stream } from "effect";
import type { HttpClient } from "effect/http";

import { confirms } from "./confirmation.ts";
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
  // As listed, before any line changes what is held.
  const listed = [...objects.values()].map(({ ref }) => ref);
  const step = (item: WatchItem<A>) =>
    Effect.gen(function* () {
      const change = "ref" in item ? item : undefined;
      const key = change && (yield* keyOf(identities, change, spec.path));
      const events =
        change && Option.isSome(change.value)
          ? [{ type: change.type, value: change.value.value }]
          : none;
      const apply = () => {
        if (change) {
          applyChange(objects, key, change);
        }
      };
      if (proven) {
        apply();
        return events;
      }
      if (!confirms(item, listed, spec.clusterScoped === true)) {
        apply();
        const values = overConfirmed(confirmed.objects, objects);
        return change && !vouched()
          ? [{ type: "SYNC", unconfirmed: true, values } as const]
          : none;
      }
      proven = yield* claim;
      if (!proven) {
        return none;
      }
      // Applied first, so no confirmed reading is older than its proof.
      apply();
      confirmed.objects = objects;
      return [{ type: "SYNC", values: valuesOf(objects) } as const, ...events];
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
        `watch=true&allowWatchBookmarks=true&resourceVersion=${encodeURIComponent(resourceVersion ?? "")}`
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
