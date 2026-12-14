import type { EventsWatch } from "@homelab/api/events";
import type { PodsWatch } from "@homelab/api/machines";
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { PageHeader } from "@homelab/design/PageHeader";

import { AppRoute } from "../registry/routes.ts";
import { activityOf, matchesActivity } from "./jobs-model.ts";
import type { ActivityGroup } from "./jobs-model.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

const Page = JobsPageDef;
type JobsRoute = Extract<AppRoute, { _tag: "Jobs" }>;

const stateText = (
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
  return `${name}: ${state} · last update ${lastUpdatedAt ?? "unknown"}`;
};

const JobsFilters = Page.fragment(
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
      search: search.filter ?? "",
    });
  }
);

const searchFor = (group: ActivityGroup) => {
  const search: { uid?: string; podUid?: string; eventUid?: string } = {};
  if (group.uid) {
    search.uid = group.uid;
  } else if (group.pods[0]?.uid) {
    search.podUid = group.pods[0].uid;
  } else if (group.events.length === 1 && group.events[0]) {
    search.eventUid = group.events[0].uid;
  }
  return search;
};

const BatchActivityCards = Page.fragment(
  (h, groups: readonly ActivityGroup[]) =>
    h.div.class("jobs-list").children(
      ...groups.map((group) =>
        h.article
          .key(group.key)
          .class("jobs-card")
          .children(
            h.h2.children(
              h.a
                .attrs({
                  href: AppRoute.Job.href({
                    params: {
                      kind: group.kind,
                      name: group.name,
                      namespace: group.namespace,
                    },
                    search: searchFor(group),
                  }),
                })
                .children(`${group.kind} ${group.name}`)
            ),
            h.p.children(
              `${group.namespace} · ${group.uid ? `UID ${group.uid}` : "identity UID unavailable"} · ${group.pods.length} observed Pod${group.pods.length === 1 ? "" : "s"} · ${group.events.length} directly reported Event${group.events.length === 1 ? "" : "s"}`
            ),
            group.pods.length
              ? h.ul.children(
                  ...group.pods.map((pod) =>
                    h.li
                      .key(pod.uid ?? `${pod.namespace}/${pod.name}`)
                      .children(
                        h.a
                          .attrs({
                            href: AppRoute.Pod.href({
                              params: {
                                name: pod.name,
                                namespace: pod.namespace,
                              },
                            }),
                          })
                          .children(pod.name),
                        ` · Pod phase ${pod.phase}${pod.waitingReason ? ` · waiting ${pod.waitingReason}` : ""}`
                      )
                  )
                )
              : null,
            group.events.length
              ? h.ul.children(
                  ...group.events
                    .toSorted((a, b) =>
                      (b.lastObservedAt ?? "").localeCompare(
                        a.lastObservedAt ?? ""
                      )
                    )
                    .map((event) =>
                      h.li.key(event.uid).children(
                        h.a
                          .attrs({
                            href: AppRoute.Events.href({
                              search: {
                                involved: `${event.involvedKind}/${event.involvedName}`,
                                objectNamespace:
                                  event.involvedNamespace ?? undefined,
                                objectUid: event.involvedUid ?? undefined,
                              },
                            }),
                          })
                          .children(`${event.type}: ${event.reason}`),
                        ` · ${event.lastObservedAt ?? "time unavailable"}`
                      )
                    )
                )
              : null
          )
      )
    )
);

export const JobsCollection = Page.fragment(
  (h, pods: PodsWatch, events: EventsWatch, route: JobsRoute) => {
    const groups = activityOf(pods.pods, events.events);
    const { search } = route;
    const term = (search.filter ?? "").trim().toLocaleLowerCase();
    const visible = groups.filter((group) =>
      matchesActivity(group, term, search.namespace, search.status)
    );
    const namespaces = [
      ...new Set(groups.map((group) => group.namespace)),
    ].toSorted();
    return h.section.class("page jobs-page").children(
      PageHeader(h, {
        breadcrumbs: [
          { label: "Infrastructure" },
          { label: "Jobs & CronJobs" },
        ],
        title: "Jobs & CronJobs",
      }),
      h.p
        .class("jobs-note")
        .children(
          "Observed activity only. This page reports Job-owned Pods and directly reported Job/CronJob Events. It does not have Job or CronJob inventory, so it cannot report schedules, completion counts, durations or infer failed runs."
        ),
      JobsFilters(h, route, namespaces),
      h.div.class("jobs-source").children(
        h.p
          .attrs({
            "aria-live": "polite",
            role: pods.status === "permission-denied" ? "alert" : "status",
          })
          .children(
            stateText("Job-owned Pod source", pods.status, pods.lastUpdatedAt)
          ),
        h.p
          .attrs({
            "aria-live": "polite",
            role: events.status === "permission-denied" ? "alert" : "status",
          })
          .children(
            stateText(
              "Job/CronJob Event source",
              events.status,
              events.lastUpdatedAt
            )
          ),
        h.p
          .attrs({ role: "status" })
          .children(
            "Full inventory unavailable: the committed console-reader ClusterRole does not grant batch/jobs or batch/cronjobs list/watch, and no typed Console feed is registered."
          )
      ),
      visible.length === 0
        ? h.p
            .attrs({ role: "status" })
            .children(
              groups.length
                ? "No observed activity matches these filters."
                : "No Job-owned Pods or Job/CronJob Events are currently observed."
            )
        : BatchActivityCards(h, visible)
    );
  }
);
