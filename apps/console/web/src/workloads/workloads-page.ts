// slop: workload list/detail pages keep rollout and pod-owner projections together.
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { PageHeader } from "@homelab/design/PageHeader";
import { Layer } from "effect";
import { Command, Component, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { RetryDeniedWorkloadFeed, WorkloadDetail } from "./workload-detail.ts";
import { WorkloadsList } from "./workloads-list.ts";
import type { Group } from "./workloads-model.ts";
import {
  inventoryOf,
  identity,
  isInactiveOwnedRevision,
  matches,
  sortValue,
} from "./workloads-model.ts";
import { WorkloadsPageDef } from "./workloads-page-def.ts";
import { WatchWorkloads, WorkloadsClientLive } from "./workloads-queries.ts";
import {
  decodeWorkloadsSearch,
  encodeWorkloadsSearch,
} from "./workloads-search.ts";

import "./workloads.css";

const Page = WorkloadsPageDef;
const sortOf = (value: string) =>
  (
    ["name", "namespace", "kind", "pods", "health", "age", "readiness"] as const
  ).find((candidate) => candidate === value);

const statusSummaryOf = (
  transportDown: boolean,
  status: string,
  sources: Readonly<Record<string, string>>
) => {
  let feedStatus = "";
  if (transportDown || status === "reconnecting") {
    feedStatus = "Reconnecting · showing last observed inventory";
  } else if (status === "permission-denied") {
    feedStatus = "Pod access denied · showing last observed inventory";
  }
  const sourceWarnings = Object.entries(sources)
    .filter(([, source]) => source !== "live")
    .map(([name, source]) => `${name} ${source}`);
  return [feedStatus, ...sourceWarnings]
    .filter((value) => value.length > 0)
    .join(" · ");
};

// slop: collection sorting, route facets, and controller counts form one row projection.
const collection = Page.fragment(
  // slop: collection sorting, route facets, and controller counts form one row projection.
  (
    h,
    groups: Group[],
    route: Extract<AppRoute, { _tag: "Workloads" }>,
    status: string,
    hasDeniedSource: boolean
  ) => {
    const search = decodeWorkloadsSearch(route.search.state);
    const term = (search.filter ?? "").trim().toLocaleLowerCase();
    const visible = groups.filter((group) =>
      matches(group, term, search.namespace)
    );
    const sort = search.sort ?? "name";
    const sign = search.dir === "desc" ? -1 : 1;
    const sorted = visible.toSorted((a, b) => {
      const left = sortValue(a, sort);
      const right = sortValue(b, sort);
      return (
        sign *
          (typeof left === "number" && typeof right === "number"
            ? left - right
            : String(left).localeCompare(String(right))) ||
        identity(a).localeCompare(identity(b))
      );
    });
    const namespaces = [
      ...new Set(groups.map((group) => group.namespace)),
    ].toSorted();
    return h.section.class("page workloads-page").children(
      PageHeader(h, {
        title: "Apps",
      }),
      h.details
        .class("workloads-scope")
        .children(
          h.summary.children("About this list"),
          h.p.children(
            "Deployments show rollout state. Other entries group observed Pods by controller identity; terminal Pods are excluded from active readiness counts. Inactive ReplicaSets are hidden unless requested."
          )
        ),
      h.p
        .attrs({ "aria-live": "polite", role: "status" })
        .children(
          `${status.length === 0 ? "" : `${status} · `}${sorted.length} of ${groups.length} observed groups`
        ),
      hasDeniedSource ? RetryDeniedWorkloadFeed(h) : null,
      CollectionToolbar(h, {
        active: [
          ...(search.filter
            ? [{ id: "search", label: "Search", value: search.filter }]
            : []),
          ...(search.namespace
            ? [{ id: "namespace", label: "Namespace", value: search.namespace }]
            : []),
          ...(search.revisions === "all"
            ? [{ id: "revisions", label: "Revisions", value: "All" }]
            : []),
        ],
        display: h.label.class("collection-sort").children(
          h.span.children("Sort by"),
          h.select
            .attrs({ "aria-label": "Sort by" })
            .value(sort)
            .on("change", ({ value }) => ({
              _tag: "Changed" as const,
              sort: sortOf(value),
            }))
            .children(
              ...(
                [
                  "name",
                  "namespace",
                  "kind",
                  "pods",
                  "health",
                  "age",
                  "readiness",
                ] as const
              ).map((value) => h.option.attrs({ value }).children(value))
            )
        ),
        filters: h.div.class("workloads-controls").children(
          h.label.children(
            h.span.children("Namespace"),
            h.select
              .attr("data-filter", "namespace")
              .attrs({ "aria-label": "Namespace" })
              .value(search.namespace ?? "")
              .on("change", ({ value }) => ({
                _tag: "Changed" as const,
                namespace: value || undefined,
              }))
              .children(
                h.option.attrs({ value: "" }).children("All namespaces"),
                ...namespaces.map((namespace) =>
                  h.option.attrs({ value: namespace }).children(namespace)
                )
              )
          ),
          h.label.class("workloads-revisions-toggle").children(
            h.input
              .attrs({
                "aria-label": "Show inactive owned revisions",
                checked: search.revisions === "all" ? "checked" : undefined,
                "data-filter": "revisions",
                type: "checkbox",
              })
              .on("change", ({ checked }) => ({
                _tag: "Changed" as const,
                revisions: checked ? ("all" as const) : undefined,
              })),
            "Show inactive revisions"
          )
        ),
        id: "workload-filter",
        label: "Search workloads",
        onClear: () => ({
          _tag: "Changed" as const,
          filter: undefined,
          namespace: undefined,
          revisions: undefined,
        }),
        onRemove: (id) => {
          if (id === "search") {
            return { _tag: "Changed" as const, filter: undefined };
          }
          if (id === "revisions") {
            return { _tag: "Changed" as const, revisions: undefined };
          }
          return { _tag: "Changed" as const, namespace: undefined };
        },
        onSearch: (value) => ({
          _tag: "Changed" as const,
          filter: value || undefined,
        }),
        placeholder: "Name, namespace, kind or UID",
        savedViews: h.children.savedViews(),
        search: search.filter ?? "",
      }),
      WorkloadsList(h, sorted, groups)
    );
  }
);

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
      watch.pods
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
      return WorkloadDetail(h, { groups, route: h.props.route, sourceStatus });
    }
    if (h.props.route._tag === "Workloads") {
      return collection(
        h,
        search.revisions === "all"
          ? groups
          : groups.filter(
              (group) => !isInactiveOwnedRevision(group, watch.deployments)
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

export const WorkloadsPageLive = WorkloadsPage.pipe(
  Component.provide(
    WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive))
  )
);
