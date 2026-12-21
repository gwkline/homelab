// The Sparkline's contract: readable readings draw one path scaled to
// the box with a text alternative, a flat series stays flat, and the two
// failure states say their words instead of drawing a line that pretends
// zero.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { SparklineOptions } from "../src/sparkline/index.ts";
import { Sparkline, sparklinePath } from "../src/sparkline/index.ts";

const Probe = (options: SparklineOptions<never>) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "SparklineProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(Sparkline(h, options)),
  });

describe("the Sparkline", () => {
  it.effect("summarizes the exact plotted latest value and range", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          label: "Requests, rising across the window",
          state: { _tag: "ok", readings: [2, 4, 3, 7, 9] },
        }),
        {}
      );
      const svg = root.get(Locator.attr("role", "img"));
      assert.equal(
        svg.attrs?.["aria-label"],
        "Requests, rising across the window: latest 9, range 2–9"
      );
      assert.equal(svg.attrs?.["data-sparkline-state"], "ok");
      const path = root.get(Locator.tag("path"));
      const d = path.attrs?.d ?? "";
      assert.match(d, /^M /u);
      assert.include(d, "L ");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("keeps zero, sparse, single and caller-formatted values", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          label: "CPU history",
          state: { _tag: "ok", readings: [0, 12.25, 0] },
          format: (value) => `${value.toFixed(1)}%`,
        }),
        {}
      );
      assert.equal(
        root.get(Locator.attr("role", "img")).attrs?.["aria-label"],
        "CPU history: latest 0.0%, range 0.0%–12.3%"
      );
      const single = yield* TestHost.mount(
        Probe({ label: "One sample", state: { _tag: "ok", readings: [0] } }),
        {}
      );
      assert.equal(
        single.get(Locator.attr("role", "img")).attrs?.["aria-label"],
        "One sample: latest 0, range 0–0"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("treats an empty ok series like missing data", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({ label: "Requests", state: { _tag: "ok", readings: [] } }),
        {}
      );
      assert.equal(root.text(), "No samples yet.");
      assert.equal(Locator.all(root.container, Locator.tag("path")).length, 0);
      assert.equal(
        Locator.all(root.container, Locator.attr("role", "img")).length,
        0
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("keeps a flat series flat", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          label: "Requests, flat across the window",
          state: { _tag: "ok", readings: [5, 5, 5, 5] },
        }),
        {}
      );
      const d = root.get(Locator.tag("path")).attrs?.d ?? "";
      const ys = [...d.matchAll(/[ML] [\d.]+ (?<y>[\d.]+)/gu)].map(
        (match) => match.groups?.y ?? ""
      );
      assert.isAtLeast(ys.length, 2);
      assert.equal(new Set(ys).size, 1);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("labels no-data with words, not a line", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({ label: "Requests", state: { _tag: "no-data" } }),
        {}
      );
      assert.include(root.text(), "No samples yet.");
      assert.equal(
        root.get(Locator.attr("data-sparkline-state", "no-data")).tag,
        "span"
      );
      assert.equal(Locator.all(root.container, Locator.tag("path")).length, 0);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("labels unavailable differently from no-data", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({ label: "Requests", state: { _tag: "unavailable" } }),
        {}
      );
      const text = root.text();
      assert.include(text, "Trend unavailable.");
      assert.notInclude(text, "No samples yet.");
      assert.equal(
        root.get(Locator.attr("data-sparkline-state", "unavailable")).tag,
        "span"
      );
      assert.equal(Locator.all(root.container, Locator.tag("path")).length, 0);
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it("scales readings into the box without clamping them", () => {
    const d = sparklinePath([-4, 0, 10], { height: 48, width: 240 });
    assert.match(d, /^M 1\.0 /u);
    assert.include(d, "L 239.0 ");
    assert.include(d, "L 120.0 ");
  });
});

it("leaves missing intervals blank at their actual position", () => {
  const path = sparklinePath(
    [0, 1, 1, 0],
    { height: 12, width: 102 },
    { maxGapMs: 15, times: [0, 10, 90, 100] }
  );
  assert.equal(path, "M 1.0 11.0 L 11.0 1.0 M 91.0 1.0 L 101.0 11.0");
});

it("keeps small movements in proportion on a shared scale", () => {
  const box = { width: 102, height: 102 };
  const scale = { min: 0, max: 100 };
  assert.equal(
    sparklinePath([50, 51], box, undefined, scale),
    "M 1.0 51.0 L 101.0 50.0"
  );
  assert.equal(
    sparklinePath([0, 100], box, undefined, scale),
    "M 1.0 101.0 L 101.0 1.0"
  );
});
