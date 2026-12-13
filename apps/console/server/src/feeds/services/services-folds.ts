// The pure folds over the three Kubernetes watches this feed joins:
// Services, Ingresses and Pods. SYNC replaces a collection, an event
// upserts or removes one row, and the joins happen only at read time from
// the folded maps — so a pod that starts or stops matching a selector is
// reflected the next time the maps are read, never through a stale
// per-service bucket.
import type { ServiceWithPods } from "@homelab/api/services";
import type { Ingress } from "@homelab/domain/ingress";
import type { PodSummary } from "@homelab/domain/pod";
import type { Service } from "@homelab/domain/service";
import type { ResourceEvent } from "@homelab/k8s/errors";

import type { ServicePod } from "./services-kinds.ts";

const keyOf = (row: { readonly namespace: string; readonly name: string }) =>
  `${row.namespace}/${row.name}`;

const foldKeyed = <
  A extends { readonly name: string; readonly namespace: string },
>(
  state: ReadonlyMap<string, A>,
  event: ResourceEvent<A>
): ReadonlyMap<string, A> => {
  if (event.type === "SYNC") {
    return new Map(event.values.map((row) => [keyOf(row), row]));
  }
  if (event.type === "DELETED") {
    return new Map([...state].filter(([key]) => key !== keyOf(event.value)));
  }
  return new Map(state).set(keyOf(event.value), event.value);
};

export const foldServices = (
  state: ReadonlyMap<string, Service>,
  event: ResourceEvent<Service>
): ReadonlyMap<string, Service> => foldKeyed(state, event);

export const foldIngresses = (
  state: ReadonlyMap<string, Ingress>,
  event: ResourceEvent<Ingress>
): ReadonlyMap<string, Ingress> => foldKeyed(state, event);

export const foldServicePods = (
  state: ReadonlyMap<string, ServicePod>,
  event: ResourceEvent<ServicePod>
): ReadonlyMap<string, ServicePod> => foldKeyed(state, event);

// A selector selects nothing when it is empty (ExternalName services and
// services with hand-managed endpoints): Kubernetes does not treat that
// as "every pod in the namespace", and neither does this join.
const selectorMatches = (
  selector: Readonly<Record<string, string>>,
  labels: Readonly<Record<string, string>>
): boolean => {
  const keys = Object.keys(selector);
  return keys.length > 0 && keys.every((key) => labels[key] === selector[key]);
};

// The pods backing one service: same namespace, every selector entry
// equal. The array is built from the pod map on every read, so it is
// always the cluster's current answer and never a cached guess.
const summaryOf = (pod: ServicePod): PodSummary => ({
  created: pod.created,
  name: pod.name,
  namespace: pod.namespace,
  nodeName: pod.nodeName,
  phase: pod.phase,
  readyContainers: pod.readyContainers,
  restarts: pod.restarts,
  totalContainers: pod.totalContainers,
  waitingReason: pod.waitingReason,
});

const podsForService = (
  service: Service,
  pods: ReadonlyMap<string, ServicePod>
): readonly PodSummary[] =>
  [...pods.values()]
    .filter(
      (pod) =>
        pod.namespace === service.namespace &&
        selectorMatches(service.selector, pod.labels)
    )
    // Labels are an implementation detail of the join; the contract
    // carries only the summary the rest of the console already reads.
    .map(summaryOf);

export const servicesWithPods = (
  services: ReadonlyMap<string, Service>,
  pods: ReadonlyMap<string, ServicePod>
): readonly ServiceWithPods[] =>
  [...services.values()].map((service) => ({
    pods: podsForService(service, pods),
    service,
  }));
