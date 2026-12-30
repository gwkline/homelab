import type { AskModelOption } from "@homelab/api/ask";
import { AskInput, AskResult, maxAskText } from "@homelab/api/ask";
import { Conversation, maxAgentText, Profile } from "@homelab/api/hermes-agent";
import type { Profiles } from "@homelab/api/hermes-agent";
import { Icon } from "@homelab/design/Icon";
import { Select } from "@homelab/design/Select";
import { Effect, Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

export const messages = UiSchema.TaggedEnum({
  AgentFinished: {
    profile: Profile,
    requestId: Schema.String,
    result: Schema.Union([Conversation, Schema.Finite]),
  },
  AgentSend: { profile: Profile, retry: Schema.Boolean },
  DraftChanged: { profile: Schema.optional(Profile), value: Schema.String },
  Finished: { result: AskResult },
  ModelPicked: { value: Schema.String },
  RejectedDraftResolved: { profile: Profile, restore: Schema.Boolean },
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

export const ChatPicker = (
  h: Html.H<typeof messages.Type>,
  models: readonly AskModelOption[],
  selected: string | undefined,
  agents: typeof Profiles.Type,
  online: boolean,
  missingAgent: Profile | null
) => {
  const hasAgents = agents.length > 0 || missingAgent !== null;
  return (
    (models.length > 0 || hasAgents) &&
    Select(h, {
      key: `${selected}|${models.map(modelKey).join("|")}|${agents.map((agent) => agent.profile).join("|")}`,
      onEmit: { Picked: messages.ModelPicked },
      props: {
        defaultValue: selected,
        items: [
          ...(models.length === 0
            ? [{ label: "Local chat", value: "local" }]
            : []),
          ...models.map((option) => ({
            label: hasAgents ? `Local chat · ${option.label}` : option.label,
            value: modelKey(option),
          })),
          ...agents.map(({ available, profile }) => ({
            label: `Hermes · ${profile} · ${online && available ? "Available" : "Offline"}`,
            value: profile,
          })),
          ...(missingAgent
            ? [
                {
                  label: `Hermes · ${missingAgent} · Unavailable`,
                  value: missingAgent,
                },
              ]
            : []),
        ],
        label: hasAgents ? "Chat with" : "Chat model",
      },
    })
  );
};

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

const draftMessage = (value: string, profile?: Profile) =>
  messages.DraftChanged({ profile, value });

export const AskComposer = (
  h: Html.H<typeof messages.Type>,
  options: {
    readonly disabled: boolean;
    readonly draft: string;
    readonly expanded: boolean;
    readonly picker: ReturnType<typeof ChatPicker>;
    readonly profile?: Profile;
    readonly submit: ReturnType<
      typeof messages.Submit | typeof messages.AgentSend
    >;
  }
) => {
  const { disabled, draft, expanded, picker, profile, submit } = options;
  const unchanged = draftMessage(draft, profile);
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
          maxlength: String(profile ? maxAgentText : maxAskText),
          placeholder: "Message…",
          rows: "1",
        })
        .value(draft)
        .on("input", ({ value }) => draftMessage(value, profile))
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
      h.div.class("ask-model").children(picker),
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
