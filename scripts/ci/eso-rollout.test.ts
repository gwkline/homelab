import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

import {
  externalSecretSpecDrift,
  planEsoRollout,
  rolloutSource,
  selectRolloutCandidate,
} from "./eso-rollout.ts";

const apiVersion = "external-secrets.io/v1";
const id = "agents/hermes-openrouter";
const storeId = "ClusterSecretStore/onepassword";
const knowledgeId = "agents/knowledge-db";
const root = path.join(import.meta.dirname, "../..");
const version = "1234";
const storeRef = { kind: "ClusterSecretStore", name: "onepassword" };
const testVersion = {
  op: "test",
  path: "/metadata/resourceVersion",
  value: version,
};
const data = (key: string) => [
  { remoteRef: { key }, secretKey: "OPENROUTER_API_KEY" },
];
const external = (
  spec: Record<string, unknown>,
  name = "hermes-openrouter"
) => ({
  apiVersion,
  kind: "ExternalSecret",
  metadata: { name, namespace: "agents", resourceVersion: version },
  spec: {
    data: data("openrouter/token"),
    refreshInterval: "24h",
    secretStoreRef: storeRef,
    target: { creationPolicy: "Owner", name },
    ...spec,
  },
});
const current = external({
  data: data("openrouter/OPENROUTER_API_KEY"),
  refreshInterval: "1h0m0s",
});
const desired = external({});

const manifest = (file: string) =>
  parseAllDocuments(readFileSync(path.join(root, file), "utf-8")).map(
    (doc): unknown => doc.toJSON()
  );

it("documents a controller-only pause and bounded quota attribution", () => {
  const recovery = readFileSync(
    path.join(root, "deploy/eso/README.md"),
    "utf-8"
  )
    .split("## 1Password caching and quota recovery\n")[1]
    ?.split("\n## ")[0];

  expect(recovery?.match(/^.* kubectl .* scale .*$/gmu)).toStrictEqual([
    "KUBECONFIG=~/kubeconfig-homelab kubectl -n external-secrets scale deploy/external-secrets --replicas=0",
    "KUBECONFIG=~/kubeconfig-homelab kubectl -n external-secrets scale deploy/external-secrets --replicas=<noted count>",
  ]);
  expect(recovery).toContain(
    "get deploy/external-secrets -o jsonpath='{.spec.replicas}"
  );
  expect(recovery).toContain(
    "safe only on a controller running with `--enable-leader-election=true`"
  );
  expect(recovery).toContain("target Secrets persist");
  expect(recovery).toContain(
    "`external-secrets-webhook` and `external-secrets-cert-controller` running"
  );
  expect(recovery).toContain("After authoritative provider recovery");
  expect(recovery).toContain(
    "sum by (status) (increase(externalsecret_provider_api_calls_count[1h]))"
  );
  expect(recovery).toContain(
    "topk(10, increase(externalsecret_sync_calls_error[1h]))"
  );
  expect(recovery).toContain(
    "ESO provider SDK operations by status, not billable 1Password account requests"
  );
});

it("selects only individual allowlisted manifests, with no whole-base option", () => {
  for (const allowed of [
    id,
    "agents/t3code-desktop-opencode",
    storeId,
    "backup/nas-backup-restic",
    "agents/knowledge-api-token",
  ]) {
    const source = rolloutSource(allowed);
    expect(source).toBeDefined();
    expect(
      selectRolloutCandidate(allowed, manifest(source ?? ""))
    ).toBeDefined();
  }
  for (const excluded of [
    knowledgeId,
    "deploy/nas-backup/base",
    "backup/nas-backup",
    "hermes-desktop/hermes-photon",
    "ClusterSecretStore/onepassword-hermes-desktop",
    "database/pg-primary-b2",
  ]) {
    expect(rolloutSource(excluded)).toBeUndefined();
    expect(selectRolloutCandidate(excluded, [current])).toBeUndefined();
  }
  expect(selectRolloutCandidate(id, [])).toBeUndefined();
  expect(selectRolloutCandidate(id, [desired, desired])).toBeUndefined();
  expect(
    selectRolloutCandidate(id, [{ ...desired, kind: "CronJob" }])
  ).toBeUndefined();
});

