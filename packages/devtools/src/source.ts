import type { DevToolProbe } from "@homelab/domain/devtool";
import type { Effect } from "effect";

import type { DevToolsError } from "./errors.ts";

// A Service reduced to the two facts readiness needs: the ports it declares
// and the labels it selects. The catalogue never sees a full Kubernetes
// object, so a field the API adds later cannot reach the evaluator.
export interface ServiceView {
  readonly ports: readonly number[];
  readonly selector: Readonly<Record<string, string>>;
}

// One pod as readiness reads it: which namespace and labels placed it, and
// whether the kubelet reports its Ready condition as true.
export interface PodView {
  readonly labels: Readonly<Record<string, string>>;
  readonly namespace: string | null;
  readonly ready: boolean;
}

// A probe either answered, refused with an HTTP status, or never reached a
// server. The last case is separate because default-deny ingress must not
// turn a ready workload into an outage.
export type ProbeResult =
  | { readonly kind: "ok"; readonly status: number }
  | { readonly kind: "http-error"; readonly status: number }
  | { readonly kind: "network"; readonly reason: string };

// What the evaluator needs from the cluster. The live layer implements it
// over the Kubernetes API; the fake answers from memory. Keeping the
// evaluator on this surface lets its behaviour be pinned without sockets.
export interface DevToolsSource {
  readonly getService: (
    name: string,
    namespace: string
  ) => Effect.Effect<ServiceView, DevToolsError>;
  readonly listPods: Effect.Effect<readonly PodView[], DevToolsError>;
  readonly probe: (probe: DevToolProbe) => Effect.Effect<ProbeResult, never>;
}

// The in-cluster address a probe asks: the Service DNS name, never a pod or
// a NodePort, so the answer is the Service's view of its own backing pods.
export const probeUrlFor = (probe: DevToolProbe): string =>
  `http://${probe.service}.${probe.namespace}.svc:${probe.port}${probe.path}`;
