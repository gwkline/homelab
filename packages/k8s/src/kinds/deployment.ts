import type { Deployment } from "@homelab/domain/deployment";
import {
  DeploymentCondition,
  DeploymentStrategyType,
} from "@homelab/domain/deployment";
import { LabelSelectorOperator } from "@homelab/domain/replicaset";
// The Deployment kind in one file: the API object as the server sends it,
// the decode into the domain projection, and the spec the registry serves
// through the generic list-and-watch. A kind never opens a connection.
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// Deployment status counts are omitempty: a fresh rollout omits them, so
// they stay optional here and absent in the projection rather than zero.
// metadata.generation and the pod template are always present on a real
// object; a stripped one is a decode failure, not a guess.
const DeploymentJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    generation: Schema.Natural,
    name: Schema.String,
    namespace: Schema.String,
    uid: Schema.optional(Schema.String),
  }),
  spec: Schema.Struct({
    paused: Schema.optionalKey(Schema.Boolean),
    replicas: Schema.optional(Schema.Natural),
    // The API defaults strategy.type to RollingUpdate when it is omitted.
    selector: Schema.optional(
      Schema.Struct({
        matchExpressions: Schema.optional(
          Schema.Array(
            Schema.Struct({
              key: Schema.String,
              operator: LabelSelectorOperator,
              values: Schema.optional(Schema.Array(Schema.String)),
            })
          )
        ),
        matchLabels: Schema.optional(
          Schema.Record(Schema.String, Schema.String)
        ),
      })
    ),
    strategy: Schema.optional(
      Schema.Struct({ type: Schema.optional(DeploymentStrategyType) })
    ),
    template: Schema.Struct({
      spec: Schema.Struct({
        containers: Schema.Array(Schema.Struct({ image: Schema.String })),
      }),
    }),
  }),
  status: Schema.optional(
    Schema.Struct({
      availableReplicas: Schema.optional(Schema.Natural),
      conditions: Schema.optional(Schema.Array(DeploymentCondition)),
      observedGeneration: Schema.optional(Schema.Natural),
      readyReplicas: Schema.optional(Schema.Natural),
      unavailableReplicas: Schema.optional(Schema.Natural),
      updatedReplicas: Schema.optional(Schema.Natural),
    })
  ),
});

// Every API reading maps to its domain field without invention: an absent
// count stays absent, the two API defaults (one replica, RollingUpdate)
// are what the server itself would have written, and the images are the
// pod template's containers in order.
const deploymentFromJson = (json: typeof DeploymentJson.Type): Deployment => {
  const status = json.status ?? {};
  return {
    ...(status.availableReplicas === undefined
      ? {}
      : { availableReplicas: status.availableReplicas }),
    conditions: status.conditions ?? [],
    created: json.metadata.creationTimestamp,
    desiredReplicas: json.spec.replicas ?? 1,
    generation: json.metadata.generation,
    images: json.spec.template.spec.containers.map(
      (container) => container.image
    ),
    name: json.metadata.name,
    namespace: json.metadata.namespace,
    ...(json.spec.paused === undefined ? {} : { paused: json.spec.paused }),
    ...(json.metadata.uid === undefined ? {} : { uid: json.metadata.uid }),
    ...(status.observedGeneration === undefined
      ? {}
      : { observedGeneration: status.observedGeneration }),
    ...(status.readyReplicas === undefined
      ? {}
      : { readyReplicas: status.readyReplicas }),
    strategy: json.spec.strategy?.type ?? "RollingUpdate",
    ...(json.spec.selector === undefined
      ? {}
      : {
          selector: {
            matchExpressions: (json.spec.selector.matchExpressions ?? []).map(
              (requirement) => ({
                key: requirement.key,
                operator: requirement.operator,
                values: requirement.values ?? [],
              })
            ),
            matchLabels: json.spec.selector.matchLabels ?? {},
          },
        }),
    ...(status.unavailableReplicas === undefined
      ? {}
      : { unavailableReplicas: status.unavailableReplicas }),
    ...(status.updatedReplicas === undefined
      ? {}
      : { updatedReplicas: status.updatedReplicas }),
  };
};

export const decodeDeploymentJson = (
  json: unknown
): Effect.Effect<Deployment, KubernetesError> =>
  Schema.decodeUnknownEffect(DeploymentJson)(json).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "decode",
        "a deployment object did not match the API contract"
      )
    ),
    Effect.map(deploymentFromJson)
  );

export const deploymentSpec: KindSpec<Deployment> = {
  decode: decodeDeploymentJson,
  name: "deployments",
  path: "/apis/apps/v1/deployments",
};

registerKind(deploymentSpec);
