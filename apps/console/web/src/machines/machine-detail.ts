// The machine detail's panels (SP-29): the facts grid, the
// conditions list, the load charts on the axis system, and the pods
// table — extracted so the page's own file stays the component and
// its update, and the reference slice's body reads as one piece.
import { MachineHistoryError } from "@homelab/api/machines";
import type { MachineHistory, MachineMetric } from "@homelab/api/machines";
import { KeyValueGrid } from "@homelab/design/KeyValueGrid";
import type { Machine } from "@homelab/domain/machine";
import { AsyncResult } from "effect/reactivity";

import { AppRoute } from "../registry/routes.ts";
import { ConnectionFailure } from "./connection-failure.ts";
import { MachineConditions } from "./machine-conditions.ts";
import {
  MachineMessage,
  MachinePageDef,
  ageOf,
  chartPanel,
  gib,
  machineOrNull,
  pointsInRange,
  scaled,
} from "./machine-page-def.ts";
import { PartialDataWarning } from "./partial-data-warning.ts";

export const Facts = MachinePageDef.fragment(
  (h, machine: Machine, asOf: string | null) =>
    h.section
      .attrs({ "aria-label": `Facts for ${machine.name}` })
      .class("panel", "machine-facts")
      .children(
        h.div
          .class("panel-header")
          .children(h.h2.class("panel-title").children("Machine details")),
        h.div.class("panel-body").children(
          PartialDataWarning(h, [
            ...(machine.internalIp === null ? ["address"] : []),
            ...(machine.kubeletVersion === "" ? ["kubelet version"] : []),
            ...(machine.kernelVersion === "" ? ["kernel version"] : []),
            ...(Number.isFinite(new Date(machine.created).getTime())
              ? []
              : ["creation time"]),
          ]),
          KeyValueGrid(h, {
            columns: 2,
            facts: [
              {
                copyLabel: "address",
                copyable: true,
                term: "Address",
                value: machine.internalIp ?? undefined,
              },
              { term: "OS", value: `${machine.os} (${machine.arch})` },
              { term: "Cores", value: `${machine.cpuCores}` },
              { term: "Memory", value: gib(machine.memoryBytes) },
            ],
            label: `Facts for ${machine.name}`,
          }),
          h.details.class("machine-technical").children(
            h.summary.children("Technical details"),
            KeyValueGrid(h, {
              columns: 2,
              facts: [
                {
                  copyable: true,
                  term: "Machine name",
                  value: machine.name,
                },
                { term: "Role", value: machine.roles.join(", ") || undefined },
                { term: "Kubelet", value: machine.kubeletVersion || undefined },
                { term: "Kernel", value: machine.kernelVersion || undefined },
                { term: "Pods", value: `${machine.podCapacity} capacity` },
                {
                  term: "Created",
                  value: `${Number.isFinite(new Date(machine.created).getTime()) ? machine.created.slice(0, 10) : "Unavailable"} (${ageOf(machine.created, asOf)})`,
                },
              ],
              label: `Technical details for ${machine.name}`,
            })
          )
        )
      )
);

export const Conditions = MachinePageDef.fragment((h, machine: Machine) =>
  MachineConditions(h, machine)
);

