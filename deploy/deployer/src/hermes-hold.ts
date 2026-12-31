import type { KubeObject } from "@homelab/apps-iac/deployer";
import { Effect, Schema, SchemaIssue } from "effect";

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

// Go's simple lowercase maps U+0130 to i without a combining dot.
const lowerAnnotationKey = (key: string) =>
  key.replaceAll("\u0130", "i").toLowerCase();

const isQualifiedName = (key: string) => {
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

const metadataCorruption = (metadata: Schema.JsonObject) => {
  const pending: Schema.Json[] = [metadata];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (key.includes("\uFFFD")) {
          return `Unicode replacement character in metadata key: ${JSON.stringify(key)}`;
        }
        if (typeof child === "string" && child.includes("\uFFFD")) {
          return `Unicode replacement character in metadata value at key: ${JSON.stringify(key)}`;
        }
        pending.push(child);
      }
    }
  }
};

const decodeLiveMetadata = Schema.decodeUnknownEffect(
  Schema.Struct({
    annotations: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String)
    ),
    deletionTimestamp: Schema.optionalKey(Schema.Never),
    name: Schema.Literal(hermesName),
    namespace: Schema.Literal(hermesNamespace),
    uid: Schema.String.check(Schema.isPattern(/\S/u)),
  })
);
const decodeLiveHold = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      apiVersion: Schema.Literal("apps/v1"),
      kind: Schema.Literal("StatefulSet"),
      metadata: Schema.JsonObject,
    })
  )
);
const formatSchemaFields = SchemaIssue.makeFormatterStandardSchemaV1({
  checkHook: () => "invalid field",
  leafHook: (issue) =>
    issue._tag === "MissingKey" ? "missing field" : "invalid field",
});
const schemaFailure = (rule: string, error: Schema.SchemaError) =>
  `${rule}: ${formatSchemaFields(error.issue)
    .issues.map(({ message, path }) =>
      path?.length ? `${message} at ${JSON.stringify(path)}` : message
    )
    .join("; ")}`;

const annotationKeyFailure = (key: string) => {
  const lower = lowerAnnotationKey(key);
  if (!isQualifiedName(lower)) {
    return `invalid Kubernetes annotation key: ${JSON.stringify(key)}`;
  }
  if (lower === hermesHoldAnnotation && key !== hermesHoldAnnotation) {
    return `case-only mismatch for Hermes hold annotation key: ${JSON.stringify(key)}`;
  }
};

export const readHermesHoldAnnotation = Effect.fnUntraced(
  function* readHermesHoldAnnotation(live: string) {
    const { metadata } = yield* decodeLiveHold(live).pipe(
      Effect.mapError((error) =>
        schemaFailure("expected apps/v1 StatefulSet JSON with metadata", error)
      )
    );
    const corruption = metadataCorruption(metadata);
    if (corruption !== undefined) {
      return yield* Effect.fail(corruption);
    }
    const { annotations } = yield* decodeLiveMetadata(metadata).pipe(
      Effect.mapError((error) =>
        schemaFailure(
          "expected steady Hermes metadata and a string annotation map",
          error
        )
      )
    );
    for (const key of Object.keys(annotations ?? {})) {
      const error = annotationKeyFailure(key);
      if (error !== undefined) {
        return yield* Effect.fail(error);
      }
    }
    return annotations?.[hermesHoldAnnotation];
  }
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
