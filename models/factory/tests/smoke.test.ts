import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { runWorkerSmoke } from "../src/smoke.ts";

it.effect("requires an explicit smoke opt-in", () =>
  Effect.gen(function* testNoOptIn() {
    expect(yield* Effect.result(runWorkerSmoke(false))).toMatchObject({
      _tag: "Failure",
      failure: {
        _tag: "WorkerError",
        message: "Worker smoke requires --opt-in",
      },
    });
  })
);

it.effect(
  "dispatches an allowlisted synthetic job, returns a bounded aggregate and releases the device",
  () =>
    Effect.gen(function* testSmoke() {
      const report = yield* runWorkerSmoke(true);
      expect(report).toMatchObject({
        acceleratorCheck: { status: "skipped" },
        aggregate: { sampleCount: 256 },
        diagnostics: [
          {
            candidates: [
              { eligible: false, reasons: ["UNAPPROVED"] },
              { eligible: true, reasons: [] },
            ],
            jobId: "local-worker-smoke",
          },
        ],
        leaseReleased: true,
        physicalDeviceId: "smoke-device",
        workerId: "smoke-worker",
      });
      expect(report.aggregate.checksum).toBeGreaterThan(0);
      expect(report.aggregate.checksum).toBeLessThanOrEqual(256 * 30 * 28);
      expect(report.aggregate.elapsedMs).toBeGreaterThanOrEqual(0);
      expect((yield* runWorkerSmoke(true)).aggregate.checksum).toBe(
        report.aggregate.checksum
      );
    })
);
