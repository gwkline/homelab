import { AskResult } from "@homelab/api/ask";
import { Button } from "@homelab/design/Button";
import { PageLayout } from "@homelab/design/PageLayout";
import { TextField } from "@homelab/design/TextField";
import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ActionControls } from "../action-controls.ts";
import { AskCommands, AskHomelab } from "./ask-command.ts";

import "./ask.css";

const messages = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  Finished: { result: AskResult },
  Submit: {},
});

const exchange = Schema.Struct({
  question: Schema.String,
  result: Schema.NullOr(AskResult),
});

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
  }),
  name: "AskHomelab",
}).make({
  init: () => ({ draft: "", exchanges: [] }),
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
    Submit: ($) => {
      const { draft, exchanges } = $.model;
      const question = draft.trim();
      if (question === "" || exchanges.at(-1)?.result === null) {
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
        draft: "",
        exchanges: [...exchanges, { question, result: null }],
      }).run(
        AskHomelab.make({ history, question }).pipe(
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
    const target =
      last?._tag === "answered" ? last.proposal?.target : undefined;
    return PageLayout(h, {
      body: h.div.class("ask-page").children(
        h.p
          .class("ask-help")
          .children(
            "Ask about your machines, pods, metrics, or runbooks. Check the sources before acting."
          ),
        h.div
          .attrs({ "aria-label": "Conversation", role: "log" })
          .class("ask-conversation")
          .children(
            model.exchanges.map(({ question, result }) =>
              h.div
                .class("ask-exchange")
                .children(
                  h.div
                    .class("ask-question")
                    .children(h.strong.children("You"), h.p.children(question)),
                  h.div
                    .class("ask-reply")
                    .children(
                      h.strong.children("Homelab"),
                      result?._tag === "answered"
                        ? h.div
                            .class("ask-answer")
                            .children(
                              h.p
                                .class("ask-answer-text")
                                .children(result.answer),
                              h.details.children(
                                h.summary.children(
                                  result.evidence.length
                                    ? `Sources (${result.evidence.length}) and coverage`
                                    : "Source coverage"
                                ),
                                h.ul.children(
                                  result.evidence.map(
                                    ({ href, label, summary }) =>
                                      h.li.children(
                                        h.a.attr("href", href).children(label),
                                        h.p.children(summary)
                                      )
                                  )
                                ),
                                h.ul.children(
                                  result.coverage.map((status) =>
                                    h.li.children(status)
                                  )
                                )
                              )
                            )
                        : h.p.children(statusOf(result))
                    )
                )
            )
          ),
        target
          ? h.div
              .class("ask-action")
              .children(
                h.p.children(
                  `Suggested action for ${target.namespace}/${target.name}. Operators with action access can open the confirmation here.`
                ),
                h.children.action()
              )
          : null,
        h.form
          .class("ask-form")
          .on("submit", () => messages.Submit(), { preventDefault: true })
          .children(
            TextField(h, {
              id: "ask-question",
              label: "Your question",
              onUpdate: (value) => messages.DraftChanged({ value }),
              placeholder: "Which machines need attention?",
              value: model.draft,
            }),
            Button(h, {
              disabled: pending || model.draft.trim() === "",
              label: "Ask",
              type: "submit",
              variant: "primary",
            })
          ),
        h.p
          .class("ask-help")
          .children(
            "Ask about logs to include recent redacted lines. This conversation is kept only while this page is open."
          )
      ),
      layout: "explorer",
      title: "Ask the homelab",
    });
  },
});

const statusOf = (result: AskResult | null) => {
  if (result === null) {
    return "Checking Console sources…";
  }
  return result._tag === "unconfigured"
    ? "No chat model is configured for Console."
    : "The chat model didn’t return an answer. Try asking again.";
};

export const AskPageLive = Component.provide(Page, [AskCommands]);
