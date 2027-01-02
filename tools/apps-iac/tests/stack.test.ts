import { fileURLToPath } from "node:url";

import { Providers } from "@alchemy.run/kubernetes";
import { assert, expect, it, layer } from "@effect/vitest";
import { Process } from "@homelab/process";
import { collection } from "alchemy/Provider";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import { ConfigProvider, Effect, Schema } from "effect";

import { hubTools } from "../../../deploy/cliproxyapi/clients.ts";
import { onlyKindsConfig } from "../src/config.ts";
import { deployerTargets, isDeployerTarget } from "../src/deployer-boundary.ts";
import { renderDeployerBatches } from "../src/deployer.ts";
import {
  coreModules,
  extraModules,
  knowledgeModule,
  personalKnowledgeModule,
  renderModule,
} from "../src/modules.ts";
import {
  ImageDigest,
  ImageDigests,
  kustomize,
  objectId,
  parseObjects,
  pinImages,
  repoRoot,
} from "../src/objects.ts";
import type { KubeObject } from "../src/objects.ts";
import { postgresModule } from "../src/postgres.ts";
import { applyBatches, apps, renderApps } from "../src/stack.ts";
import { RenderFixtures as Live, renderOptions } from "./kustomize-cache.ts";

const RENDER_TIMEOUT = 60_000;
const byId = (objects: readonly KubeObject[]) =>
  objects.toSorted((left, right) =>
    objectId(left).localeCompare(objectId(right))
  );

const expectedDeployerTargets = {
  "deploy/cliproxyapi/base": [
    "ConfigMap",
    "Deployment",
    "PersistentVolumeClaim",
    "Service",
    "Ingress",
    "ExternalSecret",
    "NetworkPolicy",
  ],
  "deploy/console/base": ["Deployment"],
  "deploy/email-classifier/base": ["Deployment", "NetworkPolicy", "ConfigMap"],
  "deploy/hermes/base": ["StatefulSet"],
  "deploy/deployer/base": [
    "ServiceAccount",
    "Role",
    "RoleBinding",
    "ClusterRole",
    "ClusterRoleBinding",
    "CronJob",
  ],
  "deploy/knowledge/base": [
    "Deployment",
    "NetworkPolicy",
    "CronJob",
    "ExternalSecret",
  ],
  "deploy/namespaces/base": ["Namespace"],
  "deploy/personal-knowledge/base": [
    "CronJob",
    "NetworkPolicy",
    "ExternalSecret",
  ],
  "deploy/t3code-desktop/base": ["StatefulSet", "ConfigMap", "NetworkPolicy"],
  "deploy/t3code/base": ["StatefulSet", "NetworkPolicy"],
  "deploy/work-t3code-desktop/base": ["StatefulSet", "ConfigMap"],
  "deploy/work-t3code/base": ["StatefulSet"],
};

const appRepo = "ghcr.io/gwkline/homelab/console";
const initRepo = "registry.example:5000/tools/init";
const digest = `sha256:${"a".repeat(64)}`;
const appPin = `${appRepo}@${digest}`;
const initPin = `${initRepo}@${digest}`;
const decodePins = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ImageDigests)
);
const pinConfig = JSON.stringify({ [appRepo]: appPin, [initRepo]: initPin });
const mismatchedRepo = JSON.stringify({ [appRepo]: initPin });

const workload = (
  kind: string,
  appImage: string,
  initImage: string
): KubeObject => {
  const template = {
    metadata: { labels: { app: "example" } },
    spec: {
      containers: [
        { image: appImage, name: "example" },
        { image: "busybox:1", name: "unchanged" },
      ],
      initContainers: [{ image: initImage, name: "init" }],
      serviceAccountName: "example",
    },
  };
  return {
    apiVersion: kind === "Job" || kind === "CronJob" ? "batch/v1" : "apps/v1",
    kind,
    metadata: { name: "example", namespace: "agents" },
    spec:
      kind === "CronJob"
        ? { jobTemplate: { spec: { template } }, schedule: "0 * * * *" }
        : { template },
  };
};

it.effect("renders typed modules without Kustomize or deployer ownership", () =>
  Effect.gen(function* typedObjects() {
    const object = workload("StatefulSet", appPin, initPin);
    const objects = [object];
    const module = { objects: Effect.succeed(objects) };
    expect(yield* renderModule(module)).toEqual({ module, objects });
    expect(isDeployerTarget(module, object)).toBe(false);
  })
);

