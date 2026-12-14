import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { LocalDiskFixtureSource } from "../server/src/local-disk-fixture.ts";
import { LocalDiskCollectorSource } from "../server/src/local-disk-source.ts";

it.effect("keeps production local disk source unconfigured", () =>
  Effect.gen(function* () {
    const result = yield* LocalDiskCollectorSource("24h");
    assert.equal(result.state, "unconfigured");
    assert.equal(result.measurements.length, 0);
    assert.equal(result.observedAt, null);
  })
);

it.effect(
  "returns typed fixture samples with partial and changing scopes",
  () =>
    Effect.gen(function* () {
      const result = yield* LocalDiskFixtureSource("7d");
      assert.equal(result.state, "partial");
      assert.equal(result.physicalDevices, "unsupported");
      assert.deepEqual(Object.keys(result).toSorted(), [
        "measurements",
        "observedAt",
        "physicalDevices",
        "state",
      ]);
      const filesystem = result.measurements.find(
        ({ kind }) => kind === "filesystem"
      );
      const worktree = result.measurements.find(
        ({ kind }) => kind === "worktree"
      );
      const shrinking = result.measurements.find(
        ({ id }) => id === "fixture-cache"
      );
      const incomplete = result.measurements.find(
        ({ id }) => id === "fixture-incomplete"
      );
      assert.equal(filesystem?.capacityBytes, 200 * 1024 ** 3);
      assert.equal(worktree?.samples.at(-1)?.value, 10 * 1024 ** 3);
      assert.ok(
        (shrinking?.samples.at(-1)?.value ?? Infinity) <
          (shrinking?.samples[0]?.value ?? 0)
      );
      assert.equal(incomplete?.complete, false);
      assert.equal(incomplete?.usedBytes, null);
    })
);
