"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  classify,
  shouldNotify,
  parseSamples,
  GIB,
} = require("./base/monitor.cjs");

const doc = (entries) => ({
  data: {
    result: entries.map(([claim, value]) => ({
      metric: { persistentvolumeclaim: claim },
      value: [0, String(value)],
    })),
    resultType: "vector",
  },
  status: "success",
});
test("classifies headroom and hysteresis", () => {
  assert.equal(classify(null, "healthy"), "unknown");
  assert.equal(classify(45 * GIB, "healthy"), "healthy");
  assert.equal(classify(44 * GIB, "healthy"), "warning");
  assert.equal(classify(29 * GIB, "warning"), "critical");
  assert.equal(classify(46 * GIB, "warning"), "warning");
  assert.equal(classify(47 * GIB, "warning"), "healthy");
});
test("rejects empty and invalid numeric samples", () => {
  assert.throws(() => parseSamples(doc([["one", ""]]), doc([["one", 2]])));
  assert.throws(() => parseSamples(doc([["one", "NaN"]]), doc([["one", 2]])));
});
test("notifies transitions, recoveries and bounded reminders", () => {
  const now = 7_200_000;
  assert.equal(shouldNotify("healthy", "", 0, now), false);
  assert.equal(shouldNotify("warning", "healthy", 0, now), true);
  assert.equal(shouldNotify("warning", "warning", now - 1, now), false);
  assert.equal(shouldNotify("warning", "warning", now - 3_600_000, now), true);
  assert.equal(shouldNotify("critical", "warning", now - 1, now), true);
  assert.equal(shouldNotify("unknown", "warning", now - 1, now), true);
  assert.equal(shouldNotify("healthy", "warning", now - 1, now), true);
});
test("fails closed on absent, stale, mismatched and duplicate metrics", () => {
  assert.equal(
    parseSamples(
      doc([
        ["one", 45 * GIB],
        ["two", 45 * GIB],
      ]),
      doc([
        ["one", 2],
        ["two", 9],
      ])
    ),
    45 * GIB
  );
  assert.equal(
    parseSamples(doc([["one", 45 * GIB]]), doc([["one", 2]])),
    45 * GIB
  );
  for (const [v, a] of [
    [doc([]), doc([])],
    [doc([["one", 1]]), doc([["one", 181]])],
    [doc([["one", 1]]), doc([["other", 1]])],
    [
      doc([
        ["one", GIB],
        ["two", 4 * GIB],
      ]),
      doc([
        ["one", 1],
        ["two", 1],
      ]),
    ],
    [
      doc([
        ["one", 2],
        ["one", 2],
      ]),
      doc([
        ["one", 1],
        ["one", 1],
      ]),
    ],
  ]) {
    assert.throws(() => parseSamples(v, a));
  }
});
