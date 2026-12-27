import { assert, describe, it } from "@effect/vitest";

import { deployFrom } from "../server/src/overview-deploy.ts";
import {
  redundancyRisks,
  reduceIncidents,
} from "../web/src/overview/overview-incidents.ts";
import type { IncidentInput } from "../web/src/overview/overview-incidents.ts";

const machine = (
  name: string,
  ready: boolean
): IncidentInput["machines"][number] => ({
  conditions: [
    {
      lastTransitionTime: "2026-02-10T10:00:00Z",
      status: ready ? "True" : "Unknown",
      type: "Ready",
    },
  ],
  name,
  ready,
});

const pod = (namespace: string, name: string, nodeName: string | null) => ({
  name,
  namespace,
  nodeName,
  owners: [{ kind: "StatefulSet", name: name.replace(/-\d$/u, "") }],
});

const stateful = (name: string, ready: number, desired = 1) => ({
  desiredReplicas: desired,
  name,
  namespace: "agents",
  readyReplicas: ready,
});

const input = (value: Partial<IncidentInput>): IncidentInput => ({
  findings: [],
  ingresses: [],
  machines: [],
  routes: [],
  services: [],
  workloads: null,
  ...value,
});

const finding = (kind: string, name: string) => ({
  detail: "Problem",
  href: "/",
  kind,
  name,
  unknown: false,
});

describe("incident reduction", () => {
  const outage = input({
    findings: [
      finding("Machine", "desk"),
      finding("Automation", "backup/nas-backup"),
    ],
    ingresses: [
      {
        ingress: { name: "web", namespace: "agents" },
        routes: [{ service: "web" }],
      },
    ],
    machines: [machine("desk", false), machine("server", true)],
    services: [
      {
        pods: [pod("agents", "web-0", "server")],
        service: { name: "web", namespace: "agents" },
      },
    ],
    workloads: {
      deployments: [],
      pods: [
        pod("tailscale", "ts-web-ab1cd-0", "desk"),
        pod("agents", "web-0", "server"),
        pod("agents", "desk-app-0", "desk"),
      ],
      replicaSets: [],
      statefulSets: [stateful("web", 1), stateful("desk-app", 0)],
    },
  });

  it("collapses placed symptoms, including a stranded proxy, and keeps the rest", () => {
    const incidents = reduceIncidents(outage);
    assert.deepEqual(
      incidents.map((item) => item.name),
      ["desk", "backup/nas-backup"]
    );
    assert.deepEqual(incidents[0]?.affected, [
      {
        detail: "Proxy stranded here; backend runs elsewhere",
        name: "agents/web",
      },
      { detail: "App placed on this machine", name: "agents/desk-app" },
    ]);
    assert.strictEqual(incidents[0]?.lastSeen, "2026-02-10T10:00:00Z");
  });

  it("strands a shared proxy only when no replica survives elsewhere", () => {
    const shared = (second: string | null) =>
      reduceIncidents({
        ...outage,
        ingresses: [
          {
            ingress: { name: "web", namespace: "agents" },
            proxyGroup: "homelab-ingress",
            routes: [{ service: "web" }],
          },
        ],
        workloads: {
          deployments: [],
          pods: [
            pod("tailscale", "homelab-ingress-0", "desk"),
            pod("tailscale", "homelab-ingress-1", second),
          ],
          replicaSets: [],
        },
      })[0]?.affected.map((item) => item.name);
    assert.deepEqual(shared("desk"), ["agents/web"]);
    assert.deepEqual(shared(null), ["agents/web"]);
    assert.deepEqual(shared("server"), []);
  });

  it("does not blame a machine for a stopped app with no placement", () => {
    const incidents = reduceIncidents(
      input({
        machines: [machine("desk", false)],
        workloads: {
          deployments: [],
          pods: [],
          replicaSets: [],
          statefulSets: [stateful("elsewhere", 0)],
        },
      })
    );
    assert.deepEqual(
      incidents.map((item) => item.name),
      ["agents/elsewhere", "desk"]
    );
  });

  it("keeps the outage when the deploy pass is green", () => {
    const deploy = deployFrom([], {
      metadata: {
        annotations: {
          "deployer.homelab/pass": JSON.stringify({
            checked: "2026-02-10T11:00:00Z",
            status: "done",
          }),
        },
      },
    });
    assert.strictEqual(deploy.outcome, "done");
    assert.strictEqual(reduceIncidents(outage)[0]?.name, "desk");
    assert.isNull(deploy.eligible);
  });

  it("clears the incident on recovery", () => {
    const incidents = reduceIncidents({
      ...outage,
      findings: [],
      machines: [],
    });
    assert.deepEqual(
      incidents.map((item) => item.name),
      ["agents/desk-app"]
    );
  });

  it("reports a failed route check but not a stale or unprobed one", () => {
    const route = (
      checkId: IncidentInput["routes"][number]["checkId"],
      state: IncidentInput["routes"][number]["state"]
    ) => ({ checkId, state });
    const incidents = reduceIncidents(
      input({
        routes: [
          route("console-ready", "timeout"),
          route("executor-health", "stale"),
          route("t3code-environment", "not-probed"),
        ],
      })
    );
    assert.deepEqual(
      incidents.map((item) => item.kind),
      ["Route"]
    );
  });

  it("does not count two copies on one machine as redundancy", () => {
    const risks = redundancyRisks({
      deployments: [],
      pods: [pod("agents", "pair-0", "desk"), pod("agents", "pair-1", "desk")],
      replicaSets: [],
      statefulSets: [stateful("pair", 2, 2)],
    });
    assert.deepEqual(
      risks.map((risk) => risk.name),
      ["agents/pair"]
    );
  });
});
