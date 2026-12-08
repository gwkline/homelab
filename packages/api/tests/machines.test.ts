// The contract package's own checks: the window the client and server
// agree on, and the error the load query fails with. The group's shape
// is pinned by the console integration tests, which drive every rpc
// against a fake API server end to end.
import { it } from "@effect/vitest";
import { HistoryHours, MachineHistoryError } from "@homelab/api/machines";
import { Schema } from "effect";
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
