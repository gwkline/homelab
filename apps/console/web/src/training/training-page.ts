import type { ReleaseResult } from "@homelab/api/training";
import { ConfirmDialog } from "@homelab/design/Dialog";
import { PageLayout } from "@homelab/design/PageLayout";
import { Layer } from "effect";
import { Command, Component } from "effect/ui";

import { readQuery } from "../data/reading.ts";
import { ChangeModelRelease } from "./change-model-release.ts";
import { ClassifyEmail } from "./classify-email.ts";
import { GenerateVoice } from "./generate-voice.ts";
import { GetTraining } from "./get-training.ts";
import { ListModels } from "./list-models.ts";
import { SaveEmailFeedback } from "./save-email-feedback.ts";
import { ModelsClientLive } from "./training-client.ts";
import { EmailPlayground, LabelQueue } from "./training-email.ts";
import { modelNames } from "./training-fields.ts";
import { TrainingRuns } from "./training-runs.ts";
import { Messages, TrainingPageDef } from "./training-state.ts";
import { VoicePlayground } from "./training-voice.ts";

import "./training.css";

const emailLimits = { from: 320, snippet: 4000, subject: 500 } as const;

const releaseNotices: Record<ReleaseResult, string> = {
  applied: "Release change applied.",
  "confirmation-required": "Confirm the release change before applying it.",
  conflict: "The serving version changed. Review the current one and retry.",
  forbidden: "You do not have permission to change releases.",
  "not-eligible": "That run can’t be released.",
  unconfigured: "No training run source is connected.",
};

const classify = (email: { from: string; snippet: string; subject: string }) =>
  ClassifyEmail.make(email).pipe(
    Command.match({
      onFailure: () => Messages.Classified({ result: { _tag: "unreachable" } }),
      onSuccess: (result) => Messages.Classified({ result }),
    })
  );

