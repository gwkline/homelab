import type {
  ExternalSecretHealth,
  SecretStoreHealth,
} from "@homelab/domain/external-secrets";

const source = {
  refreshInterval: "1h",
  refreshPolicy: "Periodic",
  store: { kind: "ClusterSecretStore", name: "onepassword" },
} as const;

export const fakeExternalSecrets: readonly ExternalSecretHealth[] = [
  {
    ...source,
    condition: "failed",
    lastSync: "2026-12-01T00:00:00.000Z",
    name: "samples-api",
    namespace: "sandbox",
    reason: "SecretSyncedError",
    uid: "fixture-external-secret-samples-api",
  },
  {
    ...source,
    condition: "ready",
    lastSync: "2026-12-01T00:10:00.000Z",
    name: "samples-worker",
    namespace: "work",
    reason: null,
    uid: "fixture-external-secret-samples-worker",
  },
];

export const fakeClusterSecretStores: readonly SecretStoreHealth[] = [
  { condition: "ready", name: "onepassword", reason: null },
];
