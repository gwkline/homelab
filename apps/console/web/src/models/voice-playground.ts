import { Button } from "@homelab/design/Button";

import { Messages } from "./models-state.ts";
import { ModelUnavailable, TextArea } from "./models-view.ts";
import type { H, State } from "./models-view.ts";

const years = Array.from({ length: 23 }, (_, index) => 2022 - index);
const registerNames = { classic: "Classic", current: "Current" } as const;

const generateLabel = (model: State) => {
  if (model.voiceBusy) {
    return "Generating…";
  }
  return model.mode === "compare" ? "Compare voices" : "Generate draft";
};

const modeOf = (value: string) =>
  value === "classic" || value === "compare" ? value : "current";

export const VoicePlayground = (h: H, model: State) =>
  h.section
    .class("model-playground")
    .attrs({ "aria-labelledby": "voice-playground-title", id: "gavin-voice" })
    .children(
      h.h2
        .attrs({ id: "voice-playground-title" })
        .children("Gavin Voice playground"),
      h.p
        .class("models-result-meta")
        .children(
          "Compare the same prompt in both voices. Prompts and drafts aren’t saved."
        ),
      h.form
        .on("submit", () => Messages.Generate(), { preventDefault: true })
        .children(
          h.div.class("models-controls").children(
            h.label.class("models-select").children(
              "Voice",
              h.select
                .attrs({
                  "aria-label": "Voice",
                  disabled: model.voiceBusy ? "" : undefined,
                })
                .value(model.mode)
                .on("change", ({ value }) =>
                  Messages.ModePicked({ mode: modeOf(value) })
                )
                .children(
                  h.option.attrs({ value: "current" }).children("Current"),
                  h.option.attrs({ value: "classic" }).children("Classic"),
                  h.option.attrs({ value: "compare" }).children("Compare both")
                )
            ),
            model.mode === "current"
              ? null
              : h.label.class("models-select").children(
                  "Classic year",
                  h.select
                    .attrs({
                      "aria-label": "Classic year",
                      disabled: model.voiceBusy ? "" : undefined,
                    })
                    .value(String(model.year))
                    .on("change", ({ value }) =>
                      Messages.YearPicked({ year: Number(value) })
                    )
                    .children(
                      years.map((year) =>
                        h.option
                          .attrs({ value: String(year) })
                          .children(String(year))
                      )
                    )
                )
          ),
          TextArea(
            h,
            "voice-prompt",
            "Writing prompt",
            model.prompt,
            model.voiceBusy,
            (value) => Messages.PromptEdited({ value })
          ),
          Button(h, {
            disabled: model.voiceBusy || model.prompt.trim() === "",
            label: generateLabel(model),
            type: "submit",
            variant: "primary",
          })
        ),
      h.div
        .class("model-voice-results")
        .attrs({ "aria-live": "polite" })
        .children(
          model.voiceResult.map(({ register, result }) =>
            h.div
              .class("models-result")
              .children(
                h.h3.children(
                  register === "classic"
                    ? `Classic · ${model.year}`
                    : registerNames[register]
                ),
                result._tag === "available"
                  ? h.p.class("model-draft").children(result.text)
                  : ModelUnavailable(h, result._tag)
              )
          )
        )
    );
