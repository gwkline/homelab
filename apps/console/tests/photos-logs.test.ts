import { it } from "@effect/vitest";
import { PodLogsRpcs } from "@homelab/api/pod-logs";
import { Effect, Layer, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { assert } from "vitest";

import { MachinesState } from "../server/src/machines-state.ts";
import { PodLogsRpcHandlers } from "../server/src/pod-logs-rpc.ts";

it.effect("Photos log requests stop before pod lookup or log access", () => {
  const state = Layer.succeed(MachinesState, {
    machines: Effect.die("unexpected machine lookup"),
    machineChanges: Stream.empty,
    podsOnMachine: () => Effect.succeed([]),
    podChanges: () => Stream.empty,
    allPodChanges: Stream.empty,
    podDetailChanges: () => Stream.die("unexpected pod lookup"),
    podLogs: () => Stream.die("unexpected log access"),
  });
  return Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(PodLogsRpcs);
    for (const mode of [
      { follow: false, previous: false },
      { follow: true, previous: false },
      { follow: false, previous: true },
    ]) {
      const frames = yield* client
        .WatchPodLogs({
          ...mode,
          container: "server",
          containerRestarts: 1,
          name: "immich",
          namespace: "photos",
          podUid: "private",
          tailLines: 50,
        })
        .pipe(Stream.runCollect);
      assert.deepEqual(frames, [
        {
          containerRestarts: 1,
          lines: [],
          podUid: "private",
          status: "denied",
        },
      ]);
    }
  }).pipe(
    Effect.provide(PodLogsRpcHandlers.pipe(Layer.provide(state))),
    Effect.scoped
  );
});
