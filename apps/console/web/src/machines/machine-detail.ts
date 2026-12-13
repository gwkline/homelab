// The machine detail's panels (SP-29): the facts grid, the
// conditions list, the load charts on the axis system, and the pods
// table — extracted so the page's own file stays the component and
// its update, and the reference slice's body reads as one piece.
import { MachineHistoryError } from "@homelab/api/machines";
import type { MachineHistory, MachineMetric } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { Freshness } from "@homelab/design/Freshness";
import { KeyValueGrid } from "@homelab/design/KeyValueGrid";
import { Data } from "@homelab/design/Text";
import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import { MachineConditions } from "./machine-conditions.ts";
import type { PodSort } from "./machine-page-def.ts";
import {
  MachineMessage,
  MachinePageDef,
  ageOf,
  chartPanel,
  gib,
  machineOrNull,
  podOrder,
  podStatusData,
  scaled,
  sourceOf,
} from "./machine-page-def.ts";

// The freshness word one line tall, typed through the caller's h so
// no element type is ever erased on its way into a children list.
const freshnessWord = <M>(
  h: Html.H<M>,
  status: "live" | "permission-denied" | "reconnecting"
) =>
  Freshness(h, {
    // No age: the word is the whole story, the page never reads the
    // clock to derive one.
    staleAfter: Number.MAX_SAFE_INTEGER,
    status: sourceOf(status),
  });

// The Kubernetes facts as the landed grid reads them: two columns, the
// address copyable through the landed composition, absent values the
// grid's own dash. Numbers keep the data family so figures align.
export const Facts = MachinePageDef.fragment(
  (h, machine: Machine, asOf: string | null) =>
    h.section
      .attrs({ "aria-label": `Facts for ${machine.name}` })
      .class("panel", "machine-facts")
      .children(
        h.div
          .class("panel-header")
          .children(h.h2.class("panel-title").children("Facts")),
        h.div.class("panel-body").children(
          KeyValueGrid(h, {
            columns: 2,
            facts: [
              {
                copyLabel: "address",
                copyable: true,
                term: "Address",
                value: machine.internalIp ?? undefined,
              },
              { term: "Role", value: machine.roles.join(", ") || undefined },
              { term: "Kubelet", value: machine.kubeletVersion },
              { term: "Kernel", value: machine.kernelVersion },
              { term: "OS", value: `${machine.os} (${machine.arch})` },
              { term: "Cores", value: `${machine.cpuCores}` },
              { term: "Memory", value: gib(machine.memoryBytes) },
              { term: "Pods", value: `${machine.podCapacity} capacity` },
              {
                term: "Created",
                value: `${machine.created.slice(0, 10)} (${ageOf(
                  machine.created,
                  asOf
                )})`,
              },
            ],
            label: `Facts for ${machine.name}`,
          })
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
export const Load = MachinePageDef.fragment((h, machine: string) =>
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
            : h.p
                .attr("role", "alert")
                .children("The load query failed; try again."),
        onInitial: () =>
          h.p.attr("role", "status").children("Reading this machine's load…"),
        onSuccess: ({ value }) => {
          const series = (
            label: string,
            metric: MachineMetric,
            history: MachineHistory,
            currentLabel: string,
            denominator?: number
          ) => {
            const historyPoints = history._tag === "ok" ? history.points : [];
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
            return chartPanel(
              h,
              label,
              denominator === undefined
                ? historyPoints
                : scaled(historyPoints, denominator),
              current,
              historyState,
              currentLabel
            );
          };
          return h.div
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
                "Disk",
                value.disk,
                value.diskHistory,
                "Disk in use, percent of volume capacity"
              )
            );
        },
      });
    },
  })
);

// The pods table reuses the design package's table: same header
// semantics, same hover, no page-specific table CSS.
export const Pods = MachinePageDef.fragment(
  (h, sort: { column: PodSort; dir: "asc" | "desc" } | undefined) =>
    AsyncResult.match(h.queries.pods, {
      onFailure: () => h.p.attr("role", "alert").children("Pods unavailable."),
      onInitial: () => h.p.attr("role", "status").children("Loading pods…"),
      onSuccess: ({ value }) =>
        h.section
          .attrs({ "aria-label": "Pods on this machine" })
          .class("panel")
          .children(
            h.div
              .class("panel-header")
              .children(h.h2.class("panel-title").children("Pods")),
            h.div.class("panel-body").children(
              // The page header already states the fold's status; this
              // line appears only when the PODS watch itself degrades.
              value.status === "live" ? null : freshnessWord(h, value.status),
              value.pods.length === 0
                ? h.p.attr("role", "status").children("Nothing scheduled here.")
                : DataTable(h, {
                    caption: "Pods on this machine",
                    columns: [
                      { key: "name", label: "Pod" },
                      { key: "namespace", label: "Namespace" },
                      { key: "phase", label: "Phase" },
                      { align: "end", key: "restarts", label: "Restarts" },
                    ],
                    empty: "Nothing scheduled here.",
                    onSortColumn: (key) =>
                      MachineMessage.PressedSort({ column: key }),
                    row: (rowH, { row: pod }: { row: PodSummary }) =>
                      rowH.tr.key(`${pod.namespace}/${pod.name}`).children(
                        rowH.td.children(pod.name),
                        rowH.td.children(pod.namespace),
                        rowH.td.children(
                          rowH.span
                            .attrs({ "data-status": podStatusData(pod) })
                            .class("status")
                            .children(
                              h.span
                                .class("status-dot")
                                .attrs({ "aria-hidden": "true" }),
                              pod.waitingReason ?? pod.phase
                            )
                        ),
                        rowH.td.children(Data(rowH, pod.restarts))
                      ),
                    rowKey: (pod) => `${pod.namespace}/${pod.name}`,
                    rows: [...value.pods].toSorted(
                      sort === undefined
                        ? undefined
                        : podOrder(sort.column, sort.dir)
                    ),
                  })
            )
          ),
    })
);
