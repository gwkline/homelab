import { PageHeader } from "@homelab/design/PageHeader";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { DeployerQueries } from "../get-deployer-status.ts";
import { AppRoute } from "../registry/routes.ts";
import { lazyFallback } from "../shell/lazy-fallback.ts";
import { PanelLinks } from "../shell/panel-links.ts";
import { WorkloadDetail } from "./workload-detail.ts";
import { collection } from "./workloads-collection.ts";
import { inventoryOf, isOwnedRevision } from "./workloads-model.ts";
import { WorkloadsPageDef } from "./workloads-page-def.ts";
import { WatchWorkloads, WorkloadsClientLive } from "./workloads-queries.ts";
import {
  decodeWorkloadsSearch,
  encodeWorkloadsSearch,
} from "./workloads-search.ts";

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
    .map(([key, source]) =>
      source === "permission-denied"
        ? `No access to ${names[key]} data`
        : `Waiting for ${names[key]} updates`
    );
  if (transportDown || status === "reconnecting") {
    warnings.push("Updates paused");
  }
  if (!warnings.length && status === "permission-denied") {
    warnings.push("Access denied");
  }
  return warnings.length
    ? [...warnings, "Showing last known data"].join(" · ")
    : "";
};

const WorkloadsPage = Page.make({
  init: () => ({ version: 0 }),
  update: {
    Changed: ($, next) => {
      if ($.props.route._tag !== "Workloads") {
        return $.model;
      }
      const search = decodeWorkloadsSearch($.props.route.search.state);
      return $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { state: encodeWorkloadsSearch({ ...search, ...next }) },
          { history: "push" }
        ).pipe(Command.asNoop)
      );
    },
  },
  // slop: Route-scoped workload summaries and controls share one response state.
  view: (h) => {
    const reading = readStream(h.queries.workloads);
    const denied = reading.data?.status === "permission-denied";
    if (
      reading.data === null ||
      (reading.data.status === "reconnecting" &&
        reading.data.lastUpdatedAt === null) ||
      (reading.data.status === "permission-denied" &&
        reading.data.lastUpdatedAt === null)
    ) {
      let message = "Loading workload inventory…";
      if (denied) {
        message =
          "Workload inventory access denied. Retry after access is restored.";
      } else if (reading.state === "down") {
        message = "Workload inventory unavailable. Retry the live watch.";
      }
      return h.section.class("page workloads-page").children(
        PageHeader(h, { title: "Apps" }),
        h.children.savedViews(),
        h.p
          .attrs({
            role: reading.state === "down" || denied ? "alert" : "status",
          })
          .children(message),
        reading.state === "down" || denied
          ? h.a.attrs({ href: globalThis.location.href }).children("Retry")
          : null
      );
    }
    const watch = reading.data;
    const groups = inventoryOf(
      watch.deployments,
      watch.replicaSets,
      watch.pods,
      watch.statefulSets
    );
    const search = decodeWorkloadsSearch(
      h.props.route._tag === "Workloads"
        ? h.props.route.search.state
        : undefined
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
    if (
      h.props.route._tag === "Workloads" &&
      h.props.route.params["*"].length > 0
    ) {
      return WorkloadDetail(h, { groups, route: h.props.route, statusSummary });
    }
    if (h.props.route._tag === "Workloads") {
      return collection(
        h,
        search.revisions === "all"
          ? groups
          : groups.filter(
              (group) => !isOwnedRevision(group, watch.deployments)
            ),
        h.props.route,
        statusSummary,
        Object.values(sourceStatus).includes("permission-denied")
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
    DeployerQueries,
  ])
);

const T3Code = Component.lazy("T3CodePage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../t3code/t3code-page.ts").then((module) => module.T3CodePageLive)
);

const Hermes = Component.lazy("HermesPage", () =>
  // oxlint-disable-next-line promise/prefer-await-to-then -- Component.lazy consumes a Promise of the loaded page.
  import("../hermes/hermes-page.ts").then((module) => module.HermesPageLive)
);

export const AppsPageLive = Html.component({
  children: ({ props }) => ({
    hermes: props.route._tag === "Hermes" && Component.child(Hermes, {}),
    t3code: props.route._tag === "T3Code" && Component.child(T3Code, {}),
    workloads:
      props.route._tag === "Workloads" &&
      Component.child(WorkloadsPageLive, {
        key: props.route.params["*"],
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
  view: (h) =>
    h.div.children(
      PanelLinks(h, "Apps views", [
        {
          href: AppRoute.Workloads.href({ params: { "*": "" } }),
          label: "Inventory",
          selected: h.props.route._tag === "Workloads",
        },
        {
          href: AppRoute.T3Code.href(),
          label: "T3 Code",
          selected: h.props.route._tag === "T3Code",
        },
        {
          href: AppRoute.Hermes.href(),
          label: "Hermes",
          selected: h.props.route._tag === "Hermes",
        },
      ]),
      h.children.workloads(),
      h.children.t3code({ fallback: (state) => lazyFallback(h, state) }),
      h.children.hermes({ fallback: (state) => lazyFallback(h, state) })
    ),
});
