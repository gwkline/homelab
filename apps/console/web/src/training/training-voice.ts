import { Button } from "@homelab/design/Button";

import { Choice, ModelUnavailable, TextArea } from "./training-fields.ts";
import { Messages } from "./training-state.ts";
import type { H, State } from "./training-state.ts";

const years = Array.from({ length: 23 }, (_, index) => String(2022 - index));
const registerNames = { classic: "Classic", current: "Current" } as const;

const generateLabel = (model: State) => {
  if (model.voiceBusy) {
    return "Generating…";
  }
  return model.mode === "compare" ? "Compare voices" : "Generate draft";
};

export const VoicePlayground = (h: H, model: State) =>
  h.section.attrs({ "aria-labelledby": "training-voice" }).children(
    h.h2.attrs({ id: "training-voice" }).children("Draft in Gavin’s voice"),
    h.p
      .class("muted")
      .children(
        "Compare the same prompt in both voices. Prompts and drafts aren’t saved."
      ),
    h.form
      .class("training-stack")
      .on("submit", () => Messages.Generate(), { preventDefault: true })
      .children(
        h.div.class("training-actions").children(
          Choice(h, {
            choices: [
              ["current", "Current"],
              ["classic", "Classic"],
              ["compare", "Compare both"],
            ],
            disabled: model.voiceBusy,
            label: "Voice",
            onPick: (value) =>
              Messages.ModePicked({
                mode:
                  value === "classic" || value === "compare"
                    ? value
                    : "current",
              }),
            value: model.mode,
          }),
          model.mode === "current"
            ? null
            : Choice(h, {
                choices: years.map((year) => [year, year] as const),
                disabled: model.voiceBusy,
                label: "Classic year",
                onPick: (value) => Messages.YearPicked({ year: Number(value) }),
                value: String(model.year),
              })
        ),
        TextArea(h, {
          disabled: model.voiceBusy,
          id: "voice-prompt",
          label: "Writing prompt",
          onInput: (value) => Messages.PromptEdited({ value }),
          value: model.prompt,
        }),
        Button(h, {
          disabled: model.voiceBusy || model.prompt.trim() === "",
          label: generateLabel(model),
          type: "submit",
          variant: "primary",
        })
      ),
    h.div
      .class("training-columns")
      .attrs({ "aria-live": "polite" })
      .children(
        model.voiceResult.map(({ register, result }) =>
          h.div
            .key(register)
            .children(
              h.h3.children(
                register === "classic"
                  ? `Classic · ${model.year}`
                  : registerNames[register]
              ),
              result._tag === "available"
                ? h.p.class("training-output").children(result.text)
                : ModelUnavailable(h, result._tag)
            )
        )
      )
  );
