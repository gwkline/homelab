import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { isMap, parseAllDocuments } from "yaml";

import { manifests as hermes } from "../../deploy/hermes/manifests.ts";
import { manifests as longhorn } from "../../deploy/longhorn/manifests.ts";
import {
  canaryNodeImage,
  canaryNodeTag,
  manifests as policies,
} from "../../deploy/policies/manifests.ts";
import { manifests as postgres } from "../../deploy/postgres/manifests.ts";
import { manifests as t3code } from "../../deploy/t3code/manifests.ts";
import type { ManifestBundle } from "./manifest-schema.ts";
import {
  bases,
  renderBase,
  renderCoreRoute,
  renderManifests,
} from "./render-manifests.ts";

it("registers every non-vendored deploy base for drift checks", () => {
  const deployDir = path.join(import.meta.dirname, "../../deploy");
  const vendored = new Set(["cnpg", "eso"]);
  const managed = readdirSync(deployDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !vendored.has(entry.name) &&
        existsSync(path.join(deployDir, entry.name, "base"))
    )
    .map((entry) => entry.name)
    .toSorted();

  expect(Object.keys(bases).toSorted()).toStrictEqual(managed);
});

it.live("committed YAML matches the typed manifests", () =>
  Effect.gen(function* verifyCommittedYaml() {
    const problems = yield* renderManifests(
      path.join(import.meta.dirname, "../.."),
      "check"
    );
    expect(problems).toStrictEqual([]);
  }).pipe(Effect.provide(NodeServices.layer))
);

it.effect.each(["standalone", "ha"] as const)(
  "preserves shared and base Kustomize labels on each %s core route resource",
  (profile) =>
    Effect.gen(function* verifyCoreRouteLabels() {
      const routes = [
        "console",
        "email-classifier",
        "executor",
        "knowledge",
        "t3code",
        "work-t3code",
      ] as const;
      for (const route of routes) {
        const yaml = yield* renderCoreRoute(profile, route);
        const docs = parseAllDocuments(yaml);
        expect(docs).toHaveLength(route === "console" ? 2 : 1);
        for (const doc of docs) {
          const labels = doc.getIn(["metadata", "labels"]);
          expect(isMap(labels) ? labels.toJSON() : null).toMatchObject({
            "app.kubernetes.io/managed-by": "kustomize",
            "app.kubernetes.io/name": route,
            "app.kubernetes.io/part-of": "homelab",
          });
        }
      }
    }).pipe(Effect.provide(NodeServices.layer))
);

it.live("generated egress canary keeps its Renovate image tag comment", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "canary-manifests-test-"));
  t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));

  return Effect.gen(function* verifyCanaryImageTags() {
    expect(yield* renderManifests(root, "write")).toStrictEqual([]);
    const source = readFileSync(
      path.join(root, "deploy/policies/base/egress-canary.yaml"),
      "utf-8"
    );
    const imageLine = `image: ${canaryNodeImage} # ${canaryNodeTag}`;
    expect(
      source
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("image:"))
    ).toStrictEqual([imageLine]);
  }).pipe(Effect.provide(NodeServices.layer));
});

it.live("a canary tag-only change is detected and rewritten", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "canary-tag-drift-test-"));
  t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const base = "deploy/policies/base";
  const filename = "egress-canary.yaml";
  const relative = path.join(base, filename);
  const file = path.join(root, relative);
  const committed = readFileSync(
    path.join(import.meta.dirname, "../..", relative),
    "utf-8"
  );
  mkdirSync(path.join(root, base), { recursive: true });
  writeFileSync(file, committed);
  const bundle = { [filename]: policies[filename] };
  const nextTag = `${canaryNodeTag}-test`;
  const imageTags = new Map([[canaryNodeImage, nextTag]]);
  const render = (mode: "check" | "write") =>
    renderBase(root, "policies", bundle, mode, [], imageTags);

  return Effect.gen(function* verifyTagOnlyDrift() {
    expect(yield* render("check")).toStrictEqual([
      `${relative}: image tag comment drift`,
    ]);
    expect(readFileSync(file, "utf-8")).toBe(committed);
    expect(yield* render("write")).toStrictEqual([]);
    expect(
      readFileSync(file, "utf-8").split(
        `image: ${canaryNodeImage} # ${nextTag}`
      )
    ).toHaveLength(2);
    expect(yield* render("check")).toStrictEqual([]);
  }).pipe(Effect.provide(NodeServices.layer));
});

const fixtures = {
  "empty.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "nonempty" } },
  ],
  "invalid.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "valid" } },
  ],
  "missing.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "one" } },
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "two" } },
  ],
  "modified.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "expected" } },
  ],
  "unchanged.yaml": [
    { apiVersion: "v1", kind: "Namespace", metadata: { name: "same" } },
  ],
} satisfies ManifestBundle;

