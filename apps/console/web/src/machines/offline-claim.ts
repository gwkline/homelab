import type { simulateOfflineImpact } from "@homelab/domain/machine-fleet";
import { quorumUnverified } from "@homelab/domain/machine-quorum";

type OfflineImpact = ReturnType<typeof simulateOfflineImpact>;

const stoppedBy = ({
  confirmedSurvivors,
  dependentRoutes,
  singleHostOrPinnedOutages,
}: OfflineImpact) => {
  const outages = singleHostOrPinnedOutages.filter(
    (outage) =>
      outage.kind !== "storage" &&
      !(
        outage.kind === "workload" &&
        confirmedSurvivors.some(
          (survivor) =>
            survivor.kind === "workload" && survivor.name === outage.name
        )
      )
  );
  // The publisher words a route's reason as its backend service's verdict.
  const routes = dependentRoutes.filter((route) =>
    outages.some(
      ({ kind, name, reason }) =>
        kind === "service" && route.reason === `${name}: ${reason}`
    )
  );
  return [...new Set([...outages, ...routes].map(({ name }) => name))];
};

const riskOf = (impact: OfflineImpact) => {
  const { status } = impact.quorumImpact;
  if (status === "quorum-loss") {
    return "Quorum loss";
  }
  if (status === "single-server-risk") {
    return "Single-server risk";
  }
  const volume = impact.singleHostOrPinnedOutages.find(
    ({ kind }) => kind === "storage"
  );
  if (volume !== undefined) {
    return `Pinned volume: ${volume.name}`;
  }
  if (impact.capacityBlockers.length > 0) {
    return "Capacity blocked";
  }
  if (impact.maintenanceBlockers.length > 0) {
    return "Review before maintenance";
  }
  return impact.unknowns.length > 0 ? "Not verified" : "No outage reported";
};

export const offlineClaim = (impact: OfflineImpact) => {
  const stops = stoppedBy(impact);
  const more = stops.length > 2 ? ` +${stops.length - 2} more` : "";
  const claim =
    stops.length === 0
      ? riskOf(impact)
      : `Stops ${stops.slice(0, 2).join(", ")}${more}`;
  return quorumUnverified(impact.quorumImpact) && claim !== "Not verified"
    ? `${claim} (unverified)`
    : claim;
};
