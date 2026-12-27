import type {
  OverviewEvidence,
  OverviewRouteEvidence,
} from "@homelab/api/overview-evidence";
import { DateTime, Effect, Layer } from "effect";

import {
  emptyOverviewEvidence,
  OverviewEvidenceSource,
} from "./overview-evidence-rpc.ts";

const GIB = 1024 ** 3;

const route = (
  name: string,
  evidence: OverviewRouteEvidence["evidence"],
  lastSeenAt: string,
  backendNode: string | null,
  proxyNode: string | null = null
): OverviewRouteEvidence => ({
  backendNode,
  evidence,
  id: `demo/${name}`,
  lastSeenAt,
  name,
  proxyNode,
  reachable: false,
  serviceId: `demo/${name}`,
  strandedProxy: evidence === "proxy-node" && backendNode !== proxyNode,
});

export const OverviewEvidenceFixture = Layer.succeed(OverviewEvidenceSource, {
  read: Effect.gen(function* () {
    const now = yield* DateTime.now;
    const at = (hours: number) =>
      DateTime.formatIso(DateTime.subtract(now, { hours }));
    const observedAt = DateTime.formatIso(now);
    const snapshot = emptyOverviewEvidence(observedAt);
    return {
      connectivity: {
        nodeConditions: [
          {
            lastSeenAt: at(1),
            node: "desktop",
            ready: false,
            reason: "NodeNotReady",
          },
          {
            lastSeenAt: observedAt,
            node: "server",
            ready: true,
            reason: null,
          },
        ],
        placementRisks: [
          {
            distinctNodes: 1,
            name: "Relay",
            namespace: "demo",
            node: "server",
            replicas: 2,
            serviceId: "demo/relay",
          },
        ],
        routes: [
          route("Media", "placement", at(1), "desktop"),
          route("Workspace", "affinity", at(1), "desktop"),
          route("Library", "proxy-node", at(1), "server", "desktop"),
          route("Search", "none", at(0.5), "server"),
        ],
      },
      datasets: snapshot.datasets.map((dataset) => {
        switch (dataset.id) {
          case "nas": {
            return {
              ...dataset,
              backup: { lastCompletedAt: at(12), note: null, state: "ok" },
              cadenceHours: 168,
              restore: {
                lastVerifiedAt: at(48),
                note: null,
                state: "verified",
              },
            };
          }
          case "photos": {
            return {
              ...dataset,
              backup: { lastCompletedAt: at(72), note: null, state: "overdue" },
              cadenceHours: 24,
              restore: { ...dataset.restore, state: "never" },
            };
          }
          case "postgres": {
            return {
              ...dataset,
              backup: { lastCompletedAt: at(6), note: null, state: "ok" },
              cadenceHours: 24,
              restore: {
                ...dataset.restore,
                note: "Restore drill template is suspended; no drill has completed",
                state: "suspended-template",
              },
            };
          }
          case "work-t3": {
            return {
              ...dataset,
              backup: { ...dataset.backup, state: "disabled" },
              restore: { ...dataset.restore, state: "never" },
            };
          }
          default: {
            return dataset;
          }
        }
      }),
      deploy: {
        deferredWorkloads: [
          { name: "media", namespace: "demo", reason: "Target node offline" },
        ],
        deployedRevision: "47db8af",
        detailsHref: "/workloads",
        lastPassAt: at(1),
        lastPassOutcome: "partial",
        latestGreenMainRevision: "a3e129c",
        manualChanges: [],
        nextStep:
          "Check the target node before investigating the deferred rollout.",
        observedAt,
        state: "available",
      },
      provenance: {
        ...snapshot.provenance,
        sources: snapshot.provenance.sources.map((source) => ({
          ...source,
          observedAt,
          status: "live",
        })),
      },
      workT3Capacity: {
        buildStartFloorBytes: 25 * GIB,
        colocatedPvcClaims: ["workspace-data", "workspace-state"],
        ephemeralLimitBytes: 16 * GIB,
        ephemeralUsedBytes: Math.round(14.2 * GIB),
        lastEvictionCause:
          "Previous pod exceeded 16 GiB local ephemeral storage",
        observedAt,
        serverThresholdBytes: 10 * GIB,
        sharedSsdAvailableBytes: 45.5 * GIB,
        state: "available",
      },
    } satisfies OverviewEvidence;
  }),
});
