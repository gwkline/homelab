import { PageHeader } from "@homelab/design/PageHeader";
import { Layer } from "effect";
import { Command, Component, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { RetryDeniedWorkloadFeed, WorkloadDetail } from "./workload-detail.ts";
import type { Group } from "./workloads-model.ts";
import {
  freshness,
  inventoryOf,
  healthOf,
  identity,
  linkTo,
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

const collection = Page.fragment(
  (
    h,
    groups: Group[],
    route: Extract<AppRoute, { _tag: "Workloads" }>,
    status: string,
    lastUpdatedAt: string | null,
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
        breadcrumbs: [{ label: "Infrastructure" }, { label: "Workloads" }],
        title: "Workloads",
      }),
      h.p
        .class("workloads-note")
        .children(
          "Deployment and ReplicaSet inventory is controller-reported. Other groups are observed from Pods; their counts and health are pod-derived."
        ),
      h.p
        .attrs({ "aria-live": "polite", role: "status" })
        .children(
          `${status} · ${sorted.length} of ${groups.length} observed groups · ${lastUpdatedAt ?? "update time unavailable"}`
        ),
      hasDeniedSource ? RetryDeniedWorkloadFeed(h) : null,
      h.div.class("workloads-controls").children(
        h.label.children(
          h.span.children("Search workloads"),
          h.input
            .attrs({
              placeholder: "Name, namespace, kind or UID",
              type: "search",
              value: search.filter ?? "",
            })
            .on("input", ({ value }) => ({
              _tag: "Changed" as const,
              filter: value || undefined,
            }))
        ),
        h.label.children(
          h.span.children("Namespace"),
          h.select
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
        h.label.children(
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
        )
      ),
      sorted.length === 0
        ? h.p
            .attrs({ role: "status" })
            .children(
              groups.length
                ? "No observed groups match this search and namespace."
                : "No pods are currently observed; workload inventory is unavailable."
            )
        : h.div
            .class("workloads-table-wrap")
            .children(
              h.table
                .attrs({ "aria-label": "Observed workload groups" })
                .children(
                  h.thead.children(
                    h.tr.children(
                      ...[
                        "Workload",
                        "Namespace",
                        "Kind",
                        "Replicas / observed pods",
                        "Created",
                        "Rollout / pod health",
                      ].map((value) =>
                        h.th.attrs({ scope: "col" }).children(value)
                      )
                    )
                  ),
                  h.tbody.children(
                    ...sorted.map((group) =>
                      h.tr
                        .key(identity(group))
                        .children(
                          h.th
                            .attrs({ scope: "row" })
                            .children(
                              h.a
                                .attrs({ href: linkTo(group) })
                                .children(group.name)
                            ),
                          h.td.children(group.namespace),
                          h.td.children(
                            group.kind === "Standalone"
                              ? "Standalone / unknown owner"
                              : group.kind
                          ),
                          h.td.children(
                            group.deployment
                              ? `${group.deployment.readyReplicas ?? "Unavailable"}/${group.deployment.desiredReplicas} ready · ${group.deployment.updatedReplicas ?? "Unavailable"} updated · ${group.deployment.availableReplicas ?? "Unavailable"} available`
                              : String(group.pods.length)
                          ),
                          h.td.children(
                            group.deployment?.created ??
                              group.pods
                                .map((pod) => pod.created)
                                .toSorted()[0] ??
                              "Unavailable"
                          ),
                          h.td.children(
                            group.deployment
                              ? group.deployment.conditions
                                  .map(
                                    (condition) =>
                                      `${condition.type}: ${condition.status}${condition.reason ? ` (${condition.reason})` : ""}`
                                  )
                                  .join(" · ") ||
                                  `${group.deployment.strategy} · rollout condition unavailable`
                              : healthOf(group.pods)
                          )
                        )
                    )
                  )
                )
            )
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
        PageHeader(h, { title: "Workloads" }),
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
    const status =
      reading.state === "down"
        ? "Reconnecting · showing last observed pods"
        : freshness(watch.status);
    const groups = inventoryOf(
      watch.deployments,
      watch.replicaSets,
      watch.pods
    );
    const sourceStatus = {
      deployments: watch.deploymentStatus,
      pods: watch.podsStatus,
      replicaSets: watch.replicaSetsStatus,
    };
    if (
      h.props.route._tag === "Workloads" &&
      h.props.route.params["*"].length > 0
    ) {
      return WorkloadDetail(h, { groups, route: h.props.route, sourceStatus });
    }
    if (h.props.route._tag === "Workloads") {
      return collection(
        h,
        groups,
        h.props.route,
        `${status} · Deployments ${sourceStatus.deployments} · ReplicaSets ${sourceStatus.replicaSets} · Pods ${sourceStatus.pods}`,
        watch.lastUpdatedAt,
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
