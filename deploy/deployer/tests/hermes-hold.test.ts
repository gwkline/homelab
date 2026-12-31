import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";

import {
  hermesHoldAnnotation,
  parseHermesHold,
  readHermesHoldAnnotation,
} from "../src/hermes-hold.ts";

test("the live annotation, not the live replica count, opts Hermes in", () => {
  const raw = '{"id":"test","reason":"cutover"}';
  assert.equal(
    Effect.runSync(
      readHermesHoldAnnotation('{"metadata":{},"spec":{"replicas":0}}')
    ),
    undefined
  );
  assert.equal(
    Effect.runSync(
      readHermesHoldAnnotation(
        JSON.stringify({
          metadata: { annotations: { [hermesHoldAnnotation]: raw } },
          spec: { replicas: 1 },
        })
      )
    ),
    raw
  );
  assert.throws(() => Effect.runSync(readHermesHoldAnnotation("{")));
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
