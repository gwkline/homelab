import type { Namespace } from "@homelab/domain/namespace";
import { NamespacePhase, PodSecurityLevel } from "@homelab/domain/namespace";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// The three Pod Security labels a namespace carries on its metadata. A
// namespace that sets none inherits the cluster-wide default, which this
// boundary cannot know, so an absent label stays null rather than
// inventing a level.
const AUDIT_LABEL = "pod-security.kubernetes.io/audit";
const ENFORCE_LABEL = "pod-security.kubernetes.io/enforce";
const WARN_LABEL = "pod-security.kubernetes.io/warn";
const LABEL_ALLOWLIST = new Set([
  AUDIT_LABEL,
  ENFORCE_LABEL,
  WARN_LABEL,
  "app.kubernetes.io/name",
  "app.kubernetes.io/part-of",
  "kubernetes.io/metadata.name",
]);

// A namespace object as the API sends it, reduced to what Console
// reads. phase and creationTimestamp are mandatory: the domain has no
// absence for either, so an object missing one is malformed, not
// defaulted.
const NamespaceJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    name: Schema.String,
  }),
  status: Schema.Struct({
    phase: NamespacePhase,
  }),
});

// One label read as a Pod Security level. A present value outside the
// API's closed set is an issue; an absent label is an honest null.
const labelLevel = (
  labels: Readonly<Record<string, string>>,
  label: string
): Effect.Effect<PodSecurityLevel | null, KubernetesError> => {
  const value = labels[label];
  if (value === undefined) {
    return Effect.succeed(null);
  }
  return Schema.decodeUnknownEffect(PodSecurityLevel)(value).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "decode",
        `the ${label} label is not a Pod Security level`
      )
    )
  );
};

// The pure projection from decoded namespace JSON to the domain shape the
// lists and detail page work from.
const namespaceFromJson = (
  json: typeof NamespaceJson.Type
): Effect.Effect<Namespace, KubernetesError> =>
  Effect.gen(function* () {
    const labels = json.metadata.labels ?? {};
    const audit = yield* labelLevel(labels, AUDIT_LABEL);
    const enforce = yield* labelLevel(labels, ENFORCE_LABEL);
    const warn = yield* labelLevel(labels, WARN_LABEL);
    return {
      created: json.metadata.creationTimestamp,
      labels: Object.fromEntries(
        Object.entries(labels).filter(([key]) => LABEL_ALLOWLIST.has(key))
      ),
      name: json.metadata.name,
      phase: json.status.phase,
      podSecurity: { audit, enforce, warn },
    };
  });

export const decodeNamespaceJson = (
  json: unknown
): Effect.Effect<Namespace, KubernetesError> =>
  Schema.decodeUnknownEffect(NamespaceJson)(json).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "decode",
        "a namespace object did not match the API contract"
      )
    ),
    Effect.flatMap(namespaceFromJson)
  );

// The namespace's whole registration: the list-and-watch path and the
// decoder that turns one API object into the domain projection. The
// generic watch machinery lives in watch-kind.ts and is shared by every
// kind.
export const namespaceSpec: KindSpec<Namespace> = {
  clusterScoped: true,
  decode: decodeNamespaceJson,
  name: "namespaces",
  path: "/api/v1/namespaces",
};

registerKind(namespaceSpec);
