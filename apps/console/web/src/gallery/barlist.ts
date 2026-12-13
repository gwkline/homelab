// The BarList gallery entry: a top-5 with one dominant name, a ranking
// whose worst entry carries a status, and an empty list saying its
// sentence. The shell's theme toggle flips all three over both themes.
import { BarList } from "@homelab/design/BarList";
import type { BarListEntry, BarListOptions } from "@homelab/design/BarList";
import type { Html } from "effect/ui/html";

const formatCount = (value: number): string => value.toLocaleString();

const dominant: readonly BarListEntry[] = [
  { label: "cache", value: 4820 },
  { label: "api", value: 2110 },
  { label: "worker", value: 1175 },
  { label: "collector", value: 940 },
  { label: "console", value: 620 },
];

const withStatus: readonly BarListEntry[] = [
  { label: "api", status: "danger", value: 37 },
  { label: "worker", value: 24 },
  { label: "collector", value: 12 },
  { label: "console", value: 6 },
  { label: "cache", value: 3 },
];

const specimen = <M>(h: Html.H<M>, caption: string, options: BarListOptions) =>
  h.div.children(h.p.class("muted").children(caption), BarList(h, options));

export const BarListGallery = <M>(h: Html.H<M>) =>
  h.section
    .attrs({ "aria-label": "BarList" })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("BarList")),
      h.div.class("panel-body").children(
        specimen(h, "Top-5 by requests, one dominant entry", {
          empty: "No namespaces have reported usage yet.",
          entries: dominant,
          format: formatCount,
          label: "Top-5 namespaces by requests",
          maximum: 5000,
        }),
        specimen(h, "Top-5 by errors, the worst entry marked", {
          empty: "No services have reported errors yet.",
          entries: withStatus,
          format: formatCount,
          label: "Top-5 services by errors",
          maximum: 50,
        }),
        specimen(h, "Empty ranking", {
          empty: "No namespaces have reported usage yet.",
          entries: [],
          maximum: 0,
        })
      )
    );
