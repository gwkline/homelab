import { PageLayout } from "@homelab/design/PageLayout";
import { Layer } from "effect";
import { Command, Component } from "effect/ui";

import { readQuery } from "../data/reading.ts";
import { ClassifyEmail } from "./classify-email.ts";
import { GenerateVoice } from "./generate-voice.ts";
import { ListModels } from "./list-models.ts";
import { ModelsClientLive } from "./models-client.ts";
import { Messages, ModelsPageDef } from "./models-state.ts";
import { EmailPlayground, ModelCards } from "./models-view.ts";
import { SaveEmailFeedback } from "./save-email-feedback.ts";
import { VoicePlayground } from "./voice-playground.ts";

import "./models.css";

const emailLimits = { from: 320, snippet: 4000, subject: 500 } as const;

const Page = ModelsPageDef.make({
  init: () => ({
    correctLabel: null,
    email: { from: "", snippet: "", subject: "" },
    emailBusy: false,
    emailResult: null,
    feedbackBusy: false,
    feedbackStatus: null,
    mode: "current" as const,
    prompt: "",
    voiceBusy: false,
    voiceResult: [],
    year: 2017,
  }),
  update: {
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
      }).run(
        ClassifyEmail.make(email).pipe(
          Command.match({
            onFailure: () =>
              Messages.Classified({ result: { _tag: "unreachable" } }),
            onSuccess: (result) => Messages.Classified({ result }),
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
          }),
    FeedbackSaved: ($, { status }) =>
      $.evolve({ feedbackBusy: false, feedbackStatus: status }),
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
      const failed = { _tag: "unreachable" } as const;
      return $.evolve({ voiceBusy: true, voiceResult: [] }).run(
        GenerateVoice.make({ mode, prompt: prompt.trim(), year }).pipe(
          Command.match({
            onFailure: () =>
              Messages.Generated({
                result:
                  mode === "compare"
                    ? [
                        { register: "current", result: failed },
                        { register: "classic", result: failed },
                      ]
                    : [{ register: mode, result: failed }],
              }),
            onSuccess: (result) => Messages.Generated({ result }),
          })
        )
      );
    },
    Generated: ($, { result }) =>
      $.evolve({ voiceBusy: false, voiceResult: result }),
    ModePicked: ($, { mode }) =>
      $.model.voiceBusy ? $.model : $.evolve({ mode, voiceResult: [] }),
    PromptEdited: ($, { value }) =>
      $.model.voiceBusy ? $.model : $.evolve({ prompt: value.slice(0, 4000) }),
    YearPicked: ($, { year }) =>
      $.model.voiceBusy ? $.model : $.evolve({ voiceResult: [], year }),
  },
  view: (h, model) => {
    const registry = readQuery(h.queries.registry);
    return PageLayout(h, {
      body: h.div.class("models-page").children(
        h.p
          .class("models-intro")
          .children(
            "Check which models are ready and try them with your own examples."
          ),
        registry.data === null
          ? h.p
              .attrs({ role: "status" })
              .children(
                registry.state === "down"
                  ? "Model status is unavailable."
                  : "Checking models…"
              )
          : ModelCards(h, registry.data.cards),
        h.div.class("models-playgrounds").children(
          EmailPlayground(
            h,
            model,
            registry.data === null
              ? null
              : {
                  allowed: registry.data.feedbackAllowed,
                  enabled: registry.data.feedbackEnabled,
                }
          ),
          VoicePlayground(h, model)
        )
      ),
      layout: "dashboard",
      title: "Models",
    });
  },
});

export const ModelsPageLive = Component.provide(Page, [
  Layer.mergeAll(
    ListModels.layer,
    ClassifyEmail.layer,
    GenerateVoice.layer,
    SaveEmailFeedback.layer
  ).pipe(Layer.provide(ModelsClientLive)),
]);
