import { it } from "@effect/vitest";
import { StorageHistory } from "@homelab/api/storage";
import { MetricsError } from "@homelab/victoriametrics/errors";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import type {
  InstantSample,
  RangeQuery,
} from "@homelab/victoriametrics/victoriametrics";
import { Effect, Layer } from "effect";
import { assert } from "vitest";

import {
  getStorageSnapshot,
  getVolumeHistory,
} from "../server/src/storage-data.ts";

const layer = (options: {
  readonly queries?: Readonly<Record<string, readonly InstantSample[]>>;
  readonly failure?: {
    readonly kind: "query" | "decode";
    readonly status: number;
  };
  readonly failedFamily?: string;
  readonly history?: readonly { readonly at: number; readonly value: number }[];
  readonly onRange?: (query: RangeQuery) => void;
}) =>
  Layer.succeed(VictoriaMetrics)(
    VictoriaMetrics.of({
      queryInstant: () => Effect.succeed(null),
      queryInstantLabeled: ({ promql }) => {
        if (options.failure !== undefined) {
          return Effect.fail(
            new MetricsError({ ...options.failure, message: "fixture" })
          );
        }
        let family = "used";
        if (promql.includes("timestamp(kubelet_volume_stats_used_bytes)")) {
          family = "observedAt";
        } else if (promql.includes("available_bytes")) {
          family = "available";
        } else if (promql.includes("capacity_bytes")) {
          family = "capacity";
        } else if (promql.includes("offset 24h")) {
          family = "previous";
        }
        if (options.failedFamily === family) {
          return Effect.fail(
            new MetricsError({ kind: "query", message: "fixture", status: 0 })
          );
        }
        return Effect.succeed(options.queries?.[family] ?? []);
      },
      querySeries: (query) => {
        options.onRange?.(query);
        return Effect.succeed(options.history ?? []);
      },
      querySeriesLabeled: () => Effect.succeed([]),
    })
  );

const sample = (
  namespace: string,
  persistentvolumeclaim: string,
  node: string | undefined,
  value: number
): InstantSample => ({
  labels: {
    namespace,
    persistentvolumeclaim,
    ...(node === undefined ? {} : { node }),
  },
  value,
});

it.effect(
  "storage projects observed claim identity without summing node samples",
  () =>
    Effect.gen(function* () {
      const vmLayer = layer({
        queries: {
          used: [
            sample("agents", "alpha", "server", 700),
            sample("agents", "alpha", "server", 700),
            sample("agents", "zero", undefined, 0),
          ],
          available: [
            sample("agents", "alpha", "server", 300),
            sample("agents", "zero", undefined, 0),
          ],
          capacity: [
            sample("agents", "alpha", "server", 1000),
            sample("agents", "zero", undefined, 0),
          ],
          previous: [sample("agents", "alpha", "server", 650)],
          observedAt: [
            sample("agents", "alpha", "server", 1_700_000_000),
            sample("agents", "zero", undefined, 1_700_000_000),
          ],
        },
      });
      const result = yield* getStorageSnapshot().pipe(Effect.provide(vmLayer));
      assert.equal(result.state, "available");
      assert.equal(result.volumes.length, 2);
      const alpha = result.volumes.find((row) => row.claim === "alpha");
      assert.deepEqual(alpha?.observations, [
        {
          available: { _tag: "observed", value: 300 },
          capacity: { _tag: "observed", value: 1000 },
          growthBytes24h: { _tag: "observed", value: 50 },
          lastObservedAt: { _tag: "observed", value: 1_700_000_000 },
          node: "server",
          used: { _tag: "observed", value: 700 },
        },
      ]);
      assert.equal(
        result.volumes.find((row) => row.claim === "zero")?.observations[0]
          ?.capacity._tag,
        "observed"
      );
    })
);

it.effect("empty, denied, failed and partial metrics stay distinct", () =>
  Effect.gen(function* () {
    const empty = yield* getStorageSnapshot().pipe(Effect.provide(layer({})));
    assert.equal(empty.state, "empty");

    const denied = yield* getStorageSnapshot().pipe(
      Effect.provide(layer({ failure: { kind: "query", status: 403 } }))
    );
    assert.equal(denied.state, "denied");

    const failed = yield* getStorageSnapshot().pipe(
      Effect.provide(layer({ failure: { kind: "decode", status: 0 } }))
    );
    assert.equal(failed.state, "failed");

    const partialLayer = layer({
      queries: { used: [sample("agents", "alpha", "server", 100)] },
      failedFamily: "capacity",
    });
    const partial = yield* getStorageSnapshot().pipe(
      Effect.provide(partialLayer)
    );
    assert.equal(partial.state, "partial");
    assert.equal(partial.volumes[0]?.observations[0]?.capacity._tag, "failed");
  })
);

it.effect("selected history is safe, bounded to one claim and 24 hours", () =>
  Effect.gen(function* () {
    let observed: RangeQuery | undefined;
    const result = yield* getVolumeHistory("agents", "claim-1").pipe(
      Effect.provide(
        layer({
          history: [{ at: 1_700_000_000_000, value: 123 }],
          onRange: (query) => {
            observed = query;
          },
        })
      )
    );
    assert.equal(result.state, "ok");
    assert.equal(result.points.length, 1);
    assert.match(
      observed?.promql ?? "",
      /namespace="agents",persistentvolumeclaim="claim-1"/u
    );
    assert.equal(observed?.stepSeconds, 720);
    assert.equal(
      (observed?.endSeconds ?? 0) - (observed?.startSeconds ?? 0),
      24 * 60 * 60
    );

    const invalid = yield* getVolumeHistory('agents" or {x="y', "claim").pipe(
      Effect.provide(
        layer({ onRange: () => assert.fail("invalid claim must not query") })
      )
    );
    assert.deepEqual(
      invalid,
      StorageHistory.make({ points: [], state: "failed" })
    );
  })
);
