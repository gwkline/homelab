import { StackedAreaChart } from "@homelab/design/StackedAreaChart";
import type { TimeSeriesPoint } from "@homelab/design/StackedAreaChart";
import type { Html } from "effect/ui/html";

// The StackedAreaChart's gallery entry: three parts of one whole over a
// fixed six-hour window, so the composition is what the eye reads. The
// samples are constants and the theme toggle repaints the same shapes in
// both themes.
const MINUTE = 60_000;
// 2026-11-01T09:00:00Z as epoch millis: a fixed window deserves the
// literal it is, and the slop gate rightly bans Date.parse.
const BASE = 1_793_523_600_000;
const STEP = 30 * MINUTE;

const samples = (values: readonly number[]): readonly TimeSeriesPoint[] =>
  values.map((value, index) => ({ at: BASE + index * STEP, value }));

export const StackedAreaChartGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "StackedAreaChart" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("StackedAreaChart")),
      h.div.class("panel-body").children(
        StackedAreaChart(h, {
          format: (value) => `${value}`,
          series: [
            {
              label: "Search",
              points: samples([
                12, 18, 22, 30, 28, 35, 48, 52, 44, 40, 33, 27, 20,
              ]),
            },
            {
              label: "Embeddings",
              points: samples([
                8, 10, 14, 20, 26, 34, 42, 46, 50, 44, 36, 30, 22,
              ]),
            },
            {
              label: "Other",
              points: samples([4, 5, 6, 8, 9, 11, 13, 12, 14, 13, 10, 8, 6]),
            },
          ],
          subject: "Requests by source over six hours",
        })
      )
    );
