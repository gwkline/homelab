import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { EmptyState } from "@homelab/design/EmptyState";
import { Meter } from "@homelab/design/Meter";
import { Inspector, PageLayout } from "@homelab/design/PageLayout";
import { Status } from "@homelab/design/Status";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

import "./page-layout.css";

const Message = UiSchema.TaggedEnum({
  Cleared: {},
  Closed: {},
  Filtered: { status: Schema.String },
  Removed: { id: Schema.String },
  Searched: { value: Schema.String },
  Selected: {},
});
const app = "knowledge-embedder-7c8d9e0f2";

export const PageLayoutGallery = Html.component({
  message: Message,
  model: Schema.Struct({
    search: Schema.String,
    selected: Schema.Boolean,
    status: Schema.String,
  }),
  name: "PageLayoutGallery",
}).make({
  init: () => ({ search: "", selected: false, status: "" }),
  update: {
    Cleared: ($) => $.evolve({ search: "", status: "" }),
    Closed: ($) => $.evolve({ selected: false }),
    Filtered: ($, { status }) => $.evolve({ status }),
    Removed: ($, { id }) =>
      $.evolve(id === "search" ? { search: "" } : { status: "" }),
    Searched: ($, { value }) => $.evolve({ search: value }),
    Selected: ($) => $.evolve({ selected: true }),
  },
  view: (h, model) => {
    const trigger = h.id("inspect-instance");
    return h.section
      .class("panel")
      .attrs({ "aria-label": "Page layouts" })
      .children(
        GalleryHeading(h, "Page layouts"),
        h.div.class("layout-examples").children(
          PageLayout(h, {
            actions: h.a.attr("href", "/machines").children("View machines"),
            body: [
              h.strong.children("Memory usage"),
              Meter(h, { label: "Memory used", thresholds: [], value: 0.39 }),
            ],
            headingLevel: 3,
            layout: "dashboard",
            status: Status(h, "warn", "1 machine needs attention"),
            supporting: h.div.children(
              h.strong.children("agent-3"),
              h.div.class("muted").children("Readiness unknown")
            ),
            title: "Overview",
          }),
          PageLayout(h, {
            body:
              model.status !== "ready" &&
              "knowledge".includes(model.search.trim().toLowerCase())
                ? h.div.children(
                    h.strong.children("Knowledge"),
                    " · ",
                    Status(h, "neutral", "Scaled to zero")
                  )
                : EmptyState(h, { icon: "search", reason: "No matching apps" }),
            headingLevel: 3,
            layout: "collection",
            title: "Apps",
            toolbar: CollectionToolbar(h, {
              active: [
                ...(model.search
                  ? [{ id: "search", label: "Search", value: model.search }]
                  : []),
                ...(model.status
                  ? [
                      {
                        id: "status",
                        label: "Status",
                        value:
                          model.status === "ready" ? "Ready" : "Scaled to zero",
                      },
                    ]
                  : []),
              ],
              filters: h.label.children(
                h.span.children("Status"),
                h.select
                  .attrs({ "aria-label": "Status", "data-filter": "status" })
                  .value(model.status)
                  .on("change", ({ value }) =>
                    Message.Filtered({ status: value })
                  )
                  .children(
                    h.option.attr("value", "").children("Any status"),
                    h.option.attr("value", "ready").children("Ready"),
                    h.option.attr("value", "scaled").children("Scaled to zero")
                  )
              ),
              id: h.id("gallery-search"),
              label: "Search example apps",
              onClear: () => Message.Cleared(),
              onRemove: (id) => Message.Removed({ id }),
              onSearch: (value) => Message.Searched({ value }),
              placeholder: "Search apps…",
              search: model.search,
            }),
          }),
          PageLayout(h, {
            body: h.button
              .attrs({
                "aria-expanded": model.selected ? "true" : "false",
                id: trigger,
                type: "button",
              })
              .class("button", "button-secondary", "button-sm")
              .on("click", Message.Selected())
              .children(app),
            headingLevel: 3,
            layout: "inspector",
            notice: Status(
              h,
              "warn",
              "Pod updates paused · Last known at 10:42"
            ),
            supporting: model.selected
              ? Inspector(h, {
                  body: h.div.children(
                    "Keeps restarting after exiting · 4 restarts at last check"
                  ),
                  onClose: () => Message.Closed(),
                  returnTo: trigger,
                  title: app,
                })
              : null,
            title: "Issues",
          }),
          PageLayout(h, {
            body: EmptyState(h, {
              icon: "search",
              reason: "No matching sources",
            }),
            headingLevel: 3,
            layout: "explorer",
            supporting: h.div
              .class("muted")
              .children("Try a shorter phrase or a document title."),
            title: "Knowledge",
          }),
          PageLayout(h, {
            actions: h.a.attr("href", "/pods").children("View all pods"),
            body: h.div.children(
              h.strong.children("1 of 2 containers ready"),
              h.div.class("muted").children("Machine · build-1")
            ),
            headingLevel: 3,
            layout: "detail",
            supporting: Status(h, "danger", "No access to container logs"),
            title: "mixed-ready",
          })
        )
      );
  },
});