it.effect("renders an empty typed module", () =>
  Effect.gen(function* emptyTypedModule() {
    const module = { objects: Effect.succeed([]) };
    expect((yield* renderModule(module)).objects).toEqual([]);
  })
);

it("defers only service-account-token Secrets, even across modules", () => {
  const account: KubeObject = {
    apiVersion: "v1",
    kind: "ServiceAccount",
    metadata: { name: "example", namespace: "agents" },
  };
  const secret: KubeObject = {
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "example", namespace: "agents" },
    type: "Opaque",
  };
  const token: KubeObject = {
    ...secret,
    metadata: {
      annotations: { "kubernetes.io/service-account.name": "example" },
      name: "example-token",
      namespace: "agents",
    },
    type: "kubernetes.io/service-account-token",
  };
  expect(applyBatches([[token, secret], [account]])).toEqual([
    [secret],
    [account],
    [token],
  ]);
  expect(applyBatches([[token, secret]])).toEqual([[secret], [token]]);
});

it.effect("propagates typed module errors", () =>
  Effect.gen(function* typedModuleError() {
    const error = new Error("Manifest source failed");
    const module = { objects: Effect.fail(error) };
    expect(yield* Effect.flip(renderModule(module))).toBe(error);
  })
);

const postgresResourceIds = [
  "postgresql.cnpg.io:Cluster:database:pg-primary",
  "barmancloud.cnpg.io:ObjectStore:database:pg-primary-backup",
  "postgresql.cnpg.io:ScheduledBackup:database:pg-primary-barman-daily",
  ":PersistentVolumeClaim:database:pg-backup",
  "batch:CronJob:database:pg-backup",
  "batch:CronJob:database:pg-backup-cleanup",
  "batch:CronJob:database:pg-restore-drill",
];

it.effect("rejects a Postgres base missing the typed identities", () =>
  Effect.gen(function* missingPostgres() {
    const error = yield* Effect.flip(
      renderModule(postgresModule).pipe(
        Effect.provideService(Process, {
          run: () =>
            Effect.succeed({
              command: "kubectl",
              exitCode: 0,
              stderr: "",
              stdout: "",
            }),
        })
      )
    );
    expect(error._tag).toBe("PostgresManifestError");
    for (const id of postgresResourceIds) {
      expect(error.message).toContain(id);
    }
  })
);

const parseOnlyKinds = (env: Record<string, string>) =>
  onlyKindsConfig.parse(ConfigProvider.fromEnv({ env }));

it.effect("parses an optional, comma-separated kind filter", () =>
  Effect.gen(function* onlyKinds() {
    expect(yield* parseOnlyKinds({})).toBeNull();
    expect(yield* parseOnlyKinds({ APPS_ONLY_KINDS: "" })).toBeNull();
    expect(
      yield* parseOnlyKinds({ APPS_ONLY_KINDS: " Role, RoleBinding " })
    ).toEqual(["Role", "RoleBinding"]);
    for (const invalid of ["Role,,RoleBinding", "apps/v1", " "]) {
      expect(
        yield* Effect.flip(parseOnlyKinds({ APPS_ONLY_KINDS: invalid }))
      ).toBeDefined();
    }
  })
);

const RoleRules = Schema.Array(
  Schema.Struct({
    apiGroups: Schema.Array(Schema.String),
    resourceNames: Schema.optionalKey(Schema.Array(Schema.String)),
    resources: Schema.Array(Schema.String),
    verbs: Schema.Array(Schema.String),
  })
);

const deployerNeeds = ({ apiVersion, kind }: KubeObject) => ({
  group: apiVersion.includes("/")
    ? apiVersion.slice(0, apiVersion.indexOf("/"))
    : "",
  resource:
    new Map([
      ["Ingress", "ingresses"],
      ["NetworkPolicy", "networkpolicies"],
    ]).get(kind) ?? `${kind.toLowerCase()}s`,
  verbs:
    kind === "Deployment" || kind === "StatefulSet"
      ? ["get", "create", "patch", "list", "watch"]
      : ["get", "create", "patch"],
});

