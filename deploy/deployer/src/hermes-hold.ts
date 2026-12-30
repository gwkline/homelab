import type { KubeObject } from "@homelab/apps-iac/deployer";
import { Effect, Schema } from "effect";

export const hermesNamespace = "agents";
const hermesName = "hermes";
export const hermesStatefulSet = `statefulset/${hermesName}`;
export const hermesHoldAnnotation = "deployer.homelab/hermes-legacy-hold";

const nonblank = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty());
const decodeHold = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: nonblank, reason: nonblank }))
);
const decodeReplicaCount = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      spec: Schema.Struct({
        replicas: Schema.optionalKey(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
        ),
      }),
    })
  )
);

export const legacyHermesScaledDown = (live: string) =>
  decodeReplicaCount(live).pipe(Effect.map(({ spec }) => spec.replicas === 0));

export const hermesScaledDownReason =
  "live spec.replicas is 0; scale back to 1 explicitly to resume reconciliation";

export const parseHermesHold = (raw?: string) => {
  if (raw === undefined || raw === "") {
    return;
  }
  const hold = decodeHold(raw);
  return hold._tag === "Some"
    ? `hold ${JSON.stringify(hold.value.id)}: ${JSON.stringify(hold.value.reason)}`
    : `invalid ${hermesHoldAnnotation} annotation; holding until corrected or removed`;
};

export const isLegacyHermes = ({ kind, metadata }: KubeObject) =>
  kind === "StatefulSet" &&
  metadata.namespace === hermesNamespace &&
  metadata.name === hermesName;
