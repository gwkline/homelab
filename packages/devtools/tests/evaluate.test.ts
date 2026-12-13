import { it } from "@effect/vitest";
import type { DevTool, DevToolState } from "@homelab/domain/devtool";
import { Effect } from "effect";
import { assert } from "vitest";

import { evaluateTools } from "../src/evaluate.ts";
import { fakeSource } from "../src/fake.ts";
import type { DevToolsSource, ProbeResult } from "../src/source.ts";

const tool = (
  name: string,
  probe: {
    readonly service: string;
    readonly path: string;
    readonly port: number;
  } | null,
  enabled = true
): DevTool => ({
  category: "agents",
  dependsOn: "t",
  description: "",
  enabled,
  icon: "Wrench",
  name,
  noEmbed: true,
  probe:
    probe === null
      ? null
      : {
          namespace: "agents",
          path: probe.path,
          port: probe.port,
          service: probe.service,
        },
  urlTemplate: `https://${name.toLowerCase().replaceAll(" ", "-")}.{tailnet}`,
});

const first = tool("Ok", { path: "/healthz", port: 80, service: "ok" });

const defs: readonly DevTool[] = [
  first,
  tool("Blocked", { path: "/", port: 80, service: "blocked" }),
  tool("SickEndpoint", { path: "/healthz", port: 80, service: "sick" }),
  tool("NotReady", { path: "/", port: 80, service: "notready" }),
  tool("Ghost", { path: "/", port: 80, service: "ghost" }),
  tool("WrongPort", { path: "/", port: 9999, service: "wrong" }),
  tool("Missing", { path: "/", port: 80, service: "missing" }),
  tool("Off", null, false),
];

const services: Record<
  string,
  { ports: readonly number[]; selector: Readonly<Record<string, string>> }
> = {
  "agents/blocked": { ports: [80], selector: { app: "blocked" } },
  "agents/ghost": { ports: [80], selector: { app: "ghost" } },
  "agents/notready": { ports: [80], selector: { app: "notready" } },
  "agents/ok": { ports: [80], selector: { app: "ok" } },
  "agents/sick": { ports: [80], selector: { app: "sick" } },
  "agents/wrong": { ports: [80], selector: { app: "wrong" } },
};

const probes: Record<string, ProbeResult> = {
  "agents/blocked": { kind: "network", reason: "connect ECONNREFUSED" },
  "agents/ok": { kind: "ok", status: 200 },
  "agents/sick": { kind: "http-error", status: 503 },
};

const source = fakeSource({
  pods: [
    { labels: { app: "ok" }, namespace: "agents", ready: true },
    { labels: { app: "blocked" }, namespace: "agents", ready: true },
    { labels: { app: "sick" }, namespace: "agents", ready: true },
    { labels: { app: "notready" }, namespace: "agents", ready: false },
  ],
  probes,
  services,
  tailnet: "tailtest.example",
});

const stateOf = (
  states: readonly DevToolState[],
  name: string
): DevToolState => {
  const state = states.find((candidate) => candidate.tool.name === name);
  assert.ok(state, `tool state missing: ${name}`);
  return state;
};

it.effect(
  "evaluateTools distinguishes healthy, unhealthy, unconfigured, and disabled",
  () =>
    Effect.gen(function* () {
      const states = yield* evaluateTools(defs, source, "tailtest.example");

      const ok = stateOf(states, "Ok");
      assert.equal(ok.health.status, "healthy");
      assert.equal(ok.health.url, "https://ok.tailtest.example");
      assert.ok(ok.health.detail?.includes("200"));

      // Netpol-style drop: pods Ready wins, probe reported as not performed.
      const blocked = stateOf(states, "Blocked");
      assert.equal(blocked.health.status, "healthy");
      assert.ok(blocked.health.detail?.includes("not probed"));

      const sick = stateOf(states, "SickEndpoint");
      assert.equal(sick.health.status, "unhealthy");
      assert.ok(sick.health.detail?.includes("503"));

      const notReady = stateOf(states, "NotReady");
      assert.equal(notReady.health.status, "unhealthy");
      assert.ok(notReady.health.detail?.includes("0/1 pods ready"));

      const ghost = stateOf(states, "Ghost");
      assert.equal(ghost.health.status, "unhealthy");
      assert.ok(ghost.health.detail?.includes("no pods match"));

      // An undeclared catalog port is unconfigured, never probed.
      const wrong = stateOf(states, "WrongPort");
      assert.equal(wrong.health.status, "unconfigured");
      assert.ok(wrong.health.detail?.includes("9999 is not declared"));

      const missing = stateOf(states, "Missing");
      assert.equal(missing.health.status, "unconfigured");
      assert.ok(missing.health.detail?.includes("not deployed"));

      assert.equal(stateOf(states, "Off").health.status, "disabled");

      const disabled = stateOf(states, "Off");
      assert.equal(disabled.health.url, "https://off.tailtest.example");
    })
);

it.effect(
  "an unknown tailnet leaves the link null and the tool unconfigured",
  () =>
    Effect.gen(function* () {
      const states = yield* evaluateTools([first], source, null);
      const [only] = states;
      assert.ok(only);
      assert.equal(only.health.status, "unconfigured");
      assert.equal(only.health.url, null);
      assert.ok(only.health.detail?.includes("PANEL_TAILNET_NAME"));
    })
);

it.effect("one pass reads each service and the pod list once", () =>
  Effect.gen(function* () {
    const serviceCalls: string[] = [];
    let podReads = 0;
    const shared: DevToolsSource = {
      getService: (name, namespace) => {
        serviceCalls.push(`${namespace}/${name}`);
        return Effect.succeed({ ports: [80], selector: { app: "shared" } });
      },
      listPods: Effect.sync(() => {
        podReads += 1;
        return [
          { labels: { app: "shared" }, namespace: "agents", ready: true },
        ];
      }),
      probe: () => Effect.succeed({ kind: "ok", status: 200 }),
    };
    const pair = [
      tool("First", { path: "/", port: 80, service: "shared" }),
      tool("Second", { path: "/", port: 80, service: "shared" }),
    ];
    const states = yield* evaluateTools(pair, shared, "tailtest.example");
    assert.equal(states.length, 2);
    assert.deepEqual(serviceCalls, ["agents/shared"]);
    assert.equal(podReads, 1);
  })
);