layer(Live, renderOptions)("app stack manifests", (test) => {
  test.effect(
    "registers Postgres with stable identities and retain policy, without the operator",
    () =>
      Effect.gen(function* retainPostgres() {
        const stack = Stack.of({
          actions: {},
          bindings: {},
          name: "homelab-apps",
          resources: {},
          stage: "test",
        });
        yield* apps({ auth: { kind: "kubeconfig" } }).pipe(
          RemovalPolicy.destroy(),
          Effect.provideServiceEffect(Providers, collection([])),
          Effect.provideService(Stack, stack)
        );
        for (const id of postgresResourceIds) {
          expect(stack.resources[id]?.RemovalPolicy).toBe("retain");
        }
        expect(Object.keys(stack.resources)).not.toContain(
          "apps:Deployment:cnpg-system:cnpg-controller-manager"
        );
        expect(Object.keys(stack.resources)).not.toContain(
          "apiextensions.k8s.io:CustomResourceDefinition::clusters.postgresql.cnpg.io"
        );
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "selects only the requested kinds within the configured deployer boundary",
    () =>
      Effect.gen(function* filterKinds() {
        // CronJob was a deployer-target kind while the factory's CronJobs
        // existed; the remaining target bases differentiate on StatefulSet.
        const onlyKinds = ["Role", "RoleBinding", "StatefulSet"];
        const normal = (yield* renderApps()).flat();
        const optIn = (yield* renderApps({
          includeDeployerTargets: true,
        })).flat();
        const select = (objects: readonly KubeObject[]) =>
          objects.filter(({ kind }) => onlyKinds.includes(kind));
        expect(select(normal).map(({ kind }) => kind)).toEqual(
          expect.arrayContaining(["Role", "RoleBinding"])
        );
        expect(select(optIn).length).toBeGreaterThan(select(normal).length);
        expect((yield* renderApps({ onlyKinds })).flat()).toEqual(
          select(normal)
        );
        expect(
          (yield* renderApps({
            includeDeployerTargets: true,
            onlyKinds,
          })).flat()
        ).toEqual(select(optIn));
        expect(applyBatches(yield* renderApps({ onlyKinds: [] }))).toEqual([]);
        expect(
          applyBatches(yield* renderApps({ onlyKinds: ["role"] }))
        ).toEqual([]);
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "matches every object in the home base, including its cross-base replacement",
    () =>
      Effect.gen(function* parity() {
        const rendered = yield* Effect.forEach(coreModules, (module) =>
          renderModule(module)
        );
        const actual = rendered.flatMap(({ objects }) => objects);
        const expected = yield* kustomize("clusters/home/base");
        expect(actual.length).toBeGreaterThan(0);
        expect(byId(actual)).toEqual(byId(expected));
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "uses unique Alchemy IDs for core and knowledge objects",
    () =>
      Effect.gen(function* uniqueIds() {
        const ids = (yield* renderApps({ includeDeployerTargets: true }))
          .flat()
          .map(objectId);
        expect(ids.length).toBeGreaterThan(0);
        expect(new Set(ids).size).toBe(ids.length);
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "adds exactly the extra bases on opt-in, independently of the deployer",
    () =>
      Effect.gen(function* optInExtras() {
        expect(extraModules.map(({ base }) => base)).toEqual([
          "deploy/photos/base",
          "deploy/executor/base",
          "deploy/email-triage/base",
          "deploy/chat-model/base",
          "deploy/kured/base",
          "deploy/nas-backup/base",
          "deploy/personal-knowledge/base",
        ]);
        const extras = yield* Effect.forEach(extraModules, renderModule);
        for (const { objects } of extras) {
          expect(objects.length).toBeGreaterThan(0);
        }
        const extraObjects = extras.flatMap(({ module, objects }) =>
          objects.filter((object) => !isDeployerTarget(module, object))
        );
        const extraIds = new Set(extraObjects.map(objectId));
        const defaults = (yield* renderApps()).flat();
        expect(defaults.map(objectId).filter((id) => extraIds.has(id))).toEqual(
          []
        );
        expect(
          byId((yield* renderApps({ includeExtras: true })).flat())
        ).toEqual(byId([...defaults, ...extraObjects]));
        const allIds = (yield* renderApps({
          includeDeployerTargets: true,
          includeExtras: true,
        }))
          .flat()
          .map(objectId);
        expect(new Set(allIds).size).toBe(allIds.length);
        expect(
          extraObjects.some(
            ({ kind, metadata }) =>
              kind === "Secret" && metadata.name === "executor-auth"
          )
        ).toBe(false);
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "grants the deployer's ServiceAccount what each targeted object needs",
    () =>
      Effect.gen(function* deployerGrants() {
        const rbac = yield* kustomize("deploy/deployer/base");
        const grants = yield* Effect.forEach(
          rbac.filter(({ kind }) => kind === "Role" || kind === "ClusterRole"),
          (role) =>
            Schema.decodeUnknownEffect(RoleRules)(role["rules"]).pipe(
              Effect.map((rules) => ({
                namespace: role.metadata.namespace,
                rules,
              }))
            )
        );
        const bound = new Set(
          rbac
            .filter(({ kind }) => kind === "RoleBinding")
            .map(({ metadata }) => metadata.namespace)
        );
        const missing: string[] = [];
        for (const [base, kinds] of Object.entries(deployerTargets)) {
          for (const object of yield* kustomize(base)) {
            if (!kinds.includes(object.kind)) {
              continue;
            }
            const { name, namespace } = object.metadata;
            const clusterScoped = namespace === undefined;
            const rules = grants
              .filter((role) =>
                clusterScoped
                  ? role.namespace === undefined
                  : role.namespace === namespace
              )
              .flatMap((role) => role.rules);
            const clusterBound = rbac.some(
              (binding) =>
                binding.kind === "ClusterRoleBinding" &&
                binding.metadata.name === "deployer-namespaces"
            );
            const allows = (group: string, resource: string, verb: string) =>
              (clusterScoped ? clusterBound : bound.has(namespace)) &&
              rules.some(
                (rule) =>
                  rule.apiGroups.includes(group) &&
                  rule.resources.includes(resource) &&
                  rule.verbs.includes(verb) &&
                  (rule.resourceNames?.includes(name) ?? true)
              );
            const { group, resource, verbs } = deployerNeeds(object);
            // Only the existing work desktop ConfigMaps require operator creation.
            const bootstrapped =
              namespace === "work" &&
              object.kind === "ConfigMap" &&
              ["work-docker-desktop-endpoint", "work-desktop-vm-cli"].includes(
                name
              );
            missing.push(
              ...verbs
                .filter((verb) => !(bootstrapped && verb === "create"))
                .filter((verb) => !allows(group, resource, verb))
                .map((verb) => `${verb} ${resource} in ${namespace}`)
            );
            if (verbs.includes("watch") && !allows("", "pods", "list")) {
              missing.push(`list pods in ${namespace}`);
            }
          }
        }
        expect([...new Set(missing)]).toEqual([]);
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "matches the deployer's exact ownership and excludes it by default",
    () =>
      Effect.gen(function* ownership() {
        const targets = Object.entries(expectedDeployerTargets);
        expect(deployerTargets).toEqual(expectedDeployerTargets);
        const modules = [
          ...coreModules,
          knowledgeModule,
          personalKnowledgeModule,
        ];
        const all = yield* Effect.forEach(modules, (module) =>
          renderModule(module)
        );
        expect(
          targets.filter(
            ([base]) =>
              !modules.some(
                (module) => "base" in module && module.base === base
              )
          )
        ).toEqual([]);
        const expected = all.flatMap(({ module, objects }) =>
          objects.filter(({ kind }) =>
            targets.some(
              ([base, kinds]) =>
                "base" in module && base === module.base && kinds.includes(kind)
            )
          )
        );
        const classified = all.flatMap(({ module, objects }) =>
          objects.filter((object) => isDeployerTarget(module, object))
        );
        expect(expected.length).toBeGreaterThan(0);
        expect(byId(classified)).toEqual(byId(expected));

        const { desktop, regular, workT3code } = yield* renderDeployerBatches(
          fileURLToPath(repoRoot)
        );
        // The launchers are shell scripts, so the rendered text must be exact.
        expect(
          regular.find(({ metadata }) => metadata.name === "cliproxyapi-tools")
        ).toHaveProperty("data", hubTools);
        expect(desktop.map(({ metadata }) => metadata.name).toSorted()).toEqual(
          [
            "allow-tailscale-to-t3code-desktop",
            "t3code-desktop",
            "t3code-desktop-egress",
            "t3code-desktop-workspaces",
          ]
        );
        expect(
          workT3code.map(({ kind, metadata }) => [
            kind,
            metadata.namespace,
            metadata.name,
          ])
        ).toEqual([["StatefulSet", "work", "work-t3code"]]);
        expect(
          byId([...regular, ...desktop, ...workT3code]).map(objectId)
        ).toEqual(byId(expected).map(objectId));

        const ownedIds = new Set(expected.map(objectId));
        const normal = (yield* renderApps()).flat();
        const optIn = (yield* renderApps({
          includeDeployerTargets: true,
        })).flat();
        expect(
          normal.filter((object) => ownedIds.has(objectId(object)))
        ).toEqual([]);
        expect(byId(optIn)).toEqual(
          byId(all.flatMap(({ objects }) => objects))
        );
        expect(byId(normal)).toEqual(
          byId(
            all
              .filter(
                ({ module }) =>
                  module !== knowledgeModule &&
                  module !== personalKnowledgeModule
              )
              .flatMap(({ objects }) => objects)
              .filter((object) => !ownedIds.has(objectId(object)))
          )
        );
      }),
    RENDER_TIMEOUT
  );

  test.effect(
    "puts all namespaces before application batches without changing module order",
    () =>
      Effect.gen(function* order() {
        const [namespaceA, namespaceB, deployment, service] =
          yield* parseObjects(`
apiVersion: v1
kind: Namespace
metadata: { name: first }
---
apiVersion: v1
kind: Namespace
metadata: { name: later }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: app, namespace: later }
---
apiVersion: v1
kind: Service
metadata: { name: app, namespace: later }
`);
        assert(namespaceA && namespaceB && deployment && service);
        expect(
          applyBatches([[namespaceA], [deployment], [], [namespaceB, service]])
        ).toEqual([[namespaceA, namespaceB], [deployment], [service]]);
        expect(applyBatches([])).toEqual([]);
      })
  );

  test.effect(
    "renders only the desktop Docker watcher ServiceAccount without static tokens",
    () =>
      Effect.gen(function* watchServiceAccounts() {
        const objects: readonly KubeObject[] = (yield* renderApps()).flat();
        const ids = objects.map(objectId);
        expect(ids).toContain(
          ":ServiceAccount:agents:work-docker-desktop-watch"
        );
        expect(ids).not.toContain(":ServiceAccount:agents:work-docker-watch");
        expect(
          objects.filter(
            (object) =>
              object.kind === "Secret" &&
              object["type"] === "kubernetes.io/service-account-token"
          )
        ).toEqual([]);
      }),
    RENDER_TIMEOUT
  );

  test.effect("accepts only bare repository digest references", () =>
    Effect.gen(function* digestRefs() {
      const decode = Schema.decodeUnknownEffect(ImageDigest);
      expect(yield* decode(appPin)).toBe(appPin);
      expect(yield* decode(initPin)).toBe(initPin);
      for (const ref of [
        appRepo,
        `${appRepo}:latest`,
        `${appRepo}:latest@${digest}`,
        `${appRepo}@sha256:abc`,
        `${appPin}\n`,
      ]) {
        expect(yield* Effect.flip(decode(ref))).toBeDefined();
      }
      expect(yield* Effect.flip(decodePins(mismatchedRepo))).toBeDefined();
      expect(yield* Effect.flip(decodePins("not JSON"))).toBeDefined();
    })
  );

  test.effect(
    "pins container and init images in Deployments, StatefulSets, DaemonSets, Jobs and CronJobs",
    () =>
      Effect.gen(function* pinWorkloads() {
        const pins = yield* decodePins(pinConfig);
        for (const kind of [
          "Deployment",
          "StatefulSet",
          "DaemonSet",
          "Job",
          "CronJob",
        ]) {
          const original = workload(
            kind,
            `${appRepo}:latest`,
            `${initRepo}@sha256:${"b".repeat(64)}`
          );
          expect(yield* pinImages(original, pins)).toEqual(
            workload(kind, appPin, initPin)
          );
          expect(yield* pinImages(original, yield* decodePins("{}"))).toBe(
            original
          );
        }
        const malformed = { ...workload("Job", appRepo, initRepo), spec: {} };
        expect(yield* Effect.flip(pinImages(malformed, pins))).toBeDefined();
      })
  );
});
