import type { WatchStatus } from "@homelab/api/live";
// The internal feed between the fold and the RPC layer: the three folded
// maps plus the one status the envelope states, and the shaping of that
// feed into the contract's whole-state envelope.
import type { ServicesWatch } from "@homelab/api/services";
import type { Ingress } from "@homelab/domain/ingress";
import type { Service } from "@homelab/domain/service";

import { servicesWithPods } from "./services-folds.ts";
import type { ServicePod } from "./services-kinds.ts";

export interface ServicesFeed {
  readonly ingresses: ReadonlyMap<string, Ingress>;
  readonly ingressesStatus: WatchStatus;
  readonly lastUpdatedAt: string | null;
  readonly pods: ReadonlyMap<string, ServicePod>;
  readonly services: ReadonlyMap<string, Service>;
  readonly servicesStatus: WatchStatus;
  readonly podsStatus: WatchStatus;
  readonly since: string | null;
  readonly status: WatchStatus;
}

export const servicesFeedToWatch = (feed: ServicesFeed): ServicesWatch => ({
  ingresses: [...feed.ingresses.values()].map((ingress) => ({
    ingress,
    routes: ingress.backends,
  })),
  ingressesStatus: feed.ingressesStatus,
  lastUpdatedAt: feed.lastUpdatedAt,
  podsStatus: feed.podsStatus,
  services: servicesWithPods(feed.services, feed.pods),
  servicesStatus: feed.servicesStatus,
  since: feed.since,
  status: feed.status,
});

// Three watches feed one envelope, so their states combine rather than
// overwrite: a refusal anywhere is the story the page must show, then a
// reconnect, and only when all three are live is the whole feed live.
export const combinedStatus = (
  statuses: readonly WatchStatus[]
): WatchStatus => {
  if (statuses.includes("permission-denied")) {
    return "permission-denied";
  }
  if (statuses.includes("reconnecting")) {
    return "reconnecting";
  }
  return statuses.includes("unconfirmed") ? "unconfirmed" : "live";
};
