import assert from "node:assert/strict";
import { test } from "node:test";

import { DateTime, Effect } from "effect";

import { legacyHermesScaledDown, parseHermesHold } from "../src/hermes-hold.ts";
import { skipPass } from "../src/state.ts";
import type { PassState } from "../src/state.ts";

test("only an explicit zero replica count holds legacy Hermes", () => {
  assert.equal(
    Effect.runSync(legacyHermesScaledDown('{"spec":{"replicas":0}}')),
    true
  );
  assert.equal(
    Effect.runSync(legacyHermesScaledDown('{"spec":{"replicas":1}}')),
    false
  );
  assert.equal(Effect.runSync(legacyHermesScaledDown('{"spec":{}}')), false);
  assert.throws(() =>
    Effect.runSync(legacyHermesScaledDown('{"spec":{"replicas":"0"}}'))
  );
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

test("setting or clearing the hold bypasses the settled pass interval", () => {
  const now = DateTime.makeUnsafe("2026-01-01T12:01:00Z");
  const previous: PassState = {
    checked: "2026-01-01T12:00:00Z",
    head: "head",
    rollback: "",
    seen: "2026-01-01T11:00:00Z",
    status: "done",
  };
  const raw = '{"id":"test","reason":"cutover"}';
  assert.equal(skipPass(previous, "head", "", now), true);
  assert.equal(skipPass(previous, "head", "", now, undefined, raw), false);
  const held = { ...previous, hermesHold: raw };
  assert.equal(skipPass(held, "head", "", now, undefined, raw), true);
  assert.equal(skipPass(held, "head", "", now), false);
});
