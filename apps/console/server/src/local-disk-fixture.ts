import { LocalDiskInventory } from "@homelab/api/local-disk";
import { Effect } from "effect";

import type { LocalDiskSource } from "./local-disk-source.ts";

const week = 7 * 24 * 60 * 60 * 1000;
const fixtureAt = 1_797_210_000_000;
const gib = 1024 ** 3;

const fixtureMeasurements = [
  {
    capacityBytes: 200 * gib,
    complete: true,
    freeBytes: 70 * gib,
    id: "filesystem-fixture",
    kind: "filesystem" as const,
    label: "Fixture filesystem",
    samples: [
      { at: fixtureAt - week, value: 120 * gib },
      { at: fixtureAt - week * 0.75, value: 122 * gib },
      { at: fixtureAt - week * 0.25, value: 127 * gib },
      { at: fixtureAt, value: 130 * gib },
    ],
    usedBytes: 130 * gib,
  },
  {
    capacityBytes: null,
    complete: true,
    freeBytes: null,
    id: "fixture-worktree",
    kind: "worktree" as const,
    label: "Console checkout fixture",
    samples: [
      { at: fixtureAt - week, value: 8 * gib },
      { at: fixtureAt - week * 0.75, value: 8.5 * gib },
      { at: fixtureAt - week * 0.25, value: 9.5 * gib },
      { at: fixtureAt, value: 10 * gib },
    ],
    usedBytes: 10 * gib,
  },
  {
    capacityBytes: null,
    complete: true,
    freeBytes: null,
    id: "fixture-cache",
    kind: "directory" as const,
    label: "Cache fixture",
    samples: [
      { at: fixtureAt - week, value: 60 * gib },
      { at: fixtureAt - week * 0.75, value: 58 * gib },
      { at: fixtureAt - week * 0.25, value: 56 * gib },
      { at: fixtureAt, value: 55 * gib },
    ],
    usedBytes: 55 * gib,
  },
  {
    capacityBytes: null,
    complete: false,
    freeBytes: null,
    id: "fixture-incomplete",
    kind: "directory" as const,
    label: "Unreadable directory fixture",
    samples: [],
    usedBytes: null,
  },
];

export const LocalDiskFixtureSource: LocalDiskSource = (range) => {
  const span = {
    "1h": 60 * 60 * 1000,
    "24h": 24 * 60 * 60 * 1000,
    "6h": 6 * 60 * 60 * 1000,
    "7d": week,
  }[range];
  return Effect.succeed(
    LocalDiskInventory.make({
      measurements: fixtureMeasurements.map((measurement) => ({
        ...measurement,
        samples: measurement.samples.filter(
          (sample) => sample.at >= fixtureAt - span
        ),
      })),
      observedAt: new Date(fixtureAt).toISOString(),
      physicalDevices: "unsupported",
      state: "partial",
    })
  );
};
