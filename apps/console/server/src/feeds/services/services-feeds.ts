import type { WatchStatus } from "@homelab/api/live";
import type { Ingress } from "@homelab/domain/ingress";
import type { Service } from "@homelab/domain/service";

// The internal feed between the fold and the RPC layer: the three folded
// maps plus the one status the envelope states, and the shaping of that
// feed into the contract's whole-state envelope.
import type { ServicesWatch } from "../../../../../../packages/api/src/services.ts";
import { servicesWithPods } from "./services-folds.ts";
import type { ServicePod } from "./services-kinds.ts";

export interface ServicesFeed {
  readonly ingresses: ReadonlyMap<string, Ingress>;
  readonly lastUpdatedAt: string | null;
  readonly pods: ReadonlyMap<string, ServicePod>;
  readonly services: ReadonlyMap<string, Service>;
  readonly since: string | null;
  readonly status: WatchStatus;
}

// A route is the ingress's own backend, carried beside the ingress so a
// page can say what this front door exposes without re-walking rules.
const routesOf = (ingress: Ingress) => ingress.backends;

export const servicesFeedToWatch = (feed: ServicesFeed): ServicesWatch => ({
  ingresses: [...feed.ingresses.values()].map((ingress) => ({
    ingress,
    routes: routesOf(ingress),
  })),
  lastUpdatedAt: feed.lastUpdatedAt,
  services: servicesWithPods(feed.services, feed.pods),
  since: feed.since,
  status: feed.status,
});

// Three watches feed one envelope, so their states combine rather than
// overwrite: a refusal anywhere is the story the page must show, then a
// reconnect, and only when all three are live is the whole feed live.
const severity = (status: WatchStatus): number => {
  if (status === "permission-denied") {
    return 2;
  }
  if (status === "reconnecting") {
    return 1;
  }
  return 0;
};

export const combinedStatus = (
  statuses: readonly WatchStatus[]
): WatchStatus => {
  let worst: WatchStatus = "live";
  for (const status of statuses) {
    if (severity(status) > severity(worst)) {
      worst = status;
    }
  }
  return worst;
};
