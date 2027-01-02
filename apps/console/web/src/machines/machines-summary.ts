import type {
  MachineUsage,
  MachineUsageIssue,
  MachinesWatch,
} from "@homelab/api/machines";
import { StatusDot } from "@homelab/design/Status";
import type { Machine } from "@homelab/domain/machine";
import { machineState } from "@homelab/domain/machine";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";
import type { Html } from "effect/ui/html";

import { statusDataOf } from "./machines-page-def.ts";
import { percentOf } from "./machines-usage.ts";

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

const readinessKind = (unready: readonly Machine[], total: number) => {
  if (unready.some((machine) => statusDataOf(machine) === "danger")) {
    return "danger";
  }
  return unready.length > 0 || total === 0 ? "unknown" : "ok";
};

const outsideLabels = {
  disabled: "Disabled",
  pending: "Pending enrollment",
  unregistered: "Declared, not in the cluster",
} as const;

export const OutsideCluster = <M>(
  h: Html.H<M>,
  hosts: readonly MachineFleetHost[],
  machines: readonly Machine[]
) => {
  const registered = new Set(machines.map(({ name }) => name));
  return (["pending", "unregistered", "disabled"] as const).map((state) => {
    const names = hosts
      .filter(
        ({ enrollment, id }) => enrollment === state && !registered.has(id)
      )
      .map(({ id }) => id);
    return names.length === 0
      ? null
      : h.p
          .key(state)
          .class("fleet-notice")
          .children(
            StatusDot(h, "info", outsideLabels[state]),
            `: ${names.join(", ")} · not counted in capacity`
          );
  });
};

export const MachinesSummary = <M>(
  h: Html.H<M>,
  watch: MachinesWatch,
  usage: ReadonlyMap<string, MachineUsage>,
  issues: ReadonlyMap<string, MachineUsageIssue>
) => {
  const total = watch.machines.length;
  const unready = watch.machines.filter((machine) => !machine.ready);
  const cpu = clusterUsage(watch.machines, usage, issues, "cpu");
  const memory = clusterUsage(watch.machines, usage, issues, "memory");
  return h.ul
    .class("machines-summary")
    .attr("aria-label", "Cluster summary")
    .attr("data-machine-count", String(total))
    .children(
      h.li.children(
        StatusDot(
          h,
          readinessKind(unready, total),
          `${total - unready.length} of ${total} ready`
        )
      ),
      ...unready.map((machine) =>
        h.li
          .key(machine.name)
          .children(machine.name, " · ", machineState(machine))
      ),
      ...(
        [
          ["CPU", cpu],
          ["Memory", memory],
        ] as const
      ).map(([label, metric]) =>
        h.li
          .key(label)
          .children(
            `${label} `,
            h.strong.children(
              metric.value === undefined
                ? "unavailable"
                : `${Math.round(metric.value * 100)}%`
            ),
            metric.covered < total
              ? ` (${metric.covered} of ${total} observed)`
              : null
          )
      )
    );
};
