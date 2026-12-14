// The pure side of the services feed: the keyed folds and the selector
// join, driven without a Kubernetes boundary.
import { it } from "@effect/vitest";
import type { Ingress } from "@homelab/domain/ingress";
import type { Service } from "@homelab/domain/service";
import { assert } from "vitest";

import {
  foldIngresses,
  foldServices,
  servicesWithPods,
} from "./services-folds.ts";
import type { ServicePod } from "./services-kinds.ts";

const stamp = "2026-12-10T09:00:00Z";

const service = (
  name: string,
  namespace: string,
  selector: Readonly<Record<string, string>>
): Service => ({
  clusterIp: "10.43.0.1",
  clusterIps: ["10.43.0.1"],
  created: stamp,
  externalIps: [],
  externalName: null,
  externalTrafficPolicy: null,
  internalTrafficPolicy: "Cluster",
  ipFamilies: ["IPv4"],
  ipFamilyPolicy: "SingleStack",
  loadBalancer: [],
  name,
  namespace,
  ports: [],
  selector,
  sessionAffinity: "None",
  type: "ClusterIP",
});

const pod = (
  name: string,
  namespace: string,
  labels: Readonly<Record<string, string>>
): ServicePod => ({
  created: stamp,
  labels,
  name,
  namespace,
  nodeName: "server",
  phase: "Running",
  readyContainers: 1,
  restarts: 0,
  totalContainers: 1,
  waitingReason: null,
});

it("services and ingresses fold SYNC, upsert and delete like the machines fold", () => {
  const synced = foldServices(new Map(), {
    type: "SYNC",
    values: [service("console", "agents", { app: "console" })],
  });
  assert.deepEqual([...synced.keys()], ["agents/console"]);
  const upserted = foldServices(synced, {
    type: "MODIFIED",
    value: service("console", "agents", { app: "console", tier: "web" }),
  });
  assert.deepEqual(upserted.get("agents/console")?.selector.tier, "web");
  const removed = foldServices(upserted, {
    type: "DELETED",
    value: service("console", "agents", { app: "console" }),
  });
  assert.deepEqual([...removed.keys()], []);

  const ingress = {
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 8788,
        service: "console",
      },
    ],
    created: stamp,
    hostname: "console.tailtest.example",
    hosts: ["console"],
    ingressClass: "tailscale" as const,
    name: "console",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  } satisfies Ingress;
  const ingressSynced = foldIngresses(new Map(), {
    type: "SYNC",
    values: [ingress],
  });
  assert.deepEqual([...ingressSynced.keys()], ["agents/console"]);
});

it("the selector join is namespace-scoped and an empty selector selects nothing", () => {
  const pods = new Map(
    [
      pod("console", "agents", { app: "console" }),
      pod("console-worker", "agents", { app: "console", tier: "worker" }),
      pod("stray", "sandbox", { app: "console" }),
      pod("knowledge", "agents", { app: "knowledge" }),
    ].map((entry) => [`${entry.namespace}/${entry.name}`, entry])
  );
  const joined = (name: string, selector: Readonly<Record<string, string>>) =>
    servicesWithPods(
      new Map([[`agents/${name}`, service(name, "agents", selector)]]),
      pods
    )[0]?.pods ?? [];
  assert.deepEqual(
    joined("console", { app: "console" })
      .map((entry) => entry.name)
      .toSorted(),
    ["console", "console-worker"]
  );
  assert.deepEqual(
    joined("knowledge", { app: "knowledge" }).map((entry) => entry.name),
    ["knowledge"]
  );
  assert.deepEqual(joined("ghost", { app: "ghost" }), []);
  assert.deepEqual(joined("external", {}), []);
});
