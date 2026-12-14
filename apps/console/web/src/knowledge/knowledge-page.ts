import type { KnowledgeSearchResult } from "@homelab/api/knowledge";
import { Layer } from "effect";
import { Component } from "effect/ui";

import { readQuery } from "../data/reading.ts";
import type { Reading } from "../data/reading.ts";
import { KnowledgeClientLive } from "./knowledge-client.ts";
import { KnowledgePageDef } from "./knowledge-page-def.ts";
import { KnowledgeResults } from "./knowledge-results.ts";
import { SearchKnowledge } from "./search-knowledge.ts";

import "./knowledge.css";

const statusFor = (
  reading: Reading<KnowledgeSearchResult>,
  query: string
): string => {
  const { data } = reading;
  if (data?._tag === "unconfigured") {
    return "Knowledge search is not configured. The Console server needs a fixed retrieval endpoint, search-only token, and namespace.";
  }
  if (data?._tag === "denied") {
    return "Knowledge search access was denied. Check the configured search token and namespace.";
  }
  if (data?._tag === "unavailable" || reading.state === "down") {
    return "Knowledge search is unavailable. Retry the request.";
  }
  if (data?._tag === "available") {
    return `${data.response.hits.length} ranked results · ${data.response.mode} retrieval · namespace ${data.response.namespace}`;
  }
  if (query === "") {
    return "Enter a query to search the configured knowledge namespace.";
  }
  return "Searching the configured knowledge namespace…";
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
    draft: "",
    mode: "hybrid" as const,
    query: "",
    revision: 0,
    topK: 10 as const,
  }),
  update: {
    DraftChanged: ($, { value }) => $.evolve({ draft: value.slice(0, 500) }),
    ModeChanged: ($, { value }) => $.evolve({ mode: value }),
    SearchSubmitted: ($, { mode, query, topK }) =>
      $.evolve({
        mode,
        query: query.trim().slice(0, 500),
        revision: $.model.revision + 1,
        topK,
      }),
    TopKChanged: ($, { value }) => $.evolve({ topK: value }),
  },
  view: (h, model) => {
    const reading = readQuery(h.queries.search);
    const { data } = reading;
    const status = statusFor(reading, model.query);
    const failed = isFailed(reading);
    return h.section.class("page knowledge-page").children(
      h.header
        .class("pageheader")
        .children(
          h.div
            .class("pageheader-main")
            .children(h.h1.class("page-title").children("Knowledge search"))
        ),
      h.p
        .class("knowledge-description")
        .children(
          "Search indexed documents and inspect the cited passages. Search submits only when requested; the Console does not generate answers. Query text is not added to the URL or saved in browser storage."
        ),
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
          h.label.class("knowledge-query-field").children(
            h.span.children("Search indexed knowledge"),
            h.input
              .attrs({
                autoComplete: "off",
                maxlength: "500",
                name: "query",
                placeholder: "What are you looking for?",
                type: "search",
              })
              .value(model.draft)
              .on("input", ({ value }) => ({
                _tag: "DraftChanged" as const,
                value,
              }))
          ),
          h.label.class("knowledge-select-field").children(
            h.span.children("Retrieval mode"),
            h.select
              .attrs({ name: "mode" })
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
              .attrs({ name: "topK" })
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
          ),
          h.button
            .attrs({ type: "submit" })
            .class("knowledge-search-button")
            .children("Search")
        ),
      h.p
        .attrs({
          "aria-live": "polite",
          role: failed ? "alert" : "status",
        })
        .class("knowledge-status")
        .children(status),
      data === null || data._tag !== "available"
        ? null
        : KnowledgeResults(h, data)
    );
  },
});

export const KnowledgePageLive = Page.pipe(
  Component.provide(
    SearchKnowledge.layer.pipe(Layer.provide(KnowledgeClientLive))
  )
);
