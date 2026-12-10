// The DaemonSet kind: the apps/v1 objects the API server lists and watches,
// decoded into the panel's domain projection and registered so the generic
// list-and-watch serves it without any per-kind connection code.
import { DaemonSet } from "@homelab/domain/daemonset";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// The domain schema is the boundary contract: a single decode strips the
// fields the panel does not model and rejects an impossible count instead
// of clamping it. That keeps the decoder honest about what the API sent.
export const decodeDaemonSet = (
  json: unknown
): Effect.Effect<DaemonSet, KubernetesError> =>
  Schema.decodeUnknownEffect(DaemonSet)(json).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "decode",
        "a daemonset object did not match the API contract"
      )
    )
  );

// DaemonSets live under apps/v1 and are listed across every namespace,
// matching how the API server answers a cluster-wide watch.
export const daemonSetSpec: KindSpec<DaemonSet> = {
  decode: decodeDaemonSet,
  name: "daemonsets",
  path: "/apis/apps/v1/daemonsets",
};

registerKind(daemonSetSpec);
