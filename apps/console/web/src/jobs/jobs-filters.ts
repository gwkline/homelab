import { CollectionToolbar } from "@homelab/design/CollectionToolbar";

import { localTimestamp } from "../data/time.ts";
import type { AppRoute } from "../registry/routes.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

type JobsRoute = Extract<AppRoute, { _tag: "Jobs" }>;
const Page = JobsPageDef;

export const stateText = (
  name: string,
  value: string | null,
  lastUpdatedAt: string | null
) => {
  let state = "waiting for first observation";
  if (value === "live") {
    state = "live";
  } else if (value === "permission-denied") {
    state = "access denied; showing last observed data";
  } else if (value === "reconnecting") {
    state = "reconnecting; showing last observed data";
  }
  return `${name}: ${state} · last update ${localTimestamp(lastUpdatedAt)}`;
};

export const JobsFilters = Page.fragment(
  (h, route: JobsRoute, namespaces: readonly string[]) => {
    const { search } = route;
    const active = [
      ...(search.filter
        ? [{ id: "filter", label: "Search", value: search.filter }]
        : []),
      ...(search.namespace
        ? [{ id: "namespace", label: "Namespace", value: search.namespace }]
        : []),
      ...(search.status
        ? [
            {
              id: "status",
              label: "Evidence",
              value: {
                events: "Any Event",
                normal: "Normal Event",
                pods: "Pods observed",
                warning: "Warning Event",
              }[search.status],
            },
          ]
        : []),
    ];
    return CollectionToolbar(h, {
      active,
      filters: h.div.class("jobs-controls").children(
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
          h.span.children("Observed evidence"),
          h.select
            .attr("data-filter", "status")
            .attrs({ "aria-label": "Observed evidence" })
            .value(search.status ?? "")
            .on("change", ({ value }) => ({
              _tag: "SearchChanged" as const,
              status:
                value === "pods" ||
                value === "warning" ||
                value === "normal" ||
                value === "events"
                  ? value
                  : undefined,
            }))
            .children(
              h.option.attrs({ value: "" }).children("All evidence"),
              h.option.attrs({ value: "pods" }).children("Job-owned Pods"),
              h.option.attrs({ value: "warning" }).children("Warning Events"),
              h.option.attrs({ value: "normal" }).children("Normal Events"),
              h.option
                .attrs({ value: "events" })
                .children("Any Job/CronJob Event")
            )
        )
      ),
      id: "jobs-filter",
      label: "Search observed batch activity",
      onClear: () => ({
        _tag: "SearchChanged" as const,
        filter: undefined,
        namespace: undefined,
        status: undefined,
      }),
      onRemove: (id) => {
        if (id === "filter") {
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
      placeholder: "Job, CronJob, Pod, UID or Event reason",
      savedViews: h.children.savedViews(),
      search: search.filter ?? "",
    });
  }
);
