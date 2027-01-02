import type {
  OverviewConnectivity,
  OverviewEvidence,
  OverviewRouteEvidence,
} from "@homelab/api/overview-evidence";

import {
  controllerSummaryOf,
  credentialIncidentOf,
  credentialSyncId,
} from "../credentials/credential-sync.ts";
import { AppRoute } from "../registry/routes.ts";
import {
  evidenceSources,
  overviewEvidenceModels,
} from "./overview-evidence-model.ts";
import type { Finding } from "./overview-health.ts";
import { watchEvidence } from "./overview-observations.ts";
import type { OverviewReadings } from "./overview-observations.ts";

type Severity = "failure" | "warning" | "unknown";
export interface OverviewIncident {
  readonly name: string;
  readonly detail: string;
  readonly kind: string;
  readonly href: string | null;
  readonly severity: Severity;
  readonly affectedRoutes?: readonly OverviewRouteEvidence[];
  readonly lastSeenAt?: string | null;
}

const affectedNode = ({
  evidence,
  proxyNode,
  backendNode,
}: OverviewRouteEvidence) => {
  switch (evidence) {
    case "proxy-node": {
      return proxyNode;
    }
    case "placement":
    case "affinity": {
      return backendNode;
    }
    default: {
      return null;
    }
  }
};

const connectivityIncidents = ({
  nodeConditions,
  placementRisks,
  routes,
}: OverviewConnectivity) => {
  const unreachable = routes.filter(({ reachable }) => !reachable);
  const nodes = nodeConditions
    .filter(({ ready }) => !ready)
    .map((condition) => ({
      ...condition,
      affectedRoutes: unreachable.filter(
        (route) => affectedNode(route) === condition.node
      ),
    }))
    .filter(({ affectedRoutes }) => affectedRoutes.length > 0);
  const collapsedNodes = new Set(nodes.map(({ node }) => node));
  const incidents: OverviewIncident[] = [
    ...nodes.map(
      ({ affectedRoutes, node, lastSeenAt, reason }): OverviewIncident => ({
        affectedRoutes,
        detail:
          reason === "NodeNotReady" || reason === null
            ? "Node reported not ready"
            : reason,
        href: AppRoute.Machine.href({ params: { name: node } }),
        kind: "Machine",
        lastSeenAt,
        name: `${node} unreachable`,
        severity: "failure",
      })
    ),
    ...unreachable
      .filter((route) => !collapsedNodes.has(affectedNode(route) ?? ""))
      .map((route): OverviewIncident => ({
        detail: "Route unreachable",
        href: null,
        kind: "Route",
        lastSeenAt: route.lastSeenAt,
        name: route.name,
        severity: "failure",
      })),
    ...placementRisks
      .filter(
        ({ replicas, distinctNodes }) => replicas >= 2 && distinctNodes === 1
      )
      .map((risk): OverviewIncident => ({
        detail: `No node redundancy: ${risk.replicas} replicas on 1 node`,
        href: null,
        kind: "Placement",
        name: risk.name,
        severity: "warning",
      })),
  ];
  return { collapsedNodes, incidents };
};

type EvidenceModels = ReturnType<typeof overviewEvidenceModels>;
const capacityIncidents = (
  capacity: EvidenceModels["capacity"]
): OverviewIncident[] => {
  const incidents: OverviewIncident[] = [];
  if (capacity) {
    const warnings = [
      ...(capacity.buildMarginBytes !== null && capacity.buildMarginBytes < 0
        ? ["Shared SSD is below the build start floor"]
        : []),
      ...(capacity.ephemeralUsedBytes !== null &&
      capacity.ephemeralLimitBytes !== null &&
      capacity.ephemeralUsedBytes >= capacity.ephemeralLimitBytes
        ? ["Pod ephemeral storage is at its limit"]
        : []),
    ];
    if (warnings.length) {
      incidents.push({
        detail: warnings.join(" · "),
        href: "#overview-work-capacity",
        kind: "Capacity",
        name: "Work T3",
        severity: "warning",
      });
    }
  }
  return incidents;
};

