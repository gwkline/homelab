import { SkipLink } from "@homelab/design/Accessibility";
import { Icon, IconSprite } from "@homelab/design/Icon";
import { bindShortcuts } from "@homelab/design/Keyboard";
import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Html as HtmlTypes } from "effect/ui/html";

import { MachineSavedFilter } from "./machines/saved-filter-decode.ts";
import { childrenOf, navEntries } from "./registry/index.ts";
import { AppRoute } from "./registry/routes.ts";
import { focusMobileMenuToggle, ShellSidebar } from "./shell/sidebar.ts";
import { ShellStatusbar } from "./shell/statusbar.ts";
import { Theme, ThemeLayers, ThemeKind } from "./theme.ts";

import "./shell/shell.css";

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  CloseMobileMenu: {},
  ClosePalette: {},
  OpenPalette: {},
  PaletteMove: { count: Schema.Finite, delta: Schema.Finite },
  PalettePick: { route: AppRoute },
  PaletteQuery: { value: Schema.String },
  ToggleMobileMenu: {},
});

const AppDef = Html.component({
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
    mobileMenuOpen: Schema.Boolean,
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
  // The shell owns the theme scope so every routed page updates together.
  reads: { theme: Theme },
});

const Sidebar = AppDef.fragment((h, route: AppRoute, expanded: boolean) =>
  ShellSidebar(h, {
    entries: navEntries,
    expanded,
    onNavigate: closeMobileMenu,
    route,
  })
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

const openPalette = () => {
  globalThis.requestAnimationFrame(() => {
    globalThis.document
      .querySelector<HTMLInputElement>(".palette-input")
      ?.focus();
  });
  return AppMessage.OpenPalette();
};

const closeMobileMenu = () => {
  focusMobileMenuToggle();
  return AppMessage.CloseMobileMenu();
};

const ShellHeader = AppDef.fragment(
  (h, model: { readonly mobileMenuOpen: boolean }) =>
    h.div.class("console-header").children(
      h.button
        .attrs({
          "aria-keyshortcuts": "Meta+K Control+K",
          id: "console-palette-trigger",
          type: "button",
        })
        .class("palette-trigger")
        .on("click", openPalette)
        .children(
          Icon(h, { name: "search" }),
          h.span.children("Search"),
          h.kbd.children("⌘/Ctrl K")
        ),
      h.children.statusbar(),
      h.button
        .class("mobile-menu-toggle")
        .attrs({
          "aria-controls": "console-navigation",
          "aria-expanded": `${model.mobileMenuOpen}`,
          type: "button",
        })
        .on("click", AppMessage.ToggleMobileMenu())
        .children(model.mobileMenuOpen ? "Close" : "Menu")
    )
);

const AppNoDeps = AppDef.make({
  init: ($) => ({
    mobileMenuOpen: false,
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
    ChangedRoute: ($, { route }) =>
      $.evolve({ mobileMenuOpen: false, paletteOpen: false, route }),
    CloseMobileMenu: ($) => $.evolve({ mobileMenuOpen: false }),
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
    ToggleMobileMenu: ($) =>
      $.evolve({ mobileMenuOpen: !$.model.mobileMenuOpen }),
  },
  view: (h, model) =>
    h.div
      .class("shell")
      .attrs({ "data-theme": h.reads.theme })
      .on("keydown", (event) =>
        event.key === "Escape" && model.mobileMenuOpen
          ? closeMobileMenu()
          : undefined
      )
      .children(
        IconSprite(h),
        SkipLink(h),
        Sidebar(h, model.route, model.mobileMenuOpen),
        h.div
          .class("main-col")
          .children(
            ShellHeader(h, model),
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
  if (model.route._tag === "Events") {
    return h.children.events({ fallback: (state) => lazyFallback(h, state) });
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

export const App = Component.provide(AppNoDeps, [
  { props: (host) => ({ theme: host.initialTheme }), provider: Theme },
  ThemeLayers,
]);
