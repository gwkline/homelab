// The SP-19 done-when, made a test: the machines page mounted on the
// harness with a scenario-backed fake client renders the fixture
// world's table in under a second, no browser anywhere.
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Router } from "effect/ui";
import { assert, describe } from "vitest";

import { MachinesClient } from "../web/src/client.ts";
import { ageOf as detailAgeOf } from "../web/src/machines/machine-page-def.ts";
import { clusterUsage } from "../web/src/machines/machines-list.ts";
import {
  ageOf,
  currentPageOf,
  lastChangeOf,
  machineOrder,
  pageNumberOf,
  pageSizeOf,
  pageUrlValue,
  streamLabelOf,
  tableStateOf,
} from "../web/src/machines/machines-page-def.ts";
import { MachinesPageLive } from "../web/src/machines/machines-page.ts";
import { AppRoute } from "../web/src/registry/routes.ts";
import { mountPage } from "../web/test/harness/mount-page.ts";
import { machinesClientOf } from "./support/machines-scenario.ts";

describe("the page-test harness", () => {
  it.live("mounts the machines page on a scenario in under a second", () => {
    const startedAt = performance.now();
    return Effect.gen(function* () {
      // The fake client is itself an Effect: it builds the watch
      // envelope through the production projection.
      const client = yield* machinesClientOf("healthy");
      const text = yield* mountPage({
        // The page patches the route's search when a column is sorted;
        // the harness's no-op answer keeps the mount honest without a
        // real router.
        clients: Layer.mergeAll(
          Layer.succeed(MachinesClient, client),
          KeyValueStore.layerMemory,
          Router.PatchSearch.toLayer(() =>
            Effect.succeed("navigated" as const)
          ),
          // The row-link contract's navigation: the harness answers the
          // push the same way it answers the search patch — honestly
          // saying "navigated" without a real router.
          Router.Push.toLayer(() => Effect.succeed("navigated" as const))
        ),
        page: MachinesPageLive,
        props: {
          route: AppRoute.Machines({ params: {}, search: {} }),
          savedFilters: [],
        },
      });
      const elapsedMs = performance.now() - startedAt;

      // The fixture world's five machines, rendered by the page.
      assert.include(text, "server");
      assert.include(text, "agent-1");
      assert.include(text, "build-1");
      // The honest absence: the fixture world carries no metric
      // readings, so the page says so rather than showing zeroes.
      assert.include(text, "Metrics unavailable");
      assert.include(text, "CPU unavailable (0 of 5 observed)");
      assert.notInclude(text, "Check host storage");

      // The bar SP-19 names: a page test in under a second.
      assert.ok(
        elapsedMs < 1000,
        `the page test took ${elapsedMs.toFixed(0)}ms`
      );
    });
  });

  it.live(
    "labels retained machine metrics with their own last-success time",
    () =>
      Effect.gen(function* () {
        const client = yield* machinesClientOf("healthy", {
          usage: [{ cpuPercent: 42, name: "server" }],
          usageLastUpdatedAt: "2026-12-13T10:00:00Z",
          usageUnavailable: true,
        });
        const text = yield* mountPage({
          clients: Layer.mergeAll(
            Layer.succeed(MachinesClient, client),
            KeyValueStore.layerMemory,
            Router.PatchSearch.toLayer(() =>
              Effect.succeed("navigated" as const)
            ),
            Router.Push.toLayer(() => Effect.succeed("navigated" as const))
          ),
          page: MachinesPageLive,
          props: {
            route: AppRoute.Machines({ params: {}, search: {} }),
            savedFilters: [],
          },
        });
        assert.include(text, "Metrics unavailable");
        assert.include(text, "last successful readings as of");
        assert.include(text, "42%");
        assert.include(text, "CPU 42% (1 of 5 observed)");
      })
  );
});

it("bounds machine page input and clamps pages to the filtered collection", () => {
  assert.equal(pageNumberOf(), 1);
  assert.equal(pageNumberOf("0"), 1);
  assert.equal(pageNumberOf("1.5"), 1);
  assert.equal(pageNumberOf("9007199254740992"), 1);
  assert.equal(pageSizeOf("1000"), 25);
  assert.equal(pageSizeOf("50"), 50);
  assert.equal(currentPageOf("99", 5, 2), 3);
  assert.equal(currentPageOf("3", 3, 2), 2);
  assert.equal(currentPageOf("99", 0, 2), 1);
  assert.isUndefined(pageUrlValue(1));
  assert.equal(pageUrlValue(3), "3");
});

const machine = (name: string, cpuCores: number) => ({
  arch: "",
  conditions: [],
  cordoned: false,
  cpuCores,
  created: "",
  internalIp: null,
  kernelVersion: "",
  kubeletVersion: "",
  memoryBytes: cpuCores,
  name,
  os: "",
  podCapacity: 0,
  ready: true,
  roles: [],
});

