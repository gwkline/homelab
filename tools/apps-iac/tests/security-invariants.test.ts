import { fileURLToPath } from "node:url";

import { layer as nodeFileSystem } from "@effect/platform-node/NodeFileSystem";
import { assert, expect, layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";

import { fakeSpawner } from "../../bootstrap-iac/tests/fake-spawner.ts";
import {
  coreModules,
  extraModules,
  knowledgeModule,
  renderModule,
} from "../src/modules.ts";
import { kustomize, objectId, parseObjects, repoRoot } from "../src/objects.ts";
import type { KubeObject } from "../src/objects.ts";
import { verify } from "../src/verify.ts";
import { RenderFixtures as Live, renderOptions } from "./kustomize-cache.ts";

const timeout = 60_000;
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];
const entries = (value: unknown) => list(value).map(record);
const spec = (object: KubeObject) => record(object.spec);

const expectClaimAccess = (key: string, claim: KubeObject) => {
  if (
    key === "agents/email-triage-state" ||
    key === "agents/email-triage-health"
  ) {
    expect(spec(claim), objectId(claim)).toMatchObject({
      accessModes: ["ReadWriteMany"],
      storageClassName: "email-triage-private",
    });
  } else {
    expect(spec(claim).accessModes, objectId(claim)).toEqual(["ReadWriteOnce"]);
  }
};
const namespaceLabel = "kubernetes.io/metadata.name";
const selectNamespace = (namespace: string) => ({
  matchLabels: { [namespaceLabel]: namespace },
});
const dnsPeer = {
  namespaceSelector: selectNamespace("kube-system"),
  podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
};
const dnsPorts = [
  { port: 53, protocol: "UDP" },
  { port: 53, protocol: "TCP" },
];
const modules = [...coreModules, knowledgeModule, ...extraModules];
const inventory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const deployEntries = yield* fs.readDirectory(
    fileURLToPath(new URL("deploy/", repoRoot))
  );
  const directories = yield* Effect.filter(deployEntries, (name) =>
    fs
      .stat(fileURLToPath(new URL(`deploy/${name}`, repoRoot)))
      .pipe(Effect.map(({ type }) => type === "Directory"))
  );
  const bases = yield* Effect.filter(
    directories.map((name) => `deploy/${name}/base`),
    (base) =>
      fs.exists(fileURLToPath(new URL(`${base}/kustomization.yaml`, repoRoot)))
  );
  const renders = yield* Effect.forEach(modules, (module) =>
    renderModule(module)
  );
  const alchemyBases = new Set<string>(
    modules.flatMap((module) =>
      "base" in module ? [module.base] : ["deploy/postgres/base"]
    )
  );
  const other = yield* Effect.forEach(
    bases.filter((base) => !alchemyBases.has(base)),
    (base) => kustomize(base),
    { concurrency: 4 }
  );
  // The photos vault and Tailscale pod settings ship as standalone resources.
  const standalone = yield* Effect.forEach(
    ["deploy/photos/credentials.yaml", "deploy/tailscale/proxyclass.yaml"],
    (path) =>
      fs
        .readFileString(fileURLToPath(new URL(path, repoRoot)))
        .pipe(Effect.flatMap(parseObjects))
  );
  return [
    ...renders.map(({ objects }) => objects),
    ...other,
    ...standalone,
  ].flat();
});

const isEmptySelector = (selector: unknown) => {
  const fields = record(selector);
  return (
    Object.keys(record(fields.matchLabels)).length === 0 &&
    list(fields.matchExpressions).length === 0
  );
};
const directions = [
  ["Ingress", "ingress", "from"],
  ["Egress", "egress", "to"],
] as const;
const privateRanges = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "100.64.0.0/10",
];
const webhookPorts = new Map<string, readonly number[]>([
  ["cert-manager/allow-webhook", [10_250]],
  ["cnpg-system/allow-webhook", [9443]],
  ["cosign-system/allow-webhook", [8443]],
  ["external-secrets/allow-webhook", [10_250]],
  ["longhorn-system/allow-longhorn-webhooks", [9501, 9502]],
]);
const transport = (ports: readonly unknown[]) =>
  ports
    .map(record)
    .map(({ protocol = "TCP", port, endPort }) => [protocol, port, endPort]);

