import { it } from "@effect/vitest";
import { MetricsError } from "@homelab/victoriametrics/errors";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import type { RangeQuery } from "@homelab/victoriametrics/victoriametrics";
import { Effect, Layer } from "effect";
import { assert } from "vitest";

import {
  getStorageTrends,
  trendsFromSeries,
} from "../server/src/storage-trends.ts";

const series = (
  namespace: string,
  persistentvolumeclaim: string,
  node: string | undefined,
  samples: readonly { readonly at: number; readonly value: number }[]
) => ({
  labels: {
    namespace,
    persistentvolumeclaim,
    ...(node === undefined ? {} : { node }),
  },
  samples,
});

it("deduplicates timestamps without summing nodes and preserves decreases and zero baselines", () => {
  const answer = trendsFromSeries(
    [
      series("agents", "cache", "node-a", [
        { at: 1000, value: 0 },
        { at: 1000, value: 0 },
        { at: 2000, value: 10 },
      ]),
      series("agents", "cache", "node-b", [
        { at: 1000, value: 500 },
        { at: 2000, value: 400 },
      ]),
      series("agents", "other", undefined, [
        { at: 1000, value: 200 },
        { at: 2000, value: 100 },
      ]),
    ],
    "1h",
    "2026-12-13T00:00:00.000Z",
    0,
    3000
  );
  assert.equal(answer.series.length, 3);
  assert.equal(answer.series[0]?.points.length, 2);
  assert.equal(
    answer.series.find((entry) => entry.node === "node-a")?.points[0]?.value,
    0
  );
  assert.equal(
    answer.series.find((entry) => entry.node === "node-b")?.points[1]?.value,
    400
  );
  assert.equal(answer.state, "available");
});

it("marks invalid and sparse source series as partial or failed, never as zero", () => {
  const partial = trendsFromSeries(
    [series("bad namespace", "claim", "node", [{ at: 1000, value: 1 }])],
    "24h",
    "2026-12-13T00:00:00.000Z",
    0,
    2000
  );
  assert.equal(partial.state, "failed");
  assert.deepEqual(partial.series, []);
  const sparse = trendsFromSeries(
    [series("agents", "claim", "node", [{ at: 1000, value: 1 }])],
    "24h",
    "2026-12-13T00:00:00.000Z",
    0,
    2000
  );
  assert.equal(sparse.state, "partial");
});

it("keeps the largest positive deltas inside the bounded projection", () => {
  const input = Array.from({ length: 251 }, (_, index) =>
    series("agents", `claim-${String(index).padStart(3, "0")}`, "node", [
      { at: 1000, value: 0 },
      { at: 2000, value: index === 250 ? 1_000_000 : index },
    ])
  );
  const answer = trendsFromSeries(
    input,
    "1h",
    "2026-12-13T00:00:00.000Z",
    0,
    3000,
    undefined,
    true
  );
  assert.equal(answer.series.length, 250);
  assert.equal(answer.series[0]?.claim, "claim-250");
  assert.equal(answer.state, "partial");
});

it.effect(
  "selects fastest growth once then batches histories and distinguishes denial",
  () =>
    Effect.gen(function* () {
      let observed: RangeQuery | undefined;
      let candidateQuery = "";
      let candidatePolls = 0;
      let rangePolls = 0;
      const metrics = Layer.succeed(
        VictoriaMetrics,
        VictoriaMetrics.of({
          queryInstant: () => Effect.succeed(null),
          queryInstantLabeled: ({ promql }) => {
            candidatePolls += 1;
            candidateQuery = promql;
            return Effect.succeed([
              {
                labels: {
                  namespace: "agents",
                  persistentvolumeclaim: "cache",
                  node: "node-a",
                },
                value: 100,
              },
            ]);
          },
          querySeries: () => Effect.succeed([]),
          querySeriesLabeled: (query) => {
            rangePolls += 1;
            observed = query;
            return Effect.succeed([
              series("agents", "cache", "node-a", [
                { at: query.startSeconds * 1000, value: 100 },
                { at: query.endSeconds * 1000, value: 200 },
              ]),
            ]);
          },
        })
      );
      const result = yield* getStorageTrends("6h").pipe(
        Effect.provide(metrics)
      );
      assert.equal(result.state, "available");
      assert.equal(result.series.length, 1);
      assert.equal(candidatePolls, 1);
      assert.equal(rangePolls, 1);
      assert.match(
        candidateQuery,
        /topk\(250, max by \(namespace, persistentvolumeclaim, node\) \(delta\(kubelet_volume_stats_used_bytes\[6h\]\)\)\)/u
      );
      assert.match(
        observed?.promql ?? "",
        /max by \(namespace, persistentvolumeclaim, node\).*namespace="agents".*persistentvolumeclaim="cache".*node="node-a"/u
      );
      assert.ok((observed?.stepSeconds ?? 0) >= 60);
      assert.equal(
        (observed?.endSeconds ?? 0) - (observed?.startSeconds ?? 0),
        6 * 3600
      );

      const denied = Layer.succeed(
        VictoriaMetrics,
        VictoriaMetrics.of({
          queryInstant: () => Effect.succeed(null),
          queryInstantLabeled: () =>
            Effect.succeed([
              {
                labels: {
                  namespace: "agents",
                  persistentvolumeclaim: "cache",
                  node: "node-a",
                },
                value: 100,
              },
            ]),
          querySeries: () => Effect.succeed([]),
          querySeriesLabeled: () =>
            Effect.fail(
              new MetricsError({
                kind: "query",
                message: "denied",
                status: 403,
              })
            ),
        })
      );
      const refusal = yield* getStorageTrends("1h").pipe(
        Effect.provide(denied)
      );
      assert.equal(refusal.state, "denied");
    })
);
