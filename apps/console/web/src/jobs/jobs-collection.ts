import type { EventsWatch } from "@homelab/api/events";
import type { JobsWatch } from "@homelab/api/jobs";
import type { PodsWatch } from "@homelab/api/machines";
import { PageHeader } from "@homelab/design/PageHeader";

import { AppRoute } from "../registry/routes.ts";
import { JobsFilters, stateText } from "./jobs-filters.ts";
import { JobsInventoryLists } from "./jobs-inventory-list.ts";
import { activityOf, matchesActivity } from "./jobs-model.ts";
import type { ActivityGroup } from "./jobs-model.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

const Page = JobsPageDef;

type JobsRoute = Extract<AppRoute, { _tag: "Jobs" }>;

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
  (
    h,
    pods: PodsWatch,
    events: EventsWatch,
    route: JobsRoute,
    inventory: JobsWatch
  ) => {
    const groups = activityOf(pods.pods, events.events);
    const { search } = route;
    const term = (search.filter ?? "").trim().toLocaleLowerCase();
    const visible = groups.filter((group) =>
      matchesActivity(group, term, search.namespace, search.status)
    );
    const namespaces = [
      ...new Set([
        ...groups.map((group) => group.namespace),
        ...inventory.jobs.map((job) => job.namespace),
        ...inventory.cronJobs.map((job) => job.namespace),
      ]),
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
          inventory.jobStatus === "live" && inventory.cronJobStatus === "live"
            ? "Controller inventory from batch/v1, with observed Job-owned Pods and directly reported Events."
            : "Observed activity fallback: Job-owned Pods and directly reported Job/CronJob Events remain available while inventory sources are missing or reconnecting."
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
          .attrs({
            role:
              inventory.jobStatus === "permission-denied" ||
              inventory.cronJobStatus === "permission-denied"
                ? "alert"
                : "status",
          })
          .children(
            `Job inventory: ${inventory.jobStatus} · CronJob inventory: ${inventory.cronJobStatus}`
          )
      ),
      JobsInventoryLists(h, inventory, route, term),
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
