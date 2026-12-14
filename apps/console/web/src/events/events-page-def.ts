import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { WatchEvents } from "./queries.ts";

export const EventsPageDef = Html.component({
  message: UiSchema.TaggedEnum({
    SearchChanged: {
      filter: Schema.optional(Schema.String),
      involved: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      objectNamespace: Schema.optional(Schema.String),
      objectUid: Schema.optional(Schema.String),
      type: Schema.optional(Schema.Literals(["Warning", "Normal"])),
    },
  }),
  model: Schema.Struct({}),
  name: "EventsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: { events: { args: () => ({}), query: WatchEvents } },
});
