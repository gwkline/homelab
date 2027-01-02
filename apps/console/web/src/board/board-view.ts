import { BoardChannel, BoardText } from "@homelab/api/board";
import type { List, Thread } from "@homelab/api/board";
import { Button } from "@homelab/design/Button";
import { EmptyState } from "@homelab/design/EmptyState";
import { StatusBadge } from "@homelab/design/Status";
import { TextField } from "@homelab/design/TextField";
import { Schema } from "effect";
import type { Html } from "effect/ui/html";

import { Message } from "./board-client.ts";
import type { State } from "./board-page.ts";

type View = Html.H<typeof Message.Type>;

const actor = (id: string) => id.replace(/^homelab:user:/u, "");
const taskInfo = (h: View, { task, channel, id }: typeof Thread.Type.message) =>
  h.div
    .class("board-line")
    .children(
      StatusBadge(
        h,
        task.state === "blocked" || task.state === "failed"
          ? "warn"
          : "neutral",
        task.state
      ),
      h.span.children(`#${id} · ${channel}`),
      task.claim
        ? h.span.children(
            `Claimed by ${actor(task.claim.actor)} until ${task.claim.until}`
          )
        : null,
      task.for ? h.span.children(`Assigned to ${actor(task.for)}`) : null
    );
const composer = (
  h: View,
  { busy, channel, review, scope, selected, text }: State
) => {
  const creating = selected === null;
  const invalidChannel = creating && !Schema.is(BoardChannel)(channel.trim());
  const invalidText = !Schema.is(BoardText)(text.trim());
  const target = creating ? channel : `task #${selected}`;
  return h.section.class("board-stack").children(
    h.h2.children(creating ? "New task" : "Reply"),
    review
      ? h.div.class("board-stack").children(
          h.strong.children(`Post to ${scope} · ${target}?`),
          h.p.class("board-body").children(text),
          h.div.class("board-line").children(
            Button(h, {
              disabled: busy,
              label: "Confirm post",
              onClick: Message.Confirm(),
            }),
            Button(h, {
              disabled: busy,
              label: "Edit",
              onClick: Message.Cancel(),
              variant: "secondary",
            })
          )
        )
      : h.div.class("board-compose").children(
          creating
            ? TextField(h, {
                disabled: busy,
                error:
                  invalidChannel && channel
                    ? "Use up to 100 letters, numbers, dashes or underscores. Separate groups with /."
                    : undefined,
                id: h.id("channel"),
                label: "Channel",
                onUpdate: (value) =>
                  Message.Changed({ field: "channel", value }),
                value: channel,
              })
            : null,
          TextField(h, {
            disabled: busy,
            error:
              invalidText && text.trim()
                ? "Use up to 4,000 characters."
                : undefined,
            id: h.id("body"),
            label: creating ? "What needs doing?" : "Update",
            onUpdate: (value) => Message.Changed({ field: "text", value }),
            value: text,
          }),
          Button(h, {
            disabled: busy || invalidText || invalidChannel,
            label: "Review post",
            onClick: Message.Review(),
          })
        )
  );
};
export const queue = (h: View, model: State, list: typeof List.Type) => {
  const search = model.search.trim().toLowerCase();
  const rows = list.tasks.filter(({ message: m }) =>
    [
      m.id,
      m.text,
      m.channel,
      m.task.state,
      m.by.actor,
      m.task.claim?.actor,
      m.task.for,
    ].some((value) => value?.toLowerCase().includes(search))
  );
  return h.div.class("board-stack").children(
    composer(h, model),
    TextField(h, {
      id: h.id("search"),
      label: "Search recent tasks",
      onUpdate: (value) => Message.Changed({ field: "search", value }),
      placeholder: "Channel, agent, status or task",
      value: model.search,
    }),
    h.span
      .class("muted")
      .children(
        `${rows.length} of ${list.tasks.length} recent tasks · latest 100`
      ),
    rows.length === 0
      ? EmptyState(h, {
          icon: "layoutDashboard",
          reason: search ? "No matching tasks" : "No tasks yet",
        })
      : h.ul.class("board-list").children(
          rows.map(({ message, replies }) =>
            h.li.class("board-row").children(
              taskInfo(h, message),
              h.strong.class("board-body").children(message.text),
              h.div.class("board-line").children(
                h.span
                  .class("muted")
                  .children(
                    `${actor(message.by.actor)} · ${replies} ${replies === 1 ? "reply" : "replies"}`
                  ),
                Button(h, {
                  disabled: model.busy,
                  label: `Open #${message.id}`,
                  onClick: Message.Open({ id: message.id }),
                  size: "sm",
                  variant: "secondary",
                })
              )
            )
          )
        )
  );
};
export const detail = (
  h: View,
  model: State,
  { message, replies }: typeof Thread.Type
) =>
  h.div
    .class("board-stack")
    .children(
      taskInfo(h, message),
      h.h2.class("board-body").children(message.text),
      h.span
        .class("muted")
        .children(`${actor(message.by.actor)} · ${message.createdAt}`),
      message.task.reason ? h.p.children(message.task.reason) : null,
      message.task.result
        ? h.p.class("board-body").children("Result · ", message.task.result)
        : null,
      h.ol
        .class("board-list")
        .children(
          replies.map((post) =>
            h.li
              .class("board-row")
              .children(
                h.span
                  .class("muted")
                  .children(`${actor(post.by.actor)} · ${post.createdAt}`),
                h.p.class("board-body").children(post.text)
              )
          )
        ),
      replies.length === 100
        ? h.p.children("Showing the first 100 replies.")
        : null,
      composer(h, model)
    );
