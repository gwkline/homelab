import { EmptyState } from "@homelab/design/EmptyState";
import { Meter } from "@homelab/design/Meter";
import { Inspector, PageLayout } from "@homelab/design/PageLayout";
import { SkeletonRows } from "@homelab/design/Skeleton";
import { Status } from "@homelab/design/Status";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

import "./page-layout.css";

const Message = UiSchema.TaggedEnum({ Closed: {}, Selected: {} });
const app = "knowledge-embedder-7c8d9e0f2";

export const PageLayoutGallery = Html.component({
  message: Message,
  model: Schema.Struct({ selected: Schema.Boolean }),
  name: "PageLayoutGallery",
}).make({
  init: () => ({ selected: false }),
  update: {
    Closed: ($) => $.evolve({ selected: false }),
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
            body: SkeletonRows(h, { label: "Loading applications", rows: 2 }),
            headingLevel: 3,
            layout: "collection",
            title: "Apps",
            toolbar: h.div.class("muted").children("All apps · Sorted by name"),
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
