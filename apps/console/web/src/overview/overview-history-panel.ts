import type { MachinesWatch } from "@homelab/api/machines";
import { Sparkline } from "@homelab/design/Sparkline";
import type { Html } from "effect/ui/html";

import { historyCaption, historyState } from "./overview-history.ts";

const percent = (value: number | null): string =>
  value === null ? "Unavailable" : `${Math.round(value)}%`;

export const historyPanel = <M>(
  h: Html.H<M>,
  watch: MachinesWatch,
  hover: { readonly at: number; readonly chart: "cpu" | "memory" } | null,
  onHover: (at: number | null, chart: "cpu" | "memory") => M
) => {
  const series = [
    {
      history: historyState(watch.usageTrend.cpu, watch.usageTrend.cpuStale),
      key: "cpu" as const,
      label: "CPU",
    },
    {
      history: historyState(
        watch.usageTrend.memory,
        watch.usageTrend.memoryStale
      ),
      key: "memory" as const,
      label: "Memory",
    },
  ];
  return h.section
    .class("overview-panel", "history-card")
    .attrs({ "aria-labelledby": "history-title" })
    .children(
      h.div
        .class("history-heading")
        .children(
          h.div.children(
            h.span.class("overview-eyebrow").children("LAST 6 HOURS"),
            h.h2.attr("id", "history-title").children("Usage trends")
          ),
          h.p.children("Capacity-weighted historical samples")
        ),
      h.div.class("history-grid").children(
        series.map(({ label, history, key }) => {
          const latest = history.readings.at(-1) ?? null;
          const samples =
            key === "cpu" ? watch.usageTrend.cpu : watch.usageTrend.memory;
          const stale = history.stale || watch.usageUnavailable;
          return h.div
            .key(label)
            .class("history-series")
            .children(
              h.div
                .class("history-series-heading")
                .children(
                  h.h3.children(label),
                  h.span.children(percent(latest))
                ),
              Sparkline(h, {
                format: percent,
                hoverAt: hover?.chart === key ? hover.at : null,
                label: `${label} utilization over the last six hours${stale ? ", last successful samples shown" : ""}`,
                onHover: (at: number | null) => onHover(at, key),
                points: samples,
                state: history.state,
              }),
              h.p
                .class("history-caption")
                .children(historyCaption(stale, history.state, history.gaps))
            );
        })
      )
    );
};
