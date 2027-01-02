import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";

import {
  hermesHoldAnnotation,
  parseHermesHold,
  readHermesHoldAnnotation,
} from "../src/hermes-hold.ts";

const metadata = { namespace: "agents", name: "hermes", uid: "fixture-uid" };
const kind = "StatefulSet";

test("the live annotation, not the live replica count, opts Hermes in", () => {
  const raw = '{"id":"test","reason":"cutover"}';
  assert.equal(
    Effect.runSync(
      readHermesHoldAnnotation(
        JSON.stringify({
          apiVersion: "apps/v1",
          kind,
          metadata,
          spec: { replicas: 0 },
          status: { readyReplicas: 0 },
        })
      )
    ),
    undefined
  );
  assert.equal(
    Effect.runSync(
      readHermesHoldAnnotation(
        JSON.stringify({
          apiVersion: "apps/v1",
          kind,
          metadata: {
            ...metadata,
            annotations: { [hermesHoldAnnotation]: raw },
          },
          spec: { replicas: 1 },
        })
      )
    ),
    raw
  );
  assert.throws(() => Effect.runSync(readHermesHoldAnnotation("{")));
});

for (const [label, workload] of [
  ["missing identity", { metadata: {} }],
  ["missing UID", { kind, metadata: { namespace: "agents", name: "hermes" } }],
  ["empty UID", { kind, metadata: { ...metadata, uid: "" } }],
  ["wrong kind", { kind: "Deployment", metadata }],
  ["wrong namespace", { kind, metadata: { ...metadata, namespace: "work" } }],
  ["wrong name", { kind, metadata: { ...metadata, name: "t3code" } }],
] as const) {
  test(`live Hermes hold rejects ${label}`, () => {
    assert.throws(() =>
      Effect.runSync(
        readHermesHoldAnnotation(
          JSON.stringify({ apiVersion: "apps/v1", ...workload })
        )
      )
    );
  });
}

test("live Hermes hold rejects invalid annotation keys and corrupted metadata", () => {
  for (const extra of [
    {
      annotations: {
        [hermesHoldAnnotation.replace("legacy", "leg\uFFFDcy")]: "{}",
      },
    },
    { annotations: { "example.com/-invalid": "" } },
    { labels: { app: "hermes\uFFFD" } },
    { uid: "uid\uFFFD" },
  ]) {
    assert.throws(() =>
      Effect.runSync(
        readHermesHoldAnnotation(
          JSON.stringify({
            apiVersion: "apps/v1",
            kind,
            metadata: { ...metadata, ...extra },
          }).replaceAll("\uFFFD", "\\uFFFD")
        )
      )
    );
  }
});

test("live Hermes accepts ordinary annotations and full StatefulSet metadata", () => {
  const workload = {
    apiVersion: "apps/v1",
    kind,
    metadata: {
      ...metadata,
      generation: 12,
      resourceVersion: "582901",
      labels: { "app.kubernetes.io/name": "hermes" },
      managedFields: [{ manager: "kubectl", fieldsV1: { "f:metadata": {} } }],
    },
    spec: {
      replicas: 1,
      serviceName: "hermes",
      template: {
        spec: {
          containers: [{ name: "hermes", image: "example.com/hermes:v1" }],
        },
      },
    },
    status: { observedGeneration: 12, readyReplicas: 1 },
  };
  const annotations = {
    "kubectl.kubernetes.io/last-applied-configuration": JSON.stringify({
      ...workload,
      metadata: { ...metadata, annotations: { note: "é".repeat(4096) } },
    }),
    "example.com/Release_v1.0": "stable",
    "Example.COM/note": "healthy",
    UpperCase123: "bar",
    [`a.${"b".repeat(251)}/${"Z".repeat(63)}`]: "boundary",
    Note: "value",
  };
  const hold = '{"id":"test","reason":"cutover"}';
  for (const raw of [undefined, hold]) {
    assert.equal(
      Effect.runSync(
        readHermesHoldAnnotation(
          JSON.stringify({
            ...workload,
            metadata: {
              ...workload.metadata,
              annotations: { ...annotations, [hermesHoldAnnotation]: raw },
            },
          })
        )
      ),
      raw
    );
  }
});

test("an absent or empty annotation leaves legacy Hermes unheld", () => {
  assert.equal(parseHermesHold(), undefined);
  assert.equal(parseHermesHold(""), undefined);
});

test("only nonblank hold IDs and reasons produce a valid hold", () => {
  assert.match(
    parseHermesHold('{"id":"test","reason":"cutover"}') ?? "",
    /test.*cutover/u
  );
  for (const raw of [
    "{",
    " ",
    "{}",
    '{"id":" ","reason":"cutover"}',
    '{"id":"test","reason":""}',
  ]) {
    assert.match(parseHermesHold(raw) ?? "", /invalid .*; holding/u);
  }
});
