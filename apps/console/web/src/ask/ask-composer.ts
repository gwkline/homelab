import type { AskModelOption } from "@homelab/api/ask";
import { AskInput, AskResult, maxAskText } from "@homelab/api/ask";
import { Icon } from "@homelab/design/Icon";
import { Select } from "@homelab/design/Select";
import { Effect, Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

export const messages = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  Finished: { result: AskResult },
  ModelPicked: { value: Schema.String },
  Submit: {
    model: AskInput.fields.model,
    prompt: Schema.optional(Schema.String),
    retry: Schema.Boolean,
    source: AskInput.fields.source,
  },
  ToggleExpanded: {},
});

export const modelKey = ({ id, source }: AskModelOption) =>
  `${source}:${encodeURIComponent(id)}`;

const picker = (
  h: Html.H<typeof messages.Type>,
  models: readonly AskModelOption[],
  selected: AskModelOption | undefined
) =>
  selected &&
  Select(h, {
    key: models.map(modelKey).join("|"),
    onEmit: { Picked: messages.ModelPicked },
    props: {
      defaultValue: modelKey(selected),
      items: models.map((option) => ({
        label: option.label,
        value: modelKey(option),
      })),
      label: "Chat model",
    },
  });

const watchWrap = Mount.make("WatchComposerWrap", {}, (probe: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const form = probe.closest("form");
      const observer = new ResizeObserver(([entry]) => {
        if (entry) {
          const line = Number(
            getComputedStyle(probe).lineHeight.replace("px", "")
          );
          form?.toggleAttribute(
            "data-wrapped",
            entry.contentRect.height > line * 1.5
          );
        }
      });
      observer.observe(probe);
      return observer;
    }),
    (observer) => Effect.sync(() => observer.disconnect())
  ).pipe(Effect.as(Component.noop))
);

interface ComposerOptions {
  readonly disabled: boolean;
  readonly draft: string;
  readonly expanded: boolean;
  readonly models: readonly AskModelOption[];
  readonly selected: AskModelOption | undefined;
  readonly submit: ReturnType<typeof messages.Submit>;
}

export const AskComposer = (
  h: Html.H<typeof messages.Type>,
  { disabled, draft, expanded, models, selected, submit }: ComposerOptions
) => {
  const unchanged = messages.DraftChanged({ value: draft });
  const send = disabled ? unchanged : submit;
  const expandLabel = expanded
    ? "Use automatic composer size"
    : "Expand composer";
  return h.form
    .class("ask-composer")
    .attr("data-expanded", expanded ? "" : undefined)
    .on("submit", send, { preventDefault: true })
    .children(
      // ui-field: Chat drafts need a growing multiline input with submit and newline shortcuts.
      h.textarea
        .class("ask-draft")
        .attrs({
          "aria-label": "Your question",
          maxlength: String(maxAskText),
          placeholder: "Message…",
          rows: "1",
        })
        .value(draft)
        .on("input", ({ value }) => messages.DraftChanged({ value }))
        .on(
          "keydown",
          ({ key, shift, composing, repeat }) => {
            if (key !== "Enter" || shift || composing) {
              return;
            }
            return repeat ? unchanged : send;
          },
          { preventDefault: true }
        ),
      h.div
        .attr("aria-hidden", "true")
        .class("ask-wrap-probe")
        .onMount(watchWrap({}))
        .children(`${draft}\u200B`),
      h.div.class("ask-model").children(picker(h, models, selected)),
      h.div.class("ask-actions").children(
        h.button
          .class(
            "button",
            "button-secondary",
            "button-sm",
            "ask-composer-button"
          )
          .attrs({
            "aria-label": expandLabel,
            "aria-pressed": expanded ? "true" : "false",
            title: expandLabel,
            type: "button",
          })
          .on("click", messages.ToggleExpanded())
          .children(Icon(h, { name: expanded ? "chevronUp" : "chevronDown" })),
        h.button
          .class("button", "button-primary", "button-sm", "ask-composer-button")
          .attrs({
            "aria-label": "Send message",
            title: "Send message",
            type: "submit",
          })
          .disabled(disabled)
          .children(Icon(h, { name: "arrowUp" }))
      )
    );
};
