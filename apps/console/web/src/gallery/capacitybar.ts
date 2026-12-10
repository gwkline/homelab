// The CapacityBar gallery entry: a healthy split, a mostly-used bar whose
// warn threshold has been crossed, and a bar with an absent reserved
// reading — all under the shell's theme toggle. The bar itself is
// decorative; the legend under each one carries the words and numbers.
import type { Capacity, CapacityThreshold } from "@homelab/design/CapacityBar";
import { CapacityBar } from "@homelab/design/CapacityBar";
import type { Html } from "effect/ui/html";

const warnAt: readonly CapacityThreshold[] = [
  { at: 0.6, status: "ok" },
  { at: 0.8, status: "warn" },
  { at: 0.95, status: "danger" },
];

const example = <M>(
  h: Html.H<M>,
  label: string,
  capacity: Capacity,
  thresholds?: readonly CapacityThreshold[]
) =>
  h.div
    .class("capacity-gallery-example")
    .children(
      h.p.class("muted").children(label),
      CapacityBar(h, { capacity, label, thresholds })
    );

export const CapacityBarGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Capacity bar" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Capacity bar")),
      h.div.class("panel-body").children(
        example(h, "Healthy split", {
          free: 30,
          reserved: 20,
          total: 100,
          used: 50,
        }),
        example(
          h,
          "Mostly used, past the warn threshold",
          { free: 10, reserved: 5, total: 100, used: 85 },
          warnAt
        ),
        example(h, "Absent reserved reading", {
          free: 40,
          total: 100,
          used: 60,
        })
      )
    );
