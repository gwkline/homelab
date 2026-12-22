import { allowsManualRefresh } from "@homelab/domain/external-secrets";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { resyncControl } from "../action-choices.ts";
import { WatchBatch } from "../jobs/jobs-queries.ts";
import { LazyActionControls } from "../lazy-action-controls.ts";
import { WatchMachines } from "../machines/queries.ts";
import { WatchWorkloads } from "../workloads/workloads-queries.ts";
import { WatchExternalSecrets } from "./external-secrets-query.ts";
import { PhotosCapacity } from "./photos-capacity.ts";

export const OverviewMessage = UiSchema.TaggedEnum({
  Hovered: {
    at: Schema.NullOr(Schema.Finite),
    chart: Schema.Literals(["cpu", "memory"]),
  },
  Noop: {},
});

export const OverviewDef = Html.component({
  children: ({ queries }) => {
    const result = queries.externalSecrets;
    const actions = new Map(
      AsyncResult.isSuccess(result) && result.value.secrets.status === "live"
        ? result.value.secrets.rows.flatMap((row) => {
            const eligible = allowsManualRefresh(
              row.refreshPolicy,
              row.refreshInterval
            )
              ? resyncControl(row)
              : [];
            return eligible.length ? [[row.uid, eligible] as const] : [];
          })
        : []
    );
    return {
      resync: Component.childMany(LazyActionControls, {
        keys: actions.keys(),
        props: (uid) => ({ actions: actions.get(uid) ?? [], initial: null }),
      }),
    };
  },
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
    externalSecrets: { args: () => ({}), query: WatchExternalSecrets },
    machines: { args: () => ({}), query: WatchMachines },
    photos: { args: () => ({}), query: PhotosCapacity },
    workloads: { args: () => ({}), query: WatchWorkloads },
  },
});
