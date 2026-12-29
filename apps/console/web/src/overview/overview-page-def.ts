import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { WatchCredentialSync } from "../credentials/credential-sync-queries.ts";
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
  PhotosDenied: {},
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
    photosDenied: Schema.Boolean,
    version: Schema.Finite,
  }),
  name: "Overview",
  props: Schema.Struct({ title: Schema.String }),
  queries: {
    batch: { args: () => ({}), query: WatchBatch },
    credentials: { args: () => ({}), query: WatchCredentialSync },
    evidence: { args: () => ({}), query: GetOverviewEvidence },
    machines: { args: () => ({}), query: WatchMachines },
    photos: {
      args: ({ model }) => (model.photosDenied ? undefined : {}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value.state === "denied"
          ? OverviewMessage.PhotosDenied()
          : undefined,
      query: PhotosCapacity,
      restore: false,
    },
    workloads: { args: () => ({}), query: WatchWorkloads },
  },
  restore: (model) => ({ ...model, photosDenied: false }),
});
