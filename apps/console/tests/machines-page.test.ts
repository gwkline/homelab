// The SP-19 done-when, made a test: the machines page mounted on the
// harness with a scenario-backed fake client renders the fixture
// world's table in under a second, no browser anywhere.
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { assert, describe } from "vitest";

import { MachinesClient } from "../web/src/client.ts";
import { MachinesPageLive } from "../web/src/machines/machines-page.ts";
import { AppRoute } from "../web/src/registry/routes.ts";
import { mountPage } from "../web/test/harness/mount-page.ts";
import { machinesClientOf } from "./support/machines-scenario.ts";

describe("the page-test harness", () => {
  it.live("mounts the machines page on a scenario in under a second", () => {
    const startedAt = performance.now();
    return Effect.gen(function* () {
      const text = yield* mountPage({
        clients: Layer.succeed(MachinesClient, machinesClientOf("healthy")),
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
