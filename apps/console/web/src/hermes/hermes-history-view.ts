import type { HermesRun, HermesTask } from "@homelab/api/actions";
import { Button } from "@homelab/design/Button";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { EmptyState } from "@homelab/design/EmptyState";
import { Status } from "@homelab/design/Status";
import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";
import type { readHermesHistory } from "./hermes-history.ts";
import { HermesNav } from "./hermes-route.ts";

const statuses: ReadonlyMap<string, string> = new Map([
  ["cancelled", "Cancelled"],
  ["completed", "Completed"],
  ["ended", "Session ended"],
  ["failed", "Failed"],
  ["interrupted", "Interrupted"],
  ["open", "Session open"],
  ["queued", "Queued"],
  ["running", "Running"],
  ["started", "Starting"],
  ["stopping", "Stopping"],
  ["waiting_for_approval", "Waiting for approval"],
]);
const statusLabel = (status: string) =>
  statuses.get(status) ?? "Outcome unknown";
const statusKind = (status: string) => {
  if (status === "failed") {
    return "danger";
  }
  if (status === "interrupted" || status === "waiting_for_approval") {
    return "warn";
  }
  return status === "completed" ? "ok" : "neutral";
};
const sourceLabel = (source: string) => {
  if (source === "api_server") {
    return "Hermes API";
  }
  if (source === "cron") {
    return "Schedule";
  }
  return source;
};

const RunList = <M>(
  h: Html.H<M>,
  rows: readonly HermesRun[],
  disabled: boolean,
  review: (task: HermesTask) => M
) =>
  h.div.class("hermes-runs").children(
    DataTableNarrow(h, {
      caption: "Recent Hermes runs",
      cardValue: (row: HermesRun, key) => {
        if (key === "status") {
          return Status(h, statusKind(row.status), statusLabel(row.status));
        }
        if (key === "rerun" && row.prompt !== null) {
          return Button(h, {
            disabled,
            label: "Re-run task",
            onClick: review({ _tag: "Rerun", id: row.id, prompt: row.prompt }),
            size: "sm",
          });
        }
      },
      columns: [
        { cell: (row) => row.task, key: "task", label: "Task", priority: 1 },
        {
          cell: (row) => statusLabel(row.status),
          key: "status",
          label: "Status",
          priority: 2,
        },
        {
          cell: (row) => localTimestamp(row.startedAt),
          key: "start",
          label: "Started",
          priority: 3,
        },
        {
          cell: () => "No saved prompt",
          key: "rerun",
          label: "Repeat",
          priority: 4,
        },
        {
          cell: (row) => row.summary ?? "No reply recorded",
          key: "summary",
          label: "Latest reply",
          priority: 5,
        },
      ],
      empty: "No recent Hermes runs.",
      mode: "cards",
      rowDisclosure: (row) => [
        { label: "Source", value: sourceLabel(row.source) },
        {
          label: "Ended",
          value:
            row.endedAt === null ? "Not reported" : localTimestamp(row.endedAt),
        },
      ],
      rowKey: (row) => row.id,
      rows,
    })
  );

export const HermesHistory = <M>(
  h: Html.H<M>,
  { rows, state }: ReturnType<typeof readHermesHistory>,
  rerunDisabled: boolean,
  review: (task: HermesTask) => M
) =>
  h.section
    .attrs({ "aria-labelledby": "hermes-recent-runs" })
    .class("hermes-history")
    .children(
      h.h2.attrs({ id: "hermes-recent-runs" }).children("Recent runs"),
      state === "connecting" &&
        h.p.attrs({ role: "status" }).children("Loading Hermes runs…"),
      state === "down" &&
        h.p
          .class("stale-banner")
          .attrs({ role: "status" })
          .children(
            rows.length
              ? "Hermes updates paused. Showing the last known runs."
              : "Recent runs are unavailable. You can still draft and try sending a new task."
          ),
      rows.length > 0 && RunList(h, rows, rerunDisabled, review),
      state === "live" &&
        rows.length === 0 &&
        EmptyState(h, {
          icon: HermesNav.icon,
          reason: "No recent Hermes runs.",
        })
    );
