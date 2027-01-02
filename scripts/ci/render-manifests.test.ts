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

import { manifests as consoleManifests } from "../../deploy/console/manifests.ts";
import { manifests as emailClassifier } from "../../deploy/email-classifier/manifests.ts";
import { manifests as emailTriage } from "../../deploy/email-triage/manifests.ts";
import { manifests as hermes } from "../../deploy/hermes/manifests.ts";
import { manifests as knowledge } from "../../deploy/knowledge/manifests.ts";
import { manifests as longhorn } from "../../deploy/longhorn/manifests.ts";
import {
  canaryNodeImage,
  canaryNodeTag,
  manifests as policies,
} from "../../deploy/policies/manifests.ts";
import { manifests as postgres } from "../../deploy/postgres/manifests.ts";
import { manifests as t3codeDesktop } from "../../deploy/t3code-desktop/manifests.ts";
import { manifests as t3code } from "../../deploy/t3code/manifests.ts";
import { manifests as victoriaMetrics } from "../../deploy/victoriametrics/manifests.ts";
import { manifests as workSsdHeadroom } from "../../deploy/work-ssd-headroom/manifests.ts";
import { manifests as workT3codeDesktop } from "../../deploy/work-t3code-desktop/manifests.ts";
import { manifests as workT3code } from "../../deploy/work-t3code/manifests.ts";
import { publicInternet } from "./manifest-schema.ts";
import type { ManifestBundle } from "./manifest-schema.ts";
import {
  bases,
  renderBase,
  renderCoreRoute,
  renderManifests,
} from "./render-manifests.ts";

it("registers every non-vendored deploy base for drift checks", () => {
  const deployDir = path.join(import.meta.dirname, "../../deploy");
  const vendored = new Set([
    "cert-manager",
    "cnpg",
    "eso",
    "plugin-barman-cloud",
  ]);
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

it("limits the SSD monitor identity to the existing state ConfigMap", () => {
  const [account, role, binding] = workSsdHeadroom["rbac.yaml"];
  expect(workSsdHeadroom["rbac.yaml"]).toHaveLength(3);
  expect(account).toMatchObject({
    kind: "ServiceAccount",
    metadata: { name: "work-ssd-headroom", namespace: "agents" },
  });
  expect(role).toMatchObject({ kind: "Role", metadata: account?.metadata });
  expect(role && "rules" in role ? role.rules : undefined).toStrictEqual([
    {
      apiGroups: [""],
      resourceNames: ["work-ssd-headroom-state"],
      resources: ["configmaps"],
      verbs: ["get", "patch"],
    },
  ]);
  expect(binding).toMatchObject({
    kind: "RoleBinding",
    metadata: account?.metadata,
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: "work-ssd-headroom",
    },
    subjects: [
      {
        kind: "ServiceAccount",
        name: "work-ssd-headroom",
        namespace: "agents",
      },
    ],
  });
});

it("templates a single bounded and hardened SSD monitor schedule using the existing Secret", () => {
  const [job] = workSsdHeadroom["cronjob.yaml"];
  expect(job).toMatchObject({
    kind: "CronJob",
    metadata: { name: "work-ssd-headroom", namespace: "agents" },
    spec: {
      concurrencyPolicy: "Forbid",
      schedule: "*/10 * * * *",
      suspend: true,
    },
  });
  if (!job) {
    throw new Error("missing SSD monitor job");
  }
  expect(job.spec.jobTemplate.spec).toMatchObject({
    activeDeadlineSeconds: 90,
    backoffLimit: 0,
  });
  expect(job.spec.jobTemplate.spec.template.metadata.labels).toEqual({
    app: "work-ssd-headroom",
    "homelab.gwkline.io/ssd-headroom-managed": "true",
  });
  expect(job.spec.jobTemplate.spec.template.spec).toStrictEqual({
    automountServiceAccountToken: true,
    containers: [
      {
        env: [
          {
            name: "NOTIFY_URL",
            valueFrom: { secretKeyRef: { key: "url", name: "grafana-ntfy" } },
          },
        ],
        image:
          "ghcr.io/gwkline/homelab/work-ssd-headroom@sha256:9866521ceb274330fd640805172261a8bf0648aa67cdfa2c61e187cb87a2fa8b",
        name: "work-ssd-headroom",
        resources: {
          limits: { cpu: "200m", memory: "128Mi" },
          requests: { cpu: "25m", memory: "48Mi" },
        },
        securityContext: {
          allowPrivilegeEscalation: false,
          capabilities: { drop: ["ALL"] },
          readOnlyRootFilesystem: true,
          runAsNonRoot: true,
          runAsUser: 1000,
        },
      },
    ],
    restartPolicy: "Never",
    securityContext: { seccompProfile: { type: "RuntimeDefault" } },
    serviceAccountName: "work-ssd-headroom",
  });
});

it("limits SSD egress and admits the monitor through the existing VM ingress policy", () => {
  const [egress] = workSsdHeadroom["netpol.yaml"];
  expect(egress?.spec).toStrictEqual({
    egress: [
      {
        ports: [
          { port: 443, protocol: "TCP" },
          { port: 6443, protocol: "TCP" },
        ],
        to: [
          "10.43.0.1/32",
          "127.0.0.2/32",
          "127.0.0.3/32",
          "127.0.0.4/32",
          "127.0.0.5/32",
        ].map((cidr) => ({ ipBlock: { cidr } })),
      },
      {
        ports: [
          { port: 53, protocol: "UDP" },
          { port: 53, protocol: "TCP" },
        ],
        to: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
            },
            podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
          },
        ],
      },
      {
        ports: [{ port: 8428, protocol: "TCP" }],
        to: [{ podSelector: { matchLabels: { app: "victoriametrics" } } }],
      },
      {
        ports: [{ port: 443, protocol: "TCP" }],
        to: [publicInternet],
      },
    ],
    podSelector: { matchLabels: { app: "work-ssd-headroom" } },
    policyTypes: ["Egress"],
  });
  const ingress = victoriaMetrics["netpol.yaml"].find(
    ({ metadata }) => metadata.name === "allow-console-to-victoriametrics"
  );
  expect(ingress?.spec).toStrictEqual({
    ingress: [
      {
        from: [
          { podSelector: { matchLabels: { app: "console" } } },
          { podSelector: { matchLabels: { app: "work-ssd-headroom" } } },
        ],
        ports: [{ port: 8428, protocol: "TCP" }],
      },
    ],
    podSelector: { matchLabels: { app: "victoriametrics" } },
    policyTypes: ["Ingress"],
  });
  const defaults = policies["networkpolicy.yaml"].find(
    ({ metadata }) => metadata.name === "agents-egress-default"
  );
  expect(defaults?.spec.podSelector).toMatchObject({
    matchExpressions: expect.arrayContaining([
      {
        key: "homelab.gwkline.io/ssd-headroom-managed",
        operator: "NotIn",
        values: ["true"],
      },
    ]),
  });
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

