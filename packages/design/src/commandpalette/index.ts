import type { Html } from "effect/ui/html";
import { Dialog as KitDialog } from "effect/ui/kit";

import { searchCommands } from "./fuzzy.ts";
import type { PaletteCommand, PaletteMatch } from "./fuzzy.ts";

import "./commandpalette.css";

export { orderForOpening } from "./fuzzy.ts";
export { searchCommands } from "./fuzzy.ts";
export type { PaletteCommand } from "./fuzzy.ts";

// The palette's controls are the caller's state, both directions:
// what it renders now and the messages its surface emits. The palette
// never owns the query, the highlight, the recents, or the routes —
// picking hands the id to the page, and following the command's href
// is the page's own composition.
export interface CommandPaletteOptions<M> {
  readonly commands: readonly PaletteCommand[];
  // The highlight's index into the CURRENT results — the page holds
  // it so arrow keys and the query change can clamp it in one place.
  readonly highlighted: number;
  readonly onClose?: (() => M) | undefined;
  readonly onMove?: ((delta: number) => M) | undefined;
  readonly onPick?: ((id: string) => M) | undefined;
  readonly onQuery?: ((value: string) => M) | undefined;
  // The recents, ids newest last: the page persists them, and the
  // palette's empty state ranks them ahead of the index's order.
  readonly open: boolean;
  readonly query: string;
  readonly recent: readonly string[];
}

const RESULT_LIMIT = 12;

// The title with the scorer's bold runs applied: the spans are the
// scorer's own arithmetic, and the runs render emphasised while the
// gaps stay plain — one string, both weights.
const boldedTitle = (match: PaletteMatch): string => {
  const { bold, command } = match;
  const { title } = command;
  let text = "";
  let at = 0;
  for (const [start, end] of bold) {
    if (start > at) {
      text += title.slice(at, start);
    }
    text += title.slice(start, end);
    at = end;
  }
  if (at < title.length) {
    text += title.slice(at);
  }
  return text;
};

// The command palette (DS-31): keyboard-first over a provided index —
// the fuzzy scorer's own arithmetic, the recents ranked in the
// opening state, listbox semantics carrying the highlight so a screen
// reader hears exactly what the arrows move. Enter picks (the page
// decides what a command means), Escape closes, and the field is the
// dialog's first citizen.
export const CommandPalette = <M>(
  h: Html.H<M>,
  options: CommandPaletteOptions<M>
) => {
  if (!options.open) {
    return null;
  }
  const matches = searchCommands(options.commands, options.query);
  const results = matches
    .toSorted((left, right) => right.score - left.score)
    .slice(0, RESULT_LIMIT);
  const highlighted = Math.min(
    Math.max(0, options.highlighted),
    Math.max(0, results.length - 1)
  );
  const activeId = results[highlighted]?.command.id;
  return KitDialog(h, {
    onEmit: {
      RequestedClose: () => options.onClose?.(),
      // oxlint-disable no-empty-function -- this controlled palette remains open while mounted.
      RequestedOpen: () => {},
      Settled: () => {},
      // oxlint-enable no-empty-function
    },
    props: { modal: true, open: true },
    view: (dialog) =>
      dialog.portal(h.div.class("palette-portal"))?.children(
        dialog.backdrop(h.div.class("palette-kit-backdrop")),
        dialog.viewport(h.div.class("palette-viewport")).children(
          dialog
            .popup(h.div.class("palette-backdrop"))
            .attrs({ "aria-label": "Command palette" })
            .children(
              h.div
                .attrs({
                  "aria-activedescendant":
                    activeId === undefined
                      ? undefined
                      : `palette-result-${activeId}`,
                  "aria-controls": "palette-results",
                  "aria-expanded": "true",
                  "aria-haspopup": "listbox",
                  "aria-label": "Search commands",
                  role: "combobox",
                })
                .class("palette")
                .on("keydown", (event) => {
                  if (event.key === "ArrowDown") {
                    return options.onMove?.(1);
                  }
                  if (event.key === "ArrowUp") {
                    return options.onMove?.(-1);
                  }
                  if (event.key === "Enter") {
                    const picked = results[highlighted]?.command;
                    return picked === undefined
                      ? undefined
                      : options.onPick?.(picked.id);
                  }
                })
                .children(
                  dialog
                    .initialFocus(
                      h.input.attrs({
                        "aria-autocomplete": "list",
                        "aria-controls": "palette-results",
                        "aria-label": "Search commands",
                        placeholder: "Type a command…",
                        type: "text",
                        value: options.query,
                      })
                    )
                    .class("palette-input")
                    .on("input", ({ value }) => options.onQuery?.(value)),
                  h.p
                    .attrs({ "aria-hidden": "true" })
                    .class("palette-hint")
                    .children("↑↓ to move · Enter to run · Esc to close"),
                  results.length === 0
                    ? h.p
                        .attr("role", "status")
                        .class("palette-empty")
                        .children("No commands match.")
                    : h.ul
                        .attrs({ id: "palette-results", role: "listbox" })
                        .class("palette-results")
                        .children(
                          ...results.map((match, index) =>
                            h.li
                              .attrs({
                                "aria-selected":
                                  index === highlighted ? "true" : "false",
                                id: `palette-result-${match.command.id}`,
                                role: "option",
                              })
                              .class(
                                index === highlighted
                                  ? "palette-result palette-result-active"
                                  : "palette-result"
                              )
                              .children(
                                h.span
                                  .class(
                                    match.bold.length === 0
                                      ? ""
                                      : "palette-bold"
                                  )
                                  .children(boldedTitle(match)),
                                match.command.section === undefined
                                  ? null
                                  : h.span
                                      .attrs({ "aria-hidden": "true" })
                                      .class("palette-section")
                                      .children(match.command.section)
                              )
                          )
                        ),
                  h.p
                    .attrs({
                      "aria-atomic": "true",
                      "aria-live": "polite",
                      role: "status",
                    })
                    .class("sr-only")
                    .children(
                      `${results.length} ${results.length === 1 ? "result" : "results"}`
                    )
                )
            )
        )
      ) ?? h.div,
  });
};
