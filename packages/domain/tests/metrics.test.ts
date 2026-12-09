import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import { MetricReading, MetricSeries } from "../src/metrics.ts";

const decodeSeries = Schema.decodeUnknownResult(MetricSeries);
const decodeReading = Schema.decodeUnknownResult(MetricReading);
const encodeSeries = Schema.encodeSync(MetricSeries);
const encodeReading = Schema.encodeSync(MetricReading);

it.prop(
  "metric series round-trip through encode and decode",
  [MetricSeries],
  ([series]) => {
    const decoded = Result.getOrThrow(decodeSeries(encodeSeries(series)));
    assert.deepEqual(decoded, series);
  }
);

it.prop(
  "metric readings round-trip through encode and decode",
  [MetricReading],
  ([reading]) => {
    const decoded = Result.getOrThrow(decodeReading(encodeReading(reading)));
    assert.deepEqual(decoded, reading);
  }
);

it("a present reading carries the series it was given", () => {
  const reading = {
    _tag: "present",
    series: {
      labels: { node: "gke-a" },
      samples: [{ at: 1_700_000_000_000, value: 42 }],
    },
  } as const;
  assert.deepEqual(Result.getOrThrow(decodeReading(reading)), reading);
});

it("unavailable and no-data decode as distinct absences", () => {
  const unavailable = Result.getOrThrow(decodeReading({ _tag: "unavailable" }));
  const noData = Result.getOrThrow(decodeReading({ _tag: "no-data" }));
  assert.deepEqual(unavailable, { _tag: "unavailable" });
  assert.deepEqual(noData, { _tag: "no-data" });
});

it("an unknown reading state is rejected, never read as a zero", () => {
  const decoded = decodeReading({
    _tag: "zero",
    series: { labels: {}, samples: [] },
  });
  assert.isTrue(Result.isFailure(decoded));
});

it("a sample missing its timestamp or value is rejected", () => {
  assert.isTrue(
    Result.isFailure(decodeSeries({ labels: {}, samples: [{ value: 1 }] }))
  );
  assert.isTrue(
    Result.isFailure(decodeSeries({ labels: {}, samples: [{ at: 1 }] }))
  );
});