const protectionIncidents = (
  datasets: EvidenceModels["datasets"]
): OverviewIncident[] => {
  const incidents: OverviewIncident[] = [];
  for (const dataset of datasets) {
    for (const [kind, { state }] of [
      ["Backup", dataset.backup],
      ["Restore drill", dataset.restore],
    ] as const) {
      if (
        state === "failed" ||
        state === "overdue" ||
        state === "never" ||
        state === "disabled"
      ) {
        incidents.push({
          detail:
            state === "never"
              ? "No successful run recorded"
              : state[0]?.toUpperCase() + state.slice(1),
          href: "#overview-protection",
          kind,
          name: dataset.label,
          severity: state === "failed" ? "failure" : "warning",
        });
      }
    }
  }
  return incidents;
};

const evidenceIncidents = (
  { capacity, datasets, deploy }: EvidenceModels,
  live: ReadonlySet<string>
): OverviewIncident[] => {
  const incidents = [
    ...(live.has("work-t3") ? capacityIncidents(capacity) : []),
    ...(live.has("backups") ? protectionIncidents(datasets) : []),
  ];
  if (
    deploy &&
    live.has("deploy") &&
    (deploy.lastPassOutcome === "failed" || deploy.deferredWorkloads.length > 0)
  ) {
    incidents.push({
      detail:
        deploy.lastPassOutcome === "failed"
          ? "Last deploy pass failed"
          : "Workloads deferred in the last deploy pass",
      href: "#overview-deploy",
      kind: "Deployment",
      name: "Deploy status",
      severity: deploy.lastPassOutcome === "failed" ? "failure" : "warning",
    });
  }
  return incidents;
};

// One incident however many resources fail: they are not separate app outages.
const credentialIncidents = (
  { credentials }: OverviewReadings,
  apps: Parameters<typeof controllerSummaryOf>[0]
): OverviewIncident[] => {
  const incident = credentialIncidentOf(credentials);
  if (!incident) {
    return [];
  }
  return [
    {
      detail: [
        ...(incident.live ? [] : ["Last known"]),
        incident.summary,
        controllerSummaryOf(apps),
      ].join(" · "),
      href: AppRoute.Issues.href({ search: { selected: credentialSyncId } }),
      kind: "Credentials",
      lastSeenAt: incident.data.lastUpdatedAt,
      name: incident.title,
      severity: incident.confirmed ? "warning" : "unknown",
    },
  ];
};

const liveIncident = ({ unknown, ...finding }: Finding): OverviewIncident => ({
  ...finding,
  severity: unknown ? "unknown" : "failure",
});

const severityRank: Record<Severity, number> = {
  failure: 0,
  unknown: 2,
  warning: 1,
};

export const reduceOverviewIncidents = (
  readings: OverviewReadings,
  evidence: OverviewEvidence | null,
  nowMs: number,
  { evidenceDown = false }: { readonly evidenceDown?: boolean } = {}
) => {
  const published = evidenceSources(evidence, evidenceDown);
  const live = new Set(
    published.filter(({ state }) => state === "live").map(({ id }) => id)
  );
  const connectivity =
    evidence && live.has("connectivity")
      ? connectivityIncidents(evidence.connectivity)
      : null;
  const { apps, health, states, watchSources } = watchEvidence(
    readings,
    connectivity?.collapsedNodes
  );
  const models = overviewEvidenceModels(evidence, nowMs, live);
  const credentials = credentialIncidents(readings, apps);
  const incidents = [
    ...credentials,
    ...(connectivity?.incidents ?? []),
    ...health.findings.map(liveIncident),
    ...evidenceIncidents(models, live),
  ].toSorted((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  const actionableCount = incidents.filter(
    ({ severity }) => severity !== "unknown"
  ).length;
  const freshness = [...watchSources, ...published];
  if (!evidence && evidenceDown) {
    freshness.push({
      id: "overview",
      label: "Overview evidence",
      lastGoodAt: null,
      state: "unavailable",
    });
  }
  const anyUnknown = freshness.some(
    ({ state }) => state !== "live" && state !== "waiting"
  );
  const noActionTitle =
    credentials.length > 0 || (anyUnknown && incidents.length === 0)
      ? "Some status is unknown"
      : health.title;
  return {
    ...models,
    actionableCount,
    apps,
    coverage: health.coverage,
    freshness,
    incidents,
    states,
    title:
      actionableCount > 0
        ? `${actionableCount} ${actionableCount === 1 ? "item needs" : "items need"} attention`
        : noActionTitle,
  };
};

export type OverviewIncidents = ReturnType<typeof reduceOverviewIncidents>;
