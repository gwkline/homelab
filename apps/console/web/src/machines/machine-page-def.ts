// The machine page's component definition and its pure helpers. The
// def is its own module so the fragments and the page in
// machine-page.ts can attach to it without a cycle.
import { machineHistoryStepSeconds } from "@homelab/api/machines";
import type { MachinesWatch, WatchStatus } from "@homelab/api/machines";
import type { FreshnessSource } from "@homelab/design/Freshness";
import { TimeSeriesChart } from "@homelab/design/TimeSeriesChart";
import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { Order, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { instanceStatus } from "../pods/instance-status.ts";
import {
  GetMachineFleet,
  GetMachineLoad,
  WatchMachinePods,
  WatchMachines,
} from "./queries.ts";

import "./machine-charts.css";

export const PodSort = Schema.Literals(["name", "phase", "restarts"]);
export type PodSort = typeof PodSort.Type;

export const MachineMessage = UiSchema.TaggedEnum({
  FilterInstances: { attentionOnly: Schema.Boolean },
  HoveredChart: {
    at: Schema.NullOr(Schema.Finite),
    chart: Schema.Literals(["cpu", "memory", "disk"]),
  },
  PickedRange: { range: Schema.Literals(["1h", "6h", "24h"]) },
  PressedSort: { column: PodSort },
  ToggledOfflinePreview: {},
});

export const MachinePageDef = Html.component({
  message: MachineMessage,
  model: Schema.Struct({
    attentionOnly: Schema.Boolean,
    hover: Schema.NullOr(
      Schema.Struct({
        at: Schema.Finite,
        chart: Schema.Literals(["cpu", "memory", "disk"]),
      })
    ),
    offlinePreview: Schema.Boolean,
    podDir: Schema.optional(Schema.Literals(["asc", "desc"])),
    podSort: Schema.optional(PodSort),
    range: Schema.optional(Schema.Literals(["1h", "6h", "24h"])),
  }),
  name: "MachinePage",
  props: Schema.Struct({ machine: Schema.String }),
  queries: {
    fleet: { args: () => ({}), query: GetMachineFleet },
    load: {
      args: ({ props }) => ({ machine: props.machine }),
      query: GetMachineLoad,
    },
    machines: { args: () => ({}), query: WatchMachines },
    pods: {
      args: ({ props }) => ({ machine: props.machine }),
      query: WatchMachinePods,
    },
  },
});

// The envelope's own watch status in the freshness vocabulary's
// words — the same mapping every page speaks.
export const sourceOf = (status: WatchStatus): FreshnessSource => {
  if (status === "reconnecting" || status === "unconfirmed") {
    return status;
  }
  if (status === "permission-denied") {
    return "denied";
  }
  return "live";
};

export const machineOrNull = (
  watch: MachinesWatch,
  name: string
): Machine | null =>
  watch.machines.find((entry) => entry.name === name) ?? null;

export const gib = (bytes: number): string =>
  `${(bytes / 1_073_741_824).toFixed(0)} GiB`;

export { ageOf } from "./time.ts";

export const podOrder = (
  column: PodSort,
  dir: "asc" | "desc"
): ((left: PodSummary, right: PodSummary) => number) => {
  const keyOf: Record<PodSort, (pod: PodSummary) => string | number> = {
    name: (pod) => pod.name,
    phase: (pod) => instanceStatus(pod).label,
    restarts: (pod) => pod.restarts ?? 0,
  };
  const key = keyOf[column];
  const asc = (left: PodSummary, right: PodSummary) => {
    if (column === "restarts") {
      if (left.restarts === null) {
        return right.restarts === null ? 0 : 1;
      }
      if (right.restarts === null) {
        return -1;
      }
    }
    const lv = key(left);
    const rv = key(right);
    return typeof lv === "number" && typeof rv === "number"
      ? lv - rv
      : Order.String(String(lv), String(rv));
  };
  if (dir === "asc" || column !== "restarts") {
    return dir === "asc" ? asc : (left, right) => asc(right, left);
  }
  return (left, right) => {
    if (left.restarts === null) {
      return right.restarts === null ? 0 : 1;
    }
    if (right.restarts === null) {
      return -1;
    }
    return asc(right, left);
  };
};

// Cores or bytes become percent of capacity; a machine with no
// capacity cannot be scaled and reports that instead.
export const scaled = (
  points: readonly { readonly at: number; readonly value: number }[],
  denominator: number
): readonly { readonly at: number; readonly value: number }[] | null =>
  denominator <= 0
    ? null
    : points.map((point) => ({
        at: point.at,
        value: (100 * point.value) / denominator,
      }));

const durations = { "1h": 3_600_000, "24h": 86_400_000, "6h": 21_600_000 };
export const pointsInRange = <A extends { readonly at: number }>(
  points: readonly A[],
  referenceAt: number,
  range: "1h" | "6h" | "24h"
): readonly A[] => {
  const duration = durations[range];
  return points
    .filter(({ at }) => at >= referenceAt - duration && at <= referenceAt)
    .toSorted((left, right) => left.at - right.at);
};

const percent = (value: number): string => `${value.toFixed(0)}%`;

const historyNote = MachinePageDef.fragment(
  (
    h,
    points: readonly { readonly at: number; readonly value: number }[],
    referenceAt: number
  ) => {
    const latest = points.at(-1);
    if (!latest) {
      return null;
    }
    const peak = Math.max(...points.map((point) => point.value));
    const lag = referenceAt - latest.at;
    const delayed = lag >= 2 * machineHistoryStepSeconds * 1000;
    const date = new Date(latest.at);
    return h.div.class("machine-history-note").children(
      h.span.children(
        "Last sample ",
        h.time.attrs({ title: date.toLocaleString() }).children(
          date.toLocaleTimeString(undefined, {
            hour: "numeric",
            minute: "2-digit",
            second: "2-digit",
          })
        )
      ),
      h.span.children(`Peak ${percent(peak)}`),
      delayed
        ? h.span
            .class("machine-history-delay")
            .children(`Missing the last ${Math.floor(lag / 60_000)} min`)
        : null
    );
  }
);

export const chartPanel = MachinePageDef.fragment(
  (
    h,
    label: string,
    points: readonly { readonly at: number; readonly value: number }[] | null,
    current: string,
    historyState: string | null,
    subject: string,
    range: "1h" | "6h" | "24h",
    referenceAt: number,
    hoverAt: number | null,
    active: boolean,
    onHover: (
      at: number | null
    ) => ReturnType<typeof MachineMessage.HoveredChart>
  ) => {
    const state =
      historyState ??
      (points === null ? "No capacity to scale against." : null);
    return h.section
      .attrs({ "aria-label": `${subject} over the last ${range}` })
      .class("panel")
      .children(
        h.div
          .class("panel-header")
          .children(
            h.h2.class("panel-title").children(label),
            h.span
              .class("data machine-chart-current")
              .children(h.span.class("sr-only").children("Current: "), current)
          ),
        h.div.class("panel-body").children(
          state === null && points !== null
            ? TimeSeriesChart(h, {
                announceReadout: active,
                format: percent,
                hoverAt,
                onHover,
                scale: { max: 100, min: 0 },
                series: [{ label, points }],
                subject,
                timeWindow: {
                  from: referenceAt - durations[range],
                  to: referenceAt,
                },
              })
            : h.p.attr("role", "status").class("chart-state").children(state),
          state === null && points ? historyNote(h, points, referenceAt) : null
        )
      );
  }
);