// The three load charts on the axis system: CPU and memory scaled to
// percent of this machine's capacity, disk already a percent. The typed
// load states say which degraded mode the reader is looking at instead
// of drawing zeroes; capacity of zero means the charts cannot be scaled
// honestly and say that instead.
export const Load = MachinePageDef.fragment(
  (
    h,
    machine: string,
    range: "1h" | "6h" | "24h",
    hover: {
      readonly at: number;
      readonly chart: "cpu" | "memory" | "disk";
    } | null,
    onHover: (
      chart: "cpu" | "memory" | "disk",
      at: number | null
    ) => ReturnType<typeof MachineMessage.HoveredChart>
  ) =>
    AsyncResult.match(h.queries.machines, {
      // The page renders this fragment once the envelope holds the
      // machine; these arms cover the envelope arriving late or dying.
      onFailure: () =>
        h.p.attr("role", "status").children("Waiting for the machine's facts…"),
      onInitial: () =>
        h.p.attr("role", "status").children("Reading this machine's load…"),
      onSuccess: ({ value: watch }) => {
        const record = machineOrNull(watch, machine);
        const capacity = {
          bytes: record?.memoryBytes ?? 0,
          cores: record?.cpuCores ?? 0,
        };
        return AsyncResult.match(h.queries.load, {
          onFailure: (error) =>
            error instanceof MachineHistoryError
              ? h.p
                  .attr("role", "alert")
                  .children(
                    `"${machine}" is not one of this cluster's machines — it may have been removed.`
                  )
              : ConnectionFailure(
                  h,
                  "The load query failed.",
                  AppRoute.Machine.href({ params: { name: machine } })
                ),
          onInitial: () =>
            h.p.attr("role", "status").children("Reading this machine's load…"),
          onSuccess: ({ value }) => {
            const referenceAt =
              value.queriedAt ??
              Math.max(
                ...[
                  value.cpuHistory,
                  value.memoryHistory,
                  value.diskHistory,
                ].flatMap((history) =>
                  history._tag === "ok"
                    ? history.points.map(({ at }) => at)
                    : []
                ),
                Number.NEGATIVE_INFINITY
              );
            const series = (
              label: string,
              metric: MachineMetric,
              history: MachineHistory,
              currentLabel: string,
              denominator?: number
            ) => {
              const historyPoints =
                history._tag === "ok"
                  ? pointsInRange(history.points, referenceAt, range)
                  : [];
              const current =
                metric._tag === "ok"
                  ? `${metric.value.toFixed(0)}%`
                  : {
                      failed: "metrics query failed.",
                      "no-samples": "no samples.",
                    }[metric._tag];
              const historyState = {
                failed: "History: metrics query failed.",
                "no-samples": "History: no samples.",
                ok: null,
              }[history._tag];
              let chart: "cpu" | "disk" | "memory" = "disk";
              if (label === "CPU") {
                chart = "cpu";
              } else if (label === "Memory") {
                chart = "memory";
              }
              return chartPanel(
                h,
                label,
                denominator === undefined
                  ? historyPoints
                  : scaled(historyPoints, denominator),
                current,
                historyState ??
                  (history._tag === "ok" && historyPoints.length === 0
                    ? "History: no samples in this range."
                    : null),
                currentLabel,
                range,
                referenceAt,
                hover?.at ?? null,
                hover?.chart === chart,
                (at) => onHover(chart, at)
              );
            };
            return h.section
              .attrs({ "aria-label": "Actual utilization" })
              .children(
                h.h2.class("panel-title").children("Actual utilization"),
                h.div
                  .attrs({ "aria-label": "Chart range", role: "group" })
                  .class("machine-chart-ranges")
                  .children(
                    ...(["1h", "6h", "24h"] as const).map((item) =>
                      h.button
                        .attrs({
                          "aria-pressed": range === item ? "true" : "false",
                          type: "button",
                        })
                        .on(
                          "click",
                          MachineMessage.PickedRange({ range: item })
                        )
                        .children(item)
                    )
                  ),
                h.p.class("machine-claim-note").children(
                  h.a
                    .attr(
                      "href",
                      AppRoute.Storage.href({
                        search: { node: machine, range },
                      })
                    )
                    .children("Explore volumes")
                ),
                h.div
                  .class("machine-charts")
                  .children(
                    series(
                      "CPU",
                      value.cpu,
                      value.cpuHistory,
                      "CPU in use, percent of capacity",
                      capacity.cores
                    ),
                    series(
                      "Memory",
                      value.memory,
                      value.memoryHistory,
                      "Memory in use, percent of capacity",
                      capacity.bytes
                    ),
                    series(
                      "Fullest volume",
                      value.disk,
                      value.diskHistory,
                      "Fullest volume usage"
                    )
                  )
              );
          },
        });
      },
    })
);
