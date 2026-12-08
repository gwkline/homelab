// The app shell: the sidebar, the theme toggle, and the routed pages.
// The theme provider is hosted here so any depth can read and toggle it.
import { Schema } from "effect";
import { Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { MachinePageLive } from "./machines/machine-page.ts";
import { MachinesPageLive } from "./machines/machines-page.ts";
import { AppRoute } from "./routes.ts";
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

export const AppDef = Html.component({
  // The pages are bound children: the machines page keeps its scroll and
  // results while a detail page is open, and the detail page is keyed by
  // machine name, so leaving it ends its pod stream.
  children: ($) => ({
    machine:
      $.model.route._tag === "Machine" &&
      Component.child(MachinePageLive, {
        key: $.model.route.params.name,
        props: { machine: $.model.route.params.name },
      }),
    machines: Component.child(MachinesPageLive, {
      props: { route: $.model.route },
    }),
  }),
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
        h.li.key("machines").children(
          h.a
            .attr("href", AppRoute.Machines.href())
            .attrs({
              "aria-current":
                route._tag === "Machines" || route._tag === "Machine"
                  ? "page"
                  : undefined,
            })
            .class("sidebar-link")
            .children("Machines")
        )
      ),
      h.div.class("sidebar-foot").children(ThemeToggle(h, {}))
    )
);

export const AppNoDeps = AppDef.make({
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
    return h.children.machine({
      fallback: () => h.p.attr("role", "status").children("Opening machine…"),
    });
  }
  if (model.route._tag === "NotFound") {
    return h.section
      .class("page")
      .children(
        h.h1.class("page-title").children("Not found"),
        h.a
          .attr("href", AppRoute.Machines.href())
          .class("back-link")
          .children("Machines")
      );
  }
  return h.children.machines();
});

// Theme takes a required prop, so it is listed with the host's props
// mapped onto it — the auth example's Session pattern.
export const App = Component.provide(AppNoDeps, [
  { props: (host) => ({ theme: host.initialTheme }), provider: Theme },
  ThemeLayers,
]);
