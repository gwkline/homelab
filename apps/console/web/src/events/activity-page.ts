import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { LogsPageLive } from "../logs/logs-page.ts";
import { AppRoute } from "../registry/routes.ts";
import { PanelLinks } from "../shell/panel-links.ts";
import { EventsPageLive } from "./events-page.ts";

export const ActivityPageLive = Html.component({
  children: ({ props }) => ({
    events:
      props.route._tag === "Events" &&
      Component.child(EventsPageLive, { props }),
    logs: props.route._tag === "Logs" && Component.child(LogsPageLive, {}),
  }),
  message: UiSchema.TaggedEnum({}),
  model: Schema.Struct({}),
  name: "ActivityPage",
  props: Schema.Struct({ route: AppRoute }),
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.div.children(
      PanelLinks(h, "Activity views", [
        {
          href: AppRoute.Events.href(),
          label: "Events",
          selected: h.props.route._tag === "Events",
        },
        {
          href: AppRoute.Logs.href(),
          label: "Live logs",
          selected: h.props.route._tag === "Logs",
        },
      ]),
      h.children.events(),
      h.children.logs()
    ),
});
