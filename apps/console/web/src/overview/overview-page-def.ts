import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { WatchBatch } from "../jobs/jobs-queries.ts";
import { WatchMachines } from "../machines/queries.ts";
import { WatchWorkloads } from "../workloads/workloads-queries.ts";
import { GetOverviewEvidence } from "./overview-evidence-query.ts";
import { PhotosCapacity } from "./photos-capacity.ts";

export const OverviewMessage = UiSchema.TaggedEnum({
  Hovered: {
    at: Schema.NullOr(Schema.Finite),
    chart: Schema.Literals(["cpu", "memory"]),
  },
  Noop: {},
});

export const OverviewDef = Html.component({
  message: OverviewMessage,
  model: Schema.Struct({
    hover: Schema.NullOr(
      Schema.Struct({
        at: Schema.Finite,
        chart: Schema.Literals(["cpu", "memory"]),
      })
    ),
    version: Schema.Finite,
  }),
  name: "Overview",
  props: Schema.Struct({ title: Schema.String }),
  queries: {
    batch: { args: () => ({}), query: WatchBatch },
    evidence: { args: () => ({}), query: GetOverviewEvidence },
    machines: { args: () => ({}), query: WatchMachines },
    photos: { args: () => ({}), query: PhotosCapacity },
    workloads: { args: () => ({}), query: WatchWorkloads },
  },
});
