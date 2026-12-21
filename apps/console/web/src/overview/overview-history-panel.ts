import type { MachinesWatch } from "@homelab/api/machines";
import { Sparkline } from "@homelab/design/Sparkline";
import { scaleOf } from "@homelab/design/TimeSeriesChart";
import type { Html } from "effect/ui/html";

import { historyCaption, historyState, maxGapMs } from "./overview-history.ts";

const percent = (value: number | null): string =>
  value === null ? "Unavailable" : `${Math.round(value)}%`;

export const historyPanel = <M>(
  h: Html.H<M>,
  watch: MachinesWatch,
  hover: { readonly at: number; readonly chart: "cpu" | "memory" } | null,
  onHover: (at: number | null, chart: "cpu" | "memory") => M,
  transportDown: boolean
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
  const readings = series.flatMap((item) => item.history.readings);
  const capacity = { max: 100, min: 0 };
  const scale = scaleOf(readings, capacity) ?? capacity;
  return h.section
    .class("overview-panel", "history-card")
    .attrs({ "aria-labelledby": "history-title" })
    .children(
      h.div
        .class("history-heading")
        .children(
          h.div.children(
            h.h2.attr("id", "history-title").children("Usage trends · 6 hours")
          ),
          h.p.children(
            `${percent(scale.min)}–${percent(scale.max)} · Weighted by machine capacity`
          )
        ),
      h.div.class("history-grid").children(
        series.map(({ label, history, key }) => {
          const latest = history.readings.at(-1) ?? null;
          const samples =
            key === "cpu" ? watch.usageTrend.cpu : watch.usageTrend.memory;
          const stale = history.stale || transportDown;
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
                announceReadout: hover?.chart === key,
                format: percent,
                hoverAt: hover?.at ?? null,
                label: `${label} utilization over the last six hours${stale ? ", last successful samples shown" : ""}`,
                maxGapMs,
                onHover: (at: number | null) => onHover(at, key),
                points: samples,
                scale,
                state: history.state,
              }),
              history.peak && history.readings.length > 1
                ? h.p
                    .class("history-peak")
                    .children(
                      history.readings.every((value) => value === latest)
                        ? `Steady at ${percent(latest)}`
                        : `Peak ${percent(history.peak.value)} at ${new Date(history.peak.at).toLocaleTimeString([], { timeStyle: "short" })}`
                    )
                : null,
              h.p
                .class("history-caption")
                .children(
                  historyCaption(
                    stale,
                    history.state,
                    history.gaps,
                    history.latestAt
                  )
                )
            );
        })
      )
    );
};
