import type { H, Messages } from "./training-state.ts";

export const modelNames = {
  "email-classifier": "Email classifier",
  "gavin-voice": "Gavin Voice",
} as const;

export const ModelUnavailable = (h: H, tag: "unconfigured" | "unreachable") =>
  h.p
    .attrs({ role: "alert" })
    .children(
      tag === "unconfigured"
        ? "This model is not configured."
        : "The model did not answer. Try again."
    );

export const TextArea = (
  h: H,
  options: {
    readonly disabled: boolean;
    readonly id: string;
    readonly label: string;
    readonly onInput: (value: string) => typeof Messages.Type;
    readonly value: string;
  }
) =>
  h.div.class("field").children(
    h.label
      .attrs({ for: options.id })
      .class("field-label")
      .children(options.label),
    // ui-field: Email snippets and writing prompts are multi-line; TextField is single-line.
    h.textarea
      .attrs({
        disabled: options.disabled ? "" : undefined,
        id: options.id,
        rows: "3",
      })
      .class("field-control", "training-textarea")
      .value(options.value)
      .on("input", ({ value }) => options.onInput(value))
  );

export const Choice = (
  h: H,
  options: {
    readonly choices: readonly (readonly [string, string])[];
    readonly disabled?: boolean;
    readonly label: string;
    readonly onPick: (value: string) => typeof Messages.Type;
    readonly value: string;
  }
) =>
  h.label.class("training-choice").children(
    options.label,
    // ui-select: A short native picker keeps each choice in the page model.
    h.select
      .attrs({
        "aria-label": options.label,
        disabled: options.disabled ? "" : undefined,
      })
      .value(options.value)
      .on("change", ({ value }) => options.onPick(value))
      .children(
        options.choices.map(([value, label]) =>
          h.option.key(value).attrs({ value }).children(label)
        )
      )
  );
