import { PodDetailWatch } from "@homelab/api/machines";
import type { Pod } from "@homelab/domain/pod";
import { Effect, PubSub, Ref, Stream } from "effect";

import type { PodFeed } from "./machines-feeds.ts";
import { podKey } from "./machines-folds.ts";

interface PodStatus {
  readonly since: string | null;
  readonly status: PodDetailWatch["status"];
}

export const readPodDetailOf =
  (
    podsRef: Ref.Ref<ReadonlyMap<string, Pod>>,
    podStatusRef: Ref.Ref<PodStatus>,
    podUpdateRef: Ref.Ref<string | null>
  ) =>
  (namespace: string, name: string): Effect.Effect<PodDetailWatch> =>
    Effect.map(
      Effect.all([
        Ref.get(podsRef),
        Ref.get(podStatusRef),
        Ref.get(podUpdateRef),
      ]),
      ([pods, podStatus, lastUpdatedAt]) => {
        const pod = pods.get(podKey({ name, namespace }));
        let availability: PodDetailWatch["availability"];
        // Nothing has been heard from the watch yet, good or bad.
        const starting = podStatus.since === null && lastUpdatedAt === null;
        if (pod !== undefined) {
          availability = "found";
        } else if (starting) {
          availability = "loading";
        } else if (podStatus.status !== "live") {
          availability = "unavailable";
        } else if (lastUpdatedAt === null) {
          availability = "loading";
        } else {
          availability = "missing";
        }
        return PodDetailWatch.make({
          availability,
          lastUpdatedAt,
          pod: pod ?? null,
          since: podStatus.since,
          status: podStatus.status,
        });
      }
    );

export const podDetailChangesOf =
  (
    feeds: PubSub.PubSub<PodFeed>,
    read: (namespace: string, name: string) => Effect.Effect<PodDetailWatch>
  ) =>
  (namespace: string, name: string): Stream.Stream<PodDetailWatch> =>
    Stream.unwrap(
      Effect.map(PubSub.subscribe(feeds), (subscription) =>
        Stream.concat(
          Stream.unwrap(Effect.map(read(namespace, name), Stream.succeed)),
          Stream.fromSubscription(subscription).pipe(
            Stream.mapEffect(() => read(namespace, name))
          )
        )
      )
    );
