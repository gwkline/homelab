import { assert, it } from "vitest";

import { conditionRows } from "../web/src/machines/machine-conditions.ts";

it("shows missing standard conditions as unreported and preserves extensions", () => {
  const rows = conditionRows([
    {
      lastTransitionTime: "2026-12-01T00:00:00Z",
      status: "True",
      type: "VendorCondition",
    },
    { status: "False", type: "Ready" },
  ]);

  assert.deepEqual(
    rows.map(({ status, type }) => [type, status]),
    [
      ["Ready", "False"],
      ["MemoryPressure", "Unreported"],
      ["DiskPressure", "Unreported"],
      ["PIDPressure", "Unreported"],
      ["NetworkUnavailable", "Unreported"],
      ["VendorCondition", "True"],
    ]
  );
  assert.equal(rows.at(-1)?.lastTransitionTime, "2026-12-01T00:00:00Z");
});

it("shows standard conditions as unreported when no data exists", () => {
  assert.deepEqual(
    conditionRows([]).map(({ type, status }) => [type, status]),
    [
      ["Ready", "Unreported"],
      ["MemoryPressure", "Unreported"],
      ["DiskPressure", "Unreported"],
      ["PIDPressure", "Unreported"],
      ["NetworkUnavailable", "Unreported"],
    ]
  );
});