it("plans just the reviewed key and interval updates and is empty when up to date", () => {
  expect(planEsoRollout(id, current, desired)).toStrictEqual({
    patch: [
      testVersion,
      { op: "add", path: "/spec/refreshInterval", value: "24h" },
      {
        op: "add",
        path: "/spec/data/0/remoteRef/key",
        value: "openrouter/token",
      },
    ],
  });
  expect(
    planEsoRollout(
      id,
      external({
        refreshInterval: "24h0m0s",
        refreshPolicy: "Periodic",
        target: {
          creationPolicy: "Owner",
          deletionPolicy: "Retain",
          name: "hermes-openrouter",
        },
      }),
      desired
    )
  ).toStrictEqual({ patch: [] });
});

it("reports the Knowledge pooler template drift and defers the whole object", () => {
  const knowledge = (host: string) =>
    external(
      {
        target: {
          name: "knowledge-db",
          template: { data: { databaseUrl: host } },
        },
      },
      "knowledge-db"
    );
  const live = knowledge("pg-primary-rw");
  const candidate = knowledge("pg-primary-pooler-rw");
  expect(externalSecretSpecDrift(live.spec, candidate.spec)).toStrictEqual([
    "/spec/target/template/data/databaseUrl",
  ]);
  expect(planEsoRollout(knowledgeId, live, candidate)).toHaveProperty("error");
});

it("blocks unrelated store, templating, target, and data drift without printing spec values", () => {
  for (const [drift, field] of [
    [
      external({ secretStoreRef: { ...storeRef, kind: "SecretStore" } }),
      "/spec/secretStoreRef/kind",
    ],
    [external({ target: { name: "not-the-target" } }), "/spec/target/name"],
    [
      external({
        target: { creationPolicy: "Merge", name: "hermes-openrouter" },
      }),
      "/spec/target/creationPolicy",
    ],
    [
      external({
        target: { deletionPolicy: "Delete", name: "hermes-openrouter" },
      }),
      "/spec/target/deletionPolicy",
    ],
    [
      external({
        target: {
          name: "hermes-openrouter",
          template: { data: { url: "do-not-print" } },
        },
      }),
      "/spec/target/template",
    ],
    [external({ data: data("other/token") }), "/spec/data/0/remoteRef/key"],
    [
      external({
        data: [
          { remoteRef: { key: "openrouter/token" }, secretKey: "another-key" },
        ],
      }),
      "/spec/data/0/secretKey",
    ],
  ]) {
    expect(planEsoRollout(id, drift, desired)).toStrictEqual({
      error: `Unexpected spec drift: ${field}`,
    });
  }
  expect(
    planEsoRollout(id, { ...current, kind: "CronJob" }, desired)
  ).toHaveProperty("error");
  expect(
    planEsoRollout(
      id,
      { ...current, metadata: { ...current.metadata, resourceVersion: "" } },
      desired
    )
  ).toHaveProperty("error");
});

it("permits only the reviewed shared cache update", () => {
  const store = (ttl: string, vault = "homelab") => ({
    apiVersion,
    kind: "ClusterSecretStore",
    metadata: { name: "onepassword", resourceVersion: version },
    spec: {
      provider: { onepasswordSDK: { cache: { maxSize: 128, ttl }, vault } },
    },
  });
  expect(planEsoRollout(storeId, store("5m"), store("15m"))).toStrictEqual({
    patch: [
      testVersion,
      {
        op: "add",
        path: "/spec/provider/onepasswordSDK/cache",
        value: { maxSize: 128, ttl: "15m" },
      },
    ],
  });
  expect(
    planEsoRollout(storeId, store("5m", "other"), store("15m"))
  ).toStrictEqual({
    error: "Unexpected spec drift: /spec/provider/onepasswordSDK/vault",
  });
});
