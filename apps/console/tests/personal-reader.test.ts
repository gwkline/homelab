import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, DateTime, Effect, FileSystem, Layer } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { readFleetSnapshot } from "../server/src/fleet-snapshot.ts";
import {
  emptyOverviewEvidence,
  OverviewEvidenceLive,
  OverviewEvidenceSource,
} from "../server/src/overview-evidence-rpc.ts";

const env = (values: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromUnknown(values));

const at = "2026-12-30T12:00:00.000Z";
const coverage = { observedAt: at, scope: "personal", workloads: [] };
const fleet = {
  generatedAt: at,
  hosts: [],
  maxAgeSeconds: 900,
  schemaVersion: "1",
};

const marker = "2026-12-30T11:59:00.000Z";
const marked = emptyOverviewEvidence(at).datasets.map((dataset) =>
  dataset.id === "executor"
    ? {
        ...dataset,
        backup: { ...dataset.backup, lastCompletedAt: marker },
      }
    : dataset
);

const published = (value: object) => JSON.stringify(value);

const readBoth = (
  tag: object,
  restriction: string | undefined,
  overviewOnly: object = {}
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.makeUnsafe(at).epochMilliseconds);
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const empty = emptyOverviewEvidence(at);
    yield* fs.writeFileString(
      `${dir}/overview.json`,
      published({
        ...empty,
        ...tag,
        datasets: marked,
        ...overviewOnly,
      })
    );
    yield* fs.writeFileString(
      `${dir}/fleet.json`,
      published({ ...fleet, ...tag })
    );
    const config = env({
      CONSOLE_FLEET_SNAPSHOT_PATH: `${dir}/fleet.json`,
      CONSOLE_OVERVIEW_EVIDENCE_PATH: `${dir}/overview.json`,
      ...(restriction !== undefined && {
        CONSOLE_PERSONAL_EVIDENCE_ONLY: restriction,
      }),
    });
    const overview = yield* OverviewEvidenceSource.use(({ read }) => read).pipe(
      Effect.provide(OverviewEvidenceLive.pipe(Layer.provide(config)))
    );
    const snapshot = yield* readFleetSnapshot.pipe(Effect.provide(config));
    return {
      fleet: snapshot.status,
      read: overview.datasets.some(
        ({ backup }) => backup.lastCompletedAt === marker
      ),
    };
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer));

const rejected = { fleet: "malformed", read: false };
const accepted = { fleet: "ok", read: true };

it.effect.each([
  { expected: rejected, restriction: "true", tag: {} },
  { expected: rejected, restriction: "unclear", tag: {} },
  {
    expected: rejected,
    restriction: "true",
    tag: { coverage: { ...coverage, scope: "work" } },
  },
  { expected: accepted, restriction: "true", tag: { coverage } },
  { expected: rejected, restriction: undefined, tag: {} },
  { expected: rejected, restriction: "", tag: {} },
  { expected: accepted, restriction: "false", tag: {} },
  { expected: accepted, restriction: undefined, tag: { coverage } },
])(
  "reads a fresh snapshot with restriction $restriction and $tag",
  ({ expected, restriction, tag }) =>
    Effect.gen(function* () {
      expect(yield* readBoth(tag, restriction)).toEqual(expected);
    })
);

const workload = {
  desired: 1,
  name: "hermes",
  namespace: "agents",
  observedAt: at,
  ready: 1,
  state: "ready",
};
const covering = (...listed: object[]) => ({
  coverage: { ...coverage, workloads: listed },
});

it.effect.each([
  {
    name: "a work workload",
    tag: covering({ ...workload, namespace: "work" }),
  },
  { name: "an unlisted name", tag: covering({ ...workload, name: "ledger" }) },
  {
    name: "a mixed list",
    tag: covering(workload, { ...workload, namespace: "work" }),
  },
  { name: "a repeated workload", tag: covering(workload, workload) },
  {
    name: "text as a time",
    tag: { coverage: { ...coverage, observedAt: "ledger 2026" } },
  },
])("rejects personal-tagged snapshots with $name", ({ tag }) =>
  Effect.gen(function* () {
    for (const restriction of ["true", "false"]) {
      expect(yield* readBoth(tag, restriction)).toEqual(rejected);
    }
  })
);

const base = emptyOverviewEvidence(at);
const [nas, ...others] = marked;

it.effect.each([
  {
    name: "a deferred work workload",
    part: {
      deploy: {
        ...base.deploy,
        deferredWorkloads: [
          { name: "ledger", namespace: "work", reason: "held" },
        ],
      },
    },
  },
  {
    name: "a node condition",
    part: {
      connectivity: {
        ...base.connectivity,
        nodeConditions: [
          { lastSeenAt: at, node: "ledger", ready: true, reason: null },
        ],
      },
    },
  },
  {
    name: "a work volume claim",
    part: {
      workT3Capacity: {
        ...base.workT3Capacity,
        colocatedPvcClaims: ["work/ledger"],
      },
    },
  },
  {
    name: "a free-text backup note",
    part: {
      datasets: [
        { ...nas, backup: { ...nas?.backup, note: "work/ledger" } },
        ...others,
      ],
    },
  },
  {
    name: "a renamed dataset",
    part: { datasets: [{ ...nas, label: "work/ledger" }, ...others] },
  },
  {
    name: "a renamed source",
    part: {
      provenance: {
        generatedAt: at,
        sources: [
          {
            id: "backups",
            label: "work/ledger",
            observedAt: null,
            status: "live",
          },
        ],
      },
    },
  },
])("rejects a personal-tagged Overview carrying $name", ({ part }) =>
  Effect.gen(function* () {
    const { read } = yield* readBoth({ coverage }, "true", part);
    expect(read).toBe(false);
  })
);
