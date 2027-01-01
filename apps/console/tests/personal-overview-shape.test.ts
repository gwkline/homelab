import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { at, later, readFiles, written } from "./support/personal-files.ts";
import type { Written } from "./support/personal-files.ts";

type Overview = Written["overview"];
type Dataset = Overview["datasets"][number];
type Source = Overview["provenance"]["sources"][number];

const dataset =
  (id: Dataset["id"], change: (row: Dataset) => object) =>
  (overview: Overview) => ({
    ...overview,
    datasets: overview.datasets.map((row) =>
      row.id === id ? { ...row, ...change(row) } : row
    ),
  });
const backup = (id: Dataset["id"], change: object) =>
  dataset(id, (row) => ({ backup: { ...row.backup, ...change } }));
const restore = (id: Dataset["id"], change: object) =>
  dataset(id, (row) => ({ restore: { ...row.restore, ...change } }));
const source =
  (id: string, change: Partial<Source>) => (overview: Overview) => ({
    ...overview,
    provenance: {
      ...overview.provenance,
      sources: overview.provenance.sources.map((row) =>
        row.id === id ? { ...row, ...change } : row
      ),
    },
  });
const section =
  (key: "connectivity" | "deploy" | "workT3Capacity", change: object) =>
  (overview: Overview) => ({
    ...overview,
    [key]: { ...overview[key], ...change },
  });

const live = { observedAt: at, status: "live" } as const;
const verified = {
  lastVerifiedAt: at,
  note: null,
  state: "verified",
} as const;

it.effect.each<{ name: string; change: (overview: Overview) => object }>([
  { change: source("work-t3", live), name: "live Work T3" },
  { change: source("connectivity", live), name: "live connectivity" },
  { change: source("deploy", { status: "denied" }), name: "denied deploy" },
  { change: source("backups", { status: "stale" }), name: "a stale source" },
  {
    change: source("backups", { observedAt: null }),
    name: "a live source never observed",
  },
  {
    change: source("backups", { observedAt: null, status: "denied" }),
    name: "a denied source with every read present",
  },
  {
    change: restore("executor", verified),
    name: "a verified Executor restore",
  },
  { change: restore("photos", verified), name: "a verified Photos restore" },
  {
    change: backup("work-t3", { lastCompletedAt: at, state: "ok" }),
    name: "a Work T3 backup",
  },
  { change: backup("photos", { note: null }), name: "an unexplained gap" },
  { change: backup("executor", { state: "failed" }), name: "a failed run" },
  { change: backup("executor", { state: "disabled" }), name: "no backup" },
  {
    change: backup("executor", { lastCompletedAt: null }),
    name: "success without a time",
  },
  {
    change: backup("executor", { lastCompletedAt: later(1) }),
    name: "a run after publication",
  },
  {
    change: backup("executor", { lastCompletedAt: later(-25 * 3600) }),
    name: "success older than the schedule",
  },
  {
    change: backup("executor", {
      note: "No successful run within its expected window.",
      state: "overdue",
    }),
    name: "a fresh run called overdue",
  },
  {
    change: backup("executor", {
      note: "Repository verification is not confirmed.",
    }),
    name: "a verification note without a verify schedule",
  },
  {
    change: backup("postgres", { note: "No automated restore drill." }),
    name: "a note from another field",
  },
  {
    change: restore("postgres", {
      lastVerifiedAt: null,
      note: "No automated restore drill.",
      state: "disabled",
    }),
    name: "a missing Postgres drill",
  },
  {
    change: dataset("executor", () => ({ cadenceHours: null })),
    name: "no cadence",
  },
  {
    change: (overview) => ({
      ...overview,
      datasets: overview.datasets.slice(1),
    }),
    name: "a missing dataset",
  },
  {
    change: (overview) => ({
      ...overview,
      datasets: overview.datasets.toReversed(),
    }),
    name: "reordered datasets",
  },
  {
    change: (overview) => ({
      ...overview,
      provenance: {
        ...overview.provenance,
        sources: overview.provenance.sources.slice(1),
      },
    }),
    name: "a missing source",
  },
  {
    change: (overview) => ({
      ...overview,
      provenance: { ...overview.provenance, generatedAt: later(-1) },
    }),
    name: "a second publication time",
  },
  {
    change: section("deploy", { nextStep: "Restart the work ledger." }),
    name: "a deploy step",
  },
  {
    change: section("connectivity", {
      nodeConditions: [
        { lastSeenAt: at, node: "ledger", ready: true, reason: null },
      ],
    }),
    name: "a node condition",
  },
  {
    change: section("workT3Capacity", {
      colocatedPvcClaims: ["work/ledger"],
    }),
    name: "a work volume claim",
  },
  {
    change: (overview) => ({ ...overview, extra: "work/ledger" }),
    name: "an unknown field",
  },
  {
    change: dataset("executor", () => ({ extra: "work/ledger" })),
    name: "an unknown nested field",
  },
])("rejects a personal Overview with $name", ({ change }) =>
  Effect.gen(function* () {
    const files = yield* written();
    const read = yield* readFiles(
      { ...files, overview: change(files.overview) },
      "false"
    );
    expect(read.overview).toBe(false);
  })
);
