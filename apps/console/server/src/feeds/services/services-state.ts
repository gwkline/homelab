import type { WatchStatus } from "@homelab/api/live";
import type { ServicesWatch } from "@homelab/api/services";
import { isPermanent, statusAfter } from "@homelab/k8s/errors";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { ingressSpec } from "@homelab/k8s/kinds/ingress";
import { serviceSpec } from "@homelab/k8s/kinds/service";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { KindSpec } from "@homelab/k8s/registry";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  PubSub,
  Stream,
  SynchronizedRef,
} from "effect";

import { combinedStatus, servicesFeedToWatch } from "./services-feeds.ts";
import type { ServicesFeed } from "./services-feeds.ts";
import {
  foldIngresses,
  foldServicePods,
  foldServices,
} from "./services-folds.ts";
import { servicePodSpec } from "./services-kinds.ts";

type Source = "services" | "ingresses" | "pods";

interface State extends ServicesFeed {
  readonly sources: Readonly<Record<Source, WatchStatus>>;
}

const initial: State = {
  ingresses: new Map(),
  ingressesStatus: "reconnecting",
  lastUpdatedAt: null,
  pods: new Map(),
  podsStatus: "reconnecting",
  services: new Map(),
  servicesStatus: "reconnecting",
  since: null,
  sources: {
    ingresses: "reconnecting",
    pods: "reconnecting",
    services: "reconnecting",
  },
  status: "reconnecting",
};

export class ServicesState extends Context.Service<
  ServicesState,
  { readonly servicesChanges: Stream.Stream<ServicesWatch> }
>()("homelab/ServicesState") {
  static readonly layer = Layer.effect(
    ServicesState,
    Effect.gen(function* () {
      const kubernetes = yield* Kubernetes;
      const state = yield* SynchronizedRef.make(initial);
      // Every message replaces all rows. Keep the latest even when a client
      // stops reading during a burst or subscribes after the last update.
      const bus = yield* PubSub.sliding<ServicesWatch>({
        capacity: 1,
        replay: 1,
      });
      yield* PubSub.publish(bus, servicesFeedToWatch(initial));

      const update = (
        source: Source,
        reported: WatchStatus | ((current: WatchStatus) => WatchStatus),
        apply?: (current: State) => ServicesFeed
      ) =>
        SynchronizedRef.updateEffect(state, (current) =>
          Effect.gen(function* () {
            if (
              apply === undefined &&
              current.sources[source] === reported &&
              current.since !== null
            ) {
              return current;
            }
            const now = DateTime.formatIso(yield* DateTime.now);
            const status =
              typeof reported === "function"
                ? reported(current.sources[source])
                : reported;
            const sources = { ...current.sources, [source]: status };
            const combined = combinedStatus(Object.values(sources));
            const next: State = {
              ...(apply === undefined ? current : apply(current)),
              ingressesStatus: sources.ingresses,
              lastUpdatedAt: apply === undefined ? current.lastUpdatedAt : now,
              podsStatus: sources.pods,
              servicesStatus: sources.services,
              since: combined === current.status ? (current.since ?? now) : now,
              sources,
              status: combined,
            };
            yield* PubSub.publish(bus, servicesFeedToWatch(next));
            return next;
          })
        );

      const watch = <A>(
        source: Source,
        spec: KindSpec<A>,
        fold: (current: State, event: ResourceEvent<A>) => ServicesFeed
      ) =>
        kubernetes
          .watchKind(spec, {
            // Live is published with the corresponding rows, so the initial
            // LIST can never appear as a live empty collection before it arrives.
            onStatus: (status) => {
              if (status._tag === "live") {
                return Effect.void;
              }
              return update(
                source,
                status._tag === "permanent"
                  ? "permission-denied"
                  : "reconnecting"
              );
            },
          })
          .pipe(
            Stream.runForEach((event) =>
              update(
                source,
                (status) => statusAfter(event, status),
                (current) => fold(current, event)
              )
            ),
            Effect.catchTag("KubernetesError", (error) =>
              update(
                source,
                isPermanent(error) ? "permission-denied" : "reconnecting"
              )
            ),
            Effect.forkScoped
          );

      yield* watch("services", serviceSpec, (current, event) => ({
        ...current,
        services: foldServices(current.services, event),
      }));
      yield* watch("ingresses", ingressSpec, (current, event) => ({
        ...current,
        ingresses: foldIngresses(current.ingresses, event),
      }));
      yield* watch("pods", servicePodSpec, (current, event) => ({
        ...current,
        pods: foldServicePods(current.pods, event),
      }));
      return ServicesState.of({ servicesChanges: Stream.fromPubSub(bus) });
    })
  );
}
