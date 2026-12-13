import { SkipLink } from "@homelab/design/Accessibility";
import { CommandPalette, searchCommands } from "@homelab/design/CommandPalette";
import type { PaletteCommand } from "@homelab/design/CommandPalette";
// The app shell: the sidebar, the theme toggle, and the routed pages.
// The theme provider is hosted here so any depth can read and toggle it.
// Every page, route and nav entry comes from the registry — this file
// composes the shell and nothing else; a new page never edits it.
import { IconSprite } from "@homelab/design/Icon";
import { bindShortcuts } from "@homelab/design/Keyboard";
import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { readStream } from "./data/reading.ts";
import { WatchMachines } from "./machines/queries.ts";
import { MachineSavedFilter } from "./machines/saved-filter-decode.ts";
import { childrenOf, navEntries } from "./registry/index.ts";
import { AppRoute } from "./registry/routes.ts";
import { ShellSidebar } from "./shell/sidebar.ts";
import { ShellStatusbar } from "./shell/statusbar.ts";
import { Theme, ThemeLayers, ThemeKind } from "./theme.ts";

import "./shell/shell.css";

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClosePalette: {},
  OpenPalette: {},
  PaletteMove: { delta: Schema.Finite },
  PalettePick: { id: Schema.String },
  PaletteQuery: { value: Schema.String },
});

const AppDef = Html.component({
  // The pages are bound children, composed by the registry: the list
  // keeps its scroll and results while a detail page is open, and the
  // detail page is keyed by machine name, so leaving it ends its pod
  // stream.
  children: ($) => ({
    ...childrenOf($.model.route, $.props.initialSavedFilters),
    statusbar: Component.child(ShellStatusbar, {}),
  }),
  message: AppMessage,
  model: Schema.Struct({
    paletteHighlight: Schema.Finite,
    paletteOpen: Schema.Boolean,
    paletteQuery: Schema.String,
    route: AppRoute,
  }),
  name: "App",
  props: Schema.Struct({
    initialSavedFilters: Schema.Array(MachineSavedFilter),
    initialTheme: ThemeKind,
    route: AppRoute,
  }),
  queries: { machines: { args: () => ({}), query: WatchMachines } },
  // The shell reads the hosted theme so a toggle re-themes the whole
  // page, not just <html>: tokens.css redefines tokens on any
  // [data-theme] element, so a stale attribute here would pin the
  // subtree to the initial theme.
  reads: { theme: Theme },
});

const Sidebar = AppDef.fragment((h, route: AppRoute) =>
  ShellSidebar(h, { entries: navEntries, route })
);

const openPalette = () => {
  globalThis.requestAnimationFrame(() => {
    globalThis.document
      .querySelector<HTMLInputElement>(".palette-input")
      ?.focus();
  });
  return AppMessage.OpenPalette();
};

