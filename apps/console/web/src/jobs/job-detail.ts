import type { JobsWatch } from "@homelab/api/jobs";
import { PageLayout } from "@homelab/design/PageLayout";

import { AppRoute } from "../registry/routes.ts";
import {
  CronJobInventoryDetail,
  JobInventoryDetail,
} from "./jobs-detail-inventory.ts";
import type { ActivityGroup } from "./jobs-model.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

type DetailRoute = Extract<AppRoute, { _tag: "Job" }>;
const inventoryOf = (route: DetailRoute, inventory: JobsWatch) => {
  const job =
    route.search.podUid || route.search.eventUid
      ? undefined
      : inventory.jobs.find(
          (row) =>
            route.params.kind === "Job" &&
            row.namespace === route.params.namespace &&
            row.name === route.params.name &&
            (route.search.uid === undefined || row.uid === route.search.uid)
        );
  const cron =
    route.search.podUid || route.search.eventUid
      ? undefined
      : inventory.cronJobs.find(
          (row) =>
            route.params.kind === "CronJob" &&
            row.namespace === route.params.namespace &&
            row.name === route.params.name &&
            (route.search.uid === undefined || row.uid === route.search.uid)
        );
  const inventoryStatus =
    route.params.kind === "Job" ? inventory.jobStatus : inventory.cronJobStatus;
  return { cron, inventoryStatus, job };
};
const activityFor = (
  route: DetailRoute,
  groups: readonly ActivityGroup[],
  ownerUid: string | null | undefined
) => {
  const candidates = groups.filter(
    (group) =>
      group.namespace === route.params.namespace &&
      group.kind === route.params.kind &&
      group.name === route.params.name
  );
  let selected: ActivityGroup | undefined;
  const uid = route.search.uid ?? ownerUid;
  if (uid && !route.search.podUid && !route.search.eventUid) {
    selected = candidates.find((group) => group.uid === uid);
  } else if (route.search.podUid) {
    selected = candidates.find((group) =>
      group.pods.some((pod) => pod.uid === route.search.podUid)
    );
  } else if (route.search.eventUid) {
    selected = candidates.find((group) =>
      group.events.some((event) => event.uid === route.search.eventUid)
    );
  } else if (candidates.length === 1 && ownerUid === undefined) {
    const [onlyCandidate] = candidates;
    selected = onlyCandidate;
  }
  return { ambiguous: candidates.length > 1, selected };
};
const Activity = JobsPageDef.fragment((h, selected: ActivityGroup) =>
  h.div.class("jobs-card").children(
    h.h2.children("Instances"),
    selected.pods.length
      ? h.ul.children(
          ...selected.pods.map((pod) =>
            h.li.key(pod.uid ?? `${pod.namespace}/${pod.name}`).children(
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
              ` · ${pod.phase}${pod.waitingReason ? ` · waiting ${pod.waitingReason}` : ""}`
            )
          )
        )
      : h.p.children("No instances observed."),
    h.h2.children("Related activity"),
    selected.events.length
      ? h.ul.children(
          ...selected.events.map((event) =>
            h.li.key(event.uid).children(
              h.a
                .attrs({
                  href: AppRoute.Events.href({
                    search: {
                      involved: `${event.involvedKind}/${event.involvedName}`,
                      objectNamespace: event.involvedNamespace ?? undefined,
                      objectUid: event.involvedUid ?? undefined,
                    },
                  }),
                })
                .children(`${event.type}: ${event.reason}`),
              ` · last observed ${event.lastObservedAt ?? "time unavailable"} · count ${event.count ?? "not reported"}`
            )
          )
        )
      : h.p.children("No related activity observed.")
  )
);
export const JobDetail = JobsPageDef.fragment(
  (
    h,
    route: DetailRoute,
    groups: readonly ActivityGroup[],
    inventory: JobsWatch
  ) => {
    const { job, cron, inventoryStatus } = inventoryOf(route, inventory);
    const { selected, ambiguous } = activityFor(
      route,
      groups,
      job ? job.uid : cron?.uid
    );
    let missingMessage =
      "This owner is not present in observed activity. Its inventory source is unavailable.";
    if (ambiguous) {
      missingMessage =
        "Several observations share this name. Choose one from Automations.";
    } else if (inventoryStatus === "live") {
      missingMessage = "This automation is no longer in the observed list.";
    } else {
      missingMessage = `This owner is not present in observed activity. Its inventory source is ${inventoryStatus}.`;
    }
    const fallback =
      selected?.kind === "CronJob"
        ? "Schedule and suspension status unavailable."
        : "Run result and timing unavailable.";
    return PageLayout(h, {
      body: h.div
        .class("automation-detail")
        .children(
          job ? JobInventoryDetail(h, job) : null,
          cron ? CronJobInventoryDetail(h, cron, inventory) : null,
          job || cron
            ? null
            : h.p
                .attrs({ role: "status" })
                .children(selected ? fallback : missingMessage),
          selected ? Activity(h, selected) : null
        ),
      breadcrumbs: [
        { href: AppRoute.Jobs.href(), label: "Automations" },
        { label: route.params.namespace },
      ],
      layout: "detail",
      notice:
        inventoryStatus === "live"
          ? null
          : h.p
              .attrs({ role: "status" })
              .children("Updates unavailable. Showing last observed data."),
      title: route.params.name,
    });
  }
);
