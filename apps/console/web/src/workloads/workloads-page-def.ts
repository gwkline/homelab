import type { DeployerApp, DeployerStatus } from "@homelab/api/actions";
import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  deployerControl,
  rollbackControl,
  workloadActions,
} from "../action-choices.ts";
import { detailActions } from "../action-controls.ts";
import { savedViewsChild } from "../collection-saved-views/component.ts";
import type { Reading } from "../data/reading.ts";
import { readQuery, readStream } from "../data/reading.ts";
import { GetDeployerStatus } from "../get-deployer-status.ts";
import { HermesPanelLive } from "../hermes/hermes-panel.ts";
import { WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchServices } from "../services/queries.ts";
import { WatchWorkloads } from "./workloads-queries.ts";
import { decodeWorkloadsSearch } from "./workloads-search.ts";

const appFrom = (route: AppRoute): DeployerApp | undefined => {
  if (route._tag !== "Workloads") {
    return;
  }
  const [namespace, kind, name] = route.params["*"].split("/");
  return namespace && name && (kind === "Deployment" || kind === "StatefulSet")
    ? { kind, name, namespace }
    : undefined;
};

const isCollection = (route: AppRoute) =>
  (route._tag === "Workloads" && route.params["*"] === "") ||
  route._tag === "Hermes" ||
  route._tag === "T3Code";

export const isAppsRoute = (
  route: AppRoute
): route is Extract<AppRoute, { _tag: "Workloads" | "Hermes" | "T3Code" }> =>
  route._tag === "Workloads" ||
  route._tag === "Hermes" ||
  route._tag === "T3Code";

const scheduleActions = (status: Reading<DeployerStatus>) =>
  status.state === "live" && detailActions(deployerControl(status.data));

export const WorkloadsMessage = UiSchema.TaggedEnum({
  Changed: {
    attention: Schema.optional(Schema.Literals(["only"])),
    filter: Schema.optional(Schema.String),
    infra: Schema.optional(Schema.Literals(["all"])),
    namespace: Schema.optional(Schema.String),
    revisions: Schema.optional(Schema.Literals(["all"])),
    sort: Schema.optional(
      Schema.Literals([
        "name",
        "namespace",
        "kind",
        "pods",
        "health",
        "age",
        "readiness",
      ])
    ),
  },
  HermesOpenedFromRow: {},
  HermesToggled: {},
  PromptChanged: { panel: Schema.Boolean, value: Schema.String },
  T3CodeToggled: {},
  ThreadToggled: { composer: Schema.String },
});

const WorkloadsModel = Schema.Struct({
  composer: Schema.NullOr(Schema.String),
  composerOpen: Schema.Boolean,
  hermesOpen: Schema.Boolean,
  hermesVisited: Schema.Boolean,
  panelPrompt: Schema.String,
  prompt: Schema.String,
  t3codeOpen: Schema.Boolean,
});
export type WorkloadsModel = typeof WorkloadsModel.Type;

export const WorkloadsPageDef = Html.component({
  children: ($) => ({
    actions: (() => {
      const { route } = $.props;
      const deployer = readQuery($.queries.deployer);
      if (isCollection(route)) {
        return scheduleActions(deployer);
      }
      const { data, state } = readStream($.queries.workloads);
      if (route._tag !== "Workloads" || state === "down" || !data) {
        return false;
      }
      const app = appFrom(route);
      const { uid } = decodeWorkloadsSearch(route.search.state);
      if (!app) {
        return false;
      }
      const { namespace, kind, name } = app;
      const deployments =
        data.deploymentStatus === "live" ? data.deployments : [];
      const statefulSets =
        data.statefulSetsStatus === "live" ? (data.statefulSets ?? []) : [];
      const rows = kind === "Deployment" ? deployments : statefulSets;
      const row = rows.find(
        (entry) =>
          entry.namespace === namespace &&
          entry.name === name &&
          (uid === undefined || uid === entry.uid)
      );
      return (
        row !== undefined &&
        detailActions([
          ...workloadActions(kind, row),
          ...rollbackControl(
            kind,
            row,
            deployer.state === "live" ? deployer.data : null
          ),
        ])
      );
    })(),
    hermes: $.model.hermesVisited && Component.child(HermesPanelLive, {}),
    savedViews: isAppsRoute($.props.route)
      ? savedViewsChild("workloads", $.props.route.search)
      : savedViewsChild(null, {}),
  }),
  message: WorkloadsMessage,
  model: WorkloadsModel,
  name: "WorkloadsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    deployer: {
      args: ({ props }) => {
        const app = appFrom(props.route);
        return app ? { app } : {};
      },
      query: GetDeployerStatus,
    },
    pods: {
      args: ({ props }) => (isCollection(props.route) ? {} : undefined),
      query: WatchPods,
    },
    services: {
      args: ({ props }) => (isCollection(props.route) ? {} : undefined),
      query: WatchServices,
    },
    workloads: { args: () => ({}), query: WatchWorkloads },
  },
});
