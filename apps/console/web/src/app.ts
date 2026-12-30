import { ConsoleAction } from "@homelab/api/console-action";
import { IconSprite } from "@homelab/design/Icon";
import { bindShortcuts } from "@homelab/design/Keyboard";
import { Schema } from "effect";
import { Component, Router } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppMessage } from "./app-message.ts";
import { readStream } from "./data/reading.ts";
import { galleryEnabled } from "./gallery/enabled.ts";
import { LazyActionControls } from "./lazy-action-controls.ts";
import { MachineSavedFilter } from "./machines/saved-filter-decode.ts";
import { WatchPods } from "./pods/queries.ts";
import { childrenOf, navEntries } from "./registry/index.ts";
import { AppRoute } from "./registry/routes.ts";
import { CommandPaletteLazy } from "./shell/command-palette-lazy.ts";
import { lazyFallback } from "./shell/lazy-fallback.ts";
import { MissingPage } from "./shell/missing-page.ts";
import {
  afterScheduledFocus,
  focusPaletteInput,
  isPodRoute,
  isStandaloneRoute,
  standalonePages,
} from "./shell/route-helpers.ts";
import type { StandaloneRoute } from "./shell/route-helpers.ts";
import { MobileMenuBackdrop, ShellSidebar } from "./shell/sidebar.ts";
import { ShellStatusbar } from "./shell/statusbar.ts";
import {
  isChatRoute,
  panelRouteOf,
  sameRoute,
  showIssuesInNav,
  selectWorkspaceLayout,
} from "./shell/workspace-state.ts";
import {
  ChatWorkspace,
  closeMobileMenu,
  openChatWorkspace,
  pickPaletteRoute,
  sidebarNavigate,
  workspaceClasses,
  WorkspaceHeader,
  WorkspaceSkipLinks,
} from "./shell/workspace.ts";
import { Theme, ThemeLayers, ThemeKind } from "./theme.ts";

import "./shell/shell.css";

