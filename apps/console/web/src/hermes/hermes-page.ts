import { HermesTask, maxHermesPrompt } from "@homelab/api/actions";
import type { ActionError } from "@homelab/api/actions";
import { Button } from "@homelab/design/Button";
import { ConfirmDialog } from "@homelab/design/Dialog";
import { PageLayout } from "@homelab/design/PageLayout";
import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { HermesHistory } from "./hermes-history-view.ts";
import { readHermesHistory } from "./hermes-history.ts";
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

const submissionFailure = (
  code: ActionError["code"] | null,
  task: HermesTask
) => {
  switch (code) {
    case "conflict": {
      return task._tag === "Rerun"
        ? "That run or its original prompt changed. Wait for the list to update before trying again."
        : "Hermes rejected the request to start a new task.";
    }
    case "forbidden": {
      return "You do not have permission to start Hermes tasks.";
    }
    case "unavailable": {
      return "Hermes is unavailable. Try again when it’s back.";
    }
    case "audit-unavailable": {
      return "The task could not start because Console could not record it.";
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
                  error._tag === "ActionError" ? error.code : null,
                  pending
                ),
              }),
            onSuccess: () =>
              messages.Finished({
                accepted: pending._tag === "New",
                text: "Hermes accepted the task. Look for it in Recent runs.",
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
    const history = readHermesHistory(h.queries.runs);
    const { state } = history;
    const prompt = model.draft.trim();
    const { pending, busy } = model;
    const startDisabled = state === "denied" || busy;
    const rerunDisabled = state !== "live" || busy;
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
                  "aria-describedby": "hermes-prompt-help",
                  id: "hermes-prompt",
                  maxlength: String(maxHermesPrompt),
                  readonly: busy ? "" : undefined,
                  rows: "4",
                })
                .class("field-control", "hermes-prompt")
                .value(model.draft)
                .on("input", ({ value }) => messages.DraftChanged({ value })),
              h.p
                .attr("id", "hermes-prompt-help")
                .class("muted")
                .children(
                  "Each task runs in a new session. Replies appear in Recent runs."
                )
            ),
            h.div.class("hermes-compose-actions").children(
              Button(h, {
                disabled: startDisabled || prompt === "",
                label: "Review task",
                onClick: messages.Review({ task: { _tag: "New", prompt } }),
                variant: "primary",
              }),
              h.p
                .attrs({ role: "status" })
                .class("muted")
                .children(busy ? "Sending task to Hermes…" : model.feedback)
            ),
            state === "denied" &&
              h.p
                .class("stale-banner")
                .attrs({ role: "status" })
                .children(
                  "Only Console operators can start tasks or see recent runs."
                )
          ),
        HermesHistory(h, history, rerunDisabled, (task) =>
          messages.Review({ task })
        ),
        pending &&
          ConfirmDialog(h, {
            children: h.p
              .class("hermes-confirm-prompt")
              .children(pending.prompt),
            confirmDisabled:
              pending._tag === "Rerun" ? rerunDisabled : startDisabled,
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
