import { List, Scope, Thread } from "@homelab/api/board";
import { Button } from "@homelab/design/Button";
import { InlineAlert } from "@homelab/design/InlineAlert";
import { PageLayout } from "@homelab/design/PageLayout";
import { Schema } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { BoardClient, BoardCommand, Message } from "./board-client.ts";
import { detail, queue } from "./board-view.ts";

import "./board.css";

const Model = Schema.Struct({
  busy: Schema.Boolean,
  channel: Schema.String,
  error: Schema.NullOr(Schema.String),
  list: Schema.NullOr(List),
  review: Schema.Boolean,
  scope: Scope,
  search: Schema.String,
  selected: Schema.NullOr(Schema.String),
  text: Schema.String,
  thread: Schema.NullOr(Thread),
});
export type State = typeof Model.Type;

const initial = (scope: State["scope"]): State => ({
  busy: true,
  channel: "tasks",
  error: null,
  list: null,
  review: false,
  scope,
  search: "",
  selected: null,
  text: "",
  thread: null,
});
const read = (scope: State["scope"], id: string | null) =>
  BoardCommand.make({
    operation: id === null ? { kind: "list" } : { id, kind: "thread" },
    scope,
  });
const page = Html.component({
  message: Message,
  model: Model,
  name: "BoardPage",
}).make({
  init: ($) => $.set(initial("home")).run(read("home", null)),
  update: {
    Back: ($) =>
      $.evolve({
        busy: true,
        error: null,
        review: false,
        selected: null,
        text: "",
        thread: null,
      }).run(read($.model.scope, null)),
    Cancel: ($) => $.evolve({ review: false }),
    Changed: ($, { field, value }) => $.evolve({ [field]: value }),
    Confirm: ($) => {
      const { busy, review, selected, scope, text, channel } = $.model;
      return busy || !review
        ? $.model
        : $.evolve({ busy: true, error: null, review: false }).run(
            BoardCommand.make({
              operation:
                selected === null
                  ? {
                      channel: channel.trim(),
                      kind: "create",
                      text: text.trim(),
                    }
                  : { id: selected, kind: "reply", text: text.trim() },
              scope,
            })
          );
    },
    Failed: ($, { reason }) =>
      $.evolve({ busy: false, error: reason, list: null, thread: null }),
    Listed: ($, { list }) => $.evolve({ busy: false, list }),
    Open: ($, { id }) =>
      $.evolve({
        busy: true,
        error: null,
        review: false,
        selected: id,
        text: "",
      }).run(read($.model.scope, id)),
    Refresh: ($) =>
      $.evolve({ busy: true, error: null }).run(
        read($.model.scope, $.model.selected)
      ),
    Review: ($) => $.evolve({ review: true }),
    Saved: ($) =>
      $.evolve({ text: "" }).run(read($.model.scope, $.model.selected)),
    Switch: ($, { scope }) => $.set(initial(scope)).run(read(scope, null)),
    Viewed: ($, { thread }) => $.evolve({ busy: false, thread }),
  },
  view: (h, model) =>
    PageLayout(h, {
      actions: Button(h, {
        disabled: model.busy,
        label: "Refresh",
        onClick: Message.Refresh(),
        variant: "secondary",
      }),
      body: h.div.class("board-stack").children(
        h.div.class("board-line").children(
          ...Scope.literals.map((scope) =>
            Button(h, {
              disabled: model.busy || model.scope === scope,
              label: scope === "home" ? "Home" : "Work",
              onClick: Message.Switch({ scope }),
              variant: model.scope === scope ? "primary" : "secondary",
            })
          ),
          model.selected === null
            ? null
            : Button(h, {
                disabled: model.busy,
                label: "Back to tasks",
                onClick: Message.Back(),
                variant: "secondary",
              })
        ),
        model.busy
          ? h.p.attr("role", "status").children("Updating board…")
          : null,
        model.error
          ? InlineAlert(h, {
              kind: "danger",
              reason: model.error,
              role: "alert",
            })
          : null,
        model.selected === null && model.list
          ? queue(h, model, model.list)
          : null,
        model.thread ? detail(h, model, model.thread) : null
      ),
      layout: "collection",
      title: "Agent board",
    }),
});
export const BoardPage = page.pipe(Component.provide(BoardClient));