const AppDef = Html.component({
  children: ($) => ({
    ...childrenOf($.model.panelRoute, $.props.initialSavedFilters),
    action:
      $.model.action !== null &&
      Component.child(LazyActionControls, {
        key: JSON.stringify($.model.action),
        onEmit: () => AppMessage.ActionDismissed(),
        props: { actions: [], initial: $.model.action },
      }),
    palette:
      $.model.paletteOpen &&
      Component.child(CommandPaletteLazy, {
        onEmit: (event) => {
          switch (event._tag) {
            case "ActionPicked": {
              return AppMessage.ActionPicked({ action: event.action });
            }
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
          route: $.model.route,
        },
      }),
    statusbar: Component.child(ShellStatusbar, {}),
  }),
  message: AppMessage,
  model: Schema.Struct({
    action: Schema.NullOr(ConsoleAction),
    chatOpen: Schema.Boolean,
    fullChat: Schema.Boolean,
    mobileMenuOpen: Schema.Boolean,
    narrowChat: Schema.Boolean,
    paletteHighlight: Schema.Finite,
    paletteOpen: Schema.Boolean,
    paletteQuery: Schema.String,
    panelRoute: AppRoute,
    recovery: Schema.Boolean,
    route: AppRoute,
  }),
  name: "App",
  props: Schema.Struct({
    initialSavedFilters: Schema.Array(MachineSavedFilter),
    initialTheme: ThemeKind,
    route: AppRoute,
  }),
  queries: { pods: { args: () => ({}), query: WatchPods } },
  reads: { theme: Theme },
});
const Sidebar = AppDef.fragment(
  (h, route: AppRoute, panelRoute: AppRoute, expanded: boolean) =>
    ShellSidebar(h, {
      entries: showIssuesInNav(panelRoute, readStream(h.queries.pods))
        ? navEntries
        : navEntries.filter((entry) => entry.label !== "Issues"),
      expanded,
      onClose: closeMobileMenu,
      onNavigate: sidebarNavigate,
      route,
    })
);

const openPalette = afterScheduledFocus(focusPaletteInput, () =>
  AppMessage.OpenPalette({ recovery: false })
);
const openRecoverySearch = afterScheduledFocus(focusPaletteInput, () =>
  AppMessage.OpenPalette({ recovery: true })
);

const StandalonePage = AppDef.fragment((h, route: StandaloneRoute) =>
  h.children[standalonePages[route._tag]]({
    fallback: (state) => lazyFallback(h, state),
  })
);

const AppNoDeps = AppDef.make({
  init: ($) => ({
    action: null,
    chatOpen: true,
    fullChat: false,
    mobileMenuOpen: false,
    narrowChat: isChatRoute($.props.route),
    paletteHighlight: 0,
    paletteOpen: false,
    paletteQuery: "",
    panelRoute: panelRouteOf($.props.route),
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
    ActionDismissed: ($) => $.evolve({ action: null }),
    ActionPicked: ($, { action }) => $.evolve({ action, paletteOpen: false }),
    ChangedRoute: ($, { route }) =>
      sameRoute(route, $.model.route)
        ? $.model
        : $.evolve({
            chatOpen: isChatRoute(route) || $.model.chatOpen,
            fullChat: isChatRoute(route) && $.model.fullChat,
            mobileMenuOpen: false,
            narrowChat: isChatRoute(route),
            paletteOpen: false,
            panelRoute: panelRouteOf(route, $.model.panelRoute),
            route,
          }),
    ChatOpened: ($) => $.evolve(openChatWorkspace),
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
    PalettePick: ($, { route }) => $.run(pickPaletteRoute(route)),
    PaletteQuery: ($, { value }) =>
      $.evolve({ paletteHighlight: 0, paletteQuery: value }),
    PanelOpened: ($) =>
      $.evolve({ fullChat: false, mobileMenuOpen: false, narrowChat: false }),
    SelectWorkspaceLayout: ($, { layout }) =>
      $.evolve(selectWorkspaceLayout(layout)),
    ToggleMobileMenu: ($) =>
      $.evolve({ mobileMenuOpen: !$.model.mobileMenuOpen }),
    ToggleWorkspace: ($) =>
      $.evolve({ fullChat: false, narrowChat: !$.model.narrowChat }),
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
        WorkspaceSkipLinks(h, model),
        model.mobileMenuOpen ? MobileMenuBackdrop(h, closeMobileMenu) : null,
        Sidebar(h, model.route, model.panelRoute, model.mobileMenuOpen),
        h.div.class("main-col").children(
          WorkspaceHeader(h, model, openPalette, h.children.statusbar()),
          h.main.class("workspace", ...workspaceClasses(model)).children(
            ChatWorkspace(h, {
              chat: h.children.ask({
                fallback: (state) => lazyFallback(h, state),
              }),
            }),
            h.div
              .attrs({ id: "main", tabindex: "0" })
              .class("main", "workspace-panel")
              .children(pageFor(h, { route: model.panelRoute }))
          )
        ),
        model.paletteOpen
          ? h.children.palette({
              fallback: () =>
                h.p.attr("role", "status").children("Opening search…"),
            })
          : null,
        h.children.action({ fallback: (state) => lazyFallback(h, state) })
      ),
});
const pageFor = AppDef.fragment((h, model: { route: AppRoute }) => {
  if (model.route._tag === "Overview") {
    return h.children.overview({ fallback: (state) => lazyFallback(h, state) });
  }
  if (model.route._tag === "Machine") {
    return h.children.detail({
      fallback: (state) =>
        state._tag === "Failure"
          ? lazyFallback(h, state)
          : h.p.attr("role", "status").children("Opening machine…"),
    });
  }
  if (model.route._tag === "Gallery" && !galleryEnabled) {
    return MissingPage(h, openRecoverySearch);
  }
  if (isStandaloneRoute(model.route)) {
    return StandalonePage(h, model.route);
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

export const App = Component.provide(AppNoDeps, [
  { props: (host) => ({ theme: host.initialTheme }), provider: Theme },
  ThemeLayers,
]);
