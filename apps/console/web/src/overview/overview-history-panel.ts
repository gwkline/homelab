import type { MachineUsage, MachinesWatch } from "@homelab/api/machines";
import { Sparkline } from "@homelab/design/Sparkline";
import { scaleOf } from "@homelab/design/TimeSeriesChart";
import type { Html } from "effect/ui/html";

import { percentOf } from "../machines/machines-usage.ts";
import { AppRoute } from "../registry/routes.ts";
import { historyCaption, historyState, maxGapMs } from "./overview-history.ts";
import type { SourceState } from "./overview-summary.ts";

const percent = (value: number | null): string =>
  value === null ? "Unavailable" : `${Math.round(value)}%`;

const emptyTrend: MachinesWatch["usageTrend"] = {
  cpu: [],
  cpuStale: false,
  memory: [],
  memoryStale: false,
};

const busiest = (usage: readonly MachineUsage[], field: "cpu" | "memory") => {
  let top: { readonly name: string; readonly value: number } | null = null;
  for (const entry of usage) {
    const value = percentOf(entry, field);
    if (value !== undefined && (!top || value > top.value)) {
      top = { name: entry.name, value };
    }
  }
  return top;
};

export const historyPanel = <M>(
  h: Html.H<M>,
  watch: MachinesWatch | null,
  state: SourceState,
  hover: { readonly at: number; readonly chart: "cpu" | "memory" } | null,
  onHover: (at: number | null, chart: "cpu" | "memory") => M
) => {
  const trend = watch?.usageTrend ?? emptyTrend;
  const series = [
    {
      history: historyState(trend.cpu, trend.cpuStale),
      key: "cpu" as const,
      label: "CPU",
    },
    {
      history: historyState(trend.memory, trend.memoryStale),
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
            h.h2.attr("id", "history-title").children("Compute use · 6 hours")
          ),
          h.p.children(
            `${percent(scale.min)}–${percent(scale.max)} · Weighted by machine capacity`
          )
        ),
      h.div.class("history-grid").children(
        series.map(({ label, history, key }) => {
          const latest = history.readings.at(-1) ?? null;
          const stale =
            history.stale ||
            state !== "live" ||
            watch?.usageUnavailable === true;
          const top = busiest(watch?.usage ?? [], key);
          let peak = "\u00A0";
          if (history.peak && history.readings.length > 1) {
            peak = history.readings.every((value) => value === latest)
              ? `Steady at ${percent(latest)}`
              : `Peak ${percent(history.peak.value)} at ${new Date(history.peak.at).toLocaleTimeString([], { timeStyle: "short" })}`;
          }
          return h.div
            .key(label)
            .class("history-series")
            .children(
              h.div.class("history-series-heading").children(
                h.h3.children(
                  h.a
                    .attr(
                      "href",
                      AppRoute.Machines.href({
                        search: { capacity: key, dir: "desc", sort: key },
                      })
                    )
                    .children(label)
                ),
                h.span.children(state === "waiting" ? "—" : percent(latest))
              ),
              Sparkline(h, {
                announceReadout: hover?.chart === key,
                format: percent,
                hoverAt: hover?.at ?? null,
                label: `${label} utilization over the last six hours${stale && latest !== null ? ", last successful samples shown" : ""}`,
                maxGapMs,
                onHover: (at: number | null) => onHover(at, key),
                points: trend[key],
                scale,
                state: history.state,
              }),
              h.p
                .class("history-busiest")
                .children(
                  top
                    ? h.a
                        .attr(
                          "href",
                          AppRoute.Machine.href({ params: { name: top.name } })
                        )
                        .children(
                          `${stale ? "Busiest at last check" : "Busiest now"}: ${top.name} · ${percent(top.value)}`
                        )
                    : "Busiest machine unknown"
                ),
              h.p.class("history-peak").children(peak),
              h.p
                .class("history-caption")
                .children(
                  state === "waiting"
                    ? "Waiting for updates"
                    : historyCaption(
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
