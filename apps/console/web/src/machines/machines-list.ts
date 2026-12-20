// The machines list body keeps the states layer, summary strip and the
// responsive table views together while the view-specific tables stay small.
import type { MachinesWatch } from "@homelab/api/machines";
import { TableStates } from "@homelab/design/DataTable/States";
import { ResultSummary } from "@homelab/design/ResultSummary";
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

import type { Reading } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { MachinesNarrowList } from "./machines-list-narrow.ts";
import { MachinesWideTable } from "./machines-list-wide.ts";
import type { SortColumn } from "./machines-page-def.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  machineOrder,
  currentPageOf,
  pageSizeOf,
  pageUrlValue,
  tableStateOf,
  streamLabelOf,
} from "./machines-page-def.ts";
import { MachinesSummary } from "./machines-summary.ts";

export { clusterUsage } from "./machines-summary.ts";

const NormalizePageMount = Mount.make(
  "Machines.NormalizePage",
  { args: { page: Schema.Finite } },
  () => Effect.void
);

const usageField = {
  cpu: "cpuPercent",
  disk: "diskPercent",
  memory: "memoryPercent",
} as const;

export const listBodyFragment = MachinesPageDef.fragment(
  (
    h,
    watch: MachinesWatch,
    reading: Reading<MachinesWatch>,
    view: {
      readonly dir: "asc" | "desc";
      readonly filter: string;
      readonly sort: SortColumn;
      readonly page: string | undefined;
      readonly pageSize: string | undefined;
      readonly capacity: "cpu" | "memory" | "disk" | undefined;
      readonly readiness: "ready" | "not-ready" | undefined;
      readonly role: string | undefined;
      readonly unhealthy: boolean;
    }
  ) => {
    const usage = new Map(watch.usage.map((entry) => [entry.name, entry]));
    const issues = new Map(
      watch.usageIssues.map((issue) => [`${issue.name}:${issue.field}`, issue])
    );
    const rows = watch.machines
      .filter((machine) => machine.name.includes(view.filter))
      .filter(
        (machine) =>
          view.readiness === undefined ||
          machine.ready === (view.readiness === "ready")
      )
      .filter(
        (machine) =>
          view.role === undefined || machine.roles.includes(view.role)
      )
      .filter(
        (machine) =>
          view.unhealthy !== true ||
          !machine.ready ||
          machine.conditions?.some(
            (condition) =>
              condition.type === "Ready" && condition.status !== "True"
          ) === true
      )
      .filter((machine) => {
        if (view.capacity === undefined) {
          return true;
        }
        return (
          usage.get(machine.name)?.[usageField[view.capacity]] !== undefined
        );
      })
      .toSorted(machineOrder(view.sort, view.dir, usage));
    const pageSize = pageSizeOf(view.pageSize);
    const currentPage = currentPageOf(view.page, rows.length, pageSize);
    const canonicalPage = pageUrlValue(currentPage);
    const emptyState =
      watch.lastUpdatedAt === null
        ? null
        : h.p
            .attr("role", "status")
            .children(
              view.filter === "" ? "No machines." : "No machines match."
            );

    return h.div.class("page-body").children(
      watch.lastUpdatedAt === null
        ? null
        : MachinesSummary(h, watch, usage, issues),
      TableStates(h, {
        loading: { columns: 4, label: "Loading machines" },
        state: tableStateOf(reading),
      }),
      watch.usageUnavailable
        ? h.p
            .attr("role", "note")
            .class("muted")
            .children(
              watch.usageLastUpdatedAt === null
                ? "Metrics unavailable — no successful usage reading yet."
                : `Metrics unavailable — showing last successful readings as of ${new Date(watch.usageLastUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
            )
        : null,
      rows.length === 0
        ? [
            emptyState,
            watch.lastUpdatedAt === null
              ? null
              : h.div.class("machines-narrow").children(
                  ResultSummary(h, {
                    end: 0,
                    itemLabel: "machines",
                    start: 0,
                    total: 0,
                  })
                ),
          ]
        : h.div.class("machines-results").children(
            reading.state === "live"
              ? null
              : h.p
                  .class("muted")
                  .children(streamLabelOf(watch, reading.state)),
            h.p
              .class("machine-claim-note")
              .children(
                "Fullest claim measures an app volume. ",
                h.a
                  .attr("href", AppRoute.Storage.href())
                  .children("Check host storage")
              ),
            MachinesNarrowList(h, {
              currentPage,
              filter: view.filter,
              issues,
              pageSize,
              rows,
              usage,
              watch,
            }),
            MachinesWideTable(h, {
              dir: view.dir,
              issues,
              rows,
              sort: view.sort,
              usage,
              watch,
            })
          ),
      view.page === canonicalPage
        ? null
        : h.span
            .key(
              `normalize-${view.page ?? "default"}-${canonicalPage ?? "default"}-${rows.length}`
            )
            .attrs({ "aria-hidden": "true" })
            .class("sr-only")
            .onMount(
              NormalizePageMount({ page: currentPage }).pipe(
                Mount.map(() =>
                  MachinesMessage.NormalizePage({ page: currentPage })
                )
              )
            )
    );
  }
);
