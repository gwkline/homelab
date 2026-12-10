import type { WatchStatus } from "@homelab/api/live";
import type { Ingress } from "@homelab/domain/ingress";
import type { Service } from "@homelab/domain/service";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { ReconnectStatus } from "@homelab/k8s/reconnect";
import { Context, Effect, Layer, PubSub, Ref, Stream } from "effect";

// The one server-side fold of Services, Ingresses and Pods: each watch is
// opened once, folded into whole-collection state (the pure folds live in
// services-folds.ts), joined at read time, and broadcast as status
// envelopes. The RPC layer pushes those envelopes as stream elements, so
// one set of Kubernetes connections serves any number of clients.
import type { ServicesWatch } from "../../../../../../packages/api/src/services.ts";
import { ingressSpec } from "../../../../../../packages/k8s/src/kinds/ingress.ts";
import { serviceSpec } from "../../../../../../packages/k8s/src/kinds/service.ts";
import { nowIso } from "../../dev-clock.ts";
import { statusFor } from "../../machines-feeds.ts";
import { combinedStatus, servicesFeedToWatch } from "./services-feeds.ts";
import {
  foldIngresses,
  foldServicePods,
  foldServices,
} from "./services-folds.ts";
import type { ServicePod } from "./services-kinds.ts";
import { servicePodSpec } from "./services-kinds.ts";

interface ServicesStateShape {
  readonly services: Effect.Effect<ServicesWatch>;
  readonly servicesChanges: Stream.Stream<ServicesWatch>;
}

// The three sources report transitions independently; the envelope states
// their combined condition, so one refusal is never hidden by two live
// watches.
const initialStatus: WatchStatus = "live";

export class ServicesState extends Context.Service<
  ServicesState,
  ServicesStateShape
>()("homelab/ServicesState") {
  static readonly layer = Layer.effect(
    ServicesState,
    Effect.gen(function* () {
      const kubernetes = yield* Kubernetes;

      const servicesRef = yield* Ref.make<ReadonlyMap<string, Service>>(
        new Map()
      );
      const ingressesRef = yield* Ref.make<ReadonlyMap<string, Ingress>>(
        new Map()
      );
      const podsRef = yield* Ref.make<ReadonlyMap<string, ServicePod>>(
        new Map()
      );
      const serviceStatusRef = yield* Ref.make<WatchStatus>(initialStatus);
      const ingressStatusRef = yield* Ref.make<WatchStatus>(initialStatus);
      const podStatusRef = yield* Ref.make<WatchStatus>(initialStatus);
      const updateRef = yield* Ref.make<string | null>(null);
      const statusRef = yield* Ref.make<{
        readonly since: string | null;
        readonly status: WatchStatus;
      }>({ since: null, status: initialStatus });

      // Dropping, not bounded: every element is whole state, so a slow
      // subscriber loses nothing it cannot recover from the next element,
      // and the fold never blocks behind it.
      const feeds = yield* PubSub.dropping<ServicesWatch>(64);

      const publish = Effect.gen(function* () {
        const services = yield* Ref.get(servicesRef);
        const ingresses = yield* Ref.get(ingressesRef);
        const pods = yield* Ref.get(podsRef);
        const lastUpdatedAt = yield* Ref.get(updateRef);
        const status = yield* Ref.get(statusRef);
        yield* PubSub.publish(
          feeds,
          servicesFeedToWatch({
            ingresses,
            lastUpdatedAt,
            pods,
            services,
            since: status.since,
            status: status.status,
          })
        );
      });

      // Recompute the combined condition from all three sources and only
      // move `since` when the condition itself changes, so the page can
      // say how long it has been degraded.
      const publishStatus = Effect.gen(function* () {
        const sourceStatuses = yield* Effect.all([
          Ref.get(serviceStatusRef),
          Ref.get(ingressStatusRef),
          Ref.get(podStatusRef),
        ]);
        const status = combinedStatus(sourceStatuses);
        const current = yield* Ref.get(statusRef);
        const since = current.status === status ? current.since : nowIso();
        yield* Ref.set(statusRef, { since, status });
        yield* publish;
      });

      const onStatus =
        (ref: Ref.Ref<WatchStatus>) =>
        (update: ReconnectStatus): Effect.Effect<void> =>
          Effect.andThen(Ref.set(ref, statusFor(update).status), publishStatus);

      const drainServices = kubernetes
        .watchKind(serviceSpec, { onStatus: onStatus(serviceStatusRef) })
        .pipe(
          Stream.mapAccum(
            (): ReadonlyMap<string, Service> => new Map(),
            (state, event: ResourceEvent<Service>) => {
              const next = foldServices(state, event);
              return [next, [next] as const] as const;
            }
          ),
          Stream.mapEffect((state) =>
            Effect.andThen(
              Ref.set(servicesRef, state),
              Effect.andThen(Ref.set(updateRef, nowIso()), publish)
            )
          ),
          // A permanent failure was already reported through the status
          // hook; the drain ends so the fold stops pretending to watch,
          // and the last true envelope stays on screen.
          Stream.catchTag("KubernetesError", () => Stream.empty),
          Stream.runDrain,
          Effect.forkScoped
        );
      yield* drainServices;

      const drainIngresses = kubernetes
        .watchKind(ingressSpec, { onStatus: onStatus(ingressStatusRef) })
        .pipe(
          Stream.mapAccum(
            (): ReadonlyMap<string, Ingress> => new Map(),
            (state, event: ResourceEvent<Ingress>) => {
              const next = foldIngresses(state, event);
              return [next, [next] as const] as const;
            }
          ),
          Stream.mapEffect((state) =>
            Effect.andThen(
              Ref.set(ingressesRef, state),
              Effect.andThen(Ref.set(updateRef, nowIso()), publish)
            )
          ),
          Stream.catchTag("KubernetesError", () => Stream.empty),
          Stream.runDrain,
          Effect.forkScoped
        );
      yield* drainIngresses;

      const drainPods = kubernetes
        .watchKind(servicePodSpec, { onStatus: onStatus(podStatusRef) })
        .pipe(
          Stream.mapAccum(
            (): ReadonlyMap<string, ServicePod> => new Map(),
            (state, event: ResourceEvent<ServicePod>) => {
              const next = foldServicePods(state, event);
              return [next, [next] as const] as const;
            }
          ),
          Stream.mapEffect((state) =>
            Effect.andThen(
              Ref.set(podsRef, state),
              Effect.andThen(Ref.set(updateRef, nowIso()), publish)
            )
          ),
          Stream.catchTag("KubernetesError", () => Stream.empty),
          Stream.runDrain,
          Effect.forkScoped
        );
      yield* drainPods;

      // The whole-envelope read, used as the first stream element so a
      // subscriber never waits for the next cluster event.
      const read = (): Effect.Effect<ServicesWatch> =>
        Effect.map(
          Effect.all([
            Ref.get(servicesRef),
            Ref.get(ingressesRef),
            Ref.get(podsRef),
            Ref.get(updateRef),
            Ref.get(statusRef),
          ]),
          ([services, ingresses, pods, lastUpdatedAt, status]) =>
            servicesFeedToWatch({
              ingresses,
              lastUpdatedAt,
              pods,
              services,
              since: status.since,
              status: status.status,
            })
        );

      return ServicesState.of({
        services: read(),
        servicesChanges: Stream.unwrap(
          Effect.map(PubSub.subscribe(feeds), (subscription) =>
            Stream.unwrap(
              Effect.map(read(), (current) =>
                Stream.concat(
                  Stream.succeed(current),
                  Stream.fromSubscription(subscription)
                )
              )
            )
          )
        ),
      });
    })
  );
}
