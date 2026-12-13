// The Sparkline's gallery entry: the three shapes a readable series can
// take, then the two failure states, each with the words it renders
// instead of a line.
import { Sparkline } from "@homelab/design/Sparkline";
import type { Html } from "effect/ui/html";

const row = <M>(
  h: Html.H<M>,
  caption: string,
  sparkline: ReturnType<typeof Sparkline<M>>
) => h.p.children(h.span.class("muted").children(caption), sparkline);

export const SparklineGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Sparkline" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Sparkline")),
      h.div.class("panel-body").children(
        row(
          h,
          "rising",
          Sparkline(h, {
            label: "Requests, rising across the window",
            state: { _tag: "ok", readings: [2, 3, 3, 5, 6, 7, 9] },
          })
        ),
        row(
          h,
          "falling",
          Sparkline(h, {
            label: "Requests, falling across the window",
            state: { _tag: "ok", readings: [9, 8, 8, 6, 5, 3, 2] },
          })
        ),
        row(
          h,
          "flat",
          Sparkline(h, {
            label: "Requests, flat across the window",
            state: { _tag: "ok", readings: [5, 5, 5, 5, 5, 5, 5] },
          })
        ),
        row(
          h,
          "no-data",
          Sparkline(h, { label: "Requests", state: { _tag: "no-data" } })
        ),
        row(
          h,
          "unavailable",
          Sparkline(h, {
            label: "Requests",
            state: { _tag: "unavailable" },
          })
        )
      )
    );
