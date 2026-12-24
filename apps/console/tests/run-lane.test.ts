import type { JobInventory } from "@homelab/api/jobs";
import { describe, expect, it } from "vitest";

import { runSlot, runWindow } from "../web/src/jobs/run-strip.ts";

const job = (
  created: string,
  startTime: string | null = null
): JobInventory => ({
  completionTime: null,
  conditions: [],
  created,
  name: "fixture-job",
  namespace: "sandbox",
  ownerKind: null,
  ownerName: null,
  ownerUid: null,
  startTime,
  suspend: false,
  uid: null,
});

const at = (iso: string) => new Date(iso).getTime();

describe("run lane time window", () => {
  it("has no window without runs", () => {
    expect(runWindow([], "2026-12-09T00:00:00Z")).toBeNull();
  });

  it("spans the earliest run start to the last observation", () => {
    expect(
      runWindow(
        [
          job("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"),
          job("2026-12-03T00:00:00Z"),
        ],
        "2026-12-09T00:00:00Z"
      )
    ).toEqual({
      end: at("2026-12-09T00:00:00Z"),
      start: at("2026-12-02T00:00:00Z"),
    });
  });

  it("ends at the latest run when the observation is missing or older", () => {
    const runs = [job("2026-12-01T00:00:00Z"), job("2026-12-05T00:00:00Z")];
    expect(runWindow(runs, null)?.end).toBe(at("2026-12-05T00:00:00Z"));
    expect(runWindow(runs, "2026-12-02T00:00:00Z")?.end).toBe(
      at("2026-12-05T00:00:00Z")
    );
  });

  it("keeps every time inside the lane", () => {
    const window = { end: 1200, start: 0 };
    expect(runSlot(0, window)).toBe(1);
    expect(runSlot(600, window)).toBe(7);
    expect(runSlot(1200, window)).toBe(12);
    expect(runSlot(Number.NaN, window)).toBe(12);
    expect(runSlot(5, { end: 5, start: 5 })).toBe(12);
  });
});