const podTemplate = (object: KubeObject): Record<string, unknown> | null => {
  const controller = spec(object);
  switch (object.kind) {
    case "Pod": {
      return { metadata: object.metadata, spec: controller };
    }
    case "CronJob": {
      return record(record(record(controller.jobTemplate).spec).template);
    }
    case "DaemonSet":
    case "Deployment":
    case "Job":
    case "ReplicaSet":
    case "StatefulSet": {
      return record(controller.template);
    }
    default: {
      return null;
    }
  }
};

const node = (hostname: string, controlPlane = false) => ({
  "kubernetes.io/hostname": hostname,
  "kubernetes.io/os": "linux",
  ...(controlPlane && { "node-role.kubernetes.io/control-plane": "true" }),
});
const single = [node("gkline-desktop", true)];
const expanded = [...single, node("agent-1"), node("agent-2"), node("agent-3")];
const matchingLabels = (selector: unknown, labels: Record<string, unknown>) =>
  Object.entries(record(selector)).every(
    ([key, value]) => labels[key] === value
  );
const matches = (selector: unknown, labels: Record<string, unknown>) => {
  const { matchLabels, matchExpressions } = record(selector);
  return (
    matchingLabels(matchLabels, labels) &&
    entries(matchExpressions).every(({ key, operator, values }) => {
      const label = labels[String(key)];
      switch (operator) {
        case "Exists": {
          return label !== undefined;
        }
        case "DoesNotExist": {
          return label === undefined;
        }
        case "In": {
          return list(values).includes(label);
        }
        case "NotIn": {
          return !list(values).includes(label);
        }
        default: {
          throw new Error(
            `Unexpected scheduling operator: ${String(operator)}`
          );
        }
      }
    })
  );
};
const pinnedToDesktop = new Set([
  "apps:Deployment:agents:chat-model",
  "apps:Deployment:photos:immich-machine-learning",
  "apps:StatefulSet:agents:t3code-desktop",
  "apps:StatefulSet:work:work-t3code-desktop",
  "batch:CronJob:backup:knowledge-personal-publish",
  "batch:CronJob:backup:nas-backup",
]);
const requestExceptions = new Set([
  "apps:DaemonSet:kube-system:kured/kured",
  "apps:StatefulSet:agents:hermes/skills-sync",
  "apps:StatefulSet:agents:t3code/skills-sync",
]);
const photoClaims = new Set([
  "photos/photos-db",
  "photos/photos-media",
  "photos/photos-queue",
]);

