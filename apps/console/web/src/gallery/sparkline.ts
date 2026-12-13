// The Sparkline's gallery entry: the three shapes a readable series can
// take, then the two failure states, each with the words it renders
// instead of a line.
import { Sparkline } from "@homelab/design/Sparkline";
import type { SparklineOptions } from "@homelab/design/Sparkline";
import type { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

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
      GalleryHeading(h, "Sparkline"),
      h.div.class("panel-body").children(
        ...(
          [
            [
              "rising",
              {
                label: "Requests, rising across the window",
                state: { _tag: "ok", readings: [2, 3, 3, 5, 6, 7, 9] },
              },
            ],
            [
              "falling",
              {
                label: "Requests, falling across the window",
                state: { _tag: "ok", readings: [9, 8, 8, 6, 5, 3, 2] },
              },
            ],
            [
              "flat",
              {
                label: "Requests, flat across the window",
                state: { _tag: "ok", readings: [5, 5, 5, 5, 5, 5, 5] },
              },
            ],
            ["no-data", { label: "Requests", state: { _tag: "no-data" } }],
            [
              "unavailable",
              { label: "Requests", state: { _tag: "unavailable" } },
            ],
          ] satisfies readonly (readonly [string, SparklineOptions])[]
        ).map(([caption, options]) => row(h, caption, Sparkline(h, options)))
      )
    );
