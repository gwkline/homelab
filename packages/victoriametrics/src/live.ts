import type { MetricSeries } from "@homelab/domain/metrics";
import { Config, Duration, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import type { MetricsError } from "./errors.ts";
import { metricsError } from "./errors.ts";
import { VictoriaMetrics } from "./victoriametrics.ts";

// The VM API answer, decoded at the boundary. The panel's scalar queries
// select down to one series, so the first sample is the answer.
const InstantJson = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        // The query's by() grouping rides metric labels.
        metric: Schema.optional(Schema.Record(Schema.String, Schema.String)),
        value: Schema.Tuple([Schema.Finite, Schema.String]),
      })
    ),
    resultType: Schema.String,
  }),
  status: Schema.Literals(["success", "error"]),
});

const RangeJson = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        metric: Schema.optional(Schema.Record(Schema.String, Schema.String)),
        values: Schema.Array(Schema.Tuple([Schema.Finite, Schema.String])),
      })
    ),
    resultType: Schema.String,
  }),
  status: Schema.Literals(["success", "error"]),
});

const toNumber = (raw: string): number | null => {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
};

const withoutTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

// Non-2xx is a query failure with its status — VictoriaMetrics reports
// bad PromQL as 400 and scrape gaps as empty answers, neither of which
// is a decode problem.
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

// Unreachable or degraded metrics are a page-level fact Console states
// plainly ("metrics unavailable, data as of ..."), never a crash.
export const VictoriaMetricsLive = Layer.effect(
  VictoriaMetrics,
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
      path: string
    ): Effect.Effect<HttpClientResponse.HttpClientResponse, MetricsError> =>
      HttpClientRequest.get(`${base}${path}`).pipe(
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

    const postFormJson = (
      path: string,
      params: Readonly<Record<string, string>>
    ): Effect.Effect<HttpClientResponse.HttpClientResponse, MetricsError> =>
      HttpClientRequest.post(`${base}${path}`).pipe(
        HttpClientRequest.bodyUrlParams(params),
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
        Effect.flatMap(checkedStatus)
      );

    // A malformed answer is a decode failure and only that: unreachable,
    // refused, and timed-out calls keep the "query" kind above.
    const decodeInstant = (
      response: HttpClientResponse.HttpClientResponse
    ): Effect.Effect<typeof InstantJson.Type, MetricsError> =>
      HttpClientResponse.schemaBodyJson(InstantJson)(response).pipe(
        Effect.mapError(() =>
          metricsError("decode", "victoria-metrics returned a malformed answer")
        )
      );

    const decodeRange = (
      response: HttpClientResponse.HttpClientResponse
    ): Effect.Effect<typeof RangeJson.Type, MetricsError> =>
      HttpClientResponse.schemaBodyJson(RangeJson)(response).pipe(
        Effect.mapError(() =>
          metricsError("decode", "victoria-metrics returned a malformed answer")
        )
      );

    return VictoriaMetrics.of({
      queryInstant: ({ promql }) =>
        getJson(`/api/v1/query?query=${encodeURIComponent(promql)}`).pipe(
          Effect.flatMap(decodeInstant),
          Effect.map((answer) => {
            const first = answer.data.result[0]?.value;
            return first === undefined ? null : toNumber(first[1]);
          })
        ),
      queryInstantLabeled: ({ promql }) =>
        getJson(`/api/v1/query?query=${encodeURIComponent(promql)}`).pipe(
          Effect.flatMap(decodeInstant),
          Effect.map((answer) =>
            answer.data.result.flatMap((sample) => {
              const value = toNumber(sample.value[1]);
              if (value === null) {
                return [];
              }
              return [{ labels: sample.metric ?? {}, value }];
            })
          )
        ),
      querySeries: ({ promql, startSeconds, endSeconds, stepSeconds }) =>
        getJson(
          `/api/v1/query_range?query=${encodeURIComponent(promql)}` +
            `&start=${startSeconds}&end=${endSeconds}&step=${stepSeconds}`
        ).pipe(
          Effect.flatMap(decodeRange),
          Effect.map((answer) => {
            const series = answer.data.result[0]?.values ?? [];
            return series.flatMap(([at, raw]) => {
              const value = toNumber(raw);
              return value === null ? [] : [{ at: at * 1000, value }];
            });
          })
        ),
      querySeriesLabeled: ({ promql, startSeconds, endSeconds, stepSeconds }) =>
        postFormJson("/api/v1/query_range", {
          end: String(endSeconds),
          query: promql,
          start: String(startSeconds),
          step: String(stepSeconds),
        }).pipe(
          Effect.flatMap(decodeRange),
          Effect.map((answer): readonly MetricSeries[] =>
            answer.data.result.flatMap((entry) => {
              const samples = entry.values.flatMap(([at, raw]) => {
                const value = toNumber(raw);
                return value === null ? [] : [{ at: at * 1000, value }];
              });
              return samples.length === 0
                ? []
                : [{ labels: entry.metric ?? {}, samples }];
            })
          )
        ),
    });
  })
);