it.live(
  "render detects modified, missing, extra, invalid and empty YAML",
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "leaf-manifests-test-"));
    t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
    const base = "deploy/fixture/base";
    const dir = path.join(root, base);
    mkdirSync(dir, { recursive: true });
    const same =
      "# preserve this comment\nmetadata: { name: same }\nkind: Namespace\napiVersion: v1\n";
    writeFileSync(path.join(dir, "unchanged.yaml"), same);
    writeFileSync(
      path.join(dir, "modified.yaml"),
      "apiVersion: v1\nkind: Namespace\nmetadata: {name: different}\n"
    );
    writeFileSync(path.join(dir, "extra.yaml"), "kind: Namespace\n");
    writeFileSync(path.join(dir, "invalid.yaml"), "metadata: [\n");
    writeFileSync(path.join(dir, "empty.yaml"), "# no documents\n");
    writeFileSync(path.join(dir, "extra.txt"), "not YAML\n");

    return Effect.gen(function* verifyDrift() {
      const check = renderBase(root, "fixture", fixtures, "check");
      const problems = yield* check;
      expect(problems.length).toBe(5);
      expect(problems).toContain(`${base}/modified.yaml: manifest drift`);
      expect(problems).toContain(`${base}/missing.yaml: missing YAML file`);
      expect(problems).toContain(`${base}/extra.yaml: unexpected YAML file`);
      expect(problems).toContain(`${base}/empty.yaml: manifest drift`);
      expect(
        problems.some((problem) =>
          problem.startsWith(`${base}/invalid.yaml: invalid YAML:`)
        )
      ).toBeTruthy();

      expect(
        yield* renderBase(root, "fixture", fixtures, "write")
      ).toStrictEqual([`${base}/extra.yaml: unexpected YAML file`]);
      expect(yield* check).toStrictEqual([
        `${base}/extra.yaml: unexpected YAML file`,
      ]);
      expect(readFileSync(path.join(dir, "unchanged.yaml"), "utf-8")).toBe(
        same
      );
    }).pipe(Effect.provide(NodeServices.layer));
  }
);

it.live("an invalid builder is diagnosed without writing its YAML", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "leaf-manifests-test-"));
  t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const metadata = { name: "no-namespace", namespce: "agents" };
  const invalid = {
    "invalid.yaml": [{ apiVersion: "v1", kind: "Namespace", metadata }],
  } satisfies ManifestBundle;

  return Effect.gen(function* verifySchemaFailure() {
    const problems = yield* renderBase(root, "fixture", invalid, "write");
    expect(problems.length).toBe(1);
    expect(problems[0] ?? "").toMatch(
      /^deploy\/fixture\/base\/invalid\.yaml: invalid builder manifest:/u
    );
    expect(problems[0] ?? "").toMatch(/namespce/u);
    const empty = yield* renderBase(root, "fixture", {}, "check");
    expect(empty).toStrictEqual([]);
  }).pipe(Effect.provide(NodeServices.layer));
});

it.live(
  "Postgres rendering manages Cluster, backup and pooler files without rewriting passthrough YAML",
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "postgres-manifests-test-"));
    t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
    const base = "deploy/postgres/base";
    const dir = path.join(root, base);
    mkdirSync(dir, { recursive: true });
    const passthrough = "# Maintained separately\n";
    const netpol = path.join(dir, "netpol.yaml");
    writeFileSync(netpol, passthrough);

    return Effect.gen(function* verifyPostgresDrift() {
      const render = (mode: "check" | "write") =>
        renderBase(root, "postgres", postgres, mode, ["netpol.yaml"]);
      expect(yield* render("check")).toStrictEqual([
        `${base}/backup.yaml: missing YAML file`,
        `${base}/cluster.yaml: missing YAML file`,
        `${base}/pitr.yaml: missing YAML file`,
        `${base}/pooler.yaml: missing YAML file`,
      ]);
      expect(yield* render("write")).toStrictEqual([]);
      expect(readFileSync(netpol, "utf-8")).toBe(passthrough);
      expect(yield* render("check")).toStrictEqual([]);
      writeFileSync(
        path.join(dir, "backup.yaml"),
        readFileSync(path.join(dir, "backup.yaml"), "utf-8").replace(
          "name: pg-backup\n",
          "name: other-claim\n"
        )
      );
      expect(yield* render("check")).toStrictEqual([
        `${base}/backup.yaml: manifest drift`,
      ]);
    }).pipe(Effect.provide(NodeServices.layer));
  }
);

