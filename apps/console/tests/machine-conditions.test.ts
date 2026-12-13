import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { Locator, TestHost } from "effect/ui/testing";
import { assert } from "vitest";

import {
  conditionRows,
  MachineConditions,
} from "../web/src/machines/machine-conditions.ts";

it("shows missing standard conditions as unreported and preserves extensions", () => {
  const rows = conditionRows([
    {
      lastTransitionTime: "2026-12-01T00:00:00Z",
      status: "True",
      type: "VendorCondition",
    },
    { status: "False", type: "Ready" },
  ]);

  assert.deepEqual(
    rows.map(({ status, type }) => [type, status]),
    [
      ["Ready", "False"],
      ["MemoryPressure", "Unreported"],
      ["DiskPressure", "Unreported"],
      ["PIDPressure", "Unreported"],
      ["NetworkUnavailable", "Unreported"],
      ["VendorCondition", "True"],
    ]
  );
  assert.equal(rows.at(-1)?.lastTransitionTime, "2026-12-01T00:00:00Z");
});

it("shows standard conditions as unreported when no data exists", () => {
  assert.deepEqual(
    conditionRows([]).map(({ type, status }) => [type, status]),
    [
      ["Ready", "Unreported"],
      ["MemoryPressure", "Unreported"],
      ["DiskPressure", "Unreported"],
      ["PIDPressure", "Unreported"],
      ["NetworkUnavailable", "Unreported"],
    ]
  );
});

it("keeps the first occurrence of each condition type", () => {
  const rows = conditionRows([
    { type: "Ready", status: "True" },
    { type: "Ready", status: "False" },
    { type: "Vendor", status: "Unknown" },
    { type: "Vendor", status: "True" },
  ]);
  assert.equal(new Set(rows.map(({ type }) => type)).size, rows.length);
  assert.equal(rows[0]?.status, "True");
  assert.equal(rows.at(-1)?.status, "Unknown");
});

const otherCondition = {
  type: "Other",
  status: "True" as const,
  reason: "LongReason".repeat(20),
};

const Probe = Html.component({
  message: Schema.Never,
  model: Schema.Null,
  name: "MachineConditionsProbe",
}).make({
  init: () => null,
  update: (_$, message) => message,
  view: (h) =>
    h.div.children(
      MachineConditions(h, {
        name: "node",
        arch: "",
        cordoned: false,
        cpuCores: 0,
        created: "",
        internalIp: null,
        kernelVersion: "",
        kubeletVersion: "",
        memoryBytes: 0,
        os: "",
        podCapacity: 0,
        ready: true,
        roles: [],
        conditions: [
          {
            type: "Ready",
            status: "True",
            lastTransitionTime: "2026-12-01T12:34:56Z",
          },
          {
            type: "MemoryPressure",
            status: "False",
            lastTransitionTime: "2026-12-01T14:34:00+02:00",
          },
          { type: "DiskPressure", status: "False", lastTransitionTime: null },
          {
            type: "PIDPressure",
            status: "False",
            lastTransitionTime: "invalid",
          },
          { type: "NetworkUnavailable", status: "False" },
          { type: "Vendor", status: "Unknown" },
          otherCondition,
        ],
      })
    ),
});

it.effect("renders condition status and transition times", () =>
  Effect.gen(function* () {
    const root = yield* TestHost.mount(Probe, {});
    yield* TestHost.settle;
    const badges = Locator.all(
      root.container,
      Locator.attr("data-status", "ok")
    );
    assert.deepEqual(
      badges.map((badge) => Locator.textOf(badge)),
      [
        "Ready True",
        "MemoryPressure False",
        "DiskPressure False",
        "PIDPressure False",
        "NetworkUnavailable False",
      ]
    );
    assert.equal(
      Locator.all(root.container, Locator.attr("data-status", "warn")).map(
        Locator.textOf
      )[0],
      "Vendor Unknown"
    );
    assert.equal(
      Locator.all(root.container, Locator.attr("data-status", "neutral")).map(
        Locator.textOf
      )[0],
      "Other True"
    );
    const text = root.text();
    assert.include(text, "LongReason".repeat(20));
    assert.equal(text.split("Since 2026-12-01 12:34 UTC").length - 1, 2);
    assert.equal(text.split("Transition time unavailable").length - 1, 5);
  }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
);
