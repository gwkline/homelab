import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { WatchMachines } from "../machines/queries.ts";
import { WatchOverviewServices } from "./queries.ts";

export const OverviewDef = Html.component({
  message: UiSchema.TaggedEnum({ Noop: {} }),
  model: Schema.Struct({ version: Schema.Finite }),
  name: "Overview",
  props: Schema.Struct({ title: Schema.String }),
  queries: {
    machines: { args: () => ({}), query: WatchMachines },
    services: { args: () => ({}), query: WatchOverviewServices },
  },
});
