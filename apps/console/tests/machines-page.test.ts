// The SP-19 done-when, made a test: the machines page mounted on the
// harness with a scenario-backed fake client renders the fixture
// world's table in under a second, no browser anywhere.
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { assert, describe } from "vitest";

import { MachinesClient } from "../web/src/client.ts";
import { clusterUsage } from "../web/src/machines/machines-list.ts";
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

      // The bar SP-19 names: a page test in under a second.
      assert.ok(
        elapsedMs < 1000,
        `the page test took ${elapsedMs.toFixed(0)}ms`
      );
    });
  });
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
