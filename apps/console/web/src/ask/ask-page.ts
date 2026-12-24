import type { AskModelOption, AskModelsResult } from "@homelab/api/ask";
import { AskInput, AskResult } from "@homelab/api/ask";
import { Button } from "@homelab/design/Button";
import { PageLayout } from "@homelab/design/PageLayout";
import { Select } from "@homelab/design/Select";
import { TextField } from "@homelab/design/TextField";
import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ActionControls } from "../action-controls.ts";
import type { Reading } from "../data/reading.ts";
import { readQuery } from "../data/reading.ts";
import { AskHomelab, AskServices } from "./ask-command.ts";
import { AskModelStatus } from "./ask-model-status.ts";
import { AskModels } from "./ask-models.ts";
import { AskThread, exchange } from "./ask-thread.ts";

import "./ask.css";

const messages = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  Finished: { result: AskResult },
  ModelPicked: { value: Schema.String },
  Submit: {
    model: AskInput.fields.model,
    prompt: Schema.optional(Schema.String),
    retry: Schema.Boolean,
    source: AskInput.fields.source,
  },
});

const modelInventory = (
  inventory: Reading<AskModelsResult>,
  selection: string | null
) => {
  const macOnline =
    inventory.state === "live" && inventory.data?.macOnline === true;
  const models = (inventory.data?.models ?? []).filter(
    ({ source }) => source === "homelab" || macOnline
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

const modelKey = ({ id, source }: AskModelOption) =>
  `${source}:${encodeURIComponent(id)}`;

const picker = (
  h: Html.H<typeof messages.Type>,
  models: readonly AskModelOption[],
  selected: AskModelOption | undefined,
  mac: string | null
) => [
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
    }),
  mac && h.span.attr("role", "status").class("ask-mac-status").children(mac),
];

const configurationStatus = (unconfigured: boolean, down: boolean) => {
  if (unconfigured) {
    return "Ask is off because no chat model is configured.";
  }
  return down
    ? "Ask couldn’t check the chat model configuration."
    : "Checking whether Ask is configured…";
};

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
    selection: Schema.NullOr(Schema.String),
  }),
  name: "AskHomelab",
  queries: {
    models: { args: () => ({}), query: AskModels },
    status: { args: () => ({}), query: AskModelStatus },
  },
}).make({
  init: () => ({ draft: "", exchanges: [], selection: null }),
  update: {
    DraftChanged: ($, { value }) => $.evolve({ draft: value.slice(0, 500) }),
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
  },
  view: (h, model) => {
    const last = model.exchanges.at(-1)?.result;
    const pending = last === null;
    const status = readQuery(h.queries.status);
    const unconfigured =
      last?._tag === "unconfigured" || status.data === "unconfigured";
    const configured = status.data === "configured" && !unconfigured;
    const inventory = readQuery(h.queries.models);
    const { models, selected } = modelInventory(inventory, model.selection);
    const mac = macStatus(inventory);
    const available = inventory.data === null || selected !== undefined;
    const submit = (retry: boolean, prompt?: string) =>
      messages.Submit({
        model: selected?.id,
        prompt,
        retry,
        source: selected?.source,
      });
    const target =
      last?._tag === "answered" ? last.proposal?.target : undefined;
    return PageLayout(h, {
      body: h.div.class("ask-page").children(
        configured &&
          model.exchanges.length === 0 &&
          h.section.class("ask-starters").children(
            h.h2.children("What would you like to check?"),
            h.div.class("ask-prompts").children(
              prompts.map((prompt) =>
                Button(h, {
                  disabled: !available,
                  label: prompt,
                  onClick: submit(false, prompt),
                  variant: "secondary",
                })
              )
            )
          ),
        AskThread(h, model.exchanges),
        target
          ? h.div
              .class("ask-action")
              .children(
                h.p.children(
                  `Suggested action for ${target.namespace}/${target.name}. Nothing has changed.`
                ),
                h.children.action()
              )
          : null,
        configured
          ? h.div.class("ask-composer").children(
              last?._tag === "unavailable" &&
                h.div.children(
                  Button(h, {
                    disabled: !available,
                    label: "Retry last question",
                    onClick: submit(true),
                    variant: "secondary",
                  })
                ),
              h.form
                .class("ask-form")
                .on(
                  "submit",
                  () => (pending || !available ? undefined : submit(false)),
                  {
                    preventDefault: true,
                  }
                )
                .children(
                  TextField(h, {
                    id: "ask-question",
                    label: "Your question",
                    onUpdate: (value) => messages.DraftChanged({ value }),
                    placeholder: "Which machines need attention?",
                    value: model.draft,
                  }),
                  h.div.class("ask-toolbar").children(
                    picker(h, models, selected, mac),
                    Button(h, {
                      disabled:
                        pending || !available || model.draft.trim() === "",
                      label: "Ask",
                      type: "submit",
                      variant: "primary",
                    })
                  )
                ),
              h.p
                .class("ask-help")
                .children(
                  "Ask about machines, pods, or runbooks. Mention logs to include recent redacted lines."
                )
            )
          : h.div
              .class("ask-composer")
              .children(
                h.p
                  .attrs({ role: "status" })
                  .children(
                    configurationStatus(unconfigured, status.state === "down")
                  ),
                (unconfigured || status.state === "down") &&
                  h.p
                    .class("ask-help")
                    .children(
                      "Go directly to ",
                      h.a.attr("href", "/issues").children("Issues"),
                      ", ",
                      h.a.attr("href", "/logs").children("Logs"),
                      ", or ",
                      h.a
                        .attr("href", "/knowledge")
                        .children("Knowledge search"),
                      "."
                    )
              )
      ),
      layout: "explorer",
      title: "Ask the homelab",
    });
  },
});

export const AskPageLive = Component.provide(Page, [AskServices]);
