import type { IngressWithRoutes } from "@homelab/api/services";
import type { StatefulSetInventory } from "@homelab/api/workloads";
import type { PodSummary } from "@homelab/domain/pod";
import type { StatefulSet } from "@homelab/domain/statefulset";
import { describe, expect, it } from "vitest";

import { statefulSetInventoryOf } from "../server/src/feeds/workloads/statefulset-inventory.ts";
import {
  commandListOf,
  routeOfCommand,
} from "../web/src/shell/command-index.ts";
import {
  t3CodePromptLink,
  t3CodeRuntimes,
} from "../web/src/t3code/t3code-model.ts";

const created = "2026-01-01T00:00:00.000Z";
const workload: StatefulSetInventory = {
  created,
  desiredReplicas: 1,
  name: "t3code",
  namespace: "agents",
  readyReplicas: 1,
};
const pod: PodSummary = {
  created,
  name: "t3code-0",
  namespace: "agents",
  nodeName: "server",
  phase: "Running",
  readyContainers: 1,
  restarts: 0,
  totalContainers: 1,
  waitingReason: null,
};

const ingress = (
  name: string,
  service: string,
  hostname: string | null
): IngressWithRoutes => {
  const routes = [
    {
      host: null,
      path: null,
      pathType: null,
      portName: null,
      portNumber: 80,
      service,
    },
  ];
  return {
    ingress: {
      backends: routes,
      created,
      hostname,
      hosts: [name],
      ingressClass: "tailscale",
      name,
      namespace: "agents",
      tags: [],
    },
    routes,
  };
};

describe("T3 Code prompt links", () => {
  it("targets the new thread route with the complete encoded prompt", () => {
    const prompt = "Review #1 & #2 🧪\nKeep x+y=? as written.";
    const link = t3CodePromptLink(`  ${prompt} \n`);
    expect(link.kind).toBe("ready");
    if (link.kind !== "ready") {
      return;
    }
    const url = new URL(link.path, "https://runtime.tailtest.example");
    expect(url.pathname).toBe("/new");
    expect([...url.searchParams]).toEqual([["prompt", prompt]]);
    expect(url.hash).toBe("");
  });

  it("does not link blank prompts or prompts T3 Code rejects as too long", () => {
    const limit = 8000;
    expect(t3CodePromptLink(" \n ").kind).toBe("empty");
    expect(t3CodePromptLink("x".repeat(limit)).kind).toBe("ready");
    expect(t3CodePromptLink("x".repeat(limit + 1)).kind).toBe("too-long");
  });

  it("limits the request target after URL encoding", () => {
    expect(t3CodePromptLink("&".repeat(2726)).kind).toBe("ready");
    expect(t3CodePromptLink("&".repeat(2727)).kind).toBe("too-long");
  });
});

