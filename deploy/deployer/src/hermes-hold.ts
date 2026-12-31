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
const dnsSubdomain =
  /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9](?:[-a-z0-9]*[a-z0-9])?)*$/u;
const annotationName = /^[A-Za-z0-9](?:[-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$/u;

const isAnnotationKey = (key: string) => {
  const slash = key.indexOf("/");
  if (slash === -1) {
    return annotationName.test(key);
  }
  return (
    slash <= 253 &&
    dnsSubdomain.test(key.slice(0, slash)) &&
    annotationName.test(key.slice(slash + 1))
  );
};

const hasReplacementCharacter = (metadata: Schema.Json): boolean => {
  const pending = [metadata];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string" && value.includes("\uFFFD")) {
      return true;
    }
    if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (key.includes("\uFFFD")) {
          return true;
        }
        pending.push(child);
      }
    }
  }
  return false;
};

const annotations = Schema.Record(Schema.String, Schema.String).check(
  Schema.makeFilter((values) => Object.keys(values).every(isAnnotationKey), {
    expected: "a map with valid Kubernetes annotation keys",
  })
);
const liveMetadata = Schema.JsonObject.check(
  Schema.makeFilter((metadata) => !hasReplacementCharacter(metadata), {
    expected: "metadata without Unicode replacement characters",
  })
).pipe(
  Schema.decodeTo(
    Schema.Struct({
      annotations: Schema.optionalKey(annotations),
      deletionTimestamp: Schema.optionalKey(Schema.Never),
      name: Schema.Literal(hermesName),
      namespace: Schema.Literal(hermesNamespace),
      uid: Schema.String.check(Schema.isPattern(/\S/u)),
    })
  )
);
const decodeLiveHold = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      apiVersion: Schema.Literal("apps/v1"),
      kind: Schema.Literal("StatefulSet"),
      metadata: liveMetadata,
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
