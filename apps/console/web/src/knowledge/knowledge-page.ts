import type { KnowledgeSearchResult } from "@homelab/api/knowledge";
import { Button } from "@homelab/design/Button";
import { PageLayout } from "@homelab/design/PageLayout";
import { Layer } from "effect";
import { Component } from "effect/ui";

import { readQuery } from "../data/reading.ts";
import type { Reading } from "../data/reading.ts";
import { KnowledgeClientLive } from "./knowledge-client.ts";
import { KnowledgePageDef } from "./knowledge-page-def.ts";
import { KnowledgeResults } from "./knowledge-results.ts";
import { SearchKnowledge } from "./search-knowledge.ts";

import "./knowledge.css";

const modes = {
  bm25: "Keyword",
  hybrid: "Hybrid",
  vector: "Semantic",
} as const;

const statusFor = (
  reading: Reading<KnowledgeSearchResult>,
  query: string
): string => {
  const { data } = reading;
  if (data?._tag === "unconfigured") {
    return "Knowledge search is not configured.";
  }
  if (data?._tag === "denied") {
    return "Knowledge search access was denied.";
  }
  if (data?._tag === "unavailable" || reading.state === "down") {
    return "Knowledge search is unavailable. Retry the request.";
  }
  if (data?._tag === "available") {
    const { hits, mode } = data.response;
    return hits.length === 0
      ? "No matches. Try a shorter phrase or a different search mode."
      : `${hits.length} result${hits.length === 1 ? "" : "s"} · ${modes[mode]}`;
  }
  if (query === "") {
    return "Search runbooks, docs, and notes.";
  }
  return "Searching documents…";
};

const isFailed = (reading: Reading<KnowledgeSearchResult>): boolean =>
  reading.data?._tag === "denied" ||
  reading.data?._tag === "unavailable" ||
  reading.state === "down";

const modeOf = (value: string) =>
  value === "bm25" || value === "vector" ? value : "hybrid";

const topKOf = (value: string) => {
  if (value === "5") {
    return 5;
  }
  if (value === "20") {
    return 20;
  }
  return 10;
};

const Page = KnowledgePageDef.make({
  init: () => ({
    contextKey: null,
    draft: "",
    mode: "hybrid" as const,
    query: "",
    revision: 0,
    submittedLimit: 10 as const,
    submittedMode: "hybrid" as const,
    topK: 10 as const,
  }),
  update: {
    DraftChanged: ($, { value }) => $.evolve({ draft: value.slice(0, 500) }),
    ModeChanged: ($, { value }) => $.evolve({ mode: value }),
    SearchSubmitted: ($, { mode, query, topK }) =>
      $.evolve({
        contextKey: null,
        query: query.trim().slice(0, 500),
        revision: $.model.revision + 1,
        submittedLimit: topK,
        submittedMode: mode,
      }),
    ToggleContext: ($, { key }) =>
      $.evolve({ contextKey: $.model.contextKey === key ? null : key }),
    TopKChanged: ($, { value }) => $.evolve({ topK: value }),
  },
  view: (h, model) => {
    const reading = readQuery(h.queries.search);
    const { data } = reading;
    const status = statusFor(reading, model.query);
    const failed = isFailed(reading);
    const settings =
      model.mode === "hybrid" && model.topK === 10
        ? "Search options"
        : `Search options · ${modes[model.mode]} · ${model.topK} results`;
    return PageLayout(h, {
      body: h.div.class("knowledge-page").children(
        h.form
          .attrs({ "aria-label": "Knowledge search" })
          .on(
            "submit",
            ({ fields }) => ({
              _tag: "SearchSubmitted" as const,
              mode: modeOf(fields.mode ?? "hybrid"),
              query: fields.query ?? "",
              topK: topKOf(fields.topK ?? "10"),
            }),
            { preventDefault: true }
          )
          .class("knowledge-search-controls")
          .children(
            h.div.class("knowledge-query-field").children(
              h.input
                .attrs({
                  "aria-label": "Search indexed knowledge",
                  autoComplete: "off",
                  maxlength: "500",
                  name: "query",
                  placeholder: "Search documents and runbooks",
                  type: "search",
                })
                .value(model.draft)
                .on("input", ({ value }) => ({
                  _tag: "DraftChanged" as const,
                  value,
                })),
              h.button
                .attrs({
                  disabled: model.draft.trim() ? undefined : "",
                  type: "submit",
                })
                .class(
                  "button",
                  "button-primary",
                  "button-sm",
                  "knowledge-search-button"
                )
                .children("Search")
            ),
            h.details.class("knowledge-options").children(
              h.summary.children(settings),
              h.div.children(
                h.label.class("knowledge-select-field").children(
                  h.span.children("Retrieval mode"),
                  h.select
                    .attrs({ "aria-label": "Retrieval mode", name: "mode" })
                    .value(model.mode)
                    .on("change", ({ value }) => ({
                      _tag: "ModeChanged" as const,
                      value: modeOf(value),
                    }))
                    .children(
                      h.option.attrs({ value: "hybrid" }).children("Hybrid"),
                      h.option.attrs({ value: "bm25" }).children("Keyword"),
                      h.option.attrs({ value: "vector" }).children("Semantic")
                    )
                ),
                h.label.class("knowledge-select-field").children(
                  h.span.children("Results"),
                  h.select
                    .attrs({ "aria-label": "Results", name: "topK" })
                    .value(String(model.topK))
                    .on("change", ({ value }) => ({
                      _tag: "TopKChanged" as const,
                      value: topKOf(value),
                    }))
                    .children(
                      h.option.attrs({ value: "5" }).children("5"),
                      h.option.attrs({ value: "10" }).children("10"),
                      h.option.attrs({ value: "20" }).children("20")
                    )
                )
              )
            ),
            model.query === ""
              ? h.div
                  .attrs({ "aria-label": "Example searches", role: "group" })
                  .class("knowledge-examples")
                  .children(
                    ...["Backups", "Network access", "Deployments"].map(
                      (value) =>
                        Button(h, {
                          label: value,
                          onClick: { _tag: "DraftChanged", value },
                          size: "sm",
                          variant: "ghost",
                        })
                    )
                  )
              : null
          ),
        h.p
          .attrs({
            "aria-live": "polite",
            role: failed ? "alert" : "status",
          })
          .class("knowledge-status")
          .children(status),
        failed || data === null || data._tag !== "available"
          ? null
          : KnowledgeResults(h, data.response, model.contextKey, (key) => ({
              _tag: "ToggleContext",
              key,
            })),
        h.children.corpus()
      ),
      layout: "collection",
      title: "Knowledge",
    });
  },
});

export const KnowledgePageLive = Page.pipe(
  Component.provide(
    SearchKnowledge.layer.pipe(Layer.provide(KnowledgeClientLive))
  )
);
