import { describe, expect, it } from "vitest";

import { meanUsage } from "../web/src/overview/capacity.ts";

describe("Overview capacity summaries", () => {
  it("keeps an entirely missing metric unavailable", () => {
    expect(
      meanUsage([{ name: "node-a" }, { name: "node-b" }], "cpuPercent")
    ).toBeNull();
  });

  it("averages observed values without treating absence as zero", () => {
    expect(
      meanUsage(
        [{ cpuPercent: 40, name: "node-a" }, { name: "node-b" }],
        "cpuPercent"
      )
    ).toBe(40);
  });

  it("preserves measured zero as a real reading", () => {
    expect(meanUsage([{ cpuPercent: 0, name: "node-a" }], "cpuPercent")).toBe(
      0
    );
  });
});
