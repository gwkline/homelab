import { LogSearchInput, LogSearchNamespace } from "@homelab/api/log-search";
import type { LogSearchEntry, LogSearchResult } from "@homelab/api/log-search";
import { Button } from "@homelab/design/Button";
import { PageLayout } from "@homelab/design/PageLayout";
import { SearchField, TextField } from "@homelab/design/TextField";
import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { readQuery } from "../data/reading.ts";
import type { Reading } from "../data/reading.ts";
import { SearchLogs, SearchLogsLive } from "./search-logs.ts";

import "./logs.css";

const Message = UiSchema.TaggedEnum({
  LiveToggled: {},
  NamespaceChanged: { value: LogSearchNamespace },
  QueryChanged: { value: Schema.String },
  SearchSubmitted: {},
  ServiceChanged: { value: Schema.String },
});

const Page = Html.component({
  message: Message,
  model: Schema.Struct({
    draft: LogSearchInput,
    live: Schema.Boolean,
    revision: Schema.Natural,
    submitted: Schema.NullOr(LogSearchInput),
  }),
  name: "LogsPage",
  props: Schema.Struct({}),
  queries: {
    search: {
      args: ({ model }) =>
        model.submitted === null
          ? undefined
          : { ...model.submitted, live: model.live, revision: model.revision },
      query: SearchLogs,
    },
  },
});

const namespaceOf = (value: string) =>
  value === "agents" || value === "sandbox" ? value : "";

const statusOf = (reading: Reading<LogSearchResult>, submitted: boolean) => {
  if (reading.state === "down" || reading.data?._tag === "unavailable") {
    return "Logs are unavailable. Try searching again.";
  }
  if (reading.data?._tag === "unconfigured") {
    return "Log search is not configured.";
  }
  if (reading.data?._tag === "available") {
    const { length } = reading.data.entries;
    return length === 0
      ? "No matching logs. Try clearing a filter."
      : `Showing ${length} log ${length === 1 ? "entry" : "entries"} · Newest first`;
  }
  return submitted
    ? "Searching logs…"
    : "Choose filters or search all available logs.";
};

const Results = Page.fragment((h, entries: readonly LogSearchEntry[]) =>
  h.ol
    .attrs({ "aria-label": "Log entries" })
    .class("log-search-results")
    .children(
      entries.map((entry) => {
        const dateTime = new Date(Number(entry.at.slice(0, -6))).toISOString();
        return h.li.class("log-search-result").children(
          h.div.class("log-search-meta").children(
            h
              .el("time")
              .attr("datetime", dateTime)
              .children(`${dateTime.slice(11, 23)} UTC`),
            h.strong.children(entry.service || entry.pod || "Unknown service"),
            h.span.children(
              [entry.namespace, entry.pod, entry.container]
                .filter(Boolean)
                .join(" / ")
            )
          ),
          h.pre.class("log-search-line").children(entry.line)
        );
      })
    )
);

const Content = Page.make({
  init: () => ({
    draft: { namespace: "" as const, query: "", service: "" },
    live: false,
    revision: 0,
    submitted: null,
  }),
  update: {
    LiveToggled: ($) =>
      $.evolve({
        live: !$.model.live,
        revision: $.model.revision + 1,
        submitted: $.model.submitted ?? {
          namespace: "",
          query: "",
          service: "",
        },
      }),
    NamespaceChanged: ($, { value }) =>
      $.evolve({ draft: { ...$.model.draft, namespace: value } }),
    QueryChanged: ($, { value }) =>
      $.evolve({ draft: { ...$.model.draft, query: value.slice(0, 500) } }),
    SearchSubmitted: ($) => {
      const { namespace, query, service } = $.model.draft;
      return $.evolve({
        revision: $.model.revision + 1,
        submitted: { namespace, query: query.trim(), service: service.trim() },
      });
    },
    ServiceChanged: ($, { value }) =>
      $.evolve({ draft: { ...$.model.draft, service: value.slice(0, 100) } }),
  },
  view: (h, model) => {
    const reading = readQuery(h.queries.search);
    const failed =
      reading.state === "down" || reading.data?._tag === "unavailable";
    return PageLayout(h, {
      body: h.div.class("log-search").children(
        h.p
          .class("log-search-description")
          .children(
            "Search the last hour of logs in agents and sandbox. Log text is case-sensitive. Up to 100 entries."
          ),
        h.form
          .attrs({ "aria-label": "Log search", autocomplete: "off" })
          .class("log-search-filters")
          .on("submit", () => Message.SearchSubmitted(), {
            preventDefault: true,
          })
          .children(
            TextField(h, {
              id: "log-service",
              label: "Service",
              onUpdate: (value) => Message.ServiceChanged({ value }),
              placeholder: "Any service",
              value: model.draft.service,
            }),
            h.label.class("field").children(
              h.span.class("field-label").children("Namespace"),
              h.select
                .attr("aria-label", "Namespace")
                .class("log-search-namespace")
                .value(model.draft.namespace)
                .on("change", ({ value }) =>
                  Message.NamespaceChanged({ value: namespaceOf(value) })
                )
                .children(
                  h.option.attr("value", "").children("All namespaces"),
                  h.option.attr("value", "agents").children("agents"),
                  h.option.attr("value", "sandbox").children("sandbox")
                )
            ),
            SearchField(h, {
              id: "log-query",
              label: "Log text",
              onClear: () => Message.QueryChanged({ value: "" }),
              onUpdate: (value) => Message.QueryChanged({ value }),
              placeholder: "Any text",
              value: model.draft.query,
            }),
            Button(h, { label: "Search", type: "submit", variant: "primary" })
          ),
        h.div.class("log-feed-controls").children(
          Button(h, {
            label: model.live ? "Pause live feed" : "Start live feed",
            onClick: Message.LiveToggled(),
          }),
          h.span.children(
            model.live
              ? "Refreshing submitted filters every 10 seconds"
              : "Live feed paused"
          )
        ),
        h.p
          .attrs({ role: failed ? "alert" : "status" })
          .class("log-search-status")
          .children(statusOf(reading, model.submitted !== null)),
        !failed &&
          reading.data?._tag === "available" &&
          reading.data.entries.length > 0
          ? Results(h, reading.data.entries)
          : null
      ),
      layout: "explorer",
      title: "Live logs",
    });
  },
});

export const LogsPageLive = Content.pipe(Component.provide(SearchLogsLive));
