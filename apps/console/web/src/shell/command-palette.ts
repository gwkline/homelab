import { CommandPalette, searchCommands } from "@homelab/design/CommandPalette";
import { Layer, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { WatchMachines } from "../machines/queries.ts";
import { NamespacesClientLive } from "../namespaces/namespaces-client.ts";
import { WatchNamespaces } from "../namespaces/queries.ts";
import { PodsQueries, WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { commandListOf, routeOfCommand } from "./command-index.ts";

const PaletteMessages = UiSchema.TaggedEnum({
  Closed: {},
  Moved: { count: Schema.Finite, delta: Schema.Finite },
  Picked: { id: Schema.String },
  Queried: { value: Schema.String },
});
const PaletteEvents = UiSchema.TaggedEnum({
  Closed: {},
  Moved: { count: Schema.Finite, delta: Schema.Finite },
  Picked: { route: AppRoute },
  Queried: { value: Schema.String },
});

const Palette = Html.component({
  events: PaletteEvents,
  message: PaletteMessages,
  model: Schema.Null,
  name: "ShellCommandPalette",
  props: Schema.Struct({
    highlighted: Schema.Finite,
    query: Schema.String,
  }),
  queries: {
    machines: { args: () => ({}), query: WatchMachines },
    namespaces: { args: () => ({}), query: WatchNamespaces },
    pods: { args: () => ({}), query: WatchPods },
  },
}).make({
  init: () => null,
  update: {
    Closed: ($) => $.emit(PaletteEvents.Closed()),
    Moved: ($, { count, delta }) =>
      $.emit(PaletteEvents.Moved({ count, delta })),
    Picked: ($, { id }) => {
      const route = routeOfCommand(id);
      return route === undefined
        ? $.set($.model)
        : $.emit(PaletteEvents.Picked({ route }));
    },
    Queried: ($, { value }) => $.emit(PaletteEvents.Queried({ value })),
  },
  view: (h) => {
    const commands = commandListOf(
      readStream(h.queries.machines).data?.machines,
      readStream(h.queries.pods).data?.pods,
      readStream(h.queries.namespaces).data?.namespaces
    );
    const count = searchCommands(commands, h.props.query).slice(0, 12).length;
    return (
      CommandPalette(h, {
        commands,
        highlighted: h.props.highlighted,
        onClose: () => PaletteMessages.Closed(),
        onMove: (delta) => PaletteMessages.Moved({ count, delta }),
        onPick: (id) => PaletteMessages.Picked({ id }),
        onQuery: (value) => PaletteMessages.Queried({ value }),
        open: true,
        query: h.props.query,
        recent: [],
      }) ?? h.div
    );
  },
});

export const CommandPaletteLive = Component.provide(Palette, [
  PodsQueries,
  WatchNamespaces.layer.pipe(Layer.provide(NamespacesClientLive)),
]);
