import { HermesTask, maxHermesPrompt } from "@homelab/api/actions";
import type { HermesRun } from "@homelab/api/actions";
import { Button } from "@homelab/design/Button";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { ConfirmDialog } from "@homelab/design/Dialog";
import { EmptyState } from "@homelab/design/EmptyState";
import { PageLayout } from "@homelab/design/PageLayout";
import { Status } from "@homelab/design/Status";
import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { readQuery } from "../data/reading.ts";
import { localTimestamp } from "../data/time.ts";
import { HermesNav } from "./hermes-route.ts";
import { ListHermesRuns } from "./hermes-rpc.ts";
import { HermesServices, SubmitHermesTask } from "./submit-hermes-task.ts";

import "./hermes.css";

const messages = UiSchema.TaggedEnum({
  Cancel: {},
  Confirm: {},
  DraftChanged: { value: Schema.String },
  Finished: { accepted: Schema.Boolean, text: Schema.String },
  Review: { task: HermesTask },
});
type Message = typeof messages.Type;

const Page = Html.component({
  message: messages,
  model: Schema.Struct({
    busy: Schema.Boolean,
    draft: Schema.String,
    feedback: Schema.NullOr(Schema.String),
    pending: Schema.NullOr(HermesTask),
  }),
  name: "HermesPage",
  queries: { runs: { args: () => ({}), query: ListHermesRuns } },
});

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

const submissionFailure = (code: string | null) => {
  switch (code) {
    case "conflict": {
      return "That run or its original prompt changed. Wait for the list to update before trying again.";
    }
    case "forbidden": {
      return "You do not have permission to start Hermes tasks.";
    }
    case null:
    case "unknown-outcome": {
      return "Hermes did not confirm the request. Check recent runs before trying again.";
    }
    default: {
      return "The task could not be sent to Hermes.";
    }
  }
};

const RunList = (
  h: Html.H<Message>,
  rows: readonly HermesRun[],
  disabled: boolean
) =>
  h.div.class("hermes-runs").children(
    DataTableNarrow(h, {
      caption: "Recent Hermes runs",
      cardValue: (row: HermesRun, key) => {
        if (key === "status") {
          return Status(h, statusKind(row.status), statusLabel(row.status));
        }
        if (key === "follow-up" && row.prompt !== null) {
          return Button(h, {
            disabled,
            label: "Re-run task",
            onClick: messages.Review({
              task: { _tag: "Rerun", id: row.id, prompt: row.prompt },
            }),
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
          cell: (row) => sourceLabel(row.source),
          key: "source",
          label: "Source",
          priority: 3,
        },
        {
          cell: (row) => localTimestamp(row.startedAt),
          key: "start",
          label: "Started",
          priority: 4,
        },
        {
          cell: (row) =>
            row.endedAt === null ? "Not reported" : localTimestamp(row.endedAt),
          key: "end",
          label: "Ended",
          priority: 5,
        },
        {
          cell: (row) => row.summary ?? "No reply reported",
          key: "summary",
          label: "Latest reply",
          priority: 6,
        },
        {
          cell: () => "Original text prompt unavailable",
          key: "follow-up",
          label: "Action",
          priority: 7,
        },
      ],
      empty: "No recent Hermes runs.",
      mode: "cards",
      rowKey: (row) => row.id,
      rows,
    })
  );

const HermesPage = Page.make({
  init: () => ({ busy: false, draft: "", feedback: null, pending: null }),
  update: {
    Cancel: ($) => $.evolve({ pending: null }),
    Confirm: ($) => {
      const { busy, pending } = $.model;
      if (busy || pending === null) {
        return $.model;
      }
      return $.evolve({ busy: true, feedback: null, pending: null }).run(
        SubmitHermesTask.make({ confirmation: true, task: pending }).pipe(
          Command.match({
            onFailure: (error) =>
              messages.Finished({
                accepted: false,
                text: submissionFailure(
                  error._tag === "ActionError" ? error.code : null
                ),
              }),
            onSuccess: () =>
              messages.Finished({
                accepted: pending._tag === "New",
                text: "Hermes accepted the task. It will appear in recent runs once recorded.",
              }),
          })
        )
      );
    },
    DraftChanged: ($, { value }) =>
      $.evolve({ draft: value.slice(0, maxHermesPrompt) }),
    Finished: ($, { accepted, text }) =>
      $.evolve({
        busy: false,
        draft: accepted ? "" : $.model.draft,
        feedback: text,
      }),
    Review: ($, { task }) => $.evolve({ pending: task }),
  },
  view: (h, model) => {
    const reading = readQuery(h.queries.runs);
    const rows = reading.data ?? [];
    const ready = reading.state === "live";
    const prompt = model.draft.trim();
    const { pending, busy } = model;
    const disabled = !ready || busy;
    const label = pending?._tag === "Rerun" ? "Re-run task" : "Start task";
    return PageLayout(h, {
      body: h.div.class("hermes-control").children(
        h.section
          .attrs({ "aria-labelledby": "hermes-new-task" })
          .class("hermes-compose")
          .children(
            h.h2.attrs({ id: "hermes-new-task" }).children("New task"),
            h.div.class("field").children(
              h.label
                .attrs({ for: "hermes-prompt" })
                .class("field-label")
                .children("Task prompt"),
              // ui-field: Task prompts support line breaks; TextField is single-line.
              h.textarea
                .attrs({
                  disabled: disabled ? "" : undefined,
                  id: "hermes-prompt",
                  maxlength: String(maxHermesPrompt),
                  placeholder: "What should Hermes do?",
                  rows: "3",
                })
                .class("field-control", "hermes-prompt")
                .value(model.draft)
                .on("input", ({ value }) => messages.DraftChanged({ value }))
            ),
            h.div.class("hermes-compose-actions").children(
              Button(h, {
                disabled: disabled || prompt === "",
                label: "Review task",
                onClick: messages.Review({ task: { _tag: "New", prompt } }),
                variant: "primary",
              }),
              h.p
                .attrs({ role: "status" })
                .class("muted")
                .children(
                  model.busy ? "Sending task to Hermes…" : model.feedback
                )
            )
          ),
        h.section.attrs({ "aria-labelledby": "hermes-recent-runs" }).children(
          h.h2.attrs({ id: "hermes-recent-runs" }).children("Recent runs"),
          reading.state === "connecting" &&
            h.p.attrs({ role: "status" }).children("Loading Hermes runs…"),
          reading.state === "down" &&
            h.p
              .class("stale-banner")
              .attrs({ role: "status" })
              .children(
                rows.length
                  ? "Hermes updates paused. Showing the last known runs."
                  : "Hermes runs are unavailable. Check your action access or the Hermes connection."
              ),
          rows.length > 0 && RunList(h, rows, disabled),
          ready &&
            rows.length === 0 &&
            EmptyState(h, {
              icon: HermesNav.icon,
              reason: "No recent Hermes runs.",
            })
        ),
        pending &&
          ConfirmDialog(h, {
            children: h.p
              .class("hermes-confirm-prompt")
              .children(pending.prompt),
            confirmDisabled: disabled,
            confirmLabel: label,
            description:
              pending._tag === "Rerun"
                ? "Hermes will repeat this prompt in a new session, without the previous conversation."
                : "Hermes will run this prompt in a new session.",
            fieldId: "hermes-confirm",
            name: "Hermes",
            onClose: () => messages.Cancel(),
            onConfirm: messages.Confirm(),
            open: true,
            title: label,
          })
      ),
      layout: "collection",
      title: HermesNav.label,
    });
  },
});

export const HermesPageLive = HermesPage.pipe(
  Component.provide(HermesServices)
);
