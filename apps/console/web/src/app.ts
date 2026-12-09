// The app shell: the sidebar, the theme toggle, and the routed pages.
// The theme provider is hosted here so any depth can read and toggle it.
// Every page, route and nav entry comes from the registry — this file
// composes the shell and nothing else; a new page never edits it.
import { Schema } from "effect";
import { Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { childrenOf, navEntries } from "./registry/index.ts";
import { AppRoute } from "./registry/routes.ts";
import { Theme, ThemeLayers, ThemeMessage, ThemeKind } from "./theme.ts";

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
});

const ThemeToggle = Html.component({
  message: ThemeMessage,
  model: Schema.Null,
  name: "ThemeToggle",
  reads: { theme: Theme },
}).make({
  init: () => null,
  update: ($, message) => $.send(Theme, message),
  view: (h) =>
    h.button
      .attrs({
        "aria-label": `Switch to ${h.reads.theme === "light" ? "dark" : "light"} theme`,
        "aria-pressed": `${h.reads.theme === "dark"}`,
        type: "button",
      })
      .class("theme-toggle")
      .on("click", ThemeMessage.PressedThemeToggle())
      .children(h.reads.theme === "light" ? "Dark" : "Light"),
});

const AppDef = Html.component({
  // The pages are bound children, composed by the registry: the list
  // keeps its scroll and results while a detail page is open, and the
  // detail page is keyed by machine name, so leaving it ends its pod
  // stream.
  children: ($) => childrenOf($.model.route),
  message: AppMessage,
  model: Schema.Struct({ route: AppRoute }),
  name: "App",
  props: Schema.Struct({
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
  h.nav
    .attrs({ "aria-label": "Console" })
    .class("sidebar")
    .children(
      h.div
        .class("sidebar-brand")
        .children(
          h.span.class("sidebar-mark").children("homelab"),
          h.span.class("sidebar-sub").children("console")
        ),
      h.ul.class("sidebar-nav").children(
        navEntries.map((entry) =>
          h.li.key(entry.label).children(
            h.a
              .attr("href", entry.href())
              .attrs({
                "aria-current": entry.active(route) ? "page" : undefined,
              })
              .class("sidebar-link")
              .children(entry.label)
          )
        )
      ),
      h.div.class("sidebar-foot").children(ThemeToggle(h, {}))
    )
);

const AppNoDeps = AppDef.make({
  init: ($) => ({ route: $.props.route }),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) =>
      AppMessage.ChangedRoute({ route })
    ),
  ],
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
  },
  view: (h, model) =>
    h.div
      .class("shell")
      .attrs({ "data-theme": h.reads.theme })
      .children(
        Sidebar(h, model.route),
        h.main
          .attrs({ id: "main", tabindex: "-1" })
          .class("main")
          .children(pageFor(h, model))
      ),
});

// The route picks the placed child; the nested branches name themselves.
const pageFor = AppDef.fragment((h, model: { route: AppRoute }) => {
  if (model.route._tag === "Machine") {
    return h.children.detail({
      fallback: () => h.p.attr("role", "status").children("Opening machine…"),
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

// Theme takes a required prop, so it is listed with the host's props
// mapped onto it — the auth example's Session pattern.
export const App = Component.provide(AppNoDeps, [
  { props: (host) => ({ theme: host.initialTheme }), provider: Theme },
  ThemeLayers,
]);
