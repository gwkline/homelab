import { StatusBadge } from "@homelab/design/Status";
import type { Machine, MachineCondition } from "@homelab/domain/machine";
import type { Html } from "effect/ui/html";

import "./machine-conditions.css";

const STANDARD_TYPES = [
  "Ready",
  "MemoryPressure",
  "DiskPressure",
  "PIDPressure",
  "NetworkUnavailable",
] as const;
const STANDARD_TYPE_SET: ReadonlySet<string> = new Set(STANDARD_TYPES);

type DisplayCondition = Omit<MachineCondition, "status"> & {
  readonly status: MachineCondition["status"] | "Unreported";
  readonly type: string;
};

export const conditionRows = (
  conditions: readonly MachineCondition[] | undefined
): readonly DisplayCondition[] => {
  const reported = conditions ?? [];
  const standard = STANDARD_TYPES.map(
    (type) =>
      reported.find((condition) => condition.type === type) ?? {
        status: "Unreported" as const,
        type,
      }
  );
  const extensions = reported.filter(
    (condition) => !STANDARD_TYPE_SET.has(condition.type)
  );
  return [...standard, ...extensions];
};

const badgeStatus = (condition: DisplayCondition): "ok" | "danger" | "warn" => {
  if (condition.status === "Unreported" || condition.status === "Unknown") {
    return "warn";
  }
  if (condition.type === "Ready") {
    return condition.status === "True" ? "ok" : "danger";
  }
  if (STANDARD_TYPE_SET.has(condition.type)) {
    return condition.status === "False" ? "ok" : "danger";
  }
  return "warn";
};

export const MachineConditions = <M>(h: Html.H<M>, machine: Machine) =>
  h.section
    .attrs({ "aria-label": `Conditions for ${machine.name}` })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Conditions")),
      h.div.class("panel-body").children(
        h.ul.class("machine-conditions").children(
          ...conditionRows(machine.conditions).map((condition, index) =>
            h.li
              .key(`${condition.type}-${index}`)
              .class("machine-condition")
              .children(
                h.span.class("machine-condition-type").children(condition.type),
                StatusBadge(
                  h,
                  badgeStatus(condition),
                  condition.status === "Unreported"
                    ? "Unreported"
                    : condition.status
                ),
                h.span
                  .class("machine-condition-transition")
                  .children(
                    condition.lastTransitionTime === undefined ||
                      condition.lastTransitionTime === null
                      ? "No transition time reported"
                      : `Transitioned ${new Date(condition.lastTransitionTime).toLocaleString()}`
                  )
              )
          )
        )
      )
    );
