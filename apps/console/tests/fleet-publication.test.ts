import nodePath from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Clock, ConfigProvider, Effect, FileSystem, Layer } from "effect";
import { expect } from "vitest";

import { pinnedClock } from "../server/src/dev-clock.ts";
import { publishFleetSnapshot } from "../server/src/fleet-publication.ts";
import {
  projectFleetSnapshot,
  serializeFleetSnapshot,
} from "../server/src/fleet-publisher.ts";
import { readFleetSnapshot } from "../server/src/fleet-snapshot.ts";
import {
  syntheticFleet,
  syntheticInventory,
} from "./support/fleet-observations.ts";

const now = 1_796_292_000_000;
const fixture = syntheticFleet(now);
const inventoryJson = JSON.stringify(syntheticInventory);
const provide = (at: number, config: Record<string, string>) =>
  Effect.provide(
    Layer.mergeAll(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          CONSOLE_PERSONAL_EVIDENCE_ONLY: "false",
          ...config,
        })
      ),
      Layer.succeed(Clock.Clock, pinnedClock(new Date(at).toISOString())),
      NodeFileSystem.layer
    )
  );

const observationsByResource: Readonly<Record<string, readonly unknown[]>> = {
  deployments: fixture.deployments,
  endpointslices: fixture.endpointSlices,
  ingresses: fixture.ingresses,
  leases: fixture.leases,
  nodes: fixture.nodes,
  persistentvolumeclaims: fixture.claims,
  persistentvolumes: fixture.volumes,
  pods: fixture.pods,
  replicasets: fixture.replicaSets,
  services: fixture.services,
  statefulsets: fixture.statefulSets,
};
const fakeList = (path: string) => {
  const url = new URL(path, "https://synthetic.invalid");
  const resource = url.pathname.split("/").at(-1);
  if (
    resource === undefined ||
    !Object.hasOwn(observationsByResource, resource)
  ) {
    return new Response(null, { status: 404 });
  }
  const items = observationsByResource[resource] ?? [];
  if (resource === "nodes") {
    return url.searchParams.has("continue")
      ? Response.json({ items: items.slice(1), metadata: {} })
      : Response.json({
          items: items.slice(0, 1),
          metadata: { continue: "next page" },
        });
  }
  return Response.json({ items, metadata: {} });
};

const expectedPatchBody = () =>
  JSON.stringify({
    data: {
      "fleet-snapshot.json": serializeFleetSnapshot(
        projectFleetSnapshot(fixture, undefined, now),
        now
      ),
    },
  });

it.effect(
  "publishes its validated output to the existing ConfigMap key and fails closed on API errors",
  () =>
    Effect.gen(function* () {
      const patches: { path: string; init: RequestInit }[] = [];
      const send = (path: string, init: RequestInit) => {
        if (init.method === "PATCH") {
          patches.push({ init, path });
          return Promise.resolve(new Response());
        }
        return Promise.resolve(fakeList(path));
      };
      yield* publishFleetSnapshot(send).pipe(provide(now, {}));
      expect(patches).toMatchObject([
        {
          init: {
            headers: { "content-type": "application/merge-patch+json" },
            method: "PATCH",
          },
          path: "/api/v1/namespaces/agents/configmaps/console-fleet-snapshot",
        },
      ]);
      const [patch] = patches;
      expect(patch?.init.body).toBe(expectedPatchBody());
      const failPods = (path: string, init: RequestInit) =>
        path.startsWith("/api/v1/pods")
          ? Promise.resolve(new Response(null, { status: 403 }))
          : send(path, init);
      const failed = yield* Effect.result(
        publishFleetSnapshot(failPods).pipe(provide(now, {}))
      );
      expect(failed).toMatchObject({ _tag: "Failure" });
      expect(patches).toHaveLength(1);
    })
);

it.effect(
  "reads the atomic publisher file through expiry, malformed inventory, and recovery",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({
        prefix: "fleet-publisher-",
      });
      const file = nodePath.join(directory, "fleet-snapshot.json");
      const inventory = nodePath.join(directory, "inventory.json");
      const write = (at: number) =>
        publishFleetSnapshot((path) => Promise.resolve(fakeList(path))).pipe(
          provide(at, {
            CONSOLE_FLEET_INVENTORY_PATH: inventory,
            CONSOLE_FLEET_OUTPUT_PATH: file,
          })
        );
      const read = (at: number) =>
        readFleetSnapshot.pipe(
          provide(at, { CONSOLE_FLEET_SNAPSHOT_PATH: file })
        );
      expect(yield* read(now)).toMatchObject({ status: "unreadable" });
      yield* write(now);
      expect(yield* read(now)).toMatchObject({
        status: "ok",
        snapshot: { hosts: [{ id: "agent-1" }, { id: "agent-2" }] },
      });
      expect(yield* read(now + 901_000)).toMatchObject({ status: "stale" });
      yield* fs.writeFileString(inventory, "{");
      expect(yield* Effect.result(write(now + 901_000))).toMatchObject({
        _tag: "Failure",
      });
      expect(yield* read(now + 901_000)).toMatchObject({ status: "stale" });
      yield* fs.writeFileString(inventory, inventoryJson);
      yield* write(now + 901_000);
      expect(yield* read(now + 901_000)).toMatchObject({
        status: "ok",
        snapshot: {
          hosts: [
            { id: "agent-1" },
            { id: "agent-2" },
            { id: "wifi-one" },
            { id: "wifi-two" },
          ],
        },
      });
    }).pipe(Effect.provide(NodeFileSystem.layer))
);
