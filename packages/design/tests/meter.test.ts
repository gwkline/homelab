// The Meter primitive's contract: one usage fraction as a bar with its
// number, a colour chosen by the threshold the value reaches, an honest
// unavailable state when the reading is absent, and a meter role whose
// numbers are the fraction itself.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { MeterOptions } from "../src/meter/meter.ts";
import { Meter } from "../src/meter/meter.ts";

const standardThresholds = [
  { at: 0.6, status: "ok" },
  { at: 0.8, status: "warn" },
  { at: 0.95, status: "danger" },
] as const satisfies MeterOptions["thresholds"];

const Probe = (options: MeterOptions) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "MeterProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(Meter(h, options)),
  });

describe("the Meter primitive", () => {
  it.effect("colours the bar with the status of the threshold it reaches", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          label: "Disk",
          thresholds: standardThresholds,
          value: 0.85,
        }),
        {}
      );
      const fill = root.get(Locator.className("meter-fill"));
      assert.equal(fill.attrs?.["data-status"], "warn");
      assert.include(fill.attrs?.style ?? "", "background:var(--warn)");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("stays neutral below the first threshold", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          label: "Disk",
          thresholds: standardThresholds,
          value: 0.3,
        }),
        {}
      );
      const fill = root.get(Locator.className("meter-fill"));
      assert.equal(fill.attrs?.["data-status"], "neutral");
      assert.include(fill.attrs?.style ?? "", "background:var(--fg-subtle)");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("keeps the top status and the real number when over full", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          label: "Disk",
          thresholds: standardThresholds,
          value: 1.18,
        }),
        {}
      );
      const fill = root.get(Locator.className("meter-fill"));
      assert.equal(fill.attrs?.["data-status"], "danger");
      assert.include(fill.attrs?.style ?? "", "width:118%");
      assert.equal(
        root.get(Locator.text("118%")).attrs?.["class"],
        "data meter-value"
      );
      assert.equal(
        root.get(Locator.attr("role", "meter")).attrs?.["aria-valuenow"],
        "1.18"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("renders the unavailable state when the reading is absent", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          label: "Disk",
          thresholds: standardThresholds,
        }),
        {}
      );
      assert.equal(root.text(), "Unavailable");
      assert.isUndefined(root.query(Locator.attr("role", "meter")));
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "reports the fraction through the meter role and shows it as text",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(
          Probe({
            label: "CPU usage",
            thresholds: standardThresholds,
            value: 0.42,
          }),
          {}
        );
        const meter = root.get(Locator.attr("role", "meter"));
        assert.equal(meter.attrs?.["aria-label"], "CPU usage");
        assert.equal(meter.attrs?.["aria-valuemin"], "0");
        assert.equal(meter.attrs?.["aria-valuemax"], "1");
        assert.equal(meter.attrs?.["aria-valuenow"], "0.42");
        assert.equal(meter.attrs?.["aria-valuetext"], "42%");
        assert.include(root.text(), "42%");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
