import type { CredentialSync } from "@homelab/api/external-secrets";
import type { JobsWatch } from "@homelab/api/jobs";
import type { MachinesWatch } from "@homelab/api/machines";
import type { WorkloadsWatch } from "@homelab/api/workloads";

import { credentialSourceState } from "../credentials/credential-sync.ts";
import type { EnvelopeLike, Reading } from "../data/reading.ts";
import { healthOf } from "./overview-health.ts";
import type { SourceState } from "./overview-summary.ts";
import type { PhotosReading } from "./photos-capacity.ts";
import { recoveryFindings } from "./photos-recovery.ts";

export interface OverviewReadings {
  readonly machines: Reading<MachinesWatch>;
  readonly workloads: Reading<WorkloadsWatch>;
  readonly batch: Reading<JobsWatch>;
  readonly credentials: Reading<CredentialSync>;
  readonly photos: PhotosReading;
}

const sourceState = (
  { asOf, state }: Reading<unknown>,
  status: EnvelopeLike["status"] | undefined
): SourceState => {
  if (status === "permission-denied") {
    return "denied";
  }
  if ((status === "live" || status === "unconfirmed") && state !== "down") {
    return status;
  }
  if (asOf !== null) {
    return "paused";
  }
  return state === "down" ? "unavailable" : "waiting";
};

const photosState = (photos: PhotosReading) => {
  switch (photos?.state) {
    case "unknown":
    case "unavailable": {
      return "unavailable";
    }
    case "denied": {
      return "denied";
    }
    case "stale": {
      return "stale";
    }
    case undefined: {
      return "waiting";
    }
    default: {
      return "live";
    }
  }
};

export const watchEvidence = (
  { batch, credentials, machines, photos, workloads }: OverviewReadings,
  collapsedNodes: ReadonlySet<string> | undefined
) => {
  const states = {
    apps: sourceState(workloads, workloads.data?.deploymentStatus),
    automations: sourceState(batch, batch.data?.jobStatus),
    machines: sourceState(machines, machines.data?.status),
  };
  const watchSources = [
    {
      id: "machines",
      label: "Machines",
      lastGoodAt: machines.asOf,
      state: states.machines,
    },
    {
      id: "apps",
      label: "Apps",
      lastGoodAt: workloads.asOf,
      state: states.apps,
    },
    {
      id: "automations",
      label: "Automations",
      lastGoodAt: batch.asOf,
      state: states.automations,
    },
    {
      id: "credential sync",
      label: "Credential sync",
      lastGoodAt: credentials.asOf,
      state: credentialSourceState(credentials),
    },
    {
      id: "photos",
      label: "Photos capacity",
      lastGoodAt:
        photos && "observedAt" in photos
          ? new Date(photos.observedAt * 1000).toISOString()
          : null,
      state: photosState(photos),
    } as const,
  ];
  const apps =
    states.apps === "live" ? (workloads.data?.deployments ?? null) : null;
  const health = healthOf(
    {
      apps,
      jobs: states.automations === "live" ? (batch.data?.jobs ?? null) : null,
      machines:
        states.machines === "live"
          ? (machines.data?.machines.filter(
              (machine) => !collapsedNodes?.has(machine.name)
            ) ?? null)
          : null,
    },
    {
      extra: [
        ...(photos?.state === "pressure"
          ? [
              {
                detail: "Less than 25% free · Pause imports",
                href: "#photos-heading",
                kind: "Photos",
                name: "Media disk",
                unknown: false,
              },
            ]
          : []),
        ...recoveryFindings(
          photos && "recovery" in photos ? photos.recovery : undefined
        ),
      ],
      waiting: watchSources
        .filter(({ id, state }) => id !== "photos" && state === "waiting")
        .map(({ id }) => id),
    }
  );

  return { apps, health, states, watchSources };
};
