// @effect-diagnostics asyncFunction:off -- exercises the Promise runner with Vitest assertions.
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  availableBytes,
  claims,
  classify,
  gib,
  query,
  run,
} from "../src/monitor.ts";
import type { AlarmState, Monitor } from "../src/monitor.ts";

const now = 3_700_000;
const prior = (
  status: "warning" | "critical" | "healthy",
  notifiedAt = now - 100
): AlarmState => ({ lastKnown: status, notifiedAt, status });
const sample = (
  claim: string,
  value: string,
  timestamp = now / 1000,
  node = "agent-1"
) => ({
  metric: {
    job: "kubelet",
    namespace: "work",
    node,
    persistentvolumeclaim: claim,
  },
  values: [[timestamp, value]],
});
const result = (...series: unknown[]) => ({
  data: { result: series, resultType: "matrix" },
  status: "success",
});

describe("SSD source", () => {
  const first = sample(claims[0], String(45 * gib));
  const second = sample(claims[1], String(44 * gib));
  it("reads only both claims on the intended node and uses the smaller measurement", () => {
    expect(query).toBe(
      'kubelet_volume_stats_available_bytes{job="kubelet",namespace="work",node="agent-1",persistentvolumeclaim=~"data-work-t3code-ssd|t3state-work-t3code-ssd"}[300s]'
    );
    expect(availableBytes(result(second, first), now)).toBe(44 * gib);
  });
  it.each([
    ["missing", result(first)],
    ["empty", result()],
    ["duplicate", result(first, first)],
    [
      "unexpected node",
      result(first, sample(claims[1], String(44 * gib), now / 1000, "other")),
    ],
    [
      "stale",
      result(first, sample(claims[1], String(44 * gib), now / 1000 - 301)),
    ],
    [
      "future",
      result(first, sample(claims[1], String(44 * gib), now / 1000 + 1)),
    ],
    ["empty series", result(first, { ...second, values: [] })],
    ["mismatched", result(first, sample(claims[1], String(44 * gib - 1)))],
    ["NaN", result(first, sample(claims[1], "NaN"))],
    ["infinite", result(first, sample(claims[1], "Infinity"))],
    ["negative", result(first, sample(claims[1], "-1"))],
    ["empty value", result(first, sample(claims[1], ""))],
    ["malformed", null],
  ])("treats %s as unknown", (_name, response) => {
    expect(availableBytes(response, now)).toBeNull();
  });
});

describe("thresholds", () => {
  it.each([
    [30 * gib - 1, null, "critical"],
    [30 * gib, prior("critical"), "warning"],
    [45 * gib - 1, null, "warning"],
    [45 * gib, null, "healthy"],
    [45 * gib, prior("warning"), "warning"],
    [47 * gib - 1, prior("critical"), "critical"],
    [47 * gib, prior("critical"), "healthy"],
    [null, prior("healthy"), "unknown"],
  ])("classifies %s with prior %o as %s", (bytes, state, expected) => {
    expect(classify(bytes, state)).toBe(expected);
  });
});

const fixture = (bytes: number | null, state: AlarmState = null) => ({
  clock: () => now,
  measure: vi.fn<Monitor["measure"]>(() => Effect.succeed(bytes)),
  publish: vi.fn<Monitor["publish"]>(() => Effect.void),
  read: Effect.succeed({ state, version: "42" }),
  save: vi.fn<Monitor["save"]>(() => Effect.void),
});

describe("notification state", () => {
  it("does not notify or write state for a first healthy result", async () => {
    const monitor = fixture(47 * gib);
    await expect(Effect.runPromise(run(monitor))).resolves.toEqual({
      notified: false,
      status: "healthy",
    });
    expect(monitor.publish).not.toHaveBeenCalled();
    expect(monitor.save).not.toHaveBeenCalled();
  });

  it("notifies on a transition and commits broker acceptance with the read version", async () => {
    const monitor = fixture(47 * gib, prior("critical"));
    await Effect.runPromise(run(monitor));
    expect(monitor.publish).toHaveBeenCalledWith("healthy");
    expect(monitor.save).toHaveBeenCalledWith(prior("healthy", now), "42");
    expect(monitor.publish.mock.invocationCallOrder[0]).toBeLessThan(
      monitor.save.mock.invocationCallOrder[0] ?? 0
    );
  });

  it.each([
    [3_599_999, false],
    [3_600_000, true],
  ])("applies the one-hour reminder at %d ms", async (elapsed, notified) => {
    const monitor = fixture(44 * gib, prior("warning", now - elapsed));
    await expect(Effect.runPromise(run(monitor))).resolves.toEqual({
      notified,
      status: "warning",
    });
    expect(monitor.publish).toHaveBeenCalledTimes(Number(notified));
  });

  it("reminds on the sixth ten-minute tick even if publishing took time", async () => {
    let time = now;
    let state: AlarmState = null;
    const monitor = {
      ...fixture(44 * gib),
      clock: () => time,
      read: Effect.sync(() => ({ state, version: "42" })),
    };
    monitor.publish.mockReturnValue(
      Effect.sync(() => {
        time += 5000;
      })
    );
    monitor.save.mockImplementation((value) =>
      Effect.sync(() => {
        state = value;
      })
    );
    await Effect.runPromise(run(monitor));
    expect(state).toEqual(prior("warning", now));

    for (let tick = 1; tick <= 6; tick += 1) {
      time = now + tick * 600_000;
      await expect(Effect.runPromise(run(monitor))).resolves.toEqual({
        notified: tick === 6,
        status: "warning",
      });
    }
    expect(monitor.publish).toHaveBeenCalledTimes(2);
  });

  it("retains the hysteresis state across an unknown interval", async () => {
    const monitor = fixture(null, prior("critical"));
    await Effect.runPromise(run(monitor));
    expect(monitor.publish).toHaveBeenCalledWith("unknown");
    const unknown = {
      lastKnown: "critical",
      notifiedAt: now,
      status: "unknown",
    } as const;
    expect(monitor.save).toHaveBeenCalledWith(unknown, "42");
    const next = fixture(46 * gib, unknown);
    await Effect.runPromise(run(next));
    expect(next.publish).toHaveBeenCalledWith("critical");
  });

  it("does not mark a notification delivered on failure, and re-notifies on the next run", async () => {
    const monitor = fixture(29 * gib);
    monitor.publish.mockReturnValueOnce(Effect.fail("delivery"));
    await expect(Effect.runPromise(run(monitor))).rejects.toBe("delivery");
    expect(monitor.save).not.toHaveBeenCalled();
    await Effect.runPromise(run(monitor));
    expect(monitor.publish).toHaveBeenCalledTimes(2);
    expect(monitor.save).toHaveBeenCalledTimes(1);
  });
});
