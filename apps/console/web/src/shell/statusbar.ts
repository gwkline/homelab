// The shell's status bar: the cluster's state and data age from the
// machines watch (the same query the page reads — UiRpc serves one
// entry to every watcher), and the theme
// switch. The state word comes from the data conventions, so the bar
// can never claim fresher data than the server last reported.
import { Icon } from "@homelab/design/Icon";
import { Status } from "@homelab/design/Status";
import type { StatusKind } from "@homelab/design/Status";
import { Schema } from "effect";
import { Html } from "effect/ui/html";

import type { Reading } from "../data/reading.ts";
import { readStream } from "../data/reading.ts";
import { WatchMachines } from "../machines/queries.ts";
import { Theme, ThemeMessage } from "../theme.ts";

// The status vocabulary the bar renders, with the colour each state
// wears. Colour never carries the state alone — the word does.
const statusOf = (
  reading: Reading<unknown>
): { data: StatusKind; word: string } => {
  if (reading.state === "live") {
    return { data: "ok", word: "Live" };
  }
  if (reading.state === "unconfirmed") {
    return { data: "info", word: "Not confirmed live" };
  }
  if (reading.state === "reconnecting") {
    return { data: "warn", word: "Reconnecting" };
  }
  if (reading.state === "denied") {
    return { data: "danger", word: "No access" };
  }
  if (reading.state === "down") {
    return { data: "danger", word: "Offline" };
  }
  return { data: "info", word: "Connecting" };
};

const clockOf = (iso: string | null): string | null =>
  iso === null
    ? null
    : new Date(iso).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });

export const ShellStatusbar = Html.component({
  message: ThemeMessage,
  model: Schema.Null,
  name: "ShellStatusbar",
  queries: {
    machines: { args: () => ({}), query: WatchMachines },
  },
  reads: { theme: Theme },
}).make({
  init: () => null,
  update: ($, message) => $.send(Theme, message),
  view: (h) => {
    const reading = readStream(h.queries.machines);
    const status = statusOf(reading);
    const asOf = clockOf(reading.asOf);
    const timeLabel =
      reading.state === "live" || reading.state === "unconfirmed"
        ? "Updated"
        : "Last known";
    const timestamp = asOf === null ? null : `${timeLabel} ${asOf}`;
    return h.div
      .attrs({ "aria-label": "Machine feed status", role: "group" })
      .class("statusbar")
      .children(
        h.div.class("statusbar-inner").children(
          h.span
            .class("connection-label")
            .attrs({
              role: "status",
              title:
                timestamp === null ? undefined : `Machine feed · ${timestamp}`,
            })
            .children(
              h.span.class("sr-only").children("Machine feed: "),
              Status(h, status.data, status.word),
              timestamp === null
                ? null
                : h.span
                    .class(
                      reading.state === "live" ? "sr-only" : "status-last-known"
                    )
                    .children(` ${timestamp}`)
            ),
          h.div.class("statusbar-actions").children(
            h.button
              .attrs({
                "aria-label": `Switch to ${h.reads.theme === "light" ? "dark" : "light"} theme`,
                "aria-pressed": `${h.reads.theme === "dark"}`,
                class: "theme-toggle",
                type: "button",
              })
              .on("click", ThemeMessage.PressedThemeToggle())
              .children(
                Icon(h, { name: h.reads.theme === "dark" ? "sun" : "moon" }),
                h.span.children(h.reads.theme === "light" ? "Dark" : "Light")
              )
          )
        )
      );
  },
});
