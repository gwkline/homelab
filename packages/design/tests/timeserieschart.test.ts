// The TimeSeriesChart's contract (DS-14): the axis system is pure
// geometry with honest tests — no clamps, windows that contain their
// readings, anchors the data may exceed — and the chart renders its
// states as words, its trend as a text alternative, its hover readout
// only when there is something to say. Assertions run INSIDE the
// Effect scope: a TestHost root is a scoped resource, and reading it
// after Effect.scoped completes sees an unmounted tree.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { TimeSeriesPoint } from "../src/timeserieschart/axis.ts";
import {
  nearestAt,
  scaleOf,
  timeTicks,
  valueTicks,
} from "../src/timeserieschart/axis.ts";
import { HOUR, MINUTE } from "../src/timeserieschart/duration.ts";
import { TimeSeriesChart } from "../src/timeserieschart/index.ts";

describe("the axis system", () => {
  it("derives a window that contains every reading, breathing 5%", () => {
    const scale = scaleOf([0, 100]);
    assert.isDefined(scale);
    if (scale !== undefined) {
      assert.isBelow(scale.min, 0);
      assert.isAbove(scale.max, 100);
    }
  });

  it("gives a flat series a visible band, not a zero-height window", () => {
    const scale = scaleOf([40, 40]);
    assert.isDefined(scale);
    if (scale !== undefined) {
      assert.isBelow(scale.min, 40);
      assert.isAbove(scale.max, 40);
    }
  });

  it("answers undefined for no values, so no-data stays a sentence", () => {
    assert.isUndefined(scaleOf([]));
  });

  it("lets the data walk out of a fixed window, showing the walk", () => {
    // An anchor is the caller's promise, not a clamp: readings beyond
    // it stay visible.
    const scale = scaleOf([0, 150], { max: 100 });
    assert.isDefined(scale);
    if (scale !== undefined) {
      assert.equal(scale.max, 150);
    }
  });

  it("keeps value ticks on the 1-2-5 ladder inside the window", () => {
    const ticks = valueTicks({ max: 100, min: 0 });
    assert.isAtLeast(ticks.length, 1);
    for (const tick of ticks) {
      assert.isAtMost(tick.value, 100);
      assert.isAtLeast(tick.value, 0);
    }
  });

  it("lands time ticks on clock boundaries, at least four in a window", () => {
    // 2026-11-01T09:00:00Z, as epoch millis: a fixed literal, because
    // the slop gate rightly bans Date.parse even for constants.
    const from = 1_793_523_600_000;
    const ticks = timeTicks(from, from + 6 * HOUR);
    assert.isAtLeast(ticks.length, 4);
    for (const tick of ticks) {
      // Every boundary is a whole multiple of a clock step away from
      // the window's start: no 10:03:17 gridlines.
      assert.equal((tick.at - from) % MINUTE, 0);
      assert.isAtMost(tick.at, from + 6 * HOUR);
      assert.isAtLeast(tick.at, from);
    }
  });

  it("answers no time ticks for an empty window", () => {
    assert.lengthOf(timeTicks(0, 0), 0);
  });

  it("finds the nearest sample to a hover position", () => {
    const points: readonly TimeSeriesPoint[] = [
      { at: 0, value: 1 },
      { at: MINUTE, value: 2 },
      { at: 2 * MINUTE, value: 3 },
    ];
    assert.equal(nearestAt(points, MINUTE + 29_000), MINUTE);
    assert.equal(nearestAt(points, -1), 0);
    assert.isUndefined(nearestAt([], 0));
  });
});

const ProbeMessage = UiSchema.TaggedEnum({ Hovered: {} });

// 09:00Z and 12:00Z on 2026-11-01, as fixed epoch millis.
const FROM = 1_793_523_600_000;
const TO = 1_793_534_400_000;

const seriesOf = (value: number): readonly TimeSeriesPoint[] => [
  { at: FROM, value },
  { at: TO, value: value * 2 },
];

const chart = <M>(h: Html.H<M>) =>
  TimeSeriesChart(h, {
    format: (value) => `${value}%`,
    series: [
      { label: "CPU", points: seriesOf(20) },
      { label: "Memory", points: seriesOf(45) },
    ],
    subject: "Machine load",
  });

const Probe = Html.component({
  message: ProbeMessage,
  model: Schema.Null,
  name: "ChartProbe",
}).make({
  init: () => null,
  update: () => null,
  view: (h) => h.div.children(chart(h)),
});

