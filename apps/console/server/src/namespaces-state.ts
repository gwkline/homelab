import type { WatchStatus } from "@homelab/api/live";
import type { NamespacesWatch } from "@homelab/api/namespaces";
import { isPermanent, statusAfter } from "@homelab/k8s/errors";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { namespaceSpec } from "@homelab/k8s/kinds/namespace";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  PubSub,
  Stream,
  SynchronizedRef,
} from "effect";

const initial: NamespacesWatch = {
  lastUpdatedAt: null,
  namespaces: [],
  status: "reconnecting",
};
export class NamespacesState extends Context.Service<
  NamespacesState,
  { readonly changes: Stream.Stream<NamespacesWatch> }
>()("homelab/NamespacesState") {
  static readonly layer = Layer.effect(
    NamespacesState,
    Effect.gen(function* () {
      const kubernetes = yield* Kubernetes;
      const state = yield* SynchronizedRef.make(initial);
      const bus = yield* PubSub.sliding<NamespacesWatch>({
        capacity: 1,
        replay: 1,
      });
      yield* PubSub.publish(bus, initial);
      const status = (value: WatchStatus) =>
        SynchronizedRef.updateEffect(state, (current) =>
          Effect.gen(function* () {
            const next = { ...current, status: value };
            yield* PubSub.publish(bus, next);
            return next;
          })
        );
      const apply = (
        event: ResourceEvent<NamespacesWatch["namespaces"][number]>
      ) =>
        SynchronizedRef.updateEffect(state, (current) =>
          Effect.gen(function* () {
            const rows =
              event.type === "SYNC"
                ? [...event.values]
                : [...current.namespaces];
            if (event.type !== "SYNC") {
              const index = rows.findIndex(
                (row) => row.name === event.value.name
              );
              if (event.type === "DELETED") {
                if (index !== -1) {
                  rows.splice(index, 1);
                }
              } else if (index === -1) {
                rows.push(event.value);
              } else {
                rows[index] = event.value;
              }
            }
            rows.sort((a, b) => a.name.localeCompare(b.name));
            const next: NamespacesWatch = {
              lastUpdatedAt: DateTime.formatIso(yield* DateTime.now),
              namespaces: rows,
              status: statusAfter(event, current.status),
            };
            yield* PubSub.publish(bus, next);
            return next;
          })
        );
      yield* kubernetes
        .watchKind(namespaceSpec, {
          onStatus: (s) =>
            s._tag === "live"
              ? Effect.void
              : status(
                  s._tag === "permanent" ? "permission-denied" : "reconnecting"
                ),
        })
        .pipe(
          Stream.runForEach(apply),
          Effect.catchTag("KubernetesError", (error) =>
            status(isPermanent(error) ? "permission-denied" : "reconnecting")
          ),
          Effect.forkScoped
        );
      return NamespacesState.of({ changes: Stream.fromPubSub(bus) });
    })
  );
}
