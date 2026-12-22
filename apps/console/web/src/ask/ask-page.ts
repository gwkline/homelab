import { AskResult } from "@homelab/api/ask";
import { Button } from "@homelab/design/Button";
import { PageLayout } from "@homelab/design/PageLayout";
import { TextField } from "@homelab/design/TextField";
import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ActionControls } from "../action-controls.ts";
import { readQuery } from "../data/reading.ts";
import { AskHomelab, AskServices } from "./ask-command.ts";
import { AskModelStatus } from "./ask-model-status.ts";

import "./ask.css";

const messages = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  Finished: { result: AskResult },
  Submit: { retry: Schema.Boolean },
});

const exchange = Schema.Struct({
  question: Schema.String,
  result: Schema.NullOr(AskResult),
});

const replyStatus = (result: AskResult | null) => {
  if (result === null) {
    return "Gathering evidence and waiting for an answer…";
  }
  return result._tag === "unavailable" ? "No answer came back." : null;
};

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
  }),
  name: "AskHomelab",
  queries: { status: { args: () => ({}), query: AskModelStatus } },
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
    Submit: ($, { retry }) => {
      const { draft, exchanges } = $.model;
      const last = exchanges.at(-1);
      if (
        last?.result === null ||
        (retry && last?.result?._tag !== "unavailable")
      ) {
        return $.model;
      }
      const question = retry ? (last?.question ?? "") : draft.trim();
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
        draft: retry ? draft : "",
        exchanges: [
          ...(retry ? exchanges.slice(0, -1) : exchanges),
          { question, result: null },
        ],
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
    const status = readQuery(h.queries.status);
    const unconfigured =
      last?._tag === "unconfigured" || status.data === "unconfigured";
    const configured = status.data === "configured" && !unconfigured;
    const target =
      last?._tag === "answered" ? last.proposal?.target : undefined;
    return PageLayout(h, {
      body: h.div.class("ask-page").children(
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
                                  result.coverage.map((source) =>
                                    h.li.children(source)
                                  )
                                )
                              )
                            )
                        : h.p.children(replyStatus(result))
                    )
                )
            )
          ),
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
                    label: "Retry last question",
                    onClick: messages.Submit({ retry: true }),
                    variant: "secondary",
                  })
                ),
              h.form
                .class("ask-form")
                .on("submit", () => messages.Submit({ retry: false }), {
                  preventDefault: true,
                })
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
