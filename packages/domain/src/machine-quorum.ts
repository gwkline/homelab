import type { MachineFleetHost } from "./machine-fleet.ts";

type QuorumImpact = MachineFleetHost["offlineImpact"]["quorumImpact"];

const unverified = "Quorum for current conditions has not been verified.";

export const quorumUnverified = ({ summary }: QuorumImpact) =>
  summary.endsWith(unverified);

export const unverifiedQuorum = (published: QuorumImpact): QuorumImpact => {
  const knownRisk =
    published.status === "quorum-loss" ||
    published.status === "single-server-risk";
  const qualified = quorumUnverified(published)
    ? published.summary
    : `Published assessment: ${published.summary} ${unverified}`;
  return {
    ...published,
    status: knownRisk ? published.status : "unknown",
    summary: knownRisk ? qualified : unverified,
    votingServersRemaining: "unknown",
  };
};
