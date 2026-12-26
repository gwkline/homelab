import type { EmailLabel, EmailPrediction } from "@homelab/api/models";
import type { LabelCandidate } from "@homelab/api/training";
import { Button } from "@homelab/design/Button";
import { Meter } from "@homelab/design/Meter";
import { TextField } from "@homelab/design/TextField";

import { Choice, ModelUnavailable, TextArea } from "./training-fields.ts";
import { Messages } from "./training-state.ts";
import type { H, State } from "./training-state.ts";

const labelNames = {
  archive: "Archive",
  "mark-read": "Mark read",
  respond: "Respond",
} as const;
const labels = ["respond", "archive", "mark-read"] as const;

export interface FeedbackAccess {
  readonly allowed: boolean;
  readonly enabled: boolean;
}

export const LabelQueue = (
  h: H,
  queue: readonly LabelCandidate[],
  model: State
) => {
  const open = queue.filter((item) => !model.labeled.includes(item.id));
  return h.section.attrs({ "aria-labelledby": "training-queue" }).children(
    h.h2.attrs({ id: "training-queue" }).children("Low-confidence emails"),
    h.p
      .class("muted")
      .children(
        "Review an email to classify it again, then correct the label if it is wrong. Only corrections are saved."
      ),
    open.length === 0
      ? h.p.children("No emails are waiting for a label.")
      : h.ul.class("training-queue").children(
          open.map(({ confidence, id, predictedLabel, ...email }) =>
            h.li.key(id).children(
              h.div.children(
                h.strong.children(email.subject),
                h.p.class("muted").children(email.from),
                h.p.children(email.snippet),
                h.p
                  .class("muted")
                  .children(
                    `Predicted ${labelNames[predictedLabel]} at ${Math.round(confidence * 100)}% confidence`
                  )
              ),
              Button(h, {
                disabled: model.emailBusy || model.feedbackBusy,
                label: `Review “${email.subject}”`,
                onClick: Messages.Label({ email, id }),
              })
            )
          )
        )
  );
};

const Feedback = (
  h: H,
  model: State,
  predicted: typeof EmailLabel.Type,
  access: FeedbackAccess | null
) => {
  if (access === null) {
    return h.p.class("muted").children("Checking feedback access…");
  }
  if (!access.allowed) {
    return h.p
      .class("muted")
      .children("Only Console operators can flag misclassifications.");
  }
  if (!access.enabled) {
    return h.p.class("muted").children("Training feedback is not configured.");
  }
  if (model.feedbackStatus === "saved") {
    return h.p
      .attrs({ role: "status" })
      .children("Example saved for the next training run.");
  }
  if (model.feedbackStatus === "saved-unaudited") {
    return h.p
      .attrs({ role: "alert" })
      .children(
        "Example saved, but Console could not confirm the audit outcome."
      );
  }
  return h.div.class("training-feedback").children(
    h.h3.children("Was this wrong?"),
    h.p
      .class("muted")
      .children(
        "Flagging saves the email text and corrected label for training."
      ),
    h.div.class("training-actions").children(
      Choice(h, {
        choices: [
          ["", "Choose a label"],
          ...labels
            .filter((label) => label !== predicted)
            .map((label) => [label, labelNames[label]] as const),
        ],
        disabled: model.feedbackBusy,
        label: "Correct label",
        onPick: (value) =>
          Messages.Corrected({
            label: labels.find((label) => label === value) ?? null,
          }),
        value: model.correctLabel ?? "",
      }),
      Button(h, {
        disabled: model.correctLabel === null || model.feedbackBusy,
        label: model.feedbackBusy ? "Saving…" : "Flag misclassification",
        onClick: Messages.Flag(),
      })
    ),
    model.feedbackStatus === null
      ? null
      : h.p
          .attrs({ role: "alert" })
          .children(
            model.feedbackStatus === "audit-unavailable"
              ? "Example not saved because the audit log was unavailable."
              : "Could not save this example. Classify the email again and retry."
          )
  );
};

const Prediction = (
  h: H,
  {
    inference_device: device,
    label,
    latency_ms: latency,
    model_version: version,
    probabilities,
  }: typeof EmailPrediction.Type
) =>
  h.div.class("training-stack").children(
    h.h3.children(`Prediction: ${labelNames[label]}`),
    labels.map((name) =>
      h.div.key(name).children(
        h.span.children(labelNames[name]),
        Meter(h, {
          label: labelNames[name],
          thresholds: [],
          value: probabilities[name],
        })
      )
    ),
    h.p
      .class("muted")
      .children(
        `Model ${version} · ${device ?? "device unknown"} · ${latency} ms`
      )
  );

export const EmailPlayground = (
  h: H,
  model: State,
  access: FeedbackAccess | null
) => {
  const locked = model.emailBusy || model.feedbackBusy;
  const result = model.emailResult;
  return h.section.attrs({ "aria-labelledby": "training-email" }).children(
    h.h2
      .attrs({ id: "training-email", tabindex: "-1" })
      .children("Classify an email"),
    h.p
      .class("muted")
      .children("Try an email without sending it or changing your inbox."),
    h.form
      .class("training-stack")
      .on("submit", () => Messages.Classify(), { preventDefault: true })
      .children(
        TextField(h, {
          disabled: locked,
          id: "classifier-from",
          label: "From",
          onUpdate: (value) => Messages.EmailEdited({ field: "from", value }),
          value: model.email.from,
        }),
        TextField(h, {
          disabled: locked,
          id: "classifier-subject",
          label: "Subject",
          onUpdate: (value) =>
            Messages.EmailEdited({ field: "subject", value }),
          value: model.email.subject,
        }),
        TextArea(h, {
          disabled: locked,
          id: "classifier-snippet",
          label: "Snippet",
          onInput: (value) => Messages.EmailEdited({ field: "snippet", value }),
          value: model.email.snippet,
        }),
        Button(h, {
          disabled:
            locked ||
            !(
              model.email.from.trim() ||
              model.email.subject.trim() ||
              model.email.snippet.trim()
            ),
          label: model.emailBusy ? "Classifying…" : "Classify email",
          type: "submit",
          variant: "primary",
        })
      ),
    result?._tag === "available"
      ? h.div.children(
          Prediction(h, result.prediction),
          Feedback(h, model, result.prediction.label, access)
        )
      : result && ModelUnavailable(h, result._tag)
  );
};