const SingleSeriesProbe = Html.component({
  message: ProbeMessage,
  model: Schema.Null,
  name: "ChartSingleSeriesProbe",
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    TimeSeriesChart(h, {
      format: (value) => `${value}%`,
      hoverAt: FROM - 1,
      scale: { max: 100, min: 0 },
      series: [
        { label: "CPU", points: seriesOf(0) },
        { label: "Memory", points: [] },
      ],
      subject: "Machine load",
    }),
});

const HoverProbe = Html.component({
  message: ProbeMessage,
  model: Schema.Null,
  name: "ChartHoverProbe",
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div.children(
      TimeSeriesChart(h, {
        format: (value) => `${value}%`,
        hoverAt: TO,
        series: [
          { label: "CPU", points: seriesOf(20) },
          { label: "Memory", points: seriesOf(45).slice(0, 1) },
        ],
        subject: "Machine load",
      })
    ),
});

const EmptyProbe = Html.component({
  message: ProbeMessage,
  model: Schema.Null,
  name: "ChartEmptyProbe",
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div.children(
      TimeSeriesChart(h, {
        series: [{ label: "CPU", points: [] }],
        subject: "Machine load",
      })
    ),
});

const DeniedProbe = Html.component({
  message: ProbeMessage,
  model: Schema.Null,
  name: "ChartDeniedProbe",
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div.children(
      TimeSeriesChart(h, {
        series: [{ label: "CPU", points: seriesOf(20) }],
        subject: "Machine load",
        unavailable:
          "Metrics unavailable — usage is blank until the source answers.",
      })
    ),
});

describe("the chart", () => {
  it.effect(
    "drops the cursor when the selected sample leaves the live window",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(SingleSeriesProbe, {});
        assert.isEmpty(
          Locator.all(root.container, Locator.className("chart-readout"))
        );
        assert.isEmpty(
          Locator.all(root.container, Locator.className("chart-crosshair"))
        );
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders one polyline per series and speaks the trend", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(Probe, {});
      const lines = Locator.all(root.container, Locator.tag("polyline"));
      assert.equal(lines.length, 2);
      const legend = root.get(Locator.className("chart-legend"));
      assert.include(Locator.textOf(legend), "CPU");
      assert.include(Locator.textOf(legend), "Memory");
      // The trend is spoken, not painted: the text alternative is the
      // frame's own attribute.
      const frame = root.get(Locator.attr("role", "img"));
      const words = frame.attrs?.["aria-label"] ?? "";
      assert.include(words, "Machine load");
      assert.include(words, "latest 40%");
      assert.include(words, "CPU");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "keeps a single plotted series at 0% visible without a legend",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(SingleSeriesProbe, {});
        assert.isEmpty(
          Locator.all(root.container, Locator.className("chart-legend"))
        );

        const svg = root.get(Locator.tag("svg"));
        const [width, height] =
          svg.attrs?.viewBox?.split(" ").slice(2).map(Number) ?? [];
        assert.equal(svg.attrs?.preserveAspectRatio, "none");

        const labels = Locator.all(
          root.container,
          Locator.className("ts-time")
        );
        const ticks = Locator.all(
          root.container,
          Locator.className("chart-tick")
        );
        assert.isNotEmpty(labels);
        assert.deepEqual(
          labels.map((label) => label.attrs?.style),
          ticks.map(
            (tick) => `left:${(Number(tick.attrs?.x1) / Number(width)) * 100}%`
          )
        );

        const line = root.get(Locator.tag("polyline"));
        const firstY = Number(line.attrs?.points?.split(" ")[0]?.split(",")[1]);
        const zero = root.get(Locator.text("0%", { exact: true }));
        assert.isBelow(firstY, Number(height));
        assert.include(
          zero.attrs?.style,
          `top:${(firstY / Number(height)) * 100}%`
        );
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("paints the crosshair and the readout only under a hover", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(HoverProbe, {});
      const crosshair = Locator.all(
        root.container,
        Locator.className("chart-crosshair")
      );
      assert.equal(crosshair.length, 1);
      const readout = root.get(Locator.className("chart-readout"));
      assert.include(Locator.textOf(readout), "CPU");
      assert.include(Locator.textOf(readout), "40%");
      assert.include(Locator.textOf(readout), "Memory: no sample");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("no-data is a sentence, not a flat line at zero", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(EmptyProbe, {});
      const state = root.get(Locator.className("chart-state"));
      assert.include(Locator.textOf(state), "No samples");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("unavailable says the source, not the window", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(DeniedProbe, {});
      const state = root.get(Locator.className("chart-state"));
      assert.include(Locator.textOf(state), "Metrics unavailable");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