it("weights observed usage by capacity and reports partial coverage", () => {
  const machines = [machine("a", 1), machine("b", 3), machine("c", 2)];
  const usage = new Map([
    ["a", { name: "a", cpuPercent: 20 }],
    ["b", { name: "b", cpuPercent: 60 }],
  ]);
  assert.deepEqual(clusterUsage(machines, usage, new Map(), "cpu"), {
    value: 0.5,
    covered: 2,
  });
  assert.deepEqual(clusterUsage(machines, new Map(), new Map(), "cpu"), {
    value: undefined,
    covered: 0,
  });
  assert.deepEqual(
    clusterUsage(
      machines,
      usage,
      new Map([["b:cpu", { name: "b", field: "cpu", value: 120 }]]),
      "cpu"
    ),
    { value: 0.2, covered: 1 }
  );
});

it("counts a real zero and excludes invalid over-capacity readings", () => {
  const machines = [machine("small", 1), machine("large", 3)];
  const usage = new Map([
    ["small", { name: "small", cpuPercent: 0 }],
    ["large", { name: "large", cpuPercent: 120 }],
  ]);
  const issues = new Map([
    ["large:cpu", { name: "large", field: "cpu" as const, value: 120 }],
  ]);
  assert.deepEqual(clusterUsage(machines, usage, issues, "cpu"), {
    value: 0,
    covered: 1,
  });
});

it("keeps missing usage readings last in either sort direction", () => {
  const machines = [machine("missing", 1), machine("measured", 1)];
  const usage = new Map([["measured", { name: "measured", cpuPercent: 25 }]]);
  for (const dir of ["asc", "desc"] as const) {
    assert.deepEqual(
      machines
        .toSorted(machineOrder("cpu", dir, usage))
        .map(({ name }) => name),
      ["measured", "missing"]
    );
  }
});

it("keeps condition-change age separate from machine stream freshness", () => {
  const asOf = "2026-12-13T11:00:00Z";
  const changed = {
    ...machine("agent", 4),
    conditions: [
      {
        lastTransitionTime: "2026-12-13T10:00:00Z",
        status: "True" as const,
        type: "Ready",
      },
    ],
  };
  assert.equal(lastChangeOf(changed, asOf), "1h");
  assert.equal(lastChangeOf(machine("unknown", 1), asOf), "Unknown");
  assert.equal(ageOf("malformed", asOf), "Unknown");
  assert.equal(ageOf("2026-12-13T10:00:00Z", "malformed"), "Unknown");
  const watch = {
    lastUpdatedAt: asOf,
    machines: [],
    since: null,
    status: "reconnecting" as const,
    usage: [],
    usageIssues: [],
    usageLastUpdatedAt: null,
    usageTrend: { cpu: [], memory: [], cpuStale: false, memoryStale: false },
    usageUnavailable: false,
  };
  assert.include(streamLabelOf(watch, "reconnecting"), "Reconnecting");
  assert.notInclude(streamLabelOf(watch, "reconnecting"), "NotReady");
});

it("waits for the first machine snapshot while preserving early refusal", () => {
  const watch = {
    lastUpdatedAt: null,
    machines: [],
    since: null,
    status: "live" as const,
    usage: [],
    usageIssues: [],
    usageLastUpdatedAt: null,
    usageTrend: { cpu: [], memory: [], cpuStale: false, memoryStale: false },
    usageUnavailable: false,
  };
  assert.deepEqual(tableStateOf({ asOf: null, data: watch, state: "live" }), {
    kind: "loading",
  });
  assert.deepEqual(
    tableStateOf({
      asOf: "2026-12-13T10:00:00Z",
      data: { ...watch, lastUpdatedAt: "2026-12-13T10:00:00Z" },
      state: "live",
    }),
    { kind: "live" }
  );
  assert.deepEqual(tableStateOf({ asOf: null, data: watch, state: "denied" }), {
    kind: "error",
    reason:
      "The Kubernetes API refused this read — the list below is the last known state.",
  });
  assert.equal(
    tableStateOf({
      asOf: "2026-12-13T10:00:00Z",
      data: { ...watch, lastUpdatedAt: "2026-12-13T10:00:00Z" },
      state: "down",
    }).kind,
    "stale"
  );
});

it("sorts missing usage last in either direction while keeping zero", () => {
  const machines = [
    machine("missing", 1),
    machine("zero", 1),
    machine("used", 1),
  ];
  for (const field of ["cpu", "memory", "disk"] as const) {
    const key = `${field}Percent`;
    const usage = new Map([
      ["zero", { name: "zero", [key]: 0 }],
      ["used", { name: "used", [key]: 42 }],
    ]);
    assert.deepEqual(
      machines.toSorted(machineOrder(field, "asc", usage)).map((m) => m.name),
      ["zero", "used", "missing"]
    );
    assert.deepEqual(
      machines.toSorted(machineOrder(field, "desc", usage)).map((m) => m.name),
      ["used", "zero", "missing"]
    );
  }
});

it("formats Kubernetes timestamp ages consistently and safely", () => {
  assert.equal(ageOf("2026-12-13T10:00:00Z", "2026-12-13T11:00:00Z"), "1h");
  assert.equal(
    detailAgeOf("2026-12-13T10:00:00Z", "2026-12-13T11:00:00Z"),
    "1h"
  );
  assert.equal(detailAgeOf("malformed", "2026-12-13T11:00:00Z"), "Unknown");
  assert.equal(detailAgeOf("2026-12-13T11:00:00Z", null), "—");
});
