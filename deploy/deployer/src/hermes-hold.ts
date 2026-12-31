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
      kind: Schema.Literal("StatefulSet"),
      metadata: Schema.Struct({
        annotations: Schema.optionalKey(
          Schema.Record(Schema.String, Schema.String)
        ),
        name: Schema.Literal(hermesName),
        namespace: Schema.Literal(hermesNamespace),
        uid: nonblank,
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