const AppNoDeps = AppDef.make({
  init: ($) => ({
    paletteHighlight: 0,
    paletteOpen: false,
    paletteQuery: "",
    route: $.props.route,
  }),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) =>
      AppMessage.ChangedRoute({ route })
    ),
    bindShortcuts(
      [{ description: "Open command palette", key: "mod k" }],
      openPalette
    ),
  ],
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ paletteOpen: false, route }),
    ClosePalette: ($) => $.evolve({ paletteOpen: false }),
    OpenPalette: ($) =>
      $.evolve({ paletteHighlight: 0, paletteOpen: true, paletteQuery: "" }),
    PaletteMove: ($, { delta }) => {
      const commands = commandListOf(
        readStream($.queries.machines).data?.machines
      );
      const matches = searchCommands(commands, $.model.paletteQuery);
      const count = matches.slice(0, 12).length;
      return $.evolve({
        paletteHighlight:
          count === 0 ? 0 : ($.model.paletteHighlight + delta + count) % count,
      });
    },
    PalettePick: ($, { id }) => {
      const route = routeOfCommand(id);
      if (route === undefined) {
        return $.evolve({ paletteOpen: false });
      }
      return $.run(Router.push(AppRoute, route).pipe(Command.asNoop));
    },
    PaletteQuery: ($, { value }) =>
      $.evolve({ paletteHighlight: 0, paletteQuery: value }),
  },
  view: (h, model) => {
    const commands = commandListOf(
      readStream(h.queries.machines).data?.machines
    );
    return h.div
      .class("shell")
      .attrs({ "data-theme": h.reads.theme })
      .children(
        IconSprite(h),
        SkipLink(h),
        Sidebar(h, model.route),
        h.div.class("main-col").children(
          h.button
            .attrs({
              "aria-keyshortcuts": "Meta+K Control+K",
              id: "console-palette-trigger",
              type: "button",
            })
            .class("palette-trigger")
            .on("click", openPalette)
            .children("Search", h.kbd.children("⌘/Ctrl K")),
          h.children.statusbar(),
          h.main
            .attrs({ id: "main", tabindex: "0" })
            .class("main")
            .children(pageFor(h, model))
        ),
        CommandPalette(h, {
          commands,
          highlighted: model.paletteHighlight,
          onClose: () => {
            globalThis.document
              .querySelector<HTMLButtonElement>("#console-palette-trigger")
              ?.focus();
            return AppMessage.ClosePalette();
          },
          onMove: (delta) => AppMessage.PaletteMove({ delta }),
          onPick: (id) => AppMessage.PalettePick({ id }),
          onQuery: (value) => AppMessage.PaletteQuery({ value }),
          open: model.paletteOpen,
          query: model.paletteQuery,
          recent: [],
        })
      );
  },
});

const routeOfCommand = (id: string): AppRoute | undefined => {
  if (id === "route:overview") {
    return AppRoute.Overview({});
  }
  if (id === "route:machines") {
    return AppRoute.Machines({});
  }
  if (id === "route:gallery") {
    return AppRoute.Gallery({});
  }
  if (id === "route:pods") {
    return AppRoute.Pods({});
  }
  if (id.startsWith("machine:")) {
    return AppRoute.Machine({ params: { name: id.slice("machine:".length) } });
  }
  return undefined;
};

const commandListOf = (
  machines: readonly { readonly name: string }[] | undefined
): readonly PaletteCommand[] => [
  { id: "route:overview", section: "Navigate", title: "Overview" },
  { id: "route:machines", section: "Navigate", title: "Machines" },
  { id: "route:gallery", section: "Navigate", title: "Design Gallery" },
  {
    id: "route:pods",
    keywords: ["kubernetes", "workloads"],
    section: "Navigate",
    title: "Pods",
  },
  ...(machines ?? []).map((machine) => ({
    id: `machine:${machine.name}`,
    keywords: ["machine", "node", "server", "detail"],
    section: "Machines",
    title: machine.name,
  })),
];

// The route picks the placed child; the nested branches name themselves.
const pageFor = AppDef.fragment((h, model: { route: AppRoute }) => {
  if (model.route._tag === "Overview") {
    return h.children.overview();
  }
  if (model.route._tag === "Machine") {
    return h.children.detail({
      fallback: () => h.p.attr("role", "status").children("Opening machine…"),
    });
  }
  if (model.route._tag === "Gallery") {
    return h.children.gallery({
      fallback: (state) =>
        state._tag === "Failure"
          ? h.p
              .attr("role", "alert")
              .children(
                "The design gallery could not load. Reload the page to try again."
              )
          : h.p.attr("role", "status").children("Opening the design gallery…"),
    });
  }
  if (model.route._tag === "Pods" || model.route._tag === "Pod") {
    return h.children.pods({
      fallback: () => h.p.attr("role", "status").children("Opening pods…"),
    });
  }
  if (model.route._tag === "Namespaces" || model.route._tag === "Namespace") {
    return h.children.namespaces();
  }
  if (model.route._tag === "NotFound") {
    return h.section.class("page").children(
      h.h1.class("page-title").children("Not found"),
      h.a
        .attr("href", navEntries[0]?.href() ?? "/")
        .class("back-link")
        .children(navEntries[0]?.label ?? "home")
    );
  }
  return h.children.list();
});

// Theme takes a required prop, so it is listed with the host's props
// mapped onto it — the auth example's Session pattern.
export const App = Component.provide(AppNoDeps, [
  { props: (host) => ({ theme: host.initialTheme }), provider: Theme },
  ThemeLayers,
]);
