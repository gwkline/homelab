import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { PageLayout } from "@homelab/design/PageLayout";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { PersonalClientLive, PersonalRequest } from "./personal-client.ts";
import { emptyDraft, Message, Model } from "./personal-model.ts";
import type { DeskReading } from "./personal-model.ts";
import { PersonalSections } from "./personal-sections.ts";
import { AddForm, DeskNotice, Items } from "./personal-view.ts";

import "./personal.css";

const loading: DeskReading = { desk: null, reason: null, state: "loading" };
const canEdit = ({ state, desk }: DeskReading) =>
  desk !== null &&
  (state === "blank" || state === "ready" || state === "stale");

const PersonalPageComponent = Html.component({
  message: Message,
  model: Model,
  name: "PersonalPage",
}).make({
  init: ($) =>
    $.set({
      busy: false,
      draft: emptyDraft,
      error: null,
      filterRevision: 0,
      kind: "all",
      reading: loading,
      status: "all",
    }).run(PersonalRequest.make({ operation: { kind: "read" } })),
  update: {
    ClearedFilters: ($) =>
      $.evolve({
        filterRevision: $.model.filterRevision + 1,
        kind: "all",
        status: "all",
      }),
    DeskRead: ($, { reading }) => $.evolve({ busy: false, reading }),
    DraftKindChanged: ($, { kind }) =>
      $.evolve({ draft: { ...$.model.draft, kind } }),
    DraftStatusChanged: ($, { status }) =>
      $.evolve({ draft: { ...$.model.draft, status } }),
    DraftTextChanged: ($, { field, value }) =>
      $.evolve({ draft: { ...$.model.draft, [field]: value } }),
    ItemReviewed: ($, { id }) =>
      $.model.busy || !canEdit($.model.reading)
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            PersonalRequest.make({
              operation: { id, kind: "change", status: null },
            })
          ),
    ItemStatusChanged: ($, { id, status }) =>
      $.model.busy || !canEdit($.model.reading)
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            PersonalRequest.make({ operation: { id, kind: "change", status } })
          ),
    KindFiltered: ($, { kind }) => $.evolve({ kind }),
    Refreshed: ($) =>
      $.model.busy || $.model.reading.state === "loading"
        ? $.model
        : $.evolve({ error: null, reading: loading }).run(
            PersonalRequest.make({ operation: { kind: "read" } })
          ),
    Saved: ($, { created, result }) => {
      if (result.state === "saved") {
        return $.evolve({
          draft: created ? emptyDraft : $.model.draft,
          reading: loading,
        }).run(PersonalRequest.make({ operation: { kind: "read" } }));
      }
      if (result.state === "input-invalid") {
        return $.evolve({ busy: false, error: result.reason });
      }
      return $.evolve({
        busy: false,
        reading: { desk: null, reason: result.reason, state: result.state },
      });
    },
    StatusFiltered: ($, { status }) => $.evolve({ status }),
    Submitted: ($) =>
      $.model.busy || !canEdit($.model.reading)
        ? $.model
        : $.evolve({ busy: true, error: null }).run(
            PersonalRequest.make({
              operation: { draft: $.model.draft, kind: "add" },
            })
          ),
  },
  view: (h, model) => {
    const { busy, error, reading } = model;
    return PageLayout(h, {
      actions: Button(h, {
        disabled: busy || reading.state === "loading",
        label: "Refresh desk",
        onClick: Message.Refreshed(),
        variant: "secondary",
      }),
      body: h.div.class("personal-desk").children(
        h.div
          .class("personal-scope")
          .children(
            h.p.children("Manual desk · no external feeds"),
            h.p.children(
              h.a
                .attr("href", AppRoute.Executor.href())
                .children("Executor integrations")
            ),
            reading.desk === null
              ? null
              : h.p.children(reading.desk.lifetimeNotice)
          ),
        DeskNotice(h, reading),
        error === null
          ? null
          : InlineAlert(h, { kind: "danger", reason: error, role: "alert" }),
        reading.state === "blank"
          ? EmptyState(h, {
              icon: "layoutDashboard",
              reason: "No personal items yet",
            })
          : null,
        canEdit(reading) && reading.state !== "blank" && reading.desk !== null
          ? Items(h, model, reading.desk.items)
          : null,
        canEdit(reading) ? AddForm(h, model) : null
      ),
      layout: "collection",
      title: "Personal",
      toolbar: PersonalSections(h, "Personal"),
    });
  },
});

export const PersonalPage = PersonalPageComponent.pipe(
  Component.provide(PersonalClientLive)
);
