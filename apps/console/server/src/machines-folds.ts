// The pure fold over Kubernetes watch events: whole-collection state
// after each event. SYNC replaces everything, an event upserts or
// removes one row, and unchanged row objects keep their identity so
// downstream diffing only touches what moved.
//
// Stream shape, decided once for the whole server: every stream element
// carries WHOLE state. For collections the panel lists (machines, the
// pods of one machine) that is one small payload per change, the
// client becomes a trivial replacement — no reconcile layer — and a
// reconnect recovers by construction. Unbounded streams (events, logs)
// cannot afford whole state; those pages receive deltas instead, and
// their element types say so.
import type { Machine } from "@homelab/domain/machine";
import { podSummaryOf } from "@homelab/domain/pod";
import type { NodeEvent, PodEvent } from "@homelab/k8s/errors";
import type { InstantSample } from "@homelab/victoriametrics/victoriametrics";

type Pod = Parameters<typeof podSummaryOf>[0];
type PodSummary = ReturnType<typeof podSummaryOf>;

export const foldMachines = (
  state: ReadonlyMap<string, Machine>,
  event: NodeEvent
): ReadonlyMap<string, Machine> => {
  if (event.type === "SYNC") {
    return new Map(event.values.map((machine) => [machine.name, machine]));
  }
  if (event.type === "DELETED") {
    return new Map([...state].filter(([name]) => name !== event.value.name));
  }
  // ADDED and MODIFIED share the upsert.
  return new Map(state).set(event.value.name, event.value);
};

// Pods are keyed by namespace AND name: two pods with the same name in
// different namespaces on one node are different pods, and a flat map
// keeps them apart where per-node buckets silently merged them.
// Grouping by node happens at read time, so a pod that moves between
// nodes, or becomes scheduled, can never survive in a bucket it left.
export const podKey = (pod: Pick<Pod, "namespace" | "name">): string =>
  `${pod.namespace}/${pod.name}`;

export const foldPods = (
  state: ReadonlyMap<string, Pod>,
  event: PodEvent
): ReadonlyMap<string, Pod> => {
  if (event.type === "SYNC") {
    return new Map(event.values.map((pod) => [podKey(pod), pod]));
  }
  if (event.type === "DELETED") {
    const current = state.get(podKey(event.value));
    if (
      current === undefined ||
      (event.value.uid !== null && current.uid !== event.value.uid)
    ) {
      return state;
    }
    return new Map([...state].filter(([key]) => key !== podKey(event.value)));
  }
  // ADDED and MODIFIED share the upsert.
  return new Map(state).set(podKey(event.value), event.value);
};

export const podsOnMachine = (
  state: ReadonlyMap<string, Pod>,
  machine: string
): readonly PodSummary[] =>
  [...state.values()]
    .filter((pod) => pod.nodeName === machine)
    .map(podSummaryOf);

// A grouped instant query's series, keyed by node label. A series with
// no node label cannot be attributed to any machine and is dropped.
export const samplesByNode = (
  samples: readonly InstantSample[]
): ReadonlyMap<string, number> =>
  new Map(
    samples.flatMap((sample) => {
      const { node } = sample.labels;
      return node === undefined ? [] : [[node, sample.value]];
    })
  );