layer(Live, renderOptions)("Alchemy deploy invariants", (test) => {
  test.effect(
    "preserves scheduler placement, storage attachment and resource requests from one node to four",
    () =>
      Effect.gen(function* () {
        const objects = yield* inventory;
        const workloads = objects.flatMap((object) => {
          const template = podTemplate(object);
          return template === null ? [] : [{ object, template }];
        });
        expect(workloads.length).toBeGreaterThan(0);
        const claims = new Map(
          objects
            .filter(({ kind }) => kind === "PersistentVolumeClaim")
            .map((claim) => [
              `${claim.metadata.namespace}/${claim.metadata.name}`,
              claim,
            ])
        );
        const volumes = new Map(
          objects
            .filter(({ kind }) => kind === "PersistentVolume")
            .map((volume) => [volume.metadata.name, volume])
        );
        for (const [key, claim] of claims) {
          expectClaimAccess(key, claim);
          expect(
            record(record(spec(claim).resources).requests).storage,
            objectId(claim)
          ).toMatch(/^[1-9][0-9]*(?:Mi|Gi|Ti)$/u);
        }
        for (const volume of volumes.values()) {
          const id = objectId(volume);
          const {
            claimRef,
            nodeAffinity,
            local,
            persistentVolumeReclaimPolicy,
            storageClassName,
            accessModes,
          } = spec(volume);
          expect(persistentVolumeReclaimPolicy, id).toBe("Retain");
          expect(accessModes, id).toEqual(["ReadWriteOnce"]);
          expect(record(local).path, id).toMatch(/^\//u);
          const { namespace, name } = record(claimRef);
          const claim = claims.get(`${namespace}/${name}`);
          assert.isDefined(claim, id);
          expect(spec(claim), id).toMatchObject({
            volumeName: volume.metadata.name,
            storageClassName,
          });
          expect(record(nodeAffinity).required, id).toEqual({
            nodeSelectorTerms: [
              {
                matchExpressions: [
                  {
                    key: "kubernetes.io/hostname",
                    operator: "In",
                    values: ["agent-1"],
                  },
                ],
              },
            ],
          });
        }
        for (const { object, template } of workloads) {
          const id = objectId(object);
          const pod = record(template.spec);
          const controller = spec(object);
          expect(pod.nodeName, id).toBeUndefined();
          expect(record(pod.affinity), id).not.toHaveProperty(
            "podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution"
          );
          expect(
            entries(pod.topologySpreadConstraints).some(
              ({ whenUnsatisfiable }) => whenUnsatisfiable === "DoNotSchedule"
            ),
            id
          ).toBe(false);
          const containers = [
            ...entries(pod.containers),
            ...entries(pod.initContainers),
          ];
          expect(list(pod.containers).length, id).toBeGreaterThan(0);
          for (const container of containers) {
            if (!requestExceptions.has(`${id}/${container.name}`)) {
              expect(
                record(container.resources).requests,
                `${id}/${container.name}`
              ).toMatchObject({
                cpu: expect.stringMatching(/^[1-9][0-9]*m?$/u),
                memory: expect.stringMatching(/^[1-9][0-9]*(?:Mi|Gi)$/u),
              });
            }
          }
          const pinned = pinnedToDesktop.has(id);
          if (pinned) {
            expect(pod.nodeSelector, id).toMatchObject({
              "kubernetes.io/hostname": "gkline-desktop",
            });
          } else {
            expect(
              record(pod.nodeSelector)["kubernetes.io/hostname"],
              id
            ).toBeUndefined();
          }
          const required = record(
            record(record(pod.affinity).nodeAffinity)
              .requiredDuringSchedulingIgnoredDuringExecution
          );
          const terms = entries(required.nodeSelectorTerms);
          const eligible = (nodes: typeof expanded) =>
            nodes.filter(
              (labels) =>
                matchingLabels(pod.nodeSelector, labels) &&
                (required.nodeSelectorTerms === undefined ||
                  terms.some((term) => matches(term, labels)))
            );
          expect(eligible(single), id).toHaveLength(1);
          expect(eligible(expanded), id).toHaveLength(pinned ? 1 : 4);
          const mounts = entries(pod.volumes).flatMap(
            ({ persistentVolumeClaim }) =>
              persistentVolumeClaim === undefined
                ? []
                : [String(record(persistentVolumeClaim).claimName)]
          );
          if (
            mounts.length > 0 &&
            ["Deployment", "StatefulSet"].includes(object.kind)
          ) {
            expect(controller.replicas ?? 1, id).toBeLessThanOrEqual(1);
            for (const name of mounts) {
              const key = `${object.metadata.namespace}/${name}`;
              if (photoClaims.has(key)) {
                expect(controller.replicas, id).toBe(0);
                expect(record(controller.strategy).type, id).toBe("Recreate");
                continue;
              }
              const claim = claims.get(key);
              assert.isDefined(claim, `${id} mounts undefined claim ${key}`);
              const { volumeName } = spec(claim);
              if (typeof volumeName === "string") {
                const volume = volumes.get(volumeName);
                assert.isDefined(volume, objectId(claim));
                const affinity = record(
                  record(spec(volume).nodeAffinity).required
                );
                const affinityTerms = entries(affinity.nodeSelectorTerms);
                const attachable = (nodes: typeof expanded) =>
                  eligible(nodes).filter((labels) =>
                    affinityTerms.some((term) => matches(term, labels))
                  );
                expect(attachable(single), id).toHaveLength(0);
                expect(attachable(expanded), id).toEqual([node("agent-1")]);
              }
            }
          }
          for (const claimTemplate of entries(
            controller.volumeClaimTemplates
          )) {
            expect(record(claimTemplate.spec).accessModes, id).toEqual([
              "ReadWriteOnce",
            ]);
          }
        }
        for (const budget of objects.filter(
          ({ kind }) => kind === "PodDisruptionBudget"
        )) {
          const id = objectId(budget);
          const { selector, minAvailable, maxUnavailable } = spec(budget);
          expect(isEmptySelector(selector), id).toBe(false);
          const workloadReplicas = workloads
            .filter(
              ({ object, template }) =>
                object.metadata.namespace === budget.metadata.namespace &&
                ["Deployment", "StatefulSet"].includes(object.kind) &&
                matches(selector, record(record(template.metadata).labels))
            )
            .reduce(
              (total, { object }) => total + Number(spec(object).replicas ?? 1),
              0
            );
          const poolerReplicas = objects
            .filter(
              ({ kind, metadata }) =>
                kind === "Pooler" &&
                metadata.namespace === budget.metadata.namespace &&
                matches(selector, { "cnpg.io/poolerName": metadata.name })
            )
            .reduce(
              (total, pooler) => total + Number(spec(pooler).instances),
              0
            );
          // k3s renders CoreDNS outside Alchemy; the admission policy sets two replicas.
          const coreDnsReplicas =
            budget.metadata.namespace === "kube-system" &&
            matches(selector, dnsPeer.podSelector.matchLabels)
              ? 2
              : 0;
          const replicas = workloadReplicas + poolerReplicas + coreDnsReplicas;
          expect(replicas, id).toBeGreaterThan(0);
          // A voluntary drain must be possible with the declared replica count, not the node count.
          if (minAvailable === undefined) {
            expect(
              Number(String(maxUnavailable).replace(/%$/u, "")),
              id
            ).toBeGreaterThan(0);
          } else {
            const min = String(minAvailable);
            const required = min.endsWith("%")
              ? Math.ceil((replicas * Number(min.slice(0, -1))) / 100)
              : Number(min);
            expect(required, id).toBeLessThan(replicas);
          }
        }
      }),
    timeout
  );

  test.effect(
    "keeps the documented default-deny boundaries and scoped DNS allowances",
    () =>
      Effect.gen(function* () {
        const policies = (yield* inventory).filter(
          ({ kind }) => kind === "NetworkPolicy"
        );
        const baseline = [
          [
            "ingress",
            "Ingress",
            [
              "agents",
              "default",
              "external-secrets",
              "cert-manager",
              "cnpg-system",
              "cosign-system",
              "tailscale",
              "backup",
              "database",
              "email-agent",
              "photos",
              "sandbox",
              "work",
            ],
          ],
          [
            "egress",
            "Egress",
            ["backup", "database", "email-agent", "photos", "sandbox", "work"],
          ],
        ] as const;
        for (const [key, direction, namespaces] of baseline) {
          for (const namespace of namespaces) {
            expect(
              policies.some((policy) => {
                const { podSelector, policyTypes, [key]: rules } = spec(policy);
                return (
                  policy.metadata.namespace === namespace &&
                  isEmptySelector(podSelector) &&
                  list(policyTypes).includes(direction) &&
                  list(rules).length === 0
                );
              }),
              `${namespace} default deny ${key}`
            ).toBe(true);
          }
        }
        for (const [namespace, name] of [
          ["agents", "agents-egress-default"],
          ["backup", "nas-backup-egress-public"],
          ["database", "allow-backup-egress"],
          ["database", "allow-instance-egress"],
          ["email-agent", "client-egress-in-namespace"],
          ["photos", "server-dependencies"],
          ["sandbox", "sandbox-egress-public-only"],
          ["work", "work-egress-public-only"],
        ]) {
          const policy = policies.find(
            ({ metadata }) =>
              metadata.namespace === namespace && metadata.name === name
          );
          assert.isDefined(policy, `${namespace}/${name}`);
          expect(list(spec(policy).policyTypes)).toContain("Egress");
          expect(list(spec(policy).egress), objectId(policy)).toContainEqual({
            to: [dnsPeer],
            ports: expect.arrayContaining(dnsPorts),
          });
        }
      }),
    timeout
  );

  test.effect(
    "rejects wildcard peers and preserves the LAN and database boundaries",
    () =>
      Effect.gen(function* () {
        const policies = (yield* inventory).filter(
          ({ kind }) => kind === "NetworkPolicy"
        );
        for (const policy of policies) {
          const id = objectId(policy);
          const { namespace, name } = policy.metadata;
          for (const [direction, field, peerField] of directions) {
            for (const rule of entries(spec(policy)[field])) {
              expect(list(spec(policy).policyTypes), id).toContain(direction);
              const peers = entries(rule[peerField]);
              if (peers.length === 0) {
                const ports = webhookPorts.get(`${namespace}/${name}`);
                expect(ports !== undefined && direction === "Ingress", id).toBe(
                  true
                );
                expect(transport(list(rule.ports)), id).toEqual(
                  (ports ?? []).map((port) => ["TCP", port, undefined])
                );
                expect(isEmptySelector(spec(policy).podSelector), id).toBe(
                  false
                );
              }
              for (const peer of peers) {
                const block = record(peer.ipBlock);
                expect(
                  peer.podSelector !== undefined ||
                    peer.namespaceSelector !== undefined ||
                    typeof block.cidr === "string",
                  id
                ).toBe(true);
                if (peer.namespaceSelector !== undefined) {
                  expect(isEmptySelector(peer.namespaceSelector), id).toBe(
                    false
                  );
                }
                if (block.cidr === "0.0.0.0/0") {
                  expect(direction, id).toBe("Egress");
                  expect(list(block.except), id).toEqual(
                    expect.arrayContaining(privateRanges)
                  );
                }
                expect(
                  block.cidr === "::/0" && list(block.except).length === 0,
                  id
                ).toBe(false);
              }
            }
          }
        }
        const databaseIngress = policies
          .filter(({ metadata }) => metadata.namespace === "database")
          .flatMap((policy) => entries(spec(policy).ingress));
        expect(databaseIngress).toEqual(
          expect.arrayContaining([
            {
              from: [{ namespaceSelector: selectNamespace("cnpg-system") }],
              ports: [
                { port: 8000, protocol: "TCP" },
                { port: 9187, protocol: "TCP" },
              ],
            },
            {
              from: [
                {
                  namespaceSelector: selectNamespace("agents"),
                  podSelector: {
                    matchExpressions: [
                      {
                        key: "app",
                        operator: "In",
                        values: [
                          "cloudbeaver",
                          "knowledge-ingest",
                          "knowledge-retrieval",
                        ],
                      },
                    ],
                  },
                },
                { podSelector: { matchLabels: { app: "pg-backup" } } },
                { podSelector: {} },
              ],
              ports: [{ port: 5432, protocol: "TCP" }],
            },
            {
              from: [
                {
                  podSelector: {
                    matchLabels: {
                      "cnpg.io/cluster": "pg-primary",
                      "cnpg.io/podRole": "instance",
                    },
                  },
                },
              ],
              ports: [{ port: 8000, protocol: "TCP" }],
            },
            {
              from: [{ namespaceSelector: selectNamespace("cnpg-system") }],
              ports: [{ port: 9127, protocol: "TCP" }],
            },
            {
              from: [
                {
                  namespaceSelector: selectNamespace("agents"),
                  podSelector: {
                    matchExpressions: [
                      {
                        key: "app",
                        operator: "In",
                        values: ["knowledge-ingest", "knowledge-retrieval"],
                      },
                    ],
                  },
                },
              ],
              ports: [{ port: 5432, protocol: "TCP" }],
            },
          ])
        );
        expect(databaseIngress).toHaveLength(5);
      }),
    timeout
  );

  test.effect(
    "rotates provider-backed secrets without committing payloads or deleting the last known value",
    () =>
      Effect.gen(function* () {
        const objects = yield* inventory;
        for (const object of objects.filter(({ kind }) => kind === "Secret")) {
          // Report key counts, never credential values.
          expect(
            Object.keys(record(object.data)).length,
            objectId(object)
          ).toBe(0);
          expect(
            Object.keys(record(object.stringData)).length,
            objectId(object)
          ).toBe(0);
        }
        const externalSecrets = objects.filter(
          ({ kind }) => kind === "ExternalSecret"
        );
        expect(externalSecrets.length).toBeGreaterThan(0);
        const targets = new Set<string>();
        for (const object of externalSecrets) {
          const id = objectId(object);
          const { namespace } = object.metadata;
          const {
            secretStoreRef,
            refreshInterval,
            refreshPolicy,
            target,
            data,
            dataFrom,
          } = spec(object);
          const ref = record(secretStoreRef);
          const store = objects.find(
            ({ kind, metadata }) =>
              (kind === "ClusterSecretStore" ||
                (kind === "SecretStore" && metadata.namespace === namespace)) &&
              kind === ref.kind &&
              metadata.name === ref.name
          );
          assert.isDefined(
            store,
            `${id} must reference a rendered secret store`
          );
          const conditions = entries(spec(store).conditions);
          if (conditions.length > 0) {
            expect(
              conditions.some(({ namespaces }) =>
                list(namespaces).includes(namespace)
              ),
              id
            ).toBe(true);
          }
          expect(refreshInterval, id).toMatch(
            /^(?:[0-9]+(?:\.[0-9]+)?(?:h|ms|m|s|µs|us|ns))+$/u
          );
          expect(String(refreshInterval), id).toMatch(/[1-9]/u);
          expect(refreshPolicy ?? "Periodic", id).toBe("Periodic");
          const destination = record(target);
          expect(destination.name, id).toMatch(
            /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u
          );
          const targetId = `${namespace}/${destination.name}`;
          expect(targets.has(targetId), id).toBe(false);
          targets.add(targetId);
          expect(destination.creationPolicy ?? "Owner", id).toBe("Owner");
          expect(destination.deletionPolicy ?? "Retain", id).toBe("Retain");
          const mapped = entries(data);
          const imported = entries(dataFrom);
          expect(data === undefined || Array.isArray(data), id).toBe(true);
          expect(dataFrom === undefined || Array.isArray(dataFrom), id).toBe(
            true
          );
          expect(mapped.length + imported.length, id).toBeGreaterThan(0);
          expect(
            new Set(mapped.map(({ secretKey }) => secretKey)).size,
            id
          ).toBe(mapped.length);
          for (const { secretKey, remoteRef, sourceRef } of mapped) {
            expect(secretKey, id).toMatch(/^[-._A-Za-z0-9]+$/u);
            expect(record(remoteRef).key, id).toMatch(/\S/u);
            expect(sourceRef, id).toBeUndefined();
          }
          for (const { extract, find, sourceRef } of imported) {
            expect(sourceRef, id).toBeUndefined();
            expect((extract === undefined) !== (find === undefined), id).toBe(
              true
            );
            if (extract === undefined) {
              expect(Object.keys(record(find)).length, id).toBeGreaterThan(0);
            } else {
              expect(record(extract).key, id).toMatch(/\S/u);
            }
          }
          const template = record(destination.template);
          for (const value of Object.values(record(template.data))) {
            expect(
              typeof value === "string" && /\{\{\s*\.\w+/u.test(value),
              id
            ).toBe(true);
          }
        }
        const sourceFields = (namespace: string, name: string) => {
          const object = externalSecrets.find(
            ({ metadata }) =>
              metadata.namespace === namespace && metadata.name === name
          );
          assert.isDefined(object, `${namespace}/${name}`);
          return entries(spec(object).data).map(({ secretKey, remoteRef }) => [
            secretKey,
            record(remoteRef).key,
          ]);
        };
        expect(sourceFields("database", "pg-primary-knowledge-owner")).toEqual(
          expect.arrayContaining(sourceFields("agents", "knowledge-db"))
        );
      }),
    timeout
  );

  test.effect(
    "aborts a cold deployment on ExternalSecret admission failure and tears down its stages",
    () =>
      Effect.gen(function* () {
        const calls: { command: string; cwd?: string }[] = [];
        let rejected = false;
        const spawner = fakeSpawner(({ command, args, options }, input) => {
          calls.push({
            command: [command, ...args].join(" "),
            ...(options.cwd && { cwd: options.cwd }),
          });
          if (
            command === "kubectl" &&
            args.includes("--dry-run=server") &&
            input?.includes('"kind":"ExternalSecret"')
          ) {
            rejected = true;
            return { code: 1 };
          }
          return { code: 0 };
        });
        const result = yield* verify({}, 718).pipe(
          Effect.provide([spawner, nodeFileSystem]),
          Effect.exit
        );
        expect(rejected).toBe(true);
        expect(result._tag).toBe("Failure");
        expect(
          calls.some(
            ({ command }) =>
              command.includes("deploy --force") &&
              command.includes("redeploy-718")
          )
        ).toBe(false);
        const destroy =
          "npm exec -- alchemy destroy --config alchemy.run.ts --stage verify-718 --yes --no-input";
        expect(calls.slice(-3)).toMatchObject([
          { command: "kubectl get pods -A" },
          {
            command: destroy,
            cwd: fileURLToPath(new URL("tools/apps-iac/", repoRoot)),
          },
          {
            command: destroy,
            cwd: fileURLToPath(new URL("tools/bootstrap-iac/", repoRoot)),
          },
        ]);
      }),
    timeout
  );
});
