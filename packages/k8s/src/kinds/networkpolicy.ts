// The NetworkPolicy kind in one file: the networking/v1 object as the API
// server sends it, decoded through the domain's own wire schema into the
// projection the console reads, and registered so the shared list-and-watch
// serves it. A kind never opens a connection.
import {
  NetworkPolicy,
  NetworkPolicyJson,
  networkPolicyFromJson,
} from "@homelab/domain/networkpolicy";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// The domain's NetworkPolicyJson is this kind's API contract: it pins the
// closed sets (policy type, selector operator and protocol) and keeps the
// genuinely omittable fields optional, so the boundary and the domain cannot
// disagree about what a NetworkPolicy may say. Running the projection through
// the domain schema again turns an impossible reading into a typed failure
// instead of a value the page must distrust.
export const decodeNetworkPolicy = (
  json: unknown
): Effect.Effect<NetworkPolicy, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(NetworkPolicyJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError(
          "decode",
          "a networkpolicy object did not match the API contract"
        )
      )
    ),
    (api) =>
      Schema.decodeEffect(NetworkPolicy)(networkPolicyFromJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "a networkpolicy object carried a reading the domain cannot represent"
          )
        )
      )
  );

// NetworkPolicies live under networking.k8s.io/v1 and are listed across every
// namespace, matching the cluster-wide watch the other kinds use.
export const networkPolicySpec: KindSpec<NetworkPolicy> = {
  decode: decodeNetworkPolicy,
  name: "networkpolicies",
  path: "/apis/networking.k8s.io/v1/networkpolicies",
};

registerKind(networkPolicySpec);
