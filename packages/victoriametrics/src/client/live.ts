import type { SeriesPoint } from "@homelab/domain/series";
import { Config, Duration, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import type { MetricsError } from "../errors.ts";
import { metricsError } from "../errors.ts";
import { VictoriaMetricsClient } from "./victoriametrics.ts";
import type { LabelValuesQuery, RangeQuery } from "./victoriametrics.ts";

// query_range always answers a matrix: each series carries the labels it
// was grouped by and its `[seconds, value]` pairs. resultType is a
// literal so a vector or scalar answer is a decode failure, not a
// silently empty chart.
const RangeJson = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        metric: Schema.optional(Schema.Record(Schema.String, Schema.String)),
        values: Schema.Array(Schema.Tuple([Schema.Finite, Schema.String])),
      })
    ),
    resultType: Schema.Literals(["matrix"]),
  }),
  status: Schema.Literals(["success", "error"]),
});

// The label-values endpoint answers a bare list of strings.
const LabelValuesJson = Schema.Struct({
  data: Schema.Array(Schema.String),
  status: Schema.Literals(["success", "error"]),
});

const toNumber = (raw: string): number | null => {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
};

const withoutTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

// Non-2xx is a query failure with its status — VM reports bad PromQL as
// 400 and an unavailable backend as 5xx, neither of which is malformed
// JSON.
const checkedStatus = (
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<HttpClientResponse.HttpClientResponse, MetricsError> => {
  const { status } = response;
  if (status < 200 || status >= 300) {
    return Effect.fail(
      metricsError("query", `victoria-metrics answered ${status}`, status)
    );
  }
  return Effect.succeed(response);
};

// A sample is a reading only when it is a finite number. NaN and the
// infinities are VM's way of saying the series has no usable value, and
// the domain's reading has no slot for them, so they are a decode issue
// rather than a zero.
const samplesOf = (
  pairs: readonly (readonly [number, string])[]
): Effect.Effect<readonly SeriesPoint[], MetricsError> => {
  const samples: SeriesPoint[] = [];
  for (const [at, raw] of pairs) {
    const value = toNumber(raw);
    if (value === null) {
      return Effect.fail(
        metricsError("decode", "victoria-metrics returned a non-finite sample")
      );
    }
    samples.push({ at: at * 1000, value });
  }
  return Effect.succeed(samples);
};

const rangeUrl = (base: string, query: RangeQuery): string =>
  `${base}/api/v1/query_range?query=${encodeURIComponent(query.promql)}` +
  `&start=${query.startSeconds}&end=${query.endSeconds}` +
  `&step=${query.stepSeconds}`;

const labelValuesUrl = (base: string, query: LabelValuesQuery): string =>
  `${base}/api/v1/label/${encodeURIComponent(query.label)}/values`;

const decodeError = (): MetricsError =>
  metricsError("decode", "victoria-metrics returned a malformed answer");

// Unreachable and degraded metrics are a page-level fact the panel
// states plainly ("metrics unavailable"), never a crash.
export const VictoriaMetricsClientLive = Layer.effect(
  VictoriaMetricsClient,
  Effect.gen(function* () {
    const rawBase = yield* Config.String("VICTORIA_METRICS_BASE").pipe(
      Config.withDefault("http://victoriametrics.agents.svc.cluster.local:8428")
    );
    const base = withoutTrailingSlash(rawBase);
    const timeoutMs = yield* Config.Number("VICTORIA_METRICS_TIMEOUT_MS").pipe(
      Config.withDefault(5000)
    );
    const client = yield* HttpClient.HttpClient;

    const getJson = (
      url: string
    ): Effect.Effect<HttpClientResponse.HttpClientResponse, MetricsError> =>
      HttpClientRequest.get(url).pipe(
        client.execute,
        Effect.mapError(() =>
          metricsError("query", "cannot reach victoria-metrics")
        ),
        Effect.timeoutOption(Duration.millis(timeoutMs)),
        Effect.flatMap((result) => {
          if (result._tag === "None") {
            return Effect.fail(
              metricsError("query", "victoria-metrics timed out")
            );
          }
          return Effect.succeed(result.value);
        }),
        // Reaching the server and being refused both stay "query".
        Effect.flatMap(checkedStatus)
      );

    return VictoriaMetricsClient.of({
      labelValues: ({ label }) =>
        getJson(labelValuesUrl(base, { label })).pipe(
          Effect.flatMap((response) =>
            HttpClientResponse.schemaBodyJson(LabelValuesJson)(response).pipe(
              Effect.mapError(decodeError)
            )
          ),
          Effect.map((answer) => answer.data)
        ),
      queryRange: ({ endSeconds, promql, startSeconds, stepSeconds }) =>
        getJson(
          rangeUrl(base, { endSeconds, promql, startSeconds, stepSeconds })
        ).pipe(
          Effect.flatMap((response) =>
            HttpClientResponse.schemaBodyJson(RangeJson)(response).pipe(
              Effect.mapError(decodeError)
            )
          ),
          Effect.flatMap((answer) =>
            Effect.forEach(answer.data.result, (entry) =>
              Effect.map(samplesOf(entry.values), (samples) => ({
                labels: entry.metric ?? {},
                samples,
              }))
            )
          )
        ),
    });
  })
);
