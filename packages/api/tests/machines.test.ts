// The contract package's own checks: the window the client and server
// agree on, and the error the load query fails with. The group's shape
// is pinned by the console integration tests, which drive every rpc
// against a fake API server end to end.
import { it } from "@effect/vitest";
import {
  HistoryHours,
  MachineHistoryError,
  MachineLoad,
} from "@homelab/api/machines";
import { Effect, Schema } from "effect";
import { assert } from "vitest";

it("the history window is one day, whole hours", () => {
  assert.deepEqual(HistoryHours % 24, 0);
  assert.deepEqual(HistoryHours / 24, 1);
});

it("the load error names the machine it failed for", () => {
  const error = new MachineHistoryError({ machine: "agent-1" });
  assert.deepEqual(error.machine, "agent-1");
  assert.deepEqual(Schema.is(MachineHistoryError)(error), true);
});

it.effect(
  "round trips independent machine metric outcomes through the RPC schema",
  () => {
    const load = {
      cpu: { _tag: "ok", value: 0 },
      cpuHistory: { _tag: "ok", points: [] },
      disk: { _tag: "no-samples" },
      diskHistory: { _tag: "failed" },
      memory: { _tag: "failed" },
      memoryHistory: { _tag: "no-samples" },
    } as const;
    return Effect.gen(function* () {
      const encoded = yield* Schema.encodeEffect(MachineLoad)(load);
      const decoded = yield* Schema.decodeUnknownEffect(MachineLoad)(encoded);
      assert.deepEqual(decoded, load);
    });
  }
);
