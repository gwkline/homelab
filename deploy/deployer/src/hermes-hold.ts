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
const decodeLiveHold = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      apiVersion: Schema.Literal("apps/v1"),
      kind: Schema.Literal("StatefulSet"),
      metadata: Schema.Struct({
        annotations: Schema.optionalKey(
          Schema.Record(Schema.String, Schema.String)
        ),
        deletionTimestamp: Schema.optionalKey(Schema.Never),
        name: Schema.Literal(hermesName),
        namespace: Schema.Literal(hermesNamespace),
        uid: Schema.String.check(Schema.isPattern(/\S/u)),
      }),
    })
  )
);

export const readHermesHoldAnnotation = (live: string) =>
  decodeLiveHold(live).pipe(
    Effect.map(({ metadata }) => metadata.annotations?.[hermesHoldAnnotation])
  );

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
