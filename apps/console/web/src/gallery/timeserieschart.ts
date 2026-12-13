import { TimeSeriesChart } from "@homelab/design/TimeSeriesChart";
import type { TimeSeriesPoint } from "@homelab/design/TimeSeriesChart";
// The TimeSeriesChart's gallery entry (DS-14): an interactive child,
// like the DataTable core's — hover is the chart's own state, and the
// pointer's message folds through this component's model. The demo
// series ride a fixed six-hour window with fixed samples: the
// screenshots stay byte-deterministic, and the readout proves the
// hover wiring on the page.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

// A fixed window: every sample a constant, so regeneration is
// byte-identical and the readout's words never drift.
const MINUTE = 60_000;
// 2026-11-01T09:00:00Z as epoch millis, written as the literal it is:
// the slop gate rightly bans Date.parse, and a fixed window deserves
// a fixed number.
const BASE = 1_793_523_600_000;
const STEP = 30 * MINUTE;

const wave = (from: number, peak: number): readonly TimeSeriesPoint[] =>
  Array.from({ length: 13 }, (_, index) => ({
    at: BASE + index * STEP,
    value: Math.round(from + (peak - from) * (index / 12)),
  }));

export const TimeSeriesChartMessage = UiSchema.TaggedEnum({
  Hovered: { at: Schema.NullOr(Schema.Finite) },
});

export const TimeSeriesChartGallery = Html.component({
  message: TimeSeriesChartMessage,
  model: Schema.Struct({
    hoverAt: Schema.NullOr(Schema.Finite),
  }),
  name: "TimeSeriesChartGallery",
}).make({
  init: () => ({ hoverAt: null }),
  update: {
    Hovered: ($, { at }) => $.evolve({ hoverAt: at }),
  },
  view: (h, model) =>
    h.section
      .attrs({ "aria-label": "TimeSeriesChart" })
      .class("panel")
      .children(
        h.div
          .class("panel-header")
          .children(h.h2.class("panel-title").children("TimeSeriesChart")),
        h.div.class("panel-body").children(
          TimeSeriesChart(h, {
            format: (value) => `${value}%`,
            hoverAt: model.hoverAt ?? undefined,
            onHover: (at) => TimeSeriesChartMessage.Hovered({ at: at ?? null }),
            series: [
              { label: "CPU", points: wave(18, 74) },
              { label: "Memory", points: wave(40, 82) },
            ],
            subject: "Machine load over six hours",
          }),
          h.p
            .class("muted")
            .children(
              model.hoverAt === null
                ? "Hover the plot for a readout; the crosshair follows the pointer."
                : "The readout above is the pointer's nearest sample."
            )
        )
      ),
});
