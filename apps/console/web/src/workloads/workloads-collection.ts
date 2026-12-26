import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { PageLayout } from "@homelab/design/PageLayout";

import { appFinding } from "../overview/overview-health.ts";
import { DeployerSchedule } from "./deployer-status.ts";
import { readinessOf } from "./readiness.ts";
import { RetryDeniedWorkloadFeed } from "./workload-detail.ts";
import { WorkloadsList } from "./workloads-list.ts";
import type { Group } from "./workloads-model.ts";
import {
  identity,
  matches,
  sortValue,
  workloadService,
} from "./workloads-model.ts";
import { WorkloadsPageDef as Page } from "./workloads-page-def.ts";
import type { WorkloadsSearch } from "./workloads-search.ts";
import type { workloadsTools } from "./workloads-tools.ts";

const sortOf = (value: string) =>
  (
    ["name", "namespace", "kind", "pods", "health", "age", "readiness"] as const
  ).find((candidate) => candidate === value);

// slop: collection sorting, route facets, and controller counts form one row projection.
export const collection = Page.fragment(
  // slop: collection sorting, route facets, and controller counts form one row projection.
  (
    h,
    groups: Group[],
    search: WorkloadsSearch,
    status: string,
    hasDeniedSource: boolean,
    tools: ReturnType<typeof workloadsTools>
  ) => {
    const term = (search.filter ?? "").trim().toLocaleLowerCase();
    const scope =
      search.infra === "all"
        ? groups
        : groups.filter((group) => workloadService(group).category === "app");
    const visible = scope.filter(
      (group) =>
        matches(group, term, search.namespace) &&
        (search.attention !== "only" ||
          Boolean(readinessOf(group).attention) ||
          (group.deployment !== undefined &&
            appFinding(group.deployment).length > 0))
    );
    const sort = search.sort ?? "name";
    const sign = search.dir === "desc" ? -1 : 1;
    const sorted = visible.toSorted((a, b) => {
      if (!search.sort) {
        const priority =
          Number(Boolean(readinessOf(b).attention)) -
          Number(Boolean(readinessOf(a).attention));
        if (priority) {
          return priority;
        }
      }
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
    return PageLayout(h, {
      actions: tools.actions,
      body: h.div.children(
        tools.panels,
        DeployerSchedule(h),
        WorkloadsList(h, sorted, groups, search, tools.rowActions),
        h.details
          .class("workloads-scope")
          .children(
            h.summary.children("About this list"),
            h.p.children(
              "Apps report ready instances against their target. Where no target is reported, we count containers in active pods. Completed and failed pods are excluded. Readiness does not test whether you can reach an app."
            )
          )
      ),
      layout: "collection",
      notice: status
        ? h.div
            .class("app-notice")
            .attrs({ role: "status" })
            .children(
              status,
              " ",
              hasDeniedSource ? RetryDeniedWorkloadFeed(h) : null
            )
        : null,
      status: h.span
        .class("app-result")
        .attrs({ role: "status" })
        .children(
          sorted.length === scope.length
            ? String(scope.length)
            : `${sorted.length} of ${scope.length}`
        ),
      title: "Apps",
      toolbar: CollectionToolbar(h, {
        active: [
          ...(search.attention === "only"
            ? [{ id: "attention", label: "Status", value: "Needs attention" }]
            : []),
          ...(search.filter
            ? [{ id: "search", label: "Search", value: search.filter }]
            : []),
          ...(search.namespace
            ? [
                {
                  id: "namespace",
                  label: "Namespace",
                  value: search.namespace,
                },
              ]
            : []),
          ...(search.revisions === "all"
            ? [{ id: "revisions", label: "Revisions", value: "All" }]
            : []),
          ...(search.infra === "all"
            ? [{ id: "infra", label: "Infrastructure", value: "Shown" }]
            : []),
        ],
        display: h.label.class("collection-sort").children(
          h.span.children("Sort by"),
          h.select
            .attrs({ "aria-label": "Sort by" })
            .value(search.sort ?? "")
            .on("change", ({ value }) => ({
              _tag: "Changed" as const,
              sort: sortOf(value),
            }))
            .children(
              h.option.attrs({ value: "" }).children("Attention first"),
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
              ).map((value) =>
                h.option.attrs({ value }).children(
                  {
                    age: "Created",
                    health: "Running share",
                    kind: "Kind",
                    name: "Name",
                    namespace: "Namespace",
                    pods: "Instances",
                    readiness: "Readiness",
                  }[value]
                )
              )
            )
        ),
        filters: h.div.class("workloads-controls").children(
          h.label.class("workloads-revisions-toggle").children(
            // ui-field: Filter chips target the native input by data-filter; checked binds its live state.
            h.input
              .attrs({
                "aria-label": "Needs attention",
                "data-filter": "attention",
                type: "checkbox",
              })
              .checked(search.attention === "only")
              .on("change", ({ checked }) => ({
                _tag: "Changed" as const,
                attention: checked ? ("only" as const) : undefined,
              })),
            "Needs attention"
          ),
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
            // ui-field: Filter chips target the native input by data-filter; checked binds its live state.
            h.input
              .attrs({
                "aria-label": "Show app revisions",
                "data-filter": "revisions",
                type: "checkbox",
              })
              .checked(search.revisions === "all")
              .on("change", ({ checked }) => ({
                _tag: "Changed" as const,
                revisions: checked ? ("all" as const) : undefined,
              })),
            "Show app revisions"
          ),
          h.label.class("workloads-revisions-toggle").children(
            // ui-field: Filter chips target the native input by data-filter; checked binds its live state.
            h.input
              .attrs({
                "aria-label": "Show infrastructure",
                "data-filter": "infra",
                type: "checkbox",
              })
              .checked(search.infra === "all")
              .on("change", ({ checked }) => ({
                _tag: "Changed" as const,
                infra: checked ? ("all" as const) : undefined,
              })),
            "Show infrastructure"
          )
        ),
        id: "workload-filter",
        label: "Search workloads",
        onClear: () => ({
          _tag: "Changed" as const,
          attention: undefined,
          filter: undefined,
          infra: undefined,
          namespace: undefined,
          revisions: undefined,
        }),
        onRemove: (id) => {
          if (id === "attention") {
            return { _tag: "Changed" as const, attention: undefined };
          }
          if (id === "search") {
            return { _tag: "Changed" as const, filter: undefined };
          }
          if (id === "revisions") {
            return { _tag: "Changed" as const, revisions: undefined };
          }
          if (id === "infra") {
            return { _tag: "Changed" as const, infra: undefined };
          }
          return { _tag: "Changed" as const, namespace: undefined };
        },
        onSearch: (value) => ({
          _tag: "Changed" as const,
          filter: value || undefined,
        }),
        placeholder: "Search apps",
        savedViews: h.children.savedViews(),
        search: search.filter ?? "",
      }),
    });
  }
);
