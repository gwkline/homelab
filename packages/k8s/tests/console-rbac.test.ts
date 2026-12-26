import { readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, it } from "vitest";

const manifest = readFileSync(
  path.resolve(import.meta.dirname, "../../../deploy/console/base/rbac.yaml"),
  "utf-8"
);

describe("Console pod log RBAC", () => {
  it("grants only get on the namespaced pod log subresource", () => {
    const rule = manifest.match(
      /- apiGroups: \[""\]\n {4}resources: \["pods\/log"\]\n {4}verbs: \["(?<verbs>[^"]+)"\]/u
    );
    assert.isNotNull(rule, "the pod log rule is explicit and narrow");
    assert.equal(rule?.groups?.verbs, "get");
    assert.notMatch(manifest, /resources: \[[^\]]*pods\/exec/u);
    assert.notMatch(
      manifest,
      /resources: \[[^\]]*pods\/log[^\]]*\]\n {4}verbs: \[[^\]]*(?:create|update|patch|delete|list|watch)/u
    );
  });
});

describe("Console External Secrets RBAC", () => {
  it("separates status observations from scoped resync writes without core Secret access", () => {
    const writeManifest = readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../deploy/console/base/action-rbac.yaml"
      ),
      "utf-8"
    );
    assert.include(
      manifest,
      'resources: ["externalsecrets"]\n    verbs: ["list", "watch"]'
    );
    assert.include(
      manifest,
      'resources: ["clustersecretstores"]\n    verbs: ["list"]'
    );
    assert.include(
      writeManifest,
      "resources: [externalsecrets]\n    verbs: [get, patch]"
    );
    const namespaces = [
      ...writeManifest.matchAll(
        /kind: RoleBinding\nmetadata:\n {2}name: console-actions-external-secrets\n {2}namespace: (?<namespace>\w+)/gu
      ),
    ];
    assert.deepEqual(
      namespaces.map((match) => match.groups?.namespace),
      ["agents", "database", "sandbox", "tailscale", "work"]
    );
    assert.notMatch(
      `${manifest}\n${writeManifest}`,
      /resources: \[[^\]]*(?:^|[,[" ])secrets(?:[" ,\]])/mu
    );
  });
});

describe("Console HA RBAC", () => {
  it("limits Lease writes to the two pre-created action guards", () => {
    const rbac = readFileSync(
      new URL("../../../deploy/console/base/action-rbac.yaml", import.meta.url),
      "utf-8"
    );
    assert.include(
      rbac,
      "apiGroups: [coordination.k8s.io]\n    resources: [leases]\n    resourceNames: [console-actions-deployer, console-actions-storage]\n    verbs: [get, update]"
    );
    assert.lengthOf(rbac.match(/resources: \[leases\]/gu) ?? [], 1);
    assert.notInclude(manifest, "coordination.k8s.io");
  });

  it("keeps record storage append-only and on the executor's existing role", () => {
    const rbac = readFileSync(
      new URL("../../../deploy/console/base/action-rbac.yaml", import.meta.url),
      "utf-8"
    );
    assert.include(
      rbac,
      'name: console-actions-audit\n  namespace: console-audit\nrules:\n  - apiGroups: [""]\n    resources: [configmaps]\n    verbs: [create, list]'
    );
    assert.include(
      rbac,
      'name: console-knowledge-audit\n  namespace: console-audit\nrules:\n  - apiGroups: [""]\n    resources: [configmaps]\n    verbs: [create]'
    );
  });
});
