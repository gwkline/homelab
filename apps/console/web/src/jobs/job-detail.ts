import type { JobsWatch } from "@homelab/api/jobs";
import { PageHeader } from "@homelab/design/PageHeader";

import { AppRoute } from "../registry/routes.ts";
import {
  CronJobInventoryDetail,
  JobInventoryDetail,
} from "./jobs-detail-inventory.ts";
import type { ActivityGroup } from "./jobs-model.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

// oxlint-disable-next-line complexity -- one detail route keeps inventory, UID-linked history, Pods, and Events together.
export const JobDetail = JobsPageDef.fragment(
  // oxlint-disable-next-line complexity -- detail renders inventory and UID-linked observations together.
  // slop: one route composes safe inventory, UID-linked child Jobs, Pods and Events.
  (
    h,
    route: Extract<AppRoute, { _tag: "Job" }>,
    groups: readonly ActivityGroup[],
    inventory: JobsWatch
  ) => {
    const job = inventory.jobs.find(
      (row) =>
        row.namespace === route.params.namespace &&
        row.name === route.params.name &&
        (route.search.uid === undefined || row.uid === route.search.uid)
    );
    const cron = inventory.cronJobs.find(
      (row) =>
        row.namespace === route.params.namespace &&
        row.name === route.params.name &&
        (route.search.uid === undefined || row.uid === route.search.uid)
    );
    const inventoryStatus =
      route.params.kind === "Job"
        ? inventory.jobStatus
        : inventory.cronJobStatus;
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
    let missingMessage =
      "This owner is not present in observed activity. Its inventory source is unavailable.";
    if (candidates.length > 1) {
      missingMessage =
        "Several observations share this name. Open a UID-scoped row from the collection.";
    } else if (inventoryStatus === "live") {
      missingMessage =
        "This workload is not present in the current inventory; it may have been deleted.";
    } else {
      missingMessage = `This owner is not present in observed activity. Its inventory source is ${inventoryStatus}.`;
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
          job || cron
            ? "Batch controller inventory · member Pods and Events are matched by owner UID."
            : "Observed activity fallback · batch inventory is missing or denied."
        ),
      job ? JobInventoryDetail(h, job) : null,
      cron ? CronJobInventoryDetail(h, cron, inventory) : null,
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
        : h.p.attrs({ role: "status" }).children(missingMessage),
      h.a
        .attrs({ href: AppRoute.Jobs.href() })
        .children("Back to Jobs & CronJobs")
    );
  }
);
