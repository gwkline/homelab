import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { Panel } from "@homelab/design/Panel";
import { StatusBadge } from "@homelab/design/Status";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  PanelState,
  panelNotice,
  readPrivate,
  sendPrivate,
} from "./panel-request.ts";

const inbox = "/api/personal-reminders/inbox";
const Delivery = Schema.Literals([
  "queued",
  "accepted",
  "received",
  "read",
  "unknown",
]);
const Item = Schema.Struct({
  eventKey: Schema.NonEmptyString,
  opaqueRef: Schema.String,
  state: Delivery,
});
const Inbox = Schema.Struct({
  items: Schema.Array(Item),
  optedOut: Schema.Boolean,
});
const Reading = Schema.Struct({
  data: Schema.NullOr(Inbox),
  state: PanelState,
});
const Action = Schema.Struct({
  eventKey: Schema.String,
  kind: Schema.Literals(["receipt", "read"]),
});
const Message = UiSchema.TaggedEnum({
  Acknowledge: { action: Action },
  Loaded: { reading: Reading },
  Refresh: {},
});

const loadInbox = sendPrivate(HttpClientRequest.get(inbox));
class ReminderRequest extends Command.Service<ReminderRequest>()(
  "personal/ReminderRequest",
  { args: { action: Schema.NullOr(Action) }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ action }) =>
          readPrivate(
            Inbox,
            action === null
              ? loadInbox
              : sendPrivate(
                  HttpClientRequest.post(
                    `${inbox}/${encodeURIComponent(action.eventKey)}/${action.kind}`
                  )
                ).pipe(
                  Effect.flatMap((response) =>
                    response.status === 200
                      ? loadInbox
                      : Effect.succeed(response)
                  )
                )
          ).pipe(
            Effect.map((reading) => Message.Loaded({ reading })),
            Effect.provideService(HttpClient.HttpClient, client)
          )
    )
  );
}

const tone = {
  accepted: "info",
  queued: "neutral",
  read: "ok",
  received: "ok",
  unknown: "unknown",
} as const;
const reminderRow = (
  h: Html.H<typeof Message.Type>,
  { eventKey, opaqueRef, state }: typeof Item.Type
) =>
  h.li
    .key(eventKey)
    .class("personal-item")
    .children(
      h.div
        .class("personal-meta")
        .children(
          h.code.children(opaqueRef),
          h.code.children(eventKey),
          StatusBadge(h, tone[state], state)
        ),
      h.div.class("personal-actions").children(
        state === "received" || state === "read"
          ? null
          : Button(h, {
              label: "Confirm receipt",
              onClick: Message.Acknowledge({
                action: { eventKey, kind: "receipt" },
              }),
              variant: "secondary",
            }),
        state === "read"
          ? null
          : Button(h, {
              label: "Mark read",
              onClick: Message.Acknowledge({
                action: { eventKey, kind: "read" },
              }),
              variant: "secondary",
            })
      )
    );

const loading = { data: null, state: "loading" } as const;

const inboxContent = (
  h: Html.H<typeof Message.Type>,
  { data, state }: typeof Reading.Type
) => {
  if (data === null || data.optedOut) {
    return panelNotice(
      h,
      data?.optedOut === true ? "disabled" : state,
      "Reminder inbox"
    );
  }
  return data.items.length === 0
    ? EmptyState(h, {
        icon: "messageSquare",
        reason: "No reminders in the inbox",
      })
    : h.ul
        .class("personal-items")
        .children(data.items.map((item) => reminderRow(h, item)));
};

export const ReminderPanel = Html.component({
  message: Message,
  model: Reading,
  name: "PersonalReminderPanel",
})
  .make({
    init: ($) => $.set(loading).run(ReminderRequest.make({ action: null })),
    update: {
      Acknowledge: ($, { action }) =>
        $.model.state === "ready" && $.model.data?.optedOut === false
          ? $.set(loading).run(ReminderRequest.make({ action }))
          : $.model,
      Loaded: ($, { reading }) => $.set(reading),
      Refresh: ($) =>
        $.model.state === "loading"
          ? $.model
          : $.set(loading).run(ReminderRequest.make({ action: null })),
    },
    view: (h, { data, state }) =>
      Panel(h, {
        actions: Button(h, {
          disabled: state === "loading",
          label: "Refresh inbox",
          onClick: Message.Refresh(),
          variant: "secondary",
        }),
        children: inboxContent(h, { data, state }),
        title: "Reminder inbox",
      }),
  })
  .pipe(
    Component.provide(
      ReminderRequest.layer.pipe(Layer.provide(FetchHttpClient.layer))
    )
  );