it("configures Longhorn for 2-replica volumes without unsafe defaults", () => {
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
  expect(values).toContain("replicaSoftAntiAffinity: false");
  expect(values).toContain(
    "allowVolumeCreationWithDegradedAvailability: false"
  );
  expect(values).toContain("nodeDownPodDeletionPolicy: do-nothing");
  expect(values).toContain("storageOverProvisioningPercentage: 100");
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

it("sets readOnlyRootFilesystem and writable emptyDir mounts on first-party app containers", () => {
  interface ContainerCheck {
    readonly env?: readonly {
      readonly name: string;
      readonly value?: string;
    }[];
    readonly name: string;
    readonly securityContext?: { readonly readOnlyRootFilesystem?: boolean };
    readonly volumeMounts?: readonly {
      readonly mountPath: string;
      readonly name: string;
    }[];
  }
  interface PodSpecCheck {
    readonly containers?: readonly ContainerCheck[];
    readonly initContainers?: readonly ContainerCheck[];
    readonly volumes?: readonly {
      readonly emptyDir?: Record<string, unknown>;
      readonly name: string;
    }[];
  }

  const podSpecOf = (doc: Record<string, unknown>): PodSpecCheck => {
    const spec = doc.spec as Record<string, unknown>;
    const template = (
      doc.kind === "CronJob"
        ? (
            (spec.jobTemplate as Record<string, unknown>).spec as Record<
              string,
              unknown
            >
          ).template
        : spec.template
    ) as Record<string, unknown>;
    return template.spec as PodSpecCheck;
  };

  const workloads: readonly {
    readonly doc: Record<string, unknown>;
    readonly requiredEmptyDirs: Readonly<Record<string, readonly string[]>>;
  }[] = [
    { doc: consoleManifests["deployment.yaml"][0], requiredEmptyDirs: {} },
    {
      doc: emailClassifier["deployment.yaml"][0],
      requiredEmptyDirs: { api: ["/tmp"], gateway: ["/tmp"] },
    },
    {
      doc: emailTriage["cronjob.yaml"][0],
      requiredEmptyDirs: { triage: ["/tmp"] },
    },
    {
      doc: hermes["statefulset.yaml"][0],
      requiredEmptyDirs: { hermes: ["/tmp"], "skills-sync": ["/tmp"] },
    },
    {
      doc: knowledge["deployment-knowledge-embedder.yaml"][0],
      requiredEmptyDirs: { "knowledge-embedder": ["/tmp"] },
    },
    {
      doc: knowledge["deployment-knowledge-ingest.yaml"][0],
      requiredEmptyDirs: { "knowledge-ingest": ["/tmp", "/tmp/git-cache"] },
    },
    {
      doc: knowledge["deployment-knowledge-retrieval.yaml"][0],
      requiredEmptyDirs: { "knowledge-retrieval": ["/tmp"] },
    },
    {
      doc: knowledge["cronjob-knowledge-reconcile.yaml"][0],
      requiredEmptyDirs: {},
    },
    {
      doc: t3code["statefulset.yaml"][0],
      requiredEmptyDirs: {
        "skills-sync": ["/tmp"],
        t3code: ["/home/node", "/tmp"],
      },
    },
    {
      doc: t3codeDesktop["statefulset.yaml"][0],
      requiredEmptyDirs: { t3code: ["/home/node", "/tmp"] },
    },
    {
      doc: workT3code["statefulset.yaml"][0],
      requiredEmptyDirs: { "work-t3code": ["/home/node", "/tmp"] },
    },
    {
      doc: workT3codeDesktop["statefulset.yaml"][0],
      requiredEmptyDirs: { "work-t3code": ["/home/node", "/tmp"] },
    },
  ];

  for (const { doc, requiredEmptyDirs } of workloads) {
    const podSpec = podSpecOf(doc);
    const emptyDirNames = new Set(
      (podSpec.volumes ?? [])
        .filter((volume) => volume.emptyDir !== undefined)
        .map((volume) => volume.name)
    );
    const allContainers = [
      ...(podSpec.initContainers ?? []),
      ...(podSpec.containers ?? []),
    ];
    expect(allContainers.length).toBeGreaterThan(0);
    for (const container of allContainers) {
      expect(container.securityContext?.readOnlyRootFilesystem).toBe(true);
      const expectedPaths = requiredEmptyDirs[container.name] ?? [];
      for (const mountPath of expectedPaths) {
        const mount = (container.volumeMounts ?? []).find(
          (entry) => entry.mountPath === mountPath
        );
        expect(mount).toBeDefined();
        expect(emptyDirNames.has(mount?.name ?? "")).toBe(true);
      }
    }
  }

  for (const doc of [
    t3code["statefulset.yaml"][0],
    t3codeDesktop["statefulset.yaml"][0],
    workT3code["statefulset.yaml"][0],
    workT3codeDesktop["statefulset.yaml"][0],
  ]) {
    const main = podSpecOf(doc).containers?.[0];
    expect(main?.env).toContainEqual({
      name: "CARGO_HOME",
      value: "/home/node/.t3/cache/cargo",
    });
  }
});

it("keeps each proxy profile on its own client key, service and auth volume", () => {
  const hub = bases.cliproxyapi;
  const instances = [bases.t3code, bases["t3code-desktop"]].map(
    (base) => base["statefulset.yaml"][0].spec.template.spec
  );
  const scripts = hub["configmap.yaml"][0].data;
  for (const profile of ["personal", "work"]) {
    const name = `cliproxyapi-${profile}`;
    const client = `${name}-client`;
    const deployment = hub["deployment.yaml"].find(
      (item) => item.metadata.name === name
    );
    expect(deployment?.spec.template.spec.volumes).toEqual(
      expect.arrayContaining([
        { name: "state", persistentVolumeClaim: { claimName: name } },
        { name: "config", secret: { secretName: name } },
      ])
    );
    expect(
      hub["externalsecret.yaml"].find((item) => item.metadata.name === client)
        ?.spec.data
    ).toEqual([
      { remoteRef: { key: `${name}/access-key` }, secretKey: "access" },
    ]);
    for (const instance of instances) {
      expect(instance.volumes).toContainEqual({
        name: `hub-${profile}`,
        secret: { optional: true, secretName: client },
      });
    }
    for (const tool of ["claude", "codex"]) {
      const script = Reflect.get(scripts, `${tool}-${profile}`);
      expect(script).toContain(`/opt/cliproxyapi/${profile}/token`);
      expect(script).toContain(`http://${name}.agents.svc.cluster.local:8317`);
    }
  }
});

it("allows API egress only for personal T3 instances in the shared T3 policy", () => {
  const policy = policies["kube-api-egress.yaml"].find(
    (item) => item.metadata.name === "t3code-kube-api"
  );
  expect(policy?.metadata.namespace).toBe("agents");
  expect(policy?.spec.podSelector).toEqual({
    matchExpressions: [
      { key: "app", operator: "In", values: ["t3code", "t3code-desktop"] },
    ],
  });
  expect(policy?.spec.egress[0]?.ports).toEqual([
    { port: 443, protocol: "TCP" },
    { port: 6443, protocol: "TCP" },
  ]);
});
