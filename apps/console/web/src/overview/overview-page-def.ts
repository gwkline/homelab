import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { WatchMachines } from "../machines/queries.ts";

export const OverviewMessage = UiSchema.TaggedEnum({
  Hovered: {
    chart: Schema.Literals(["cpu", "memory"]),
    at: Schema.NullOr(Schema.Finite),
  },
  Noop: {},
});

export const OverviewDef = Html.component({
  message: OverviewMessage,
  model: Schema.Struct({
    hover: Schema.NullOr(
      Schema.Struct({
        chart: Schema.Literals(["cpu", "memory"]),
        at: Schema.Finite,
      })
    ),
    version: Schema.Finite,
  }),
  name: "Overview",
  props: Schema.Struct({ title: Schema.String }),
  queries: {
    machines: { args: () => ({}), query: WatchMachines },
  },
});
