import { StackedAreaChart } from "@homelab/design/StackedAreaChart";
import type { TimeSeriesPoint } from "@homelab/design/StackedAreaChart";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

const Message = UiSchema.TaggedEnum({
  Hovered: { at: Schema.NullOr(Schema.Finite) },
});

const MINUTE = 60_000;
const BASE = 1_793_523_600_000;
const STEP = 30 * MINUTE;

const samples = (values: readonly number[]): readonly TimeSeriesPoint[] =>
  values.map((value, index) => ({ at: BASE + index * STEP, value }));

export const StackedAreaChartGallery = Html.component({
  message: Message,
  model: Schema.Struct({ hoverAt: Schema.NullOr(Schema.Finite) }),
  name: "StackedAreaChartGallery",
}).make({
  init: () => ({ hoverAt: null }),
  update: {
    Hovered: ($, { at }) => $.evolve({ hoverAt: at }),
  },
  view: (h, model) =>
    h.section
      .attrs({ "aria-label": "StackedAreaChart" })
      .class("panel")
      .children(
        GalleryHeading(h, "StackedAreaChart"),
        h.div.class("panel-body").children(
          StackedAreaChart(h, {
            format: (value) => `${value}`,
            hoverAt: model.hoverAt,
            onHover: (at) => Message.Hovered({ at }),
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
      ),
});
