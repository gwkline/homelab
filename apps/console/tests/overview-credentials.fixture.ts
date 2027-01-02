import type { CredentialSync } from "@homelab/api/external-secrets";

import type { Reading } from "../web/src/data/reading.ts";

export const credentialsReading = (
  data: Partial<CredentialSync> = {},
  state: Reading<CredentialSync>["state"] = "live"
): Reading<CredentialSync> => ({
  asOf: "2026-01-02T00:00:00.000Z",
  data: {
    failing: 0,
    lastSuccessAt: null,
    lastUpdatedAt: "2026-01-02T00:00:00.000Z",
    observed: 29,
    reasons: [],
    status: "live",
    unknown: 0,
    ...data,
  },
  state,
});

export const syncedCredentials = credentialsReading();

const waiting = {
  asOf: null,
  data: null,
  state: "connecting",
} as const;
export const idleReadings = {
  batch: waiting,
  credentials: syncedCredentials,
  machines: waiting,
  photos: null,
  workloads: waiting,
};
