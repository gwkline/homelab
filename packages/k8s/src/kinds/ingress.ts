// The Ingress kind in one file: the networking/v1 object as the API server
// sends it, decoded through the domain's own wire schema into the projection
// the console reads, and registered so the shared list-and-watch serves it.
// A kind never opens a connection.
import { Ingress, IngressJson, ingressFromJson } from "@homelab/domain/ingress";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// The domain's IngressJson is the API contract for this kind: it pins the
// closed sets (the tailscale class, the three path types) and leaves only
// fields the API genuinely omits optional, so the boundary and the domain
// cannot disagree about what an Ingress may say. The projection then runs
// through the domain schema again, which is what makes an impossible reading
// a typed failure instead of a shape the page must distrust.
export const decodeIngress = (
  json: unknown
): Effect.Effect<Ingress, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(IngressJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError(
          "decode",
          "an ingress object did not match the API contract"
        )
      )
    ),
    (api) =>
      Schema.decodeEffect(Ingress)(ingressFromJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "an ingress object carried a reading the domain cannot represent"
          )
        )
      )
  );

// Ingresses live under networking.k8s.io/v1 and are listed across every
// namespace, matching the cluster-wide watch the other kinds use.
export const ingressSpec: KindSpec<Ingress> = {
  decode: decodeIngress,
  name: "ingresses",
  path: "/apis/networking.k8s.io/v1/ingresses",
};

registerKind(ingressSpec);
