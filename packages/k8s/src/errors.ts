import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { Data } from "effect";

// Every connection starts with SYNC: the whole resource as one event. The
// fold downstream REPLACES its state on SYNC, so anything deleted during a
// connection gap cannot survive the reconnect. ADDED/MODIFIED/DELETED then
// carry single live objects.
export type ResourceEvent<A> =
  | { readonly type: "SYNC"; readonly values: readonly A[] }
  | { readonly type: "ADDED"; readonly value: A }
  | { readonly type: "MODIFIED"; readonly value: A }
  | { readonly type: "DELETED"; readonly value: A };

export type NodeEvent = ResourceEvent<Machine>;
export type PodEvent = ResourceEvent<PodSummary>;

// Every failure the k8s boundary can surface. Messages carry fixed strings
// and status codes only, never response bodies or credentials. A 401/403
// is permanent: the watch fails through instead of retrying, because
// retrying a permission problem hides it.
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

// Permission refusals never get better on retry; the panel must say so.
export const isPermanent = (error: KubernetesError): boolean =>
  error.status === 401 || error.status === 403;
