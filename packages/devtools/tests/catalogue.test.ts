import { DevTool, DevToolProbe } from "@homelab/domain/devtool";
import { Result, Schema } from "effect";
import { assert, it } from "vitest";

import { DEV_TOOLS } from "../src/catalogue.ts";

const decodeTool = Schema.decodeUnknownResult(DevTool);
const decodeProbe = Schema.decodeUnknownResult(DevToolProbe);

// The catalogue is data, so its policy is checked as data: every row is a
// valid domain tool, every enabled row can be checked, and no row hard-codes
// a personal tailnet.
it("catalog entries are complete and policy-compliant", () => {
  const seen = new Set<string>();
  for (const tool of DEV_TOOLS) {
    const decoded = decodeTool(tool);
    assert.isTrue(Result.isSuccess(decoded), tool.name);
    assert.ok(!seen.has(tool.name), `duplicate tool name: ${tool.name}`);
    seen.add(tool.name);
    assert.ok(tool.description, `${tool.name}: description`);
    assert.ok(tool.icon, `${tool.name}: icon`);
    assert.ok(tool.dependsOn, `${tool.name}: required dependency declared`);
    assert.match(
      tool.urlTemplate,
      /^https:\/\/[a-z0-9-]+\.\{tailnet\}$/u,
      `${tool.name}: url uses the {tailnet} placeholder`
    );
    assert.notMatch(
      tool.urlTemplate,
      /\.[a-z.]*ts\.net/u,
      `${tool.name}: no hard-coded tailnet suffix`
    );
    if (tool.enabled) {
      assert.ok(tool.probe, `${tool.name}: enabled tools declare a probe`);
      if (tool.probe !== null) {
        const probed = decodeProbe(tool.probe);
        assert.isTrue(Result.isSuccess(probed), tool.name);
        assert.ok(tool.probe.path.startsWith("/"), `${tool.name}: probe path`);
        assert.isTrue(
          Number.isInteger(tool.probe.port) &&
            tool.probe.port >= 1 &&
            tool.probe.port <= 65_535,
          `${tool.name}: valid probe port`
        );
      }
    }
  }
  for (const expected of [
    "Grafana",
    "Headlamp",
    "CloudBeaver",
    "Executor",
    "T3 Code",
    "Knowledge",
  ]) {
    assert.ok(
      DEV_TOOLS.some((tool) => tool.name === expected),
      `${expected} present in catalog`
    );
  }
});

it("a disabled row may declare no probe but still names its dependency", () => {
  const off = DEV_TOOLS.find((tool) => !tool.enabled);
  if (off !== undefined) {
    assert.equal(off.probe, null);
    assert.ok(off.dependsOn);
  }
});
