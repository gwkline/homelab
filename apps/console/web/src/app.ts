import { SkipLink } from "@homelab/design/Accessibility";
// The app shell: the sidebar, the theme toggle, and the routed pages.
// The theme provider is hosted here so any depth can read and toggle it.
// Every page, route and nav entry comes from the registry — this file
// composes the shell and nothing else; a new page never edits it.
import { IconSprite } from "@homelab/design/Icon";
import { bindShortcuts } from "@homelab/design/Keyboard";
import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Html as HtmlTypes } from "effect/ui/html";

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
  PaletteMove: { count: Schema.Finite, delta: Schema.Finite },
  PalettePick: { route: AppRoute },
  PaletteQuery: { value: Schema.String },
});

const AppDef = Html.component({
  // The pages are bound children, composed by the registry: the list
  // keeps its scroll and results while a detail page is open, and the
  // detail page is keyed by machine name, so leaving it ends its pod
  // stream.
  children: ($) => ({
    ...childrenOf($.model.route, $.props.initialSavedFilters),
    palette:
      $.model.paletteOpen &&
      Component.child(CommandPaletteLazy, {
        onEmit: (event) => {
          switch (event._tag) {
            case "Closed": {
              globalThis.document
                .querySelector<HTMLButtonElement>("#console-palette-trigger")
                ?.focus();
              return AppMessage.ClosePalette();
            }
            case "Moved": {
              return AppMessage.PaletteMove({
                count: event.count,
                delta: event.delta,
              });
            }
            case "Picked": {
              return AppMessage.PalettePick({ route: event.route });
            }
            case "Queried": {
              return AppMessage.PaletteQuery({ value: event.value });
            }
            default: {
              return AppMessage.ClosePalette();
            }
          }
        },
        props: {
          highlighted: $.model.paletteHighlight,
          query: $.model.paletteQuery,
        },
      }),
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
  // The shell reads the hosted theme so a toggle re-themes the whole
  // page, not just <html>: tokens.css redefines tokens on any
  // [data-theme] element, so a stale attribute here would pin the
  // subtree to the initial theme.
  reads: { theme: Theme },
});

const Sidebar = AppDef.fragment((h, route: AppRoute) =>
  ShellSidebar(h, { entries: navEntries, route })
);

const lazyFallback = <M>(
  h: HtmlTypes.H<M>,
  state: { readonly _tag: string }
) => {
  const failed = state._tag === "Failure";
  return h.p
    .attr("role", failed ? "alert" : "status")
    .children(failed ? "Page failed. Reload." : "Opening page…");
};

const isPodRoute = (route: AppRoute): boolean =>
  route._tag === "Pods" || route._tag === "Pod";

const isReferenceRoute = (route: AppRoute): boolean =>
  route._tag === "Events" || route._tag === "Knowledge";

const openPalette = () => {
  globalThis.requestAnimationFrame(() => {
    globalThis.document
      .querySelector<HTMLInputElement>(".palette-input")
      ?.focus();
  });
  return AppMessage.OpenPalette();
};

const ReferencePage = AppDef.fragment((h, route: AppRoute) => {
  if (route._tag === "Events") {
    return h.children.events({ fallback: (state) => lazyFallback(h, state) });
  }
  if (route._tag === "Knowledge") {
    return h.children.knowledge({
      fallback: (state) => lazyFallback(h, state),
    });
  }
  return null;
});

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
    PaletteMove: ($, { count, delta }) =>
      $.evolve({
        paletteHighlight:
          count === 0 ? 0 : ($.model.paletteHighlight + delta + count) % count,
      }),
    PalettePick: ($, { route }) =>
      $.run(Router.push(AppRoute, route).pipe(Command.asNoop)),
    PaletteQuery: ($, { value }) =>
      $.evolve({ paletteHighlight: 0, paletteQuery: value }),
  },
  view: (h, model) =>
    h.div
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
        model.paletteOpen
          ? h.children.palette({
              fallback: () =>
                h.p.attr("role", "status").children("Opening search…"),
            })
          : null
      ),
});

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
  if (model.route._tag === "Machines") {
    return h.children.list({
      fallback: (state) => lazyFallback(h, state),
    });
  }
  if (model.route._tag === "Gallery") {
    return h.children.gallery({
      fallback: (state) => lazyFallback(h, state),
    });
  }
  if (model.route._tag === "Issues") {
    return h.children.issues({
      fallback: (state) => lazyFallback(h, state),
    });
  }
  if (isReferenceRoute(model.route)) {
    return ReferencePage(h, model.route);
  }
  if (model.route._tag.startsWith("Job")) {
    return h.children.jobs({ fallback: (state) => lazyFallback(h, state) });
  }
  if (isPodRoute(model.route)) {
    return h.children.pods({
      fallback: () => h.p.attr("role", "status").children("Opening pods…"),
    });
  }
  if (model.route._tag.startsWith("Namespace")) {
    return h.children.ns({
      fallback: (state) => lazyFallback(h, state),
    });
  }
  if (model.route._tag === "Storage") {
    return h.children.storage({
      fallback: (state) => lazyFallback(h, state),
    });
  }
  if (model.route._tag === "Workloads") {
    return h.children.workloads({
      fallback: () => h.p.attr("role", "status").children("Opening workloads…"),
    });
  }
  if (model.route._tag === "Services" || model.route._tag === "Service") {
    return h.children.services({
      fallback: (state) =>
        state._tag === "Failure"
          ? h.p
              .attrs({ role: "alert" })
              .children("Services page could not load. Reload to try again.")
          : h.p.attrs({ role: "status" }).children("Opening services…"),
    });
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

const CommandPaletteLazy = Component.lazy("CommandPalette", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded palette.
  import("./shell/command-palette.ts").then(
    (module) => module.CommandPaletteLive
  )
);

// Theme takes a required prop, so it is listed with the host's props
// mapped onto it — the auth example's Session pattern.
export const App = Component.provide(AppNoDeps, [
  { props: (host) => ({ theme: host.initialTheme }), provider: Theme },
  ThemeLayers,
]);
