import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import {
  disruptionBudgetViolations,
  localStorageViolations,
  podSchedulingViolations,
} from "../src/durability.ts";
import type { KubeObject } from "../src/objects.ts";
import { renderApps } from "../src/stack.ts";

const deployment = (pod: object = {}, replicas?: number): KubeObject => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "agents" },
  spec: {
    replicas,
    template: { metadata: { labels: { app: "web" } }, spec: pod },
  },
});

const pvc = (name: string, storageClassName: string): KubeObject => ({
  apiVersion: "v1",
  kind: "PersistentVolumeClaim",
  metadata: { name, namespace: "agents" },
  spec: { accessModes: ["ReadWriteOnce"], storageClassName },
});

const uses = (claimName: string) => ({
  volumes: [{ name: "data", persistentVolumeClaim: { claimName } }],
});

it("allows replicated storage and requires explicit exceptions for local-path claims and their Deployment consumers", () => {
  const pinned = deployment(uses("chat-model-weights"));
  expect(
    localStorageViolations([
      pvc("data", "longhorn"),
      deployment(uses("data")),
      pvc("chat-model-weights", "local-path"),
      { ...pinned, metadata: { name: "chat-model", namespace: "agents" } },
      { ...pinned, metadata: { name: "web", namespace: "other" } },
    ])
  ).toEqual([]);
  expect(
    localStorageViolations([
      pvc("unplanned", "local-path"),
      deployment(uses("unplanned")),
      pvc("chat-model-weights", "local-path"),
      pinned,
    ])
  ).toEqual([
    "PersistentVolumeClaim agents/unplanned is not an allowed local-path claim",
    "Deployment agents/web uses local-path RWO claim unplanned",
    "Deployment agents/web uses local-path RWO claim chat-model-weights",
  ]);
});

const cronJob = (spec: object): KubeObject => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: { name: "maintenance" },
  spec: { jobTemplate: { spec: { template: { spec } } } },
});

it("permits soft scheduling and nonzero eviction time, including in CronJobs", () => {
  expect(
    podSchedulingViolations([
      cronJob({
        affinity: {
          podAntiAffinity: {
            preferredDuringSchedulingIgnoredDuringExecution: [{}],
          },
        },
        terminationGracePeriodSeconds: 0,
        tolerations: [
          { effect: "NoExecute", tolerationSeconds: 300 },
          { effect: "NoExecute" },
        ],
        topologySpreadConstraints: [{ whenUnsatisfiable: "ScheduleAnyway" }],
      }),
    ])
  ).toEqual([]);
  expect(
    podSchedulingViolations([
      cronJob({
        affinity: {
          podAntiAffinity: {
            requiredDuringSchedulingIgnoredDuringExecution: [{}],
          },
        },
        terminationGracePeriodSeconds: -1,
        tolerations: [{ effect: "NoExecute", tolerationSeconds: 0 }],
        topologySpreadConstraints: [{ whenUnsatisfiable: "DoNotSchedule" }],
      }),
    ])
  ).toEqual([
    "CronJob default/maintenance topology spread must use ScheduleAnyway",
    "CronJob default/maintenance pod anti-affinity must be preferred, not required",
    "CronJob default/maintenance has a NoExecute toleration with tolerationSeconds: 0",
    "CronJob default/maintenance has negative terminationGracePeriodSeconds",
  ]);
});

const webPods = { matchLabels: { app: "web" } };
const budget = (
  availability: { minAvailable: number } | { maxUnavailable: number },
  selector: object | null = webPods
): KubeObject => ({
  apiVersion: "policy/v1",
  kind: "PodDisruptionBudget",
  metadata: { name: "web", namespace: "agents" },
  spec: { ...availability, selector },
});

it("requires budgets to select same-namespace pod templates and permit a disruption", () => {
  expect(
    disruptionBudgetViolations([
      deployment({}, 2),
      budget({ minAvailable: 1 }),
      budget(
        { maxUnavailable: 1 },
        {
          matchExpressions: [
            { key: "app", operator: "In", values: ["web"] },
            { key: "app", operator: "Exists" },
            { key: "tier", operator: "DoesNotExist" },
            { key: "tier", operator: "NotIn", values: ["frontend"] },
          ],
        }
      ),
      budget({ maxUnavailable: 1 }, {}),
    ])
  ).toEqual([]);
  expect(
    disruptionBudgetViolations([
      deployment(),
      { ...deployment({}, 3), metadata: { name: "web", namespace: "other" } },
      budget({ minAvailable: 1 }),
      budget({ maxUnavailable: 0 }),
      budget({ maxUnavailable: 1 }, { matchLabels: { app: "absent" } }),
      budget({ maxUnavailable: 1 }, null),
    ])
  ).toEqual([
    "PodDisruptionBudget agents/web minAvailable 1 leaves no disruptions for 1 replicas",
    "PodDisruptionBudget agents/web maxUnavailable must be at least 1",
    "PodDisruptionBudget agents/web selector matches no pod templates",
    "PodDisruptionBudget agents/web selector matches no pod templates",
  ]);
});

it("exempts budgets that select externally managed pods", () => {
  const external = (budgetName: string): KubeObject => ({
    apiVersion: "policy/v1",
    kind: "PodDisruptionBudget",
    metadata: { name: budgetName, namespace: "kube-system" },
    spec: {
      minAvailable: 1,
      selector: { matchLabels: { "k8s-app": "kube-dns" } },
    },
  });
  expect(disruptionBudgetViolations([external("coredns")])).toEqual([]);
  expect(
    disruptionBudgetViolations([external("coredns"), external("coredns-copy")])
  ).toEqual([
    "PodDisruptionBudget kube-system/coredns-copy selector matches no pod templates",
  ]);
});

it("reports no violations without rendered objects", () => {
  expect(localStorageViolations([])).toEqual([]);
  expect(podSchedulingViolations([])).toEqual([]);
  expect(disruptionBudgetViolations([])).toEqual([]);
});

it("counts CNPG pooler instances for budgets selecting operator-created pods", () => {
  const pooler = {
    apiVersion: "postgresql.cnpg.io/v1",
    kind: "Pooler",
    metadata: { name: "web", namespace: "agents" },
    spec: { instances: 2 },
  };
  const selector = { matchLabels: { "cnpg.io/poolerName": "web" } };
  expect(
    disruptionBudgetViolations([pooler, budget({ minAvailable: 1 }, selector)])
  ).toEqual([]);
  expect(
    disruptionBudgetViolations([pooler, budget({ minAvailable: 2 }, selector)])
  ).toEqual([
    "PodDisruptionBudget agents/web minAvailable 2 leaves no disruptions for 2 replicas",
  ]);
});

it.effect(
  "checks HA invariants on the full Alchemy stack, including deployer targets and extras",
  () =>
    Effect.gen(function* checkRenderedStack() {
      const objects = (yield* renderApps({
        includeDeployerTargets: true,
        includeExtras: true,
      })).flat();
      expect(objects.length).toBeGreaterThan(0);
      expect(localStorageViolations(objects)).toEqual([]);
      expect(podSchedulingViolations(objects)).toEqual([]);
      // k3s installs CoreDNS outside Alchemy; use the deployment as mutated by the HA policy.
      const coreDns = {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "coredns", namespace: "kube-system" },
        spec: {
          replicas: 2,
          template: { metadata: { labels: { "k8s-app": "kube-dns" } } },
        },
      };
      expect(disruptionBudgetViolations([...objects, coreDns])).toEqual([]);
    }).pipe(
      Effect.provide(Layer.provideMerge(ProcessLive, NodeServices.layer))
    ),
  60_000
);
