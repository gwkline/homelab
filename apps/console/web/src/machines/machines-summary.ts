import type {
  MachineUsage,
  MachineUsageIssue,
  MachinesWatch,
} from "@homelab/api/machines";
import { Meter } from "@homelab/design/Meter";
import type { Machine } from "@homelab/domain/machine";
import { machineState } from "@homelab/domain/machine";
import type { Html } from "effect/ui/html";

import { percentOf, USAGE_THRESHOLDS } from "./machines-usage.ts";

// Weight only observed, valid readings by the capacity they describe.
export const clusterUsage = (
  machines: readonly Machine[],
  usage: ReadonlyMap<string, MachineUsage>,
  issues: ReadonlyMap<string, MachineUsageIssue>,
  field: "cpu" | "memory"
): { readonly value: number | undefined; readonly covered: number } => {
  let weighted = 0;
  let capacity = 0;
  let covered = 0;
  for (const machine of machines) {
    const size = field === "cpu" ? machine.cpuCores : machine.memoryBytes;
    const percent = percentOf(usage.get(machine.name), field);
    if (
      size <= 0 ||
      percent === undefined ||
      issues.has(`${machine.name}:${field}`)
    ) {
      continue;
    }
    weighted += percent * size;
    capacity += size;
    covered += 1;
  }
  return {
    covered,
    value: capacity > 0 ? weighted / capacity / 100 : undefined,
  };
};

export const MachinesSummary = <M>(
  h: Html.H<M>,
  watch: MachinesWatch,
  usage: ReadonlyMap<string, MachineUsage>,
  issues: ReadonlyMap<string, MachineUsageIssue>
) => {
  const ready = watch.machines.filter((machine) => machine.ready).length;
  const unready = watch.machines.filter((machine) => !machine.ready);
  const summary = ready ? "All machines ready" : "No machines observed";
  const cpu = clusterUsage(watch.machines, usage, issues, "cpu");
  const memory = clusterUsage(watch.machines, usage, issues, "memory");
  return h.ul
    .class("machines-summary")
    .attr("aria-label", "Cluster summary")
    .attr("data-machine-count", String(watch.machines.length))
    .children(
      h.li
        .class("machines-tile")
        .children(
          h.span.class("stat-tile-label").children("Machines ready"),
          h.strong
            .class("stat-tile-number")
            .children(`${ready} of ${watch.machines.length}`),
          h.span
            .class("machines-tile-detail")
            .children(
              unready.length === 0
                ? summary
                : unready.map((machine) =>
                    h.span
                      .key(machine.name)
                      .children(machine.name, " · ", machineState(machine))
                  )
            )
        ),
      ...(
        [
          ["Cluster CPU", cpu],
          ["Cluster memory", memory],
        ] as const
      ).map(([label, metric]) =>
        h.li
          .class("machines-tile")
          .key(label)
          .children(
            h.span.class("stat-tile-label").children(label),
            Meter(h, {
              label,
              thresholds: USAGE_THRESHOLDS,
              value: metric.value,
            }),
            h.span
              .class("machines-tile-detail")
              .children(
                `${metric.covered} of ${watch.machines.length} machines observed`
              )
          )
      )
    );
};
