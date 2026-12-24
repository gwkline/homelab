import type { AskModelsResult, AskResult } from "@homelab/api/ask";
import { maxAskText } from "@homelab/api/ask";
import { Button } from "@homelab/design/Button";
import { PageHeader } from "@homelab/design/PageHeader";
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Mount } from "effect/ui";
import { Html } from "effect/ui/html";

import { ActionControls } from "../action-controls.ts";
import type { Reading } from "../data/reading.ts";
import { readQuery } from "../data/reading.ts";
import { AskHomelab, AskServices } from "./ask-command.ts";
import { AskComposer, messages, modelKey } from "./ask-composer.ts";
import { AskModelStatus } from "./ask-model-status.ts";
import { AskModels } from "./ask-models.ts";
import { AskThread, exchange } from "./ask-thread.ts";

import "./ask.css";

const modelInventory = (
  inventory: Reading<AskModelsResult>,
  selection: string | null
) => {
  const macOnline =
    inventory.state === "live" && inventory.data?.macOnline === true;
  const models = (inventory.data?.models ?? []).filter(
    ({ source }) => source !== "mac" || macOnline
  );
  const selected =
    models.find((option) => modelKey(option) === selection) ?? models[0];
  return { models, selected };
};

const macStatus = ({ data, state }: Reading<AskModelsResult>) => {
  if (!data?.macConfigured) {
    return null;
  }
  if (state === "down") {
    return "Mac status unknown";
  }
  return data.macOnline ? "Mac online" : "Mac offline";
};

const prompts = [
  "Which machines need attention?",
  "What do the logs say about crashy?",
  "Summarize pod health",
];

const followQuestion = Mount.make(
  "FollowChatQuestion",
  {
    args: { count: Schema.Finite },
  },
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

const sendDisabled = (
  pending: AskResult | null | undefined,
  available: boolean,
  draft: string
) => pending === null || !available || draft.trim() === "";

const unavailableComposer = (
  h: Html.H<typeof messages.Type>,
  unconfigured: boolean,
  down: boolean
) =>
  h.div
    .class("ask-footer")
    .children(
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

const Page = Html.component({
  children: ({ model }) => {
    const result = model.exchanges.at(-1)?.result;
    const action = result?._tag === "answered" ? result.proposal : null;
    return {
      action:
        action !== null &&
        Component.child(ActionControls, {
          props: { actions: [action], initial: null },
        }),
    };
  },
  message: messages,
  model: Schema.Struct({
    draft: Schema.String,
    exchanges: Schema.Array(exchange),
    expanded: Schema.Boolean,
    selection: Schema.NullOr(Schema.String),
  }),
  name: "AskHomelab",
  queries: {
    models: { args: () => ({}), query: AskModels },
    status: { args: () => ({}), query: AskModelStatus },
  },
}).make({
  init: () => ({ draft: "", exchanges: [], expanded: false, selection: null }),
  update: {
    DraftChanged: ($, { value }) =>
      $.evolve({ draft: value.slice(0, maxAskText) }),
    Finished: ($, { result }) => {
      const last = $.model.exchanges.at(-1);
      return last?.result === null
        ? $.evolve({
            exchanges: [...$.model.exchanges.slice(0, -1), { ...last, result }],
          })
        : $.model;
    },
    ModelPicked: ($, { value }) => $.evolve({ selection: value }),
    Submit: ($, { model, prompt, retry, source }) => {
      const { draft, exchanges } = $.model;
      const last = exchanges.at(-1);
      if (
        last?.result === null ||
        (retry && last?.result?._tag !== "unavailable")
      ) {
        return $.model;
      }
      const question = retry
        ? (last?.question ?? "")
        : (prompt ?? draft).trim();
      if (question === "") {
        return $.model;
      }
      const history = exchanges
        .filter((turn) => turn.result?._tag === "answered")
        .slice(-3)
        .flatMap((turn) =>
          turn.result?._tag === "answered"
            ? [
                { role: "user" as const, text: turn.question },
                { role: "assistant" as const, text: turn.result.answer },
              ]
            : []
        );
      return $.evolve({
        draft: retry || prompt !== undefined ? draft : "",
        exchanges: [
          ...(retry ? exchanges.slice(0, -1) : exchanges),
          { question, result: null },
        ],
        expanded: retry || prompt !== undefined ? $.model.expanded : false,
      }).run(
        AskHomelab.make({ history, model, question, source }).pipe(
          Command.match({
            onFailure: () =>
              messages.Finished({ result: { _tag: "unavailable" } }),
            onSuccess: (result) => messages.Finished({ result }),
          })
        )
      );
    },
    ToggleExpanded: ($) => $.evolve({ expanded: !$.model.expanded }),
  },
  view: (h, model) => {
    const last = model.exchanges.at(-1)?.result;
    const status = readQuery(h.queries.status);
    const unconfigured =
      last?._tag === "unconfigured" || status.data === "unconfigured";
    const configured = status.data === "configured" && !unconfigured;
    const inventory = readQuery(h.queries.models);
    const { models, selected } = modelInventory(inventory, model.selection);
    const statusLabel =
      selected?.source === "voice" ? selected.label : macStatus(inventory);
    const available = selected !== undefined;
    const submit = (retry: boolean, prompt?: string) =>
      messages.Submit({
        model: selected?.id,
        prompt,
        retry,
        source: selected?.source,
      });
    const target =
      last?._tag === "answered" ? last.proposal?.target : undefined;
    const starters =
      selected?.source === "voice"
        ? [
            "Write a quick thank-you note.",
            "Help me reply to a dinner invitation.",
          ]
        : prompts;
    return h.div.class("ask-page").children(
      PageHeader(h, {
        status:
          statusLabel &&
          h.span
            .attr("role", "status")
            .class("ask-mac-status")
            .children(statusLabel),
        title: "Chat",
      }),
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
                h.children.action()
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
              models,
              selected,
              submit: submit(false),
            })
          )
        : unavailableComposer(h, unconfigured, status.state === "down")
    );
  },
});

export const AskPageLive = Component.provide(Page, [AskServices]);