describe("T3 Code runtime discovery", () => {
  it("joins matching backends, StatefulSets and pods within a namespace", () => {
    const otherNamespace = { ...workload, namespace: "work" };
    const web = ingress("coding-web", "t3code-0", "runtime.tailtest.example");
    const runtimes = t3CodeRuntimes(
      [workload, otherNamespace, { ...workload, name: "unrelated" }],
      [web, web, ingress("second", "t3code-1", "second.tailtest.example")],
      [pod, { ...pod, namespace: "work" }],
      true
    );
    expect(runtimes).toMatchObject([
      {
        launches: [
          { url: "https://runtime.tailtest.example" },
          { url: "https://second.tailtest.example" },
        ],
        name: "t3code",
        namespace: "agents",
        pods: [pod],
        readiness: { detail: "1 of 1 ready", label: "Ready" },
        workload,
      },
      { launches: [], namespace: "work", pods: [{ namespace: "work" }] },
    ]);
  });

  it("discovers named and image-classified sets and excludes unrelated data", () => {
    expect(
      t3CodeRuntimes(
        [
          { ...workload, name: "T3CODE-desktop" },
          { ...workload, name: "image-only", runsT3Code: true },
          { ...workload, name: "unrelated", runsT3Code: false },
        ],
        [ingress("unrelated", "unrelated-0", "unrelated.tailtest.example")],
        [],
        true
      ).map(({ name }) => name)
    ).toEqual(["image-only", "T3CODE-desktop"]);
  });

  it("keeps ingress-only entries and links without inferring readiness", () => {
    const desktop = { ...pod, name: "t3code-desktop-0" };
    const rows = t3CodeRuntimes(
      [],
      [ingress(desktop.name, "desktop-service", "desktop.tailtest.example")],
      [desktop],
      true
    );
    expect(rows).toEqual([
      {
        launches: [
          {
            host: "desktop.tailtest.example",
            url: "https://desktop.tailtest.example",
          },
        ],
        name: desktop.name,
        namespace: desktop.namespace,
        pods: [desktop],
        readiness: { kind: "neutral", label: "Readiness unknown" },
      },
    ]);
  });

  it("does not invent URLs for missing or malformed status hosts", () => {
    for (const host of [
      null,
      "",
      "host.example/path",
      "host.example@other.example",
    ]) {
      const rows = t3CodeRuntimes(
        [],
        [ingress("t3code-0", "t3code-0", host)],
        [],
        false
      );
      expect(rows[0]?.launches).toEqual([]);
    }
    expect(t3CodeRuntimes([], [], [], true)).toEqual([]);
  });

  it("uses observed startup and does not mistake not-ready or missing data for scaling", () => {
    const readiness = (
      changes: Partial<StatefulSetInventory>,
      pods: readonly PodSummary[],
      live = true
    ) =>
      t3CodeRuntimes([{ ...workload, ...changes }], [], pods, live)[0]
        ?.readiness;
    expect(
      readiness({ readyReplicas: 0 }, [{ ...pod, phase: "Pending" }])
    ).toMatchObject({ detail: "0 of 1 ready", label: "Starting" });
    expect(readiness({ readyReplicas: 0 }, [pod])).toMatchObject({
      detail: "0 of 1 ready",
      label: "Not ready",
    });
    const scaled = { desiredReplicas: 0, readyReplicas: 0 };
    expect(readiness(scaled, [])?.label).toBe("Scaled to zero");
    expect(readiness(scaled, [], false)?.label).toBe("Target of zero");
    expect(readiness(scaled, [pod])?.label).toBe("Instances still observed");
  });
});

it("offers T3 Code in the command palette and dispatches its route", () => {
  expect(commandListOf([], [])).toContainEqual({
    id: "route:t3code",
    keywords: ["t3code", "t3-code", "coding", "agent", "runtime"],
    section: "Navigate",
    title: "Apps: T3 Code",
  });
  expect(routeOfCommand("route:t3code")?._tag).toBe("T3Code");
});

it("classifies images server-side without returning their names", () => {
  const runtime: StatefulSet = {
    availableReplicas: 1,
    containers: [{ image: "private.example/other:latest", name: "runtime" }],
    created,
    currentReplicas: 1,
    currentRevision: null,
    name: "image-only",
    namespace: "agents",
    podManagementPolicy: "OrderedReady",
    readyReplicas: 1,
    replicas: 1,
    serviceName: "image-only",
    updateRevision: null,
    updateStrategy: "RollingUpdate",
    updatedReplicas: 1,
  };
  expect(statefulSetInventoryOf(runtime).runsT3Code).toBe(false);
  const inventory = statefulSetInventoryOf({
    ...runtime,
    containers: [{ image: "private.example/T3Code:latest", name: "runtime" }],
  });
  expect(inventory.runsT3Code).toBe(true);
  expect(inventory).not.toHaveProperty("containers");
  expect(t3CodeRuntimes([inventory], [], [], true)).toHaveLength(1);
});
