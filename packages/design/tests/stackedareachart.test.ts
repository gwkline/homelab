// The StackedAreaChart's contract (DS-15): the axis system composes
// unchanged, each band is the area between its own running total and the
// one beneath it, the scale is anchored to the stack's totals, and every
// state speaks. Assertions run INSIDE the Effect scope: a TestHost root
// is a scoped resource, and reading it after Effect.scoped completes
// sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { StackedAreaChartOptions } from "../src/stackedareachart/index.ts";
import { StackedAreaChart } from "../src/stackedareachart/index.ts";

// 09:00Z and 12:00Z on 2026-11-01, as fixed epoch millis.
const FROM = 1_793_523_600_000;
const TO = 1_793_534_400_000;

const seriesOf = (
  label: string,
  start: number,
  end: number
): StackedAreaChartOptions<never>["series"][number] => ({
  label,
  points: [
    { at: FROM, value: start },
    { at: TO, value: end },
  ],
});

const Probe = (options: StackedAreaChartOptions<never>) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "StackedAreaProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(StackedAreaChart(h, options)),
  });

interface Point {
  readonly x: number;
  readonly y: number;
}

const pairs = (points: string | undefined): readonly Point[] =>
  (points ?? "")
    .split(" ")
    .filter((token) => token.length > 0)
    .map((token) => {
      const comma = token.indexOf(",");
      return {
        x: Number(token.slice(0, comma)),
        y: Number(token.slice(comma + 1)),
      };
    });

describe("the StackedAreaChart", () => {
  it.effect("stacks one band per series, each on the running total", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          format: (value) => `${value}`,
          series: [seriesOf("Reads", 10, 20), seriesOf("Writes", 30, 40)],
          subject: "Traffic",
        }),
        {}
      );
      const bands = Locator.all(root.container, Locator.className("sa-band"));
      assert.equal(bands.length, 2);
      const [lower, upper] = bands;
      assert.isDefined(lower);
      assert.isDefined(upper);
      if (lower === undefined || upper === undefined) {
        return;
      }
      const lowerPoints = pairs(lower.attrs?.points);
      const upperPoints = pairs(upper.attrs?.points);
      assert.lengthOf(lowerPoints, 4);
      assert.lengthOf(upperPoints, 4);
      const lowerTop = lowerPoints.slice(0, 2);
      const upperTop = upperPoints.slice(0, 2);
      const upperBottom = upperPoints.slice(2);
      for (const [index, seam] of lowerTop.entries()) {
        const top = upperTop[index];
        // Band edges are drawn top-forward, bottom-reversed, so band N's
        // lower edge is the same line as band N-1's upper edge.
        const bottom = upperBottom[lowerTop.length - 1 - index];
        assert.isDefined(top);
        assert.isDefined(bottom);
        if (top !== undefined && bottom !== undefined) {
          assert.isBelow(top.y, seam.y);
          assert.closeTo(bottom.y, seam.y, 0.01);
        }
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("anchors the window to the stack totals and speaks them", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          format: (value) => `${value}`,
          series: [seriesOf("Reads", 10, 10), seriesOf("Writes", 20, 20)],
          subject: "Traffic",
        }),
        {}
      );
      // The derived max is the stack total, 30 — a window built from the
      // parts alone would stop at 20 and hide the whole.
      const labels = Locator.all(
        root.container,
        Locator.className("sa-value")
      ).map((label) => Locator.textOf(label));
      assert.include(labels, "30");
      const legend = root.get(Locator.className("sa-legend"));
      assert.include(Locator.textOf(legend), "Reads");
      assert.include(Locator.textOf(legend), "Writes");
      const frame = root.get(Locator.attr("role", "img"));
      const words = frame.attrs?.["aria-label"] ?? "";
      assert.include(words, "Traffic");
      assert.include(words, "Reads: now 10, range 10–10");
      assert.include(words, "total now 30");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("lets the stack exceed a caller anchor instead of capping it", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          format: (value) => `${value}`,
          scale: { max: 20 },
          series: [seriesOf("Reads", 10, 10), seriesOf("Writes", 20, 20)],
          subject: "Traffic",
        }),
        {}
      );
      // The total is 30, above the caller's 20: the shared scale keeps
      // the data, so a 30 gridline exists and no band is clipped to fit.
      const labels = Locator.all(
        root.container,
        Locator.className("sa-value")
      ).map((label) => Locator.textOf(label));
      assert.include(labels, "30");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("paints the crosshair and readout only under a hover", () =>
    Effect.gen(function* () {
      const hovered = yield* TestHost.mount(
        Probe({
          format: (value) => `${value}`,
          hoverAt: TO,
          series: [seriesOf("Reads", 10, 10), seriesOf("Writes", 20, 20)],
          subject: "Traffic",
        }),
        {}
      );
      assert.lengthOf(
        Locator.all(hovered.container, Locator.className("sa-crosshair")),
        1
      );
      const readout = hovered.get(Locator.className("sa-readout"));
      assert.include(Locator.textOf(readout), "Reads 10");
      assert.include(Locator.textOf(readout), "Writes 20");
      const quiet = yield* TestHost.mount(
        Probe({
          series: [seriesOf("Reads", 10, 10)],
          subject: "Traffic",
        }),
        {}
      );
      assert.lengthOf(
        Locator.all(quiet.container, Locator.className("sa-crosshair")),
        0
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("no-data is a sentence, not an empty plot", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          series: [{ label: "Reads", points: [] }],
          subject: "Traffic",
        }),
        {}
      );
      const state = root.get(Locator.className("sa-state"));
      assert.include(Locator.textOf(state), "No samples");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("unavailable says the source, not the window", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          series: [seriesOf("Reads", 10, 10)],
          subject: "Traffic",
          unavailable:
            "Usage unavailable — usage is blank until the source answers.",
        }),
        {}
      );
      const state = root.get(Locator.className("sa-state"));
      assert.include(Locator.textOf(state), "Usage unavailable");
      assert.notInclude(Locator.textOf(state), "No samples");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
