// The CapacityBar's contract: one bar split into used, reserved and free,
// each segment drawn at its true share of the total with its number in
// words beneath it; a threshold colours used without the colour carrying
// the meaning alone; an absent reading is spoken and marked, never drawn
// as a zero; and an over-full capacity shows the caller's real numbers
// instead of being clamped into a plausible bar.
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, describe } from "vitest";

import type { CapacityBarOptions } from "../src/capacitybar/index.ts";
import { CapacityBar } from "../src/capacitybar/index.ts";

const Probe = (options: CapacityBarOptions) =>
  Html.component({
    message: Schema.Never,
    model: Schema.Null,
    name: "CapacityBarProbe",
  }).make({
    init: () => null,
    update: (_$, message) => message,
    view: (h) => h.div.children(CapacityBar(h, options)),
  });

describe("the CapacityBar", () => {
  it.effect("draws every segment at its true share and prints its word", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          capacity: { free: 25, reserved: 25, total: 100, used: 50 },
          label: "Disk capacity",
        }),
        {}
      );
      const used = root.get(
        Locator.and(
          Locator.className("capacity-segment"),
          Locator.attr("data-segment", "used")
        )
      );
      const reserved = root.get(
        Locator.and(
          Locator.className("capacity-segment"),
          Locator.attr("data-segment", "reserved")
        )
      );
      const free = root.get(
        Locator.and(
          Locator.className("capacity-segment"),
          Locator.attr("data-segment", "free")
        )
      );
      assert.include(used.attrs?.style ?? "", "width:50%");
      assert.include(reserved.attrs?.style ?? "", "width:25%");
      assert.include(free.attrs?.style ?? "", "width:25%");

      const text = root.text();
      for (const word of ["Used", "Reserved", "Free"]) {
        assert.include(text, word);
      }
      assert.include(text, "50%");
      assert.include(text, "25%");
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "paints used with the reached threshold's status, word included",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(
          Probe({
            capacity: { free: 10, reserved: 5, total: 100, used: 85 },
            label: "Disk capacity",
            thresholds: [{ at: 0.8, status: "warn" }],
          }),
          {}
        );
        const used = root.get(
          Locator.and(
            Locator.className("capacity-segment"),
            Locator.attr("data-segment", "used")
          )
        );
        assert.equal(used.attrs?.["data-status"], "warn");
        assert.include(Locator.textOf(root.container), "warn");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect("speaks an absent reading and draws no zero-width lie", () =>
    Effect.gen(function* () {
      const root = yield* TestHost.mount(
        Probe({
          capacity: { free: 40, total: 100, used: 60 },
          label: "Disk capacity",
        }),
        {}
      );
      const reserved = root.get(
        Locator.and(
          Locator.className("capacity-item"),
          Locator.attr("data-segment", "reserved")
        )
      );
      assert.include(Locator.textOf(reserved), "Reserved");
      assert.include(Locator.textOf(reserved), "—");
      assert.notInclude(Locator.textOf(reserved), "0%");
      assert.equal(reserved.attrs?.["data-absent"], "true");
      assert.isUndefined(
        root.query(
          Locator.and(
            Locator.className("capacity-segment"),
            Locator.attr("data-segment", "reserved")
          )
        ),
        "an absent reading never becomes a segment"
      );
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );

  it.effect(
    "renders an over-full capacity with the real shares, uncapped",
    () =>
      Effect.gen(function* () {
        const root = yield* TestHost.mount(
          Probe({
            capacity: { free: 10, reserved: 30, total: 100, used: 80 },
            label: "Disk capacity",
          }),
          {}
        );
        const track = root.get(Locator.className("capacity-track"));
        assert.equal(track.attrs?.["data-overfull"], "true");
        const used = root.get(
          Locator.and(
            Locator.className("capacity-segment"),
            Locator.attr("data-segment", "used")
          )
        );
        const reserved = root.get(
          Locator.and(
            Locator.className("capacity-segment"),
            Locator.attr("data-segment", "reserved")
          )
        );
        const free = root.get(
          Locator.and(
            Locator.className("capacity-segment"),
            Locator.attr("data-segment", "free")
          )
        );
        assert.include(used.attrs?.style ?? "", "width:80%");
        assert.include(reserved.attrs?.style ?? "", "width:30%");
        assert.include(free.attrs?.style ?? "", "width:10%");

        const text = root.text();
        assert.include(text, "80%");
        assert.include(text, "30%");
        assert.include(text, "10%");
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  );
});
