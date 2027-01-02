// The SP-19 done-when, made a test: the machines page mounted on the
// harness with a scenario-backed fake client renders the fixture
// world's table in under a second, no browser anywhere.
import { it } from "@effect/vitest";
import { MachineFleetSnapshot } from "@homelab/domain/machine-fleet";
import { Effect, Layer, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Component, Router } from "effect/ui";
import { Locator, TestHost, TestQuery } from "effect/ui/testing";
import { assert, describe } from "vitest";

import fleetFixture from "../fixtures/fleet-snapshot.json" with { type: "json" };
import { MachinesClient } from "../web/src/client.ts";
import { MachinePageLive } from "../web/src/machines/machine-page.ts";
import { MachinesPageLive } from "../web/src/machines/machines-page.ts";
import { AppRoute } from "../web/src/registry/routes.ts";
import { mountPage } from "../web/test/harness/mount-page.ts";
import { machinesClientOf } from "./support/machines-scenario.ts";

const publishedFleet = Schema.decodeUnknownEffect(MachineFleetSnapshot)(
  fleetFixture
).pipe(
  Effect.map((snapshot) => {
    const registered = snapshot.hosts.map((host) =>
      host.id === "server" ? { ...host, actualRole: "worker" as const } : host
    );
    return {
      checkedAt: snapshot.generatedAt,
      message: null,
      snapshot: { ...snapshot, hosts: registered },
      status: "ok",
    } as const;
  })
);

const renderList = (response: Parameters<typeof machinesClientOf>[1]) =>
  Effect.gen(function* () {
    const client = yield* machinesClientOf("healthy", response);
    return yield* mountPage({
      clients: Layer.mergeAll(
        Layer.succeed(MachinesClient, client),
        KeyValueStore.layerMemory,
        Router.PatchSearch.toLayer(() => Effect.succeed("navigated" as const)),
        Router.Push.toLayer(() => Effect.succeed("navigated" as const))
      ),
      page: MachinesPageLive,
      props: {
        route: AppRoute.Machines({ params: {}, search: {} }),
        savedFilters: [],
      },
    });
  });

it.live(
  "keeps live machines and adds compact published role and compute evidence",
  () =>
    Effect.gen(function* () {
      const text = yield* renderList({ fleet: yield* publishedFleet });
      assert.include(text, "Control-plane server (actual: Worker)");
      assert.include(text, "opportunistic");
      assert.include(text, "Ineligible");
      assert.include(text, "Allocatable / Requested");
      assert.include(text, "14 cores / 4.5 cores");
      assert.notInclude(text, "VRAM Unknown");
      assert.include(text, "Unregistered");
      assert.include(text, "build-1");
      assert.include(text, "Pending enrollment: pending-desktop");
      assert.include(text, "Physical volumes");
      assert.include(text, "PVCs");
      assert.include(text, "If offline");
      assert.notInclude(text, "Model: Unknown");
      assert.notInclude(text, "Availability: Unknown");
    })
);

it.live("shows live Kubernetes roles without a fleet snapshot", () =>
  Effect.gen(function* () {
    const text = yield* renderList({
      machineOverrides: {
        server: { roles: ["control-plane", "observer"] },
      },
    });
    assert.include(text, "control-plane, observer");
    assert.notInclude(text, "Unregistered");
  })
);

it.live("does not reuse stale fleet fields or hide the live list", () =>
  Effect.gen(function* () {
    const fleet = yield* publishedFleet;
    for (const [status, notice] of [
      ["stale", "Fleet snapshot is stale"],
      ["malformed", "Fleet snapshot has an invalid format"],
      ["unreadable", "Fleet snapshot could not be read"],
    ] as const) {
      const text = yield* renderList({
        fleet: {
          ...fleet,
          snapshot: status === "stale" ? fleet.snapshot : null,
          status,
        },
      });
      assert.include(text, notice);
      assert.include(text, "build-1");
      assert.include(text, "Not assessed");
      assert.notInclude(text, "14 cores / 4.5 cores");
      assert.notInclude(text, "pending-desktop");
    }
  })
);

it.live("stops vouching for offline impact once the feed drops", () =>
  Effect.gen(function* () {
    const published = yield* publishedFleet;
    const [template] = published.snapshot.hosts;
    assert.isDefined(template);
    const names = ["agent-1", "agent-2", "agent-3", "build-1", "server"];
    const hosts = names.map((id) => ({
      ...template,
      id,
      offlineImpact: {
        ...template.offlineImpact,
        capacityBlockers: [],
        maintenanceBlockers: [],
        quorumImpact: {
          ...template.offlineImpact.quorumImpact,
          status: "safe" as const,
        },
        singleHostOrPinnedOutages: [],
        unknowns: [],
      },
    }));
    const options = {
      fleet: { ...published, snapshot: { ...published.snapshot, hosts } },
      machineOverrides: Object.fromEntries(
        names.map((name) => [name, { ready: true }])
      ),
    };
    const live = yield* renderList(options);
    assert.include(live, "No outage reported");
    const dropped = yield* renderList({ ...options, dropped: true });
    assert.include(dropped, "Not verified");
    assert.notInclude(dropped, "No outage reported");
  })
);

it.effect(
  "toggles read-only offline impact and keeps GPU model separate from available VRAM",
  () =>
    Effect.gen(function* () {
      const client = yield* machinesClientOf("healthy", {
        fleet: yield* publishedFleet,
        machineOverrides: { server: { ready: false } },
      });
      const root = yield* TestHost.mount(
        MachinePageLive.pipe(
          Component.provide(Layer.succeed(MachinesClient, client))
        ),
        { machine: "agent-1" }
      );
      yield* TestHost.settle;
      const text = root.text();
      assert.include(text, "Synthetic GPU");
      assert.include(text, "Available VRAMUnknown");
      assert.include(text, "GPU modelSynthetic GPU");
      assert.include(text, "Actual utilization");
      assert.notInclude(text, "Single-host / pinned outages");
      const toggle = Locator.get(
        root.container,
        Locator.attr("aria-expanded", "false")
      );
      Locator.fire(toggle, "click");
      yield* TestHost.settle;
      const assessment = root.text();
      for (const label of [
        "Confirmed survivors",
        "Single-host / pinned outages",
        "Capacity blockers",
        "Dependent routes",
        "Unknowns",
        "Combined-loss capacity",
        "Same-host replicas",
        "Single-server risk",
        "Maintenance blockers",
        "Assessed",
        "Observed",
      ]) {
        assert.include(assessment, label);
      }
      assert.isTrue(
        Locator.all(
          root.container,
          Locator.attr("href", "/storage?node=agent-1")
        ).length > 0
      );
      assert.isTrue(
        Locator.all(root.container, Locator.attr("href", "/uptime")).length > 0
      );
      assert.isTrue(
        Locator.all(root.container, Locator.attr("href", "/pods")).length > 0
      );
      const expanded = Locator.get(
        root.container,
        Locator.attr("aria-expanded", "true")
      );
      Locator.fire(expanded, "click");
      yield* TestHost.settle;
      assert.notInclude(root.text(), "Single-host / pinned outages");
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(TestHost.layer(), TestQuery.layer()))
    )
);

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
