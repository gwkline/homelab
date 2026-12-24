import type { EventsWatch } from "@homelab/api/events";
import type { JobsWatch } from "@homelab/api/jobs";
import type { PodsWatch } from "@homelab/api/machines";
import { PageLayout } from "@homelab/design/PageLayout";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { JobsFilters, stateText } from "./jobs-filters.ts";
import { JobsInventoryLists } from "./jobs-inventory-list.ts";
import { activityOf, matchesActivity } from "./jobs-model.ts";
import type { ActivityGroup } from "./jobs-model.ts";
import { JobsPageDef } from "./jobs-page-def.ts";
import { isOutcome } from "./jobs-route.ts";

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

const eventTime = <M>(h: Html.H<M>, value: string | null) => {
  if (value === null) {
    return "Time unavailable";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Time unavailable";
  }
  return h.time
    .attrs({
      "aria-label": `Exact timestamp ${value}`,
      datetime: value,
      title: value,
    })
    .children(date.toLocaleString());
};

const activityLabel = (group: ActivityGroup) =>
  [
    group.pods.length
      ? `${group.pods.length} instance${group.pods.length === 1 ? "" : "s"}`
      : "",
    group.events.length
      ? `${group.events.length} event${group.events.length === 1 ? "" : "s"}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
const BatchActivityCards = Page.fragment(
  (h, groups: readonly ActivityGroup[]) =>
    h.div.class("jobs-list").children(
      ...groups.map((group) =>
        h.article
          .key(group.key)
          .class("jobs-card", "activity-row")
          .children(
            h.h3.children(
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
                .children(group.name)
            ),
            h.span.children(group.namespace),
            h.details.children(
              h.summary.children(activityLabel(group)),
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
                          " · ",
                          eventTime(h, event.lastObservedAt)
                        )
                      )
                  )
                : null
            )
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
    const sourceWarnings = [
      stateText("Instance", pods.status, pods.lastUpdatedAt),
      stateText("Activity", events.status, events.lastUpdatedAt),
      stateText("Run", inventory.jobStatus, inventory.lastUpdatedAt),
      stateText("Schedule", inventory.cronJobStatus, inventory.lastUpdatedAt),
    ].filter(Boolean);
    const runsOnly = isOutcome(search.status);
    const activity = visible.length
      ? BatchActivityCards(h, visible)
      : h.p
          .attrs({ role: "status" })
          .children(
            groups.length
              ? "No observed activity matches these filters."
              : "No activity observed."
          );
    const warned = visible.filter((group) =>
      group.events.some((event) => event.type === "Warning")
    ).length;
    const activityOpen = search.activity
      ? search.activity === "open"
      : Boolean(term || search.namespace || search.status);
    return PageLayout(h, {
      body: h.div.class("automation-list").children(
        search.status && !runsOnly
          ? null
          : JobsInventoryLists(h, inventory, route, term),
        runsOnly
          ? null
          : h.details
              .class("jobs-activity")
              .attrs({ open: activityOpen ? "open" : undefined })
              .children(
                h.summary
                  // The route owns `open`; the native toggle would flip it back.
                  .on(
                    "click",
                    {
                      _tag: "ActivityToggled",
                      activity: activityOpen ? "closed" : "open",
                    },
                    { preventDefault: true }
                  )
                  .children(
                    h.h2.children(`Related activity · ${visible.length}`),
                    warned ? h.strong.children(`${warned} with warnings`) : null
                  ),
                activity
              )
      ),
      layout: "collection",
      notice: sourceWarnings.length
        ? h.div
            .class("jobs-source")
            .attrs({ role: "status" })
            .children(...sourceWarnings.map((warning) => h.p.children(warning)))
        : null,
      title: "Automations",
      toolbar: JobsFilters(h, route, namespaces),
    });
  }
);
