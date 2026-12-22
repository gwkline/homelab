import type { JobsWatch } from "@homelab/api/jobs";

import type { AppRoute } from "../registry/routes.ts";

type DetailRoute = Extract<AppRoute, { _tag: "Job" }>;
export const selectedAutomation = (
  route: DetailRoute,
  inventory: JobsWatch
) => {
  const matches = (row: {
    name: string;
    namespace: string;
    uid: string | null;
  }) =>
    !route.search.podUid &&
    !route.search.eventUid &&
    row.namespace === route.params.namespace &&
    row.name === route.params.name &&
    (route.search.uid === undefined || row.uid === route.search.uid);
  return {
    cron:
      route.params.kind === "CronJob"
        ? inventory.cronJobs.find(matches)
        : undefined,
    inventoryStatus:
      route.params.kind === "Job"
        ? inventory.jobStatus
        : inventory.cronJobStatus,
    job: route.params.kind === "Job" ? inventory.jobs.find(matches) : undefined,
  };
};
