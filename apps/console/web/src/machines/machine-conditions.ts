import { StatusSummaryRow } from "@homelab/design/Status";
import type { Machine, MachineCondition } from "@homelab/domain/machine";
import { DateTime, Option } from "effect";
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
  const seen = new Set<string>(STANDARD_TYPES);
  const extensions = reported.filter((condition) => {
    if (seen.has(condition.type)) {
      return false;
    }
    seen.add(condition.type);
    return true;
  });
  return [...standard, ...extensions];
};

const transitionTime = (iso: string | null | undefined): string => {
  if (iso === null || iso === undefined) {
    return "Transition time unavailable";
  }
  return Option.match(DateTime.make(iso), {
    onNone: () => "Transition time unavailable",
    onSome: (time) =>
      `Since ${DateTime.formatIso(time).slice(0, 16).replace("T", " ")} UTC`,
  });
};

const badgeStatus = (
  condition: DisplayCondition
): "ok" | "danger" | "warn" | "neutral" => {
  if (condition.status === "Unreported" || condition.status === "Unknown") {
    return "warn";
  }
  if (condition.type === "Ready") {
    return condition.status === "True" ? "ok" : "danger";
  }
  if (STANDARD_TYPE_SET.has(condition.type)) {
    return condition.status === "False" ? "ok" : "danger";
  }
  return "neutral";
};

const checks = new Map<string, readonly [string, string, string]>([
  ["Ready", ["Ready", "Not ready", "Readiness"]],
  ["DiskPressure", ["Disk space OK", "Low disk space", "Disk space"]],
  ["MemoryPressure", ["Memory OK", "Low memory", "Memory"]],
  [
    "PIDPressure",
    ["Process capacity OK", "Low process capacity", "Process capacity"],
  ],
  [
    "NetworkUnavailable",
    ["Network available", "Network unavailable", "Network"],
  ],
] as const);

const checkLabel = (condition: DisplayCondition) => {
  const labels = checks.get(condition.type);
  if (!labels) {
    return `${condition.type} ${condition.status}`;
  }
  if (condition.status === "Unknown" || condition.status === "Unreported") {
    return `${labels[2]} ${condition.status === "Unknown" ? "unknown" : "not reported"}`;
  }
  return badgeStatus(condition) === "ok" ? labels[0] : labels[1];
};

const priority = { danger: 0, neutral: 2, ok: 3, warn: 1 };

export const MachineConditions = <M>(h: Html.H<M>, machine: Machine) => {
  const rows = conditionRows(machine.conditions).toSorted(
    (a, b) => priority[badgeStatus(a)] - priority[badgeStatus(b)]
  );
  return h.section
    .attrs({ "aria-label": `Conditions for ${machine.name}` })
    .class("panel")
    .children(
      h.div
        .class("panel-header")
        .children(h.h2.class("panel-title").children("Health checks")),
      h.div.class("panel-body").children(
        h.ul
          .class("machine-checks")
          .children(
            ...rows.map((condition) =>
              h.li
                .key(condition.type)
                .children(
                  StatusSummaryRow(
                    h,
                    badgeStatus(condition),
                    checkLabel(condition)
                  )
                )
            )
          ),
        h.details.class("machine-technical").children(
          h.summary.children("Check details"),
          h.ul.class("machine-conditions").children(
            ...rows.map((condition) =>
              h.li
                .key(condition.type)
                .class("machine-condition")
                .children(
                  h.strong
                    .class("machine-condition-type")
                    .children(`${condition.type} ${condition.status}`),
                  h.span
                    .class("machine-condition-transition")
                    .children(transitionTime(condition.lastTransitionTime)),
                  condition.reason
                    ? h.span
                        .class("machine-condition-reason")
                        .children(condition.reason)
                    : null
                )
            )
          )
        )
      )
    );
};