const Page = TrainingPageDef.make({
  init: () => ({
    correctLabel: null,
    email: { from: "", snippet: "", subject: "" },
    emailBusy: false,
    emailResult: null,
    feedbackBusy: false,
    feedbackStatus: null,
    labeled: [],
    mode: "current" as const,
    model: "email-classifier" as const,
    pending: null,
    prompt: "",
    queueId: null,
    releaseBusy: false,
    releaseNotice: null,
    runId: null,
    voiceBusy: false,
    voiceResult: [],
    year: 2017,
  }),
  update: {
    Cancel: ($) => $.evolve({ pending: null }),
    Classified: ($, { result }) =>
      $.evolve({ emailBusy: false, emailResult: result }),
    Classify: ($) => {
      const { email, emailBusy, feedbackBusy } = $.model;
      if (
        emailBusy ||
        feedbackBusy ||
        !(email.from.trim() || email.snippet.trim() || email.subject.trim())
      ) {
        return $.model;
      }
      return $.evolve({
        correctLabel: null,
        emailBusy: true,
        emailResult: null,
        feedbackStatus: null,
      }).run(classify(email));
    },
    Confirm: ($) => {
      const { pending, releaseBusy } = $.model;
      if (releaseBusy || pending === null) {
        return $.model;
      }
      return $.evolve({
        pending: null,
        releaseBusy: true,
        releaseNotice: null,
      }).run(
        ChangeModelRelease.make(pending).pipe(
          Command.match({
            onFailure: () => Messages.Released({ result: null }),
            onSuccess: (result) => Messages.Released({ result }),
          })
        )
      );
    },
    Corrected: ($, { label }) => $.evolve({ correctLabel: label }),
    EmailEdited: ($, { field, value }) =>
      $.model.emailBusy || $.model.feedbackBusy
        ? $.model
        : $.evolve({
            correctLabel: null,
            email: {
              ...$.model.email,
              [field]: value.slice(0, emailLimits[field]),
            },
            emailResult: null,
            feedbackStatus: null,
            queueId: null,
          }),
    FeedbackSaved: ($, { status }) =>
      $.evolve({
        feedbackBusy: false,
        feedbackStatus: status,
        labeled:
          $.model.queueId !== null &&
          (status === "saved" || status === "saved-unaudited")
            ? [...$.model.labeled, $.model.queueId]
            : $.model.labeled,
      }),
    Flag: ($) => {
      const { correctLabel, email, emailResult, feedbackBusy, feedbackStatus } =
        $.model;
      if (
        emailResult?._tag !== "available" ||
        correctLabel === null ||
        correctLabel === emailResult.prediction.label ||
        feedbackBusy ||
        feedbackStatus === "saved" ||
        feedbackStatus === "saved-unaudited"
      ) {
        return $.model;
      }
      return $.evolve({ feedbackBusy: true, feedbackStatus: null }).run(
        SaveEmailFeedback.make({
          correctLabel,
          email,
          predictedLabel: emailResult.prediction.label,
        }).pipe(
          Command.match({
            onFailure: () => Messages.FeedbackSaved({ status: "unreachable" }),
            onSuccess: (status) => Messages.FeedbackSaved({ status }),
          })
        )
      );
    },
    Generate: ($) => {
      const { mode, prompt, voiceBusy, year } = $.model;
      if (voiceBusy || prompt.trim() === "") {
        return $.model;
      }
      const registers =
        mode === "compare" ? (["current", "classic"] as const) : [mode];
      return $.evolve({ voiceBusy: true, voiceResult: [] }).run(
        GenerateVoice.make({ mode, prompt: prompt.trim(), year }).pipe(
          Command.match({
            onFailure: () =>
              Messages.Generated({
                result: registers.map((register) => ({
                  register,
                  result: { _tag: "unreachable" as const },
                })),
              }),
            onSuccess: (result) => Messages.Generated({ result }),
          })
        )
      );
    },
    Generated: ($, { result }) =>
      $.evolve({ voiceBusy: false, voiceResult: result }),
    Label: ($, { email, id }) => {
      if ($.model.emailBusy || $.model.feedbackBusy) {
        return $.model;
      }
      globalThis.requestAnimationFrame(() =>
        globalThis.document
          .querySelector<HTMLElement>("#training-email")
          ?.focus()
      );
      return $.evolve({
        correctLabel: null,
        email,
        emailBusy: true,
        emailResult: null,
        feedbackStatus: null,
        queueId: id,
      }).run(classify(email));
    },
    ModePicked: ($, { mode }) =>
      $.model.voiceBusy ? $.model : $.evolve({ mode, voiceResult: [] }),
    ModelPicked: ($, { model }) =>
      $.evolve({ model, releaseNotice: null, runId: null }),
    PromptEdited: ($, { value }) =>
      $.model.voiceBusy ? $.model : $.evolve({ prompt: value.slice(0, 4000) }),
    Released: ($, { result }) =>
      $.evolve({
        releaseBusy: false,
        releaseNotice:
          result === null
            ? "Console did not confirm the change. Check the serving version before retrying."
            : releaseNotices[result],
      }),
    Review: ($, { change }) =>
      $.evolve({ pending: change, releaseNotice: null }),
    RunPicked: ($, { id }) => $.evolve({ runId: id }),
    YearPicked: ($, { year }) =>
      $.model.voiceBusy ? $.model : $.evolve({ voiceResult: [], year }),
  },
  view: (h, model) => {
    const training = readQuery(h.queries.training);
    const registry = readQuery(h.queries.registry);
    const data = training.data?.data;
    const { pending } = model;
    const version =
      data?._tag === "available"
        ? data.runs.find((run) => run.id === pending?.runId)?.version
        : undefined;
    const access =
      registry.data === null
        ? null
        : {
            allowed: registry.data.feedbackAllowed,
            enabled: registry.data.feedbackEnabled,
          };
    return PageLayout(h, {
      body: h.div.class("training-page").children(
        h.p.children(
          "Compare model runs, correct wrong predictions and decide what serves."
        ),
        training.state === "down"
          ? h.p
              .attrs({ role: "status" })
              .children("Training data is unavailable.")
          : null,
        training.data === null && training.state !== "down"
          ? h.p.attrs({ role: "status" }).children("Loading training data…")
          : null,
        data?._tag === "unconfigured"
          ? h.p.children(
              "No training run source is connected, so runs, scorecards and the labeling queue are not shown. You can still correct predictions below."
            )
          : null,
        data?._tag === "available"
          ? TrainingRuns(h, data, model, training.data?.releaseAllowed === true)
          : null,
        data?._tag === "available" ? LabelQueue(h, data.queue, model) : null,
        h.div
          .class("training-columns")
          .children(
            EmailPlayground(h, model, access),
            VoicePlayground(h, model)
          ),
        pending &&
          ConfirmDialog(h, {
            confirmLabel:
              pending.action === "promote" ? "Promote" : "Roll back",
            description: `${modelNames[pending.model]} will serve ${version ?? pending.runId}.`,
            fieldId: "training-confirm",
            name: modelNames[pending.model],
            onClose: () => Messages.Cancel(),
            onConfirm: Messages.Confirm(),
            open: true,
            title:
              pending.action === "promote"
                ? "Promote this run?"
                : "Roll back this model?",
          })
      ),
      layout: "dashboard",
      title: "Training",
    });
  },
});

export const TrainingPageLive = Component.provide(Page, [
  Layer.mergeAll(
    GetTraining.layer,
    ListModels.layer,
    ChangeModelRelease.layer,
    ClassifyEmail.layer,
    GenerateVoice.layer,
    SaveEmailFeedback.layer
  ).pipe(Layer.provide(ModelsClientLive)),
]);
