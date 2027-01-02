import { PageLayout } from "@homelab/design/PageLayout";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { DeployerQueries } from "../get-deployer-status.ts";
import { WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchServices } from "../services/queries.ts";
import { ServicesClientLive } from "../services/services-client.ts";
import { WorkloadDetail } from "./workload-detail.ts";
import { collection } from "./workloads-collection.ts";
import { inventoryOf, isOwnedRevision } from "./workloads-model.ts";
import { isAppsRoute, WorkloadsPageDef } from "./workloads-page-def.ts";
import { WatchWorkloads, WorkloadsClientLive } from "./workloads-queries.ts";
import {
  decodeWorkloadsSearch,
  encodeWorkloadsSearch,
} from "./workloads-search.ts";
import { hermesPanelRef, workloadsTools } from "./workloads-tools.ts";

import "./workloads.css";

const Page = WorkloadsPageDef;
const statusSummaryOf = (
  transportDown: boolean,
  status: string,
  sources: Readonly<Record<string, string>>
) => {
  const names: Record<string, string> = {
    deployments: "app",
    pods: "instance",
    replicaSets: "revision",
  };
  const warnings = Object.entries(sources)
    .filter(([, source]) => source !== "live")
    .map(([key, source]) => {
      if (source === "permission-denied") {
        return `No access to ${names[key]} data`;
      }
      return source === "unconfirmed"
        ? `${names[key]} data not confirmed live`
        : `Waiting for ${names[key]} updates`;
    });
  if (transportDown || status === "reconnecting") {
    warnings.push("Updates paused");
  }
  if (!warnings.length && status === "permission-denied") {
    warnings.push("Access denied");
  }
  if (!warnings.length) {
    return "";
  }
  const showing =
    !transportDown && status === "unconfirmed"
      ? "Showing the latest data received"
      : "Showing last known data";
  return [...warnings, showing].join(" · ");
};

const WorkloadsPage = Page.make({
  init: ({ props }) => ({
    composer: null,
    composerOpen: false,
    hermesOpen: props.route._tag === "Hermes",
    hermesVisited: props.route._tag === "Hermes",
    panelPrompt: "",
    prompt: "",
    t3codeOpen: props.route._tag === "T3Code",
  }),
  update: {
    Changed: ($, next) => {
      const { route } = $.props;
      if (!isAppsRoute(route)) {
        return $.model;
      }
      const search = decodeWorkloadsSearch(route.search.state);
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          { state: encodeWorkloadsSearch({ ...search, ...next }) },
          { history: "push" }
        ).pipe(Command.asNoop)
      );
    },
    HermesOpenedFromRow: ($) =>
      $.evolve({ hermesOpen: true, hermesVisited: true }).run(
        HtmlCommand.focus(hermesPanelRef, () => Component.noop)
      ),
    HermesToggled: ($) =>
      $.evolve({ hermesOpen: !$.model.hermesOpen, hermesVisited: true }),
    PromptChanged: ($, { panel, value }) =>
      $.evolve(panel ? { panelPrompt: value } : { prompt: value }),
    T3CodeToggled: ($) => $.evolve({ t3codeOpen: !$.model.t3codeOpen }),
    ThreadToggled: ($, { composer }) =>
      $.evolve(
        $.model.composer === composer
          ? { composerOpen: !$.model.composerOpen }
          : { composer, composerOpen: true, prompt: "" }
      ),
  },
  // slop: Route-scoped workload summaries and controls share one response state.
  view: (h, model) => {
    const reading = readStream(h.queries.workloads);
    const denied = reading.data?.status === "permission-denied";
    const { route } = h.props;
    const detail = route._tag === "Workloads" && route.params["*"].length > 0;
    const tools = detail ? null : workloadsTools(h, model);
    if (
      reading.data === null ||
      (reading.data.status !== "live" && reading.data.lastUpdatedAt === null)
    ) {
      let message = "Loading workload inventory…";
      if (denied) {
        message =
          "Workload inventory access denied. Retry after access is restored.";
      } else if (reading.state === "down") {
        message = "Workload inventory unavailable. Retry the live watch.";
      }
      return PageLayout(h, {
        actions: tools?.actions,
        body: h.div.children(
          tools?.panels,
          h.p
            .attrs({
              role: reading.state === "down" || denied ? "alert" : "status",
            })
            .children(message),
          reading.state === "down" || denied
            ? h.a.attrs({ href: globalThis.location.href }).children("Retry")
            : null
        ),
        layout: "collection",
        title: "Apps",
        toolbar: h.children.savedViews(),
      });
    }
    const watch = reading.data;
    const groups = inventoryOf(
      watch.deployments,
      watch.replicaSets,
      watch.pods,
      watch.statefulSets
    );
    const search = decodeWorkloadsSearch(
      isAppsRoute(route) ? route.search.state : undefined
    );
    const sourceStatus = {
      deployments: watch.deploymentStatus,
      pods: watch.podsStatus,
      replicaSets: watch.replicaSetsStatus,
    };
    const statusSummary = statusSummaryOf(
      reading.state === "down",
      watch.status,
      sourceStatus
    );
    if (detail) {
      return WorkloadDetail(h, { groups, route, statusSummary });
    }
    if (tools) {
      return collection(
        h,
        search.revisions === "all"
          ? groups
          : groups.filter(
              (group) => !isOwnedRevision(group, watch.deployments)
            ),
        search,
        statusSummary,
        Object.values(sourceStatus).includes("permission-denied"),
        tools
      );
    }
    return h.p
      .attrs({ role: "status" })
      .children("Opening workload collection…");
  },
});

const WorkloadsPageLive = WorkloadsPage.pipe(
  Component.provide([
    WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive)),
    WatchServices.layer.pipe(Layer.provide(ServicesClientLive)),
    WatchPods.layer,
    DeployerQueries,
  ])
);

export const AppsPageLive = Html.component({
  children: ({ props }) => ({
    workloads: Component.child(WorkloadsPageLive, {
      key:
        props.route._tag === "Workloads"
          ? `workloads:${props.route.params["*"]}`
          : props.route._tag,
      props,
    }),
  }),
  message: UiSchema.TaggedEnum({}),
  model: Schema.Struct({}),
  name: "AppsPage",
  props: Schema.Struct({ route: AppRoute }),
}).make({
  init: () => ({}),
  update: {},
  view: (h) => h.children.workloads(),
});
