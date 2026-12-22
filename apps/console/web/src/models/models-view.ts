import type {
  EmailLabel,
  EmailPrediction,
  ModelCard,
} from "@homelab/api/models";
import { Button } from "@homelab/design/Button";
import { Meter } from "@homelab/design/Meter";
import { StatusBadge } from "@homelab/design/Status";
import { TextField } from "@homelab/design/TextField";
import type { Html } from "effect/ui/html";

import { Messages } from "./models-state.ts";
import type { ModelState } from "./models-state.ts";

export type H = Html.H<typeof Messages.Type>;
export type State = typeof ModelState.Type;

const modelDescriptions = {
  "email-classifier": {
    name: "Email classifier",
    summary:
      "Predict whether a message needs a reply, should be archived, or should be marked read.",
  },
  "gavin-voice": {
    name: "Gavin Voice",
    summary: "Draft a reply in Gavin’s current or classic writing voice.",
  },
};
const healthLabels = {
  degraded: "Partially ready",
  ready: "Ready",
  unconfigured: "Not configured",
  unreachable: "Unreachable",
} as const;
const healthKinds = {
  degraded: "warn",
  ready: "ok",
  unconfigured: "neutral",
  unreachable: "warn",
} as const;

export const ModelCards = (h: H, cards: readonly (typeof ModelCard.Type)[]) =>
  h.ul
    .class("model-cards")
    .attrs({ "aria-label": "Model registry" })
    .children(
      cards.map(({ device, health, id, version }) => {
        const { name, summary } = modelDescriptions[id];
        return h.li
          .class("model-card")
          .children(
            h.div
              .class("model-card-heading")
              .children(
                h.h2.children(name),
                StatusBadge(h, healthKinds[health], healthLabels[health])
              ),
            h.p.children(summary),
            h.dl
              .class("model-metadata")
              .children(
                h.div.children(
                  h.dt.children("Version"),
                  h.dd.children(version ?? "Unknown")
                ),
                h.div.children(
                  h.dt.children("Device"),
                  h.dd.children(device ?? "Unknown")
                )
              ),
            h.a.attrs({ href: `#${id}` }).children(`Try ${name}`)
          );
      })
    );

const labelNames = {
  archive: "Archive",
  "mark-read": "Mark read",
  respond: "Respond",
} as const;
const labels = ["respond", "archive", "mark-read"] as const;

const labelOf = (value: string) =>
  labels.find((label) => label === value) ?? null;

export const TextArea = (
  h: H,
  id: string,
  label: string,
  text: string,
  disabled: boolean,
  edited: (value: string) => typeof Messages.Type
) =>
  h.div.class("field models-textarea").children(
    h.label.attrs({ for: id }).children(label),
    // ui-field: The shared TextField is single-line; this labelled control accepts multiline text.
    h.textarea
      .attrs({
        autoComplete: "off",
        disabled: disabled ? "" : undefined,
        id,
        maxlength: "4000",
        rows: "4",
      })
      .value(text)
      .on("input", ({ value }) => edited(value))
  );

export const ModelUnavailable = (
  h: H,
  status: "unconfigured" | "unreachable"
) =>
  h.p
    .class("model-unavailable")
    .attrs({ role: "status" })
    .children(
      status === "unconfigured"
        ? "This endpoint is not configured."
        : "This endpoint is unreachable. Try again later."
    );

const Probabilities = (h: H, prediction: typeof EmailPrediction.Type) =>
  h.div
    .class("models-result")
    .attrs({ "aria-live": "polite" })
    .children(
      h.h3.children(`Prediction: ${labelNames[prediction.label]}`),
      h.p
        .class("models-result-meta")
        .children(
          `${prediction.latency_ms.toFixed(1)} ms · ${prediction.model_version}`,
          prediction.inference_device === undefined
            ? null
            : ` · ${prediction.inference_device}`
        ),
      h.ul.class("model-probabilities").children(
        labels.map((label) =>
          h.li.children(
            h.span.children(labelNames[label]),
            Meter(h, {
              label: `${labelNames[label]} probability`,
              thresholds:
                label === prediction.label ? [{ at: 0, status: "info" }] : [],
              value: prediction.probabilities[label],
            })
          )
        )
      )
    );

type FeedbackAccess = { allowed: boolean; enabled: boolean } | null;

const Feedback = (
  h: H,
  model: State,
  predicted: typeof EmailLabel.Type,
  access: FeedbackAccess
) => {
  if (access === null) {
    return null;
  }
  if (!access.allowed || model.feedbackStatus === "forbidden") {
    return h.p
      .class("models-result-meta")
      .children("Only Console operators can flag misclassifications.");
  }
  if (!access.enabled) {
    return h.p
      .class("models-result-meta")
      .children("Training feedback is not configured.");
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
  return h.div.class("model-feedback").children(
    h.h3.children("Was this wrong?"),
    h.p
      .class("models-result-meta")
      .children(
        "Flagging saves the email text and corrected label for training."
      ),
    h.div.class("models-controls").children(
      h.label.class("models-select").children(
        "Correct label",
        h.select
          .attrs({
            "aria-label": "Correct label",
            disabled: model.feedbackBusy ? "" : undefined,
          })
          .value(model.correctLabel ?? "")
          .on("change", ({ value }) =>
            Messages.Corrected({ label: labelOf(value) })
          )
          .children(
            h.option.attrs({ value: "" }).children("Choose a label"),
            labels
              .filter((label) => label !== predicted)
              .map((label) =>
                h.option.attrs({ value: label }).children(labelNames[label])
              )
          )
      ),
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

const EmailResponse = (h: H, model: State, access: FeedbackAccess) => {
  const result = model.emailResult;
  if (result === null) {
    return null;
  }
  return result._tag === "available"
    ? h.div.children(
        Probabilities(h, result.prediction),
        Feedback(h, model, result.prediction.label, access)
      )
    : ModelUnavailable(h, result._tag);
};

export const EmailPlayground = (h: H, model: State, access: FeedbackAccess) => {
  const locked = model.emailBusy || model.feedbackBusy;
  return h.section
    .class("model-playground")
    .attrs({
      "aria-labelledby": "email-playground-title",
      id: "email-classifier",
    })
    .children(
      h.h2
        .attrs({ id: "email-playground-title" })
        .children("Email classifier playground"),
      h.p
        .class("models-result-meta")
        .children("Try an email without sending it or changing your inbox."),
      h.form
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
          TextArea(
            h,
            "classifier-snippet",
            "Snippet",
            model.email.snippet,
            locked,
            (value) => Messages.EmailEdited({ field: "snippet", value })
          ),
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
      EmailResponse(h, model, access)
    );
};
