import { PageHeader } from "@homelab/design/PageHeader";

import { AppRoute } from "../registry/routes.ts";
import type { ActivityGroup } from "./jobs-model.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

export const JobDetail = JobsPageDef.fragment(
  (
    h,
    route: Extract<AppRoute, { _tag: "Job" }>,
    groups: readonly ActivityGroup[]
  ) => {
    const candidates = groups.filter(
      (group) =>
        group.namespace === route.params.namespace &&
        group.kind === route.params.kind &&
        group.name === route.params.name
    );
    let selected: ActivityGroup | undefined;
    if (route.search.uid) {
      selected = candidates.find((group) => group.uid === route.search.uid);
    } else if (route.search.podUid) {
      selected = candidates.find((group) =>
        group.pods.some((pod) => pod.uid === route.search.podUid)
      );
    } else if (route.search.eventUid) {
      selected = candidates.find((group) =>
        group.events.some((event) => event.uid === route.search.eventUid)
      );
    } else if (candidates.length === 1) {
      const [onlyCandidate] = candidates;
      selected = onlyCandidate;
    }
    return h.section.class("page jobs-page").children(
      PageHeader(h, {
        breadcrumbs: [
          { href: AppRoute.Jobs.href(), label: "Jobs & CronJobs" },
          { label: route.params.namespace },
        ],
        title: `${route.params.kind} ${route.params.name}`,
      }),
      h.p
        .class("jobs-note")
        .children(
          "Observed activity only · Job and CronJob inventory is unavailable to this Console reader."
        ),
      selected
        ? h.div.class("jobs-card").children(
            h.dl.children(
              h.dt.children("Namespace"),
              h.dd.children(selected.namespace),
              h.dt.children("Observed UID"),
              h.dd.children(selected.uid ?? "Unavailable from this source"),
              h.dt.children("Observed Pods"),
              h.dd.children(String(selected.pods.length)),
              h.dt.children("Job start time"),
              h.dd.children("Unavailable without Job inventory"),
              h.dt.children("Job completion time"),
              h.dd.children("Unavailable without Job inventory"),
              h.dt.children("Run duration"),
              h.dd.children("Unavailable without Job inventory"),
              selected.kind === "CronJob"
                ? h.dt.children("Schedule and suspension")
                : null,
              selected.kind === "CronJob"
                ? h.dd.children("Unavailable without CronJob inventory")
                : null
            ),
            h.h2.children("Observed member Pods"),
            selected.pods.length
              ? h.ul.children(
                  ...selected.pods.map((pod) =>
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
              : h.p.children("No Job-owned Pods are currently observed."),
            h.h2.children("Observed Events"),
            selected.events.length
              ? h.ul.children(
                  ...selected.events.map((event) =>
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
                      ` · last observed ${event.lastObservedAt ?? "time unavailable"} · count ${event.count ?? "not reported"}`
                    )
                  )
                )
              : h.p.children(
                  "No matching Job or CronJob Events are currently observed."
                )
          )
        : h.p
            .attrs({ role: "status" })
            .children(
              candidates.length > 1
                ? "Several observations share this name. Open a UID-scoped row from the collection."
                : "This owner is not present in the current observed activity. Sources may be denied or stale."
            ),
      h.a
        .attrs({ href: AppRoute.Jobs.href() })
        .children("Back to Jobs & CronJobs")
    );
  }
);
