// The Meter primitive's gallery entry: the states a caller meets — below
// the first threshold, between thresholds, over the top with its real
// number, and an absent reading — all under the shell's theme toggle.
import type { MeterThreshold } from "@homelab/design/Meter";
import { Meter } from "@homelab/design/Meter";
import type { Html } from "effect/ui/html";

const thresholds: readonly MeterThreshold[] = [
  { at: 0.6, status: "ok" },
  { at: 0.8, status: "warn" },
  { at: 0.95, status: "danger" },
];

const example = <M>(h: Html.H<M>, label: string, value?: number | undefined) =>
  h.div.children(
    h.p.class("muted").children(label),
    Meter(h, { label, thresholds, value })
  );

export const MeterGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Meter" })
    .class("panel meter-gallery")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Meter")),
      h.div
        .class("panel-body")
        .children(
          example(h, "Under the first threshold", 0.35),
          example(h, "Between thresholds", 0.72),
          example(h, "Over the top", 1.18),
          example(h, "Absent reading")
        )
    );
