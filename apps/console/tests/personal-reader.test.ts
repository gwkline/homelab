import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { emptyOverviewEvidence } from "../server/src/overview-evidence-rpc.ts";
import {
  accepted,
  at,
  later,
  readFiles,
  rejected,
  written,
} from "./support/personal-files.ts";
import type { Written } from "./support/personal-files.ts";

const untagged = {
  fleet: {
    generatedAt: at,
    hosts: [],
    maxAgeSeconds: 900,
    schemaVersion: "1",
  },
  overview: {
    ...emptyOverviewEvidence(at),
    datasets: emptyOverviewEvidence(at).datasets.map((dataset) => ({
      ...dataset,
      backup: { ...dataset.backup, note: "Collected from the whole cluster." },
    })),
  },
};

it.effect.each([
  undefined,
  "",
  " ",
  "true",
  "0",
  "off",
  "no",
  "FALSE",
  "False",
  " false ",
  "false\n",
  "unclear",
])("rejects untagged snapshots with restriction %j", (restriction) =>
  Effect.gen(function* () {
    expect(yield* readFiles(untagged, restriction)).toEqual(rejected);
  })
);

it.effect("reads untagged snapshots only with restriction false", () =>
  Effect.gen(function* () {
    expect(yield* readFiles(untagged, "false")).toEqual(accepted);
  })
);

it.effect.each([
  [],
  ["t3code"],
  ["pg-backup"],
  ["nas-backup-verify"],
  ["executor-backup", "nas-restore-drill"],
])("reads what the publishers write when %j cannot be read", (failed) =>
  Effect.gen(function* () {
    const files = yield* written(...failed);
    for (const restriction of [undefined, "false"]) {
      expect(yield* readFiles(files, restriction)).toEqual(accepted);
    }
  })
);

type Overview = Written["overview"];
type Workload = NonNullable<Overview["coverage"]>["workloads"][number];

const covered = <A extends { coverage?: Overview["coverage"] }>(
  snapshot: A,
  change: (workloads: readonly Workload[]) => readonly object[]
) => ({
  ...snapshot,
  coverage: {
    ...snapshot.coverage,
    workloads: change(snapshot.coverage?.workloads ?? []),
  },
});
const first = (change: object) => (workloads: readonly Workload[]) =>
  workloads.map((workload, index) =>
    index === 0 ? { ...workload, ...change } : workload
  );

it.effect.each<{
  name: string;
  change: (workloads: readonly Workload[]) => readonly object[];
}>([
  { change: first({ namespace: "work" }), name: "a work namespace" },
  { change: first({ name: "ledger" }), name: "an unlisted name" },
  { change: (all) => [...all, ...all.slice(0, 1)], name: "a repeat" },
  { change: (all) => all.slice(1), name: "a missing workload" },
  { change: (all) => all.toReversed(), name: "another order" },
  { change: first({ state: "degraded" }), name: "a healthy count degraded" },
  { change: first({ ready: 0 }), name: "no replicas ready" },
  { change: first({ ready: null }), name: "ready without a count" },
  { change: first({ desired: null }), name: "no desired count" },
  { change: first({ observedAt: null }), name: "counts never observed" },
  { change: first({ observedAt: later(-1) }), name: "another observation" },
  { change: first({ extra: "work/ledger" }), name: "an unknown field" },
])("rejects personal coverage with $name", ({ change }) =>
  Effect.gen(function* () {
    const { fleet, overview } = yield* written();
    expect(
      yield* readFiles(
        {
          fleet: covered(fleet, change),
          overview: covered(overview, change),
        },
        "false"
      )
    ).toEqual(rejected);
  })
);

it.effect.each<{ name: string; change: object }>([
  { change: { maxAgeSeconds: 86_400 }, name: "a day-long limit" },
  { change: { maxAgeSeconds: 901 }, name: "a longer limit" },
  { change: { maxAgeSeconds: 60 }, name: "a shorter limit" },
  { change: { generatedAt: later(-1) }, name: "a second publication time" },
  { change: { generatedAt: "2026-12-30T12:00:00Z" }, name: "another format" },
])("rejects a personal Fleet with $name", ({ change }) =>
  Effect.gen(function* () {
    const { fleet, overview } = yield* written();
    const read = yield* readFiles(
      { fleet: { ...fleet, ...change }, overview },
      "false"
    );
    expect(read.fleet).toBe("malformed");
  })
);

it.effect("expires a personal Fleet after 900 seconds", () =>
  Effect.gen(function* () {
    const files = yield* written();
    expect((yield* readFiles(files, "true", later(900))).fleet).toBe("ok");
    expect((yield* readFiles(files, "true", later(901))).fleet).toBe("stale");
    expect(
      (yield* readFiles(
        { ...files, fleet: { ...files.fleet, maxAgeSeconds: 86_400 } },
        "true",
        later(7200)
      )).fleet
    ).toBe("malformed");
  })
);

it.effect("rejects snapshots published in the future", () =>
  Effect.gen(function* () {
    const files = yield* written();
    expect(yield* readFiles(files, "true", later(-3600))).toEqual(rejected);
  })
);

it.effect("caps the freshness limit an untagged Fleet file declares", () =>
  Effect.gen(function* () {
    const files = {
      ...untagged,
      fleet: { ...untagged.fleet, maxAgeSeconds: 86_400 },
    };
    expect((yield* readFiles(files, "false", later(900))).fleet).toBe("ok");
    expect((yield* readFiles(files, "false", later(901))).fleet).toBe("stale");
    expect((yield* readFiles(files, "false", later(7200))).fleet).toBe("stale");
  })
);

it.effect.each([1, 59, 60])(
  "does not read a personal Fleet as current %i seconds before it was observed",
  (seconds) =>
    Effect.gen(function* () {
      const files = yield* written();
      expect((yield* readFiles(files, "true", later(-seconds))).fleet).toBe(
        "stale"
      );
    })
);
