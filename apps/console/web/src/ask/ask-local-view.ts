import type { AskModelsResult, AskResult } from "@homelab/api/ask";
import { Button } from "@homelab/design/Button";
import { PageHeader } from "@homelab/design/PageHeader";
import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import {
  AskAvailability,
  modelInventory,
  selectedStatus,
} from "./ask-availability.ts";
import { AskComposer, messages } from "./ask-composer.ts";
import type { ChatPicker } from "./ask-composer.ts";
import { AskThread, exchange } from "./ask-thread.ts";

export const LocalModel = Schema.Struct({
  draft: Schema.String,
  exchanges: Schema.Array(exchange),
  expanded: Schema.Boolean,
  selection: Schema.NullOr(Schema.String),
});

const prompts = [
  "What needs attention right now?",
  "Find runbooks for backup recovery",
  "Which apps have recent errors or restarts?",
  "How much storage and memory is free?",
];
export const followQuestion = Mount.make(
  "FollowChatQuestion",
  { args: { count: Schema.Finite } },
  (node: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.filter(({ count }) => count > 0),
      Stream.runForEach(() =>
        Effect.sync(() => {
          const latest = node.querySelector(".ask-exchange:last-child");
          const scroll = node.parentElement;
          if (latest && scroll) {
            scroll.scrollTop +=
              latest.getBoundingClientRect().top -
              scroll.getBoundingClientRect().top;
          }
        })
      ),
      Effect.as(Component.noop)
    )
);
const configurationStatus = (unconfigured: boolean, down: boolean) => {
  if (unconfigured) {
    return "Ask is off because no chat model is configured.";
  }
  return down
    ? "Ask couldn’t check the chat model configuration."
    : "Checking whether Ask is configured…";
};

const modelStatus = (inventory: Reading<AskModelsResult>) => {
  if (inventory.state === "down") {
    return "Couldn’t load chat models.";
  }
  return inventory.data === null
    ? "Loading chat models…"
    : "No chat models are available.";
};

const isUnconfigured = (
  result: AskResult | null | undefined,
  status: string | null
) => result?._tag === "unconfigured" || status === "unconfigured";

const sendDisabled = (
  pending: AskResult | null | undefined,
  available: boolean,
  draft: string
) => pending === null || !available || draft.trim() === "";

const unavailableComposer = (
  h: Html.H<typeof messages.Type>,
  unconfigured: boolean,
  down: boolean,
  picker: ReturnType<typeof ChatPicker>
) =>
  h.div
    .class("ask-footer")
    .children(
      picker,
      h.p
        .attr("role", "status")
        .children(configurationStatus(unconfigured, down)),
      (unconfigured || down) &&
        h.p
          .class("ask-help")
          .children(
            "Go directly to ",
            h.a.attr("href", "/issues").children("Issues"),
            ", ",
            h.a.attr("href", "/logs").children("Live logs"),
            ", or ",
            h.a.attr("href", "/knowledge").children("Knowledge search"),
            "."
          )
    );
export const localView = (
  h: Html.H<typeof messages.Type>,
  model: typeof LocalModel.Type,
  inventory: Reading<AskModelsResult>,
  status: Reading<string>,
  picker: ReturnType<typeof ChatPicker>,
  hasProfiles: boolean,
  showAction: () => View.Content<typeof messages.Type> | null
) => {
  const last = model.exchanges.at(-1)?.result;
  const unconfigured = isUnconfigured(last, status.data);
  const configured = status.data === "configured" && !unconfigured;
  const { selected } = modelInventory(inventory, model.selection);
  const statusLabel = selectedStatus(
    selected?.source,
    selected?.label,
    inventory
  );
  const available = selected !== undefined;
  const submit = (retry: boolean, prompt?: string) =>
    messages.Submit({
      model: selected?.id,
      prompt,
      retry,
      source: selected?.source,
    });
  const target = last?._tag === "answered" ? last.proposal?.target : undefined;
  const starters =
    selected?.source === "voice"
      ? [
          "Write a quick thank-you note.",
          "Help me reply to a dinner invitation.",
        ]
      : prompts;
  return h.div.class("ask-page").children(
    h.div.children(
      PageHeader(h, {
        status:
          statusLabel &&
          h.span
            .attr("role", "status")
            .class("ask-mac-status")
            .children(statusLabel),
        title: "Chat",
      }),
      AskAvailability(h, inventory, selected?.source)
    ),
    h.div.class("ask-scroll").children(
      configured &&
        model.exchanges.length === 0 &&
        h.section.class("ask-starters").children(
          h.h2.children("What’s on your mind?"),
          h.div.class("ask-prompts").children(
            starters.map((prompt) =>
              Button(h, {
                disabled: !available,
                label: prompt,
                onClick: submit(false, prompt),
                size: "sm",
                variant: "secondary",
              })
            )
          )
        ),
      h.div
        .onMount(followQuestion({ count: model.exchanges.length }))
        .children(AskThread(h, model.exchanges)),
      target
        ? h.div
            .class("ask-action")
            .children(
              h.p.children(
                `Suggested action for ${target.namespace}/${target.name}. Nothing has changed.`
              ),
              showAction()
            )
        : null
    ),
    configured
      ? h.div.class("ask-footer").children(
          !available &&
            h.p.attr("role", "status").children(modelStatus(inventory)),
          last?._tag === "unavailable" &&
            h.div.children(
              Button(h, {
                disabled: !available,
                label: "Retry last question",
                onClick: submit(true),
                variant: "secondary",
              })
            ),
          AskComposer(h, {
            disabled: sendDisabled(last, available, model.draft),
            draft: model.draft,
            expanded: model.expanded,
            picker,
            submit: submit(false),
          })
        )
      : unavailableComposer(
          h,
          unconfigured,
          status.state === "down",
          hasProfiles ? picker : false
        )
  );
};
