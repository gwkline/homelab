import { Schema } from "effect";

// A namespace has exactly two phases in the API: it is Active while it
// serves, and stays Terminating from the moment deletion starts until its
// content is gone. There is no third state to fall back to.
export const NamespacePhase = Schema.Literals(["Active", "Terminating"]);
export type NamespacePhase = typeof NamespacePhase.Type;

// Pod Security admits one of three levels per mode. A namespace that sets
// no label inherits the cluster-wide default, which this schema cannot
// know, so an absent label decodes to null rather than an invented level.
export const PodSecurityLevel = Schema.Literals([
  "privileged",
  "baseline",
  "restricted",
]);
export type PodSecurityLevel = typeof PodSecurityLevel.Type;

// The three independent Pod Security modes. Each is optional in labels, so
// each is nullable: audit records, warn reports, and enforce rejects.
export const NamespacePodSecurity = Schema.Struct({
  audit: Schema.NullOr(PodSecurityLevel),
  enforce: Schema.NullOr(PodSecurityLevel),
  warn: Schema.NullOr(PodSecurityLevel),
});
export type NamespacePodSecurity = typeof NamespacePodSecurity.Type;

// A namespace as Console presents it: the projection of a Kubernetes
// namespace the list and detail pages work from. The k8s boundary decodes
// into this and lifts the Pod Security labels out of metadata.
export const Namespace = Schema.Struct({
  // ISO 8601, as the API returns it.
  created: Schema.String,
  labels: Schema.Record(Schema.String, Schema.String),
  name: Schema.String,
  phase: NamespacePhase,
  podSecurity: NamespacePodSecurity,
});
export type Namespace = typeof Namespace.Type;
