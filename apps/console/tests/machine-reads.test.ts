import { it } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { assert } from "vitest";

import { MachinesClient } from "../web/src/client.ts";
import { MachineReads } from "../web/src/machines/machine-reads.ts";
import { machinesClientOf } from "./support/machines-scenario.ts";

it.effect("turns a crashed machine read into a failure of that read", () =>
  Effect.gen(function* () {
    const client = yield* machinesClientOf("healthy", { crashed: true });
    const reads = yield* MachineReads.pipe(
      Effect.provide(
        MachineReads.layer.pipe(
          Layer.provide(Layer.succeed(MachinesClient, client))
        )
      )
    );
    const snapshot = yield* Effect.flip(reads.GetMachineFleetSnapshot());
    const machines = yield* Effect.flip(Stream.runDrain(reads.WatchMachines()));
    assert.strictEqual(snapshot.reason._tag, "RpcClientDefect");
    assert.strictEqual(machines.reason._tag, "RpcClientDefect");
  })
);
