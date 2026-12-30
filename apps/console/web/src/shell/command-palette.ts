import { ConsoleAction } from "@homelab/api/actions";
import type { WorkloadsWatch } from "@homelab/api/workloads";
import { CommandPalette, searchCommands } from "@homelab/design/CommandPalette";
import { Layer, Option, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  actionLabels,
  batchActions,
  podActions,
  workloadActions,
} from "../action-choices.ts";
import { ActionQueries, CanExecuteActions } from "../can-execute-actions.ts";
import { CredentialSyncQueries } from "../credentials/credential-sync-queries.ts";
import { readCredentialSync } from "../credentials/credential-sync.ts";
import { readQuery, readStream } from "../data/reading.ts";
import { JobsClientLive } from "../jobs/jobs-client.ts";
import { WatchBatch } from "../jobs/jobs-queries.ts";
import { WatchMachines } from "../machines/queries.ts";
import { NamespacesClientLive } from "../namespaces/namespaces-client.ts";
import { WatchNamespaces } from "../namespaces/queries.ts";
import { PodsQueries } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import {
  WatchWorkloads,
  WorkloadsClientLive,
} from "../workloads/workloads-queries.ts";
import { commandListOf, routeOfCommand } from "./command-index.ts";
import { navQueries } from "./nav-queries.ts";
import { showIssuesInNav } from "./workspace-state.ts";

const availableWorkloadActions = (
  workloads: ReturnType<typeof readStream<WorkloadsWatch, unknown>>
) => {
  if (workloads.state === "down" || workloads.data === null) {
    return [];
  }
  const deployments =
    workloads.data.deploymentStatus === "live"
      ? workloads.data.deployments
      : [];
  return [
    ...deployments.flatMap((row) => workloadActions("Deployment", row)),
    ...(workloads.data.statefulSets ?? []).flatMap((row) =>
      workloadActions("StatefulSet", row)
    ),
  ];
};

const PaletteMessages = UiSchema.TaggedEnum({
  Closed: {},
  Moved: { count: Schema.Finite, delta: Schema.Finite },
  Picked: { id: Schema.String },
  Queried: { value: Schema.String },
});
const PaletteEvents = UiSchema.TaggedEnum({
  ActionPicked: { action: ConsoleAction },
  Closed: {},
  Moved: { count: Schema.Finite, delta: Schema.Finite },
  Picked: { route: AppRoute },
  Queried: { value: Schema.String },
});

const Palette = Html.component({
  events: PaletteEvents,
  message: PaletteMessages,
  model: Schema.Null,
  name: "ShellCommandPalette",
  props: Schema.Struct({
    highlighted: Schema.Finite,
    query: Schema.String,
    route: AppRoute,
  }),
  queries: {
    actionAccess: { args: () => ({}), query: CanExecuteActions },
    batch: {
      args: ({ queries }) =>
        readQuery(queries.actionAccess).data === true ? {} : undefined,
      query: WatchBatch,
    },
    machines: { args: () => ({}), query: WatchMachines },
    namespaces: { args: () => ({}), query: WatchNamespaces },
    ...navQueries,
    workloads: {
      args: ({ queries }) =>
        readQuery(queries.actionAccess).data === true ? {} : undefined,
      query: WatchWorkloads,
    },
  },
}).make({
  init: () => null,
  update: {
    Closed: ($) => $.emit(PaletteEvents.Closed()),
    Moved: ($, { count, delta }) =>
      $.emit(PaletteEvents.Moved({ count, delta })),
    Picked: ($, { id }) => {
      if (id.startsWith("action:")) {
        const action = Schema.decodeUnknownOption(
          Schema.fromJsonString(ConsoleAction)
        )(id.slice(7));
        if (Option.isSome(action)) {
          return $.emit(PaletteEvents.ActionPicked({ action: action.value }));
        }
      }
      const route = routeOfCommand(id);
      return route === undefined
        ? $.set($.model)
        : $.emit(PaletteEvents.Picked({ route }));
    },
    Queried: ($, { value }) => $.emit(PaletteEvents.Queried({ value })),
  },
  view: (h) => {
    const pods = readStream(h.queries.pods);
    const pages = commandListOf(
      readStream(h.queries.machines).data?.machines,
      pods.data?.pods,
      readStream(h.queries.namespaces).data?.namespaces
    );
    const access = readQuery(h.queries.actionAccess);
    const workloads = readStream(h.queries.workloads);
    const batch = readStream(h.queries.batch);
    const actions =
      access.state === "live" && access.data
        ? [
            ...availableWorkloadActions(workloads),
            ...(batch.data?.jobStatus === "live" && batch.state !== "down"
              ? batch.data.jobs.flatMap((row) => batchActions(row))
              : []),
            ...(batch.data?.cronJobStatus === "live" && batch.state !== "down"
              ? batch.data.cronJobs.flatMap((row) =>
                  batchActions(undefined, row)
                )
              : []),
            ...(pods.state === "live"
              ? (pods.data?.pods ?? []).flatMap(podActions)
              : []),
          ]
        : [];
    const commands = [
      ...(showIssuesInNav(
        h.props.route,
        pods,
        readCredentialSync(h.queries.credentials)
      )
        ? pages
        : pages.filter((page) => page.id !== "route:issues")),
      ...actions.map((action) => ({
        id: `action:${JSON.stringify(action)}`,
        section: "Actions",
        title: `${actionLabels[action._tag]} · ${action.target.namespace}/${action.target.name}`,
      })),
    ];
    const count = searchCommands(commands, h.props.query).slice(0, 12).length;
    return (
      CommandPalette(h, {
        commands,
        highlighted: h.props.highlighted,
        onClose: () => PaletteMessages.Closed(),
        onMove: (delta) => PaletteMessages.Moved({ count, delta }),
        onPick: (id) => PaletteMessages.Picked({ id }),
        onQuery: (value) => PaletteMessages.Queried({ value }),
        open: true,
        query: h.props.query,
        recent: [],
      }) ?? h.div
    );
  },
});

export const CommandPaletteLive = Component.provide(Palette, [
  ActionQueries,
  CredentialSyncQueries,
  PodsQueries,
  WatchBatch.layer.pipe(Layer.provide(JobsClientLive)),
  WatchNamespaces.layer.pipe(Layer.provide(NamespacesClientLive)),
  WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive)),
]);
