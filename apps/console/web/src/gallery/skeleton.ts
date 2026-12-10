// The Skeleton gallery entry: the three placeholder shapes, each in the
// busy region that announces it. The shell's theme switch flips the
// tokens underneath, so the same shapes are shown in both themes.
import {
  SkeletonChart,
  SkeletonRows,
  SkeletonText,
} from "@homelab/design/Skeleton";

import "@homelab/design/skeleton.css";
import type { Html } from "effect/ui/html";

export const SkeletonGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "Skeleton" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Skeleton")),
      h.div
        .class("panel-body")
        .children(
          SkeletonText(h, { label: "Loading machines", lines: 3 }),
          SkeletonRows(h, { label: "Loading table", rows: 4 }),
          SkeletonChart(h, { label: "Loading usage chart" })
        )
    );
