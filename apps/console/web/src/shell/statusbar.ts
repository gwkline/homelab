// The shell's status bar: the cluster's state and data age from the
// machines watch (the same query the page reads — UiRpc serves one
// entry to every watcher), the command-palette trigger, and the theme
// switch. The state word comes from the data conventions, so the bar
// can never claim fresher data than the server last reported.
import { Icon } from "@homelab/design/Icon";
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
): { data: string; word: string } => {
  if (reading.state === "live") {
    return { data: "ok", word: "live" };
  }
  if (reading.state === "reconnecting") {
    return { data: "warn", word: "reconnecting" };
  }
  if (reading.state === "denied") {
    return { data: "danger", word: "permission denied" };
  }
  if (reading.state === "down") {
    return { data: "danger", word: "down" };
  }
  return { data: "info", word: "connecting…" };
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
    return h.header
      .attrs({ "aria-label": "Cluster status" })
      .class("statusbar")
      .children(
        h.div.class("statusbar-inner").children(
          h.span
            .attrs({ "data-status": status.data })
            .class("status-pill")
            .children(
              h.span.class("status-dot").attrs({ "aria-hidden": "true" }),
              status.word
            ),
          asOf === null
            ? null
            : h.span.class("status-asof").children(`data as of ${asOf}`),
          // The command palette arrives with a later slice; the
          // trigger is placed and disabled now so the layout is
          // final — a button that did something half-built would be
          // worse than one that says what it waits for. The command
          // icon carries the keyboard hint; there is no ⌘ glyph
          // chip because the bundled font lacks that codepoint and
          // a broken glyph in the one disabled control reads as an
          // error, not a deliberate state.
          h.button
            .attrs({
              "aria-disabled": "true",
              "aria-label": "Open the command palette (not available yet)",
              class: "palette-trigger",
              disabled: "",
              title: "The command palette arrives with a later slice",
              type: "button",
            })
            .children(Icon(h, { name: "command" }), h.span.children("Palette")),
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
      );
  },
});
