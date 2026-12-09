import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  DevTool,
  DevToolHealth,
  DevToolProbe,
  DevToolState,
} from "../src/devtool.ts";

const decodeProbe = Schema.decodeUnknownResult(DevToolProbe);
const encodeProbe = Schema.encodeSync(DevToolProbe);
const decodeTool = Schema.decodeUnknownResult(DevTool);
const encodeTool = Schema.encodeSync(DevTool);
const decodeHealth = Schema.decodeUnknownResult(DevToolHealth);
const encodeHealth = Schema.encodeSync(DevToolHealth);
const decodeState = Schema.decodeUnknownResult(DevToolState);
const encodeState = Schema.encodeSync(DevToolState);

// Catalogue rows from the panel's ship list (apps/panel/server/devtools.ts):
// one enabled tool with a probe, one enabled tool whose tailnet link is
// unresolved, and one intentionally disabled tool with no probe.
const grafana = {
  category: "observability",
  dependsOn: "deploy/grafana/base",
  description: "Cluster metrics, logs, and alerting dashboards.",
  enabled: true,
  icon: "Gauge",
  name: "Grafana",
  noEmbed: true,
  probe: {
    namespace: "agents",
    path: "/api/health",
    port: 80,
    service: "grafana",
  },
  urlTemplate: "https://grafana.{tailnet}",
} as const;

const headlamp = {
  category: "kubernetes",
  dependsOn: "deploy/headlamp/base",
  description: "Generic Kubernetes management — workloads, logs, edits.",
  enabled: true,
  icon: "Boxes",
  name: "Headlamp",
  noEmbed: true,
  probe: { namespace: "agents", path: "/", port: 80, service: "headlamp" },
  urlTemplate: "https://headlamp.{tailnet}",
} as const;

const disabled = {
  category: "agents",
  dependsOn: "deploy/executor/base",
  description: "Agentic task executor — generic runs stay upstream.",
  enabled: false,
  icon: "Bot",
  name: "Executor",
  noEmbed: true,
  probe: null,
  urlTemplate: "https://executor.{tailnet}",
} as const;

const tools = [grafana, headlamp, disabled];

// One reading per verdict: a probe that answered, a tool whose pods are
// ready but whose in-cluster probe is blocked, an unresolved tailnet, and a
// deliberately disabled tool.
const healthy = {
  detail: "health /api/health → 200",
  status: "healthy",
  url: "https://grafana.tailtest.example",
} as const;

const blocked = {
  detail: "pods ready · / not probed (connect ECONNREFUSED)",
  status: "healthy",
  url: "https://headlamp.tailtest.example",
} as const;

const unconfigured = {
  detail:
    "tailnet hostname not discovered yet (set PANEL_TAILNET_NAME to override)",
  status: "unconfigured",
  url: null,
} as const;

const disabledHealth = {
  detail: "intentionally disabled — needs deploy/executor/base",
  status: "disabled",
  url: "https://executor.tailtest.example",
} as const;

const healths = [healthy, blocked, unconfigured, disabledHealth];

const healthyState = { health: healthy, tool: grafana } as const;
const disabledState = { health: disabledHealth, tool: disabled } as const;

it.prop(
  "dev tool probes round-trip through encode and decode",
  [DevToolProbe],
  ([probe]) => {
    const decoded = Result.getOrThrow(decodeProbe(encodeProbe(probe)));
    assert.deepEqual(decoded, probe);
  }
);

it.prop(
  "dev tools round-trip through encode and decode",
  [DevTool],
  ([tool]) => {
    const decoded = Result.getOrThrow(decodeTool(encodeTool(tool)));
    assert.deepEqual(decoded, tool);
  }
);

it.prop(
  "dev tool healths round-trip through encode and decode",
  [DevToolHealth],
  ([health]) => {
    const decoded = Result.getOrThrow(decodeHealth(encodeHealth(health)));
    assert.deepEqual(decoded, health);
  }
);

it.prop(
  "dev tool states round-trip through encode and decode",
  [DevToolState],
  ([state]) => {
    const decoded = Result.getOrThrow(decodeState(encodeState(state)));
    assert.deepEqual(decoded, state);
  }
);

it("decodes the catalogue entries the console ships", () => {
  for (const tool of tools) {
    const decoded = decodeTool(tool);
    assert.isTrue(Result.isSuccess(decoded), tool.name);
    assert.deepEqual(Result.getOrThrow(decoded), tool);
  }
});

it("keeps a disabled tool's probe and a resolved tool's link visible", () => {
  const off = Result.getOrThrow(decodeTool(disabled));
  assert.isNull(off.probe);
  assert.isFalse(off.enabled);

  const live = Result.getOrThrow(decodeHealth(healthy));
  assert.equal(live.status, "healthy");
  assert.equal(live.url, "https://grafana.tailtest.example");
});

it("a tool with no tailnet link yet keeps its health but loses the url", () => {
  const decoded = Result.getOrThrow(decodeHealth(unconfigured));
  assert.equal(decoded.status, "unconfigured");
  assert.isNull(decoded.url);
});

it("decodes each verdict with the tool it belongs to", () => {
  for (const health of healths) {
    const decoded = decodeHealth(health);
    assert.isTrue(Result.isSuccess(decoded), health.status);
    assert.deepEqual(Result.getOrThrow(decoded), health);
  }
  assert.deepEqual(Result.getOrThrow(decodeState(healthyState)), healthyState);
  assert.deepEqual(
    Result.getOrThrow(decodeState(disabledState)),
    disabledState
  );
});

it("an unknown category is rejected rather than rendered as free text", () => {
  const decoded = decodeTool({ ...grafana, category: "media" });
  assert.isTrue(Result.isFailure(decoded));
});

it("an unknown verdict is rejected", () => {
  for (const status of ["ok", "error", "Healthy"]) {
    assert.isTrue(
      Result.isFailure(decodeHealth({ ...healthy, status })),
      status
    );
  }
});

it("a probe port outside the TCP range or a fractional port is rejected", () => {
  for (const port of [0, 65_536, 80.5]) {
    const decoded = decodeProbe({ ...grafana.probe, port });
    assert.isTrue(Result.isFailure(decoded), String(port));
  }
});

it("a probe path that cannot be appended to the port is rejected", () => {
  for (const path of ["", "health", " api/health"]) {
    assert.isTrue(
      Result.isFailure(decodeProbe({ ...grafana.probe, path })),
      JSON.stringify(path)
    );
  }
});

it("a missing required field fails instead of being filled in", () => {
  for (const sample of [
    { ...grafana, name: undefined },
    { ...grafana, icon: undefined },
    { ...grafana, urlTemplate: undefined },
    { ...grafana, probe: undefined },
    { ...grafana, probe: { ...grafana.probe, service: undefined } },
  ]) {
    assert.isTrue(Result.isFailure(decodeTool(sample)));
  }
  for (const sample of [
    { ...healthy, status: undefined },
    { ...healthy, detail: undefined },
    { ...healthy, url: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decodeHealth(sample)));
  }
  for (const sample of [
    { ...healthyState, tool: undefined },
    { ...healthyState, health: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decodeState(sample)));
  }
});
