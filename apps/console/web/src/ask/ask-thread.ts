import { AskResult } from "@homelab/api/ask";
import { StatusBadge } from "@homelab/design/Status";
import { Schema } from "effect";
import type { Html } from "effect/ui/html";

export const exchange = Schema.Struct({
  question: Schema.String,
  result: Schema.NullOr(AskResult),
});

const badgeLabel = (model: string, source?: "homelab" | "mac") =>
  source ? `${model} · ${source === "mac" ? "Mac" : "Homelab"}` : model;

const answer = <M>(
  h: Html.H<M>,
  result: Extract<AskResult, { _tag: "answered" }>
) =>
  h.div
    .class("ask-answer")
    .children(
      h.p.class("ask-answer-text").children(result.answer),
      h.details.children(
        h.summary.children(`Sources (${result.evidence.length}) and coverage`),
        h.ul.children(
          result.evidence.map(({ href, label, summary }) =>
            h.li.children(
              h.a.attr("href", href).children(label),
              h.p.children(summary)
            )
          )
        ),
        h.ul.children(result.coverage.map((source) => h.li.children(source)))
      )
    );

const reply = <M>(h: Html.H<M>, result: AskResult | null) => {
  if (result === null) {
    return h.p
      .class("ask-thinking")
      .children(
        h.span.attr("aria-hidden", "true").class("ask-thinking-dot"),
        "Gathering evidence and waiting for an answer…"
      );
  }
  if (result._tag === "unavailable") {
    return h.p.children("No answer came back.");
  }
  return result._tag === "answered" ? answer(h, result) : null;
};

export const AskThread = <M>(
  h: Html.H<M>,
  exchanges: readonly (typeof exchange.Type)[]
) =>
  h.div
    .attrs({ "aria-label": "Conversation", role: "log" })
    .class("ask-conversation")
    .children(
      exchanges.map(({ question, result }) =>
        h.div
          .class("ask-exchange")
          .children(
            h.div
              .class("ask-question")
              .children(h.strong.children("You"), h.p.children(question)),
            h.div
              .class("ask-reply")
              .children(
                h.div
                  .class("ask-reply-heading")
                  .children(
                    h.strong.children("Homelab"),
                    result?._tag === "answered" &&
                      result.model &&
                      StatusBadge(
                        h,
                        "neutral",
                        badgeLabel(result.model, result.source)
                      )
                  ),
                reply(h, result)
              )
          )
      )
    );
