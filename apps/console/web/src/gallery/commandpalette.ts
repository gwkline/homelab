import { CommandPalette } from "@homelab/design/CommandPalette";
import type { PaletteCommand } from "@homelab/design/CommandPalette";
// The command palette's gallery entry (DS-31): an interactive child,
// like the keyboard layer's — the palette's query and highlight are
// the demo's own model, so the specimen is typed end to end: the
// field, the arrows, Enter picking with the picked id named on the
// page, Escape closing.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GalleryHeading } from "./heading.ts";

const commands: readonly PaletteCommand[] = [
  { id: "machines", section: "Navigate", title: "Machines" },
  {
    id: "pods",
    keywords: ["workloads", "containers"],
    section: "Navigate",
    title: "Pods",
  },
  { id: "volumes", section: "Navigate", title: "Volumes" },
  { id: "logs", section: "Navigate", title: "Logs" },
  { id: "deploy", section: "Factory", title: "Dispatch a run" },
];

export const CommandPaletteMessage = UiSchema.TaggedEnum({
  ChangedDemoQuery: { value: Schema.String },
  ClosedDemo: {},
  MovedDemoSelection: { delta: Schema.Finite },
  PickedDemoCommand: { id: Schema.String },
  ToggledDemoOpen: {},
});

export const CommandPaletteGallery = Html.component({
  message: CommandPaletteMessage,
  model: Schema.Struct({
    highlighted: Schema.Finite,
    open: Schema.Boolean,
    picked: Schema.NullOr(Schema.String),
    query: Schema.String,
  }),
  name: "CommandPaletteGallery",
}).make({
  init: () => ({ highlighted: 0, open: false, picked: null, query: "" }),
  update: {
    ChangedDemoQuery: ($, { value }) =>
      $.evolve({ highlighted: 0, query: value }),
    ClosedDemo: ($) => $.evolve({ open: false }),
    MovedDemoSelection: ($, { delta }) =>
      $.evolve({
        highlighted: (current) => Math.max(0, current + delta),
      }),
    PickedDemoCommand: ($, { id }) => $.evolve({ picked: id }),
    ToggledDemoOpen: ($) => $.evolve({ open: !$.model.open }),
  },
  view: (h, model) =>
    h.section
      .attrs({ "aria-label": "CommandPalette" })
      .class("panel")
      .children(
        GalleryHeading(h, "CommandPalette"),
        h.div.class("panel-body palette-demo").children(
          h.p
            .class("muted")
            .children(
              "The palette over its own index, recents ranked ahead. Type, move with the arrows, run with Enter."
            ),
          model.open
            ? CommandPalette(h, {
                commands,
                highlighted: model.highlighted,
                onClose: () => CommandPaletteMessage.ClosedDemo(),
                onMove: (delta) =>
                  CommandPaletteMessage.MovedDemoSelection({ delta }),
                onPick: (id) => CommandPaletteMessage.PickedDemoCommand({ id }),
                onQuery: (value) =>
                  CommandPaletteMessage.ChangedDemoQuery({ value }),
                open: true,
                query: model.query,
                recent: ["logs", "machines"],
              })
            : null,
          h.p
            .class("muted")
            .children(
              model.picked === null
                ? "Nothing picked yet."
                : `Last picked: ${model.picked}.`
            ),
          h.button
            .attrs({ type: "button" })
            .class(
              "button",
              "button-secondary",
              "button-sm",
              "palette-demo-toggle"
            )
            .on("click", CommandPaletteMessage.ToggledDemoOpen())
            .children(
              model.open ? "Close the demo palette" : "Open the demo palette"
            )
        )
      ),
});