it.live(
  "Kubernetes octal modes and YAML 1.1 strings survive rendering",
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "leaf-manifests-test-"));
    t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
    const dir = path.join(root, "deploy/fixture/base");
    const file = path.join(dir, "statefulset.yaml");
    mkdirSync(dir, { recursive: true });
    const source = `apiVersion: apps/v1
kind: StatefulSet
metadata: { name: 'on' }
spec:
  replicas: 1
  serviceName: fixture
  selector: { matchLabels: { app: fixture } }
  template:
    metadata: { labels: { app: fixture } }
    spec:
      containers: [{ name: fixture, image: fixture }]
      volumes:
        - name: fixture
          configMap: { name: fixture, defaultMode: 0555 }
`;
    writeFileSync(file, source);
    const bundle = {
      "statefulset.yaml": [
        {
          apiVersion: "apps/v1",
          kind: "StatefulSet",
          metadata: { name: "on" },
          spec: {
            replicas: 1,
            selector: { matchLabels: { app: "fixture" } },
            serviceName: "fixture",
            template: {
              metadata: { labels: { app: "fixture" } },
              spec: {
                containers: [{ image: "fixture", name: "fixture" }],
                volumes: [
                  {
                    configMap: { defaultMode: 0o555, name: "fixture" },
                    name: "fixture",
                  },
                ],
              },
            },
          },
        },
      ],
    } satisfies ManifestBundle;

    return Effect.gen(function* verifyYamlVersion() {
      const check = renderBase(root, "fixture", bundle, "check");
      const write = renderBase(root, "fixture", bundle, "write");
      expect(yield* check).toStrictEqual([]);
      expect(yield* write).toStrictEqual([]);
      expect(readFileSync(file, "utf-8")).toBe(source);
      writeFileSync(file, source.replace("0555", "0440"));
      expect(yield* check).toStrictEqual([
        "deploy/fixture/base/statefulset.yaml: manifest drift",
      ]);
      expect(yield* write).toStrictEqual([]);
      expect(yield* check).toStrictEqual([]);
    }).pipe(Effect.provide(NodeServices.layer));
  }
);

it("configures Longhorn for 2-replica failover with single-node degradation tolerance", () => {
  const [sc] = longhorn["storageclass.yaml"];
  expect(sc.kind).toBe("StorageClass");
  expect(sc.metadata.name).toBe("longhorn-replicated");
  expect(sc.metadata.annotations).toStrictEqual({
    "storageclass.kubernetes.io/is-default-class": "false",
  });
  expect(sc.reclaimPolicy).toBe("Retain");
  expect(sc.volumeBindingMode).toBe("WaitForFirstConsumer");
  expect(sc.parameters).toMatchObject({
    dataLocality: "best-effort",
    numberOfReplicas: "2",
    replicaAutoBalance: "best-effort",
  });

  const jobs = longhorn["recurring-jobs.yaml"];
  expect(jobs.map((job) => job.spec.task)).toStrictEqual([
    "snapshot",
    "backup",
    "filesystem-trim",
  ]);
  for (const job of jobs) {
    expect(job.spec.groups).toContain("homelab-stateful");
  }

  const values = readFileSync(
    path.join(import.meta.dirname, "../../deploy/longhorn/values.yaml"),
    "utf-8"
  );
  expect(values).toContain("defaultClass: false");
  expect(values).toContain("defaultReplicaCount: 2");
  expect(values).toContain("replicaSoftAntiAffinity: true");
  expect(values).toContain("allowVolumeCreationWithDegradedAvailability: true");
  expect(values).toContain(
    "nodeDownPodDeletionPolicy: delete-both-statefulset-and-deployment-pod"
  );
  expect(values).toContain("storageOverProvisioningPercentage: 200");
  expect(values).toContain("enabled: false");

  const [defaultDeny, internalPolicy, webhookPolicy] = longhorn["netpol.yaml"];
  expect(defaultDeny.metadata.name).toBe("default-deny-ingress");
  expect(internalPolicy.metadata.name).toBe("allow-longhorn-internal");
  expect(webhookPolicy.metadata.name).toBe("allow-longhorn-webhooks");
  expect(webhookPolicy.spec.ingress[0]?.ports).toStrictEqual([
    { port: 9501, protocol: "TCP" },
    { port: 9502, protocol: "TCP" },
  ]);
});

it("wires hermes and t3code failover readiness without changing existing PVC StorageClasses", () => {
  for (const bundle of [hermes, t3code]) {
    const [pdb] = bundle["pdb.yaml"];
    expect(pdb.kind).toBe("PodDisruptionBudget");
    expect(pdb.spec.maxUnavailable).toBe(1);

    const [sts] = bundle["statefulset.yaml"];
    expect(sts.spec.persistentVolumeClaimRetentionPolicy).toStrictEqual({
      whenDeleted: "Retain",
      whenScaled: "Retain",
    });
    expect(sts.spec.template.spec.tolerations).toStrictEqual([
      {
        effect: "NoExecute",
        key: "node.kubernetes.io/not-ready",
        operator: "Exists",
        tolerationSeconds: 30,
      },
      {
        effect: "NoExecute",
        key: "node.kubernetes.io/unreachable",
        operator: "Exists",
        tolerationSeconds: 30,
      },
    ]);
    for (const template of sts.spec.volumeClaimTemplates) {
      expect("storageClassName" in template.spec).toBe(false);
    }
  }

  const [t3state] = t3code["t3state-pvc.yaml"];
  expect("storageClassName" in t3state.spec).toBe(false);
});
