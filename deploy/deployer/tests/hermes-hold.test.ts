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
