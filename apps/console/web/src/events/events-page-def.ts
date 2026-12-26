import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { savedViewsChild } from "../collection-saved-views/component.ts";
import { ListActionAudit } from "../list-action-audit.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchEvents } from "./queries.ts";

export const EventsPageDef = Html.component({
  children: ($) => ({
    savedViews: savedViewsChild(
      $.props.route._tag === "Events" ? "events" : null,
      $.props.route._tag === "Events"
        ? { ...$.props.route.search, selected: undefined }
        : {}
    ),
  }),
  message: UiSchema.TaggedEnum({
    Inspect: {
      selected: Schema.optional(Schema.String),
    },
    SearchChanged: {
      filter: Schema.optional(Schema.String),
      interval: Schema.optional(Schema.String),
      involved: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      objectNamespace: Schema.optional(Schema.String),
      objectUid: Schema.optional(Schema.String),
      type: Schema.optional(Schema.Literals(["Warning", "Normal"])),
    },
  }),
  model: Schema.Struct({}),
  name: "EventsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    audit: { args: () => ({}), query: ListActionAudit },
    events: { args: () => ({}), query: WatchEvents },
  },
});
