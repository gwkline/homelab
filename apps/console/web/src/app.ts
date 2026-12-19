import { SkipLink } from "@homelab/design/Accessibility";
import { IconSprite } from "@homelab/design/Icon";
import { bindShortcuts } from "@homelab/design/Keyboard";
import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { MachineSavedFilter } from "./machines/saved-filter-decode.ts";
import { childrenOf, navEntries } from "./registry/index.ts";
import { AppRoute } from "./registry/routes.ts";
import { lazyFallback } from "./shell/lazy-fallback.ts";
import { MissingPage } from "./shell/missing-page.ts";
import {
  afterScheduledFocus,
  focusPaletteInput,
  isPodRoute,
  isReferenceRoute,
} from "./shell/route-helpers.ts";
import { SearchTrigger } from "./shell/search-trigger.ts";
import {
  focusMobileMenuClose,
  focusMobileMenuToggle,
  MobileMenuBackdrop,
  MobileMenuToggle,
  ShellSidebar,
} from "./shell/sidebar.ts";
import { ShellStatusbar } from "./shell/statusbar.ts";
import { Theme, ThemeLayers, ThemeKind } from "./theme.ts";

import "./shell/shell.css";

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  CloseMobileMenu: {},
  ClosePalette: {},
  OpenPalette: { recovery: Schema.Boolean },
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
                .querySelector<HTMLButtonElement>(
                  $.model.recovery
                    ? "#recovery-search"
                    : "#console-palette-trigger"
                )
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
    recovery: Schema.Boolean,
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
    onClose: closeMobileMenu,
    onNavigate: closeMobileMenu,
    route,
  })
);

const openPalette = afterScheduledFocus(focusPaletteInput, () =>
  AppMessage.OpenPalette({ recovery: false })
);
const openRecoverySearch = afterScheduledFocus(focusPaletteInput, () =>
  AppMessage.OpenPalette({ recovery: true })
);
const closeMobileMenu = afterScheduledFocus(
  focusMobileMenuToggle,
  AppMessage.CloseMobileMenu
);
const openMobileMenu = afterScheduledFocus(
  focusMobileMenuClose,
  AppMessage.ToggleMobileMenu
);

const ShellHeader = AppDef.fragment(
  (h, model: { readonly mobileMenuOpen: boolean }) =>
    h.div.class("console-header").children(
      MobileMenuToggle(h, {
        expanded: model.mobileMenuOpen,
        onClose: closeMobileMenu,
        onOpen: openMobileMenu,
      }),
      SearchTrigger(h, openPalette),
      h.children.statusbar()
    )
);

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
    mobileMenuOpen: false,
    paletteHighlight: 0,
    paletteOpen: false,
    paletteQuery: "",
    recovery: false,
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
    OpenPalette: ($, { recovery }) =>
      $.evolve({
        paletteHighlight: 0,
        paletteOpen: true,
        paletteQuery: "",
        recovery,
      }),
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
        model.mobileMenuOpen ? MobileMenuBackdrop(h, closeMobileMenu) : null,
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
      fallback: () => h.p.attr("role", "status").children("Opening apps…"),
    });
  }
  if (model.route._tag === "Services" || model.route._tag === "Service") {
    return h.children.services({
      fallback: (state) => lazyFallback(h, state),
    });
  }
  if (model.route._tag === "NotFound") {
    return MissingPage(h, openRecoverySearch);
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
