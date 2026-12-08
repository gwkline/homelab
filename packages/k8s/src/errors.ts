import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { Data } from "effect";

// One watch event as the Kubernetes API sends it: the full decoded object
// rides every event, including deletes (the API sends the final state).
export type ResourceEvent<A> =
  | { readonly type: "ADDED"; readonly value: A }
  | { readonly type: "MODIFIED"; readonly value: A }
  | { readonly type: "DELETED"; readonly value: A };

export type NodeEvent = ResourceEvent<Machine>;
export type PodEvent = ResourceEvent<PodSummary>;

// Every failure the k8s boundary can surface. Messages carry fixed strings
// and status codes only, never response bodies or credentials.
export class KubernetesError extends Data.TaggedError("KubernetesError")<{
  readonly kind: "config" | "list" | "watch" | "decode";
  readonly message: string;
  readonly status: number;
}> {}

export const kubernetesError = (
  kind: KubernetesError["kind"],
  message: string,
  status = 0
): KubernetesError => new KubernetesError({ kind, message, status });
