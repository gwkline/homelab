import { CollectionToolbar } from "@homelab/design/CollectionToolbar";

import type { AppRoute } from "../registry/routes.ts";
import type { PodIssueKind } from "./issues-data.ts";
import { IssuesPageDef } from "./issues-page-def.ts";

const issueKindOf = (value: string): PodIssueKind | undefined =>
  value === "unhealthy" ||
  value === "unscheduled" ||
  value === "unready" ||
  value === "restarts"
    ? value
    : undefined;

const issueLabels: Record<PodIssueKind, string> = {
  restarts: "Observed restarts",
  unhealthy: "Unhealthy",
  unready: "Unready",
  unscheduled: "Unscheduled",
};

export const IssuesFilters = IssuesPageDef.fragment(
  (
    h,
    props: { readonly namespaces: readonly string[]; readonly route: AppRoute }
  ) => {
    const { route, namespaces } = props;
    if (route._tag !== "Issues") {
      return null;
    }
    const { search } = route;
    return CollectionToolbar(h, {
      active: [
        ...(search.filter
          ? [{ id: "search", label: "Search", value: search.filter }]
          : []),
        ...(search.namespace
          ? [{ id: "namespace", label: "Namespace", value: search.namespace }]
          : []),
        ...(search.status
          ? [
              {
                id: "status",
                label: "Status",
                value: issueLabels[search.status],
              },
            ]
          : []),
      ],
      filters: h.div.class("issues-controls").children(
        h.label.children(
          h.span.children("Namespace"),
          h.select
            .attr("data-filter", "namespace")
            .attrs({ "aria-label": "Namespace" })
            .value(search.namespace ?? "")
            .on("change", ({ value }) => ({
              _tag: "SearchChanged" as const,
              namespace: value || undefined,
            }))
            .children(
              h.option.attrs({ value: "" }).children("All observed namespaces"),
              ...(search.namespace && !namespaces.includes(search.namespace)
                ? [
                    h.option
                      .attrs({ value: search.namespace })
                      .children(search.namespace),
                  ]
                : []),
              ...namespaces.map((namespace) =>
                h.option.attrs({ value: namespace }).children(namespace)
              )
            )
        ),
        h.label.children(
          h.span.children("Issue filter"),
          h.select
            .attr("data-filter", "status")
            .attrs({ "aria-label": "Issue filter" })
            .value(search.status ?? "")
            .on("change", ({ value }) => ({
              _tag: "SearchChanged" as const,
              status: issueKindOf(value),
            }))
            .children(
              h.option.attrs({ value: "" }).children("All observed signals"),
              ...(
                ["unhealthy", "unscheduled", "unready", "restarts"] as const
              ).map((kind) =>
                h.option.attrs({ value: kind }).children(issueLabels[kind])
              )
            )
        )
      ),
      id: "issues-filter",
      label: "Search pod issues",
      onClear: () => ({
        _tag: "SearchChanged" as const,
        filter: undefined,
        namespace: undefined,
        status: undefined,
      }),
      onRemove: (id) => {
        if (id === "search") {
          return { _tag: "SearchChanged" as const, filter: undefined };
        }
        if (id === "namespace") {
          return { _tag: "SearchChanged" as const, namespace: undefined };
        }
        return { _tag: "SearchChanged" as const, status: undefined };
      },
      onSearch: (value) => ({
        _tag: "SearchChanged" as const,
        filter: value || undefined,
      }),
      placeholder: "Pod, namespace, node or waiting reason",
      savedViews: h.children.savedViews(),
      search: search.filter ?? "",
    });
  }
);
