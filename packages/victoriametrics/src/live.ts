import { Config, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { MetricsError } from "./errors.ts";
import { VictoriaMetrics } from "./victoriametrics.ts";

const REQUEST_TIMEOUT = "5 seconds";

// The VM API answer, decoded at the boundary. The panel's scalar queries
// select down to one series, so the first sample is the answer.
const InstantJson = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({ value: Schema.Tuple([Schema.Number, Schema.String]) })
    ),
    resultType: Schema.String,
  }),
  status: Schema.Literals(["success", "error"]),
});

const RangeJson = Schema.Struct({
  data: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        values: Schema.Array(Schema.Tuple([Schema.Number, Schema.String])),
      })
    ),
    resultType: Schema.String,
  }),
  status: Schema.Literals(["success", "error"]),
});

const metricsError = (
  kind: MetricsError["kind"],
  message: string
): MetricsError => new MetricsError({ kind, message });

const toNumber = (raw: string): number | null => {
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
};

const withoutTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

// Unreachable or degraded metrics are a page-level fact the panel states
// plainly ("metrics unavailable, data as of ..."), never a crash.
export const VictoriaMetricsLive = Layer.effect(
  VictoriaMetrics,
  Effect.gen(function* () {
    const rawBase = yield* Config.String("VICTORIA_METRICS_BASE").pipe(
      Config.withDefault("http://victoriametrics.agents.svc.cluster.local:8428")
    );
    const base = withoutTrailingSlash(rawBase);
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.filterStatusOk
    );

    const getJson = (path: string) =>
      HttpClientRequest.get(`${base}${path}`).pipe(
        client.execute,
        Effect.mapError(() =>
          metricsError("query", "cannot reach victoria-metrics")
        ),
        Effect.timeoutOption(REQUEST_TIMEOUT),
        Effect.flatMap((result) => {
          if (result._tag === "None") {
            return Effect.fail(
              metricsError("query", "victoria-metrics timed out")
            );
          }
          return Effect.succeed(result.value);
        })
      );

    return VictoriaMetrics.of({
      queryInstant: ({ promql }) =>
        getJson(`/api/v1/query?query=${encodeURIComponent(promql)}`).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(InstantJson)),
          Effect.mapError(() =>
            metricsError("decode", "malformed instant query answer")
          ),
          Effect.map((answer) => {
            const first = answer.data.result[0]?.value;
            return first === undefined ? null : toNumber(first[1]);
          })
        ),
      querySeries: ({ promql, startSeconds, endSeconds, stepSeconds }) =>
        getJson(
          `/api/v1/query_range?query=${encodeURIComponent(promql)}` +
            `&start=${startSeconds}&end=${endSeconds}&step=${stepSeconds}`
        ).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(RangeJson)),
          Effect.mapError(() =>
            metricsError("decode", "malformed range query answer")
          ),
          Effect.map((answer) => {
            const series = answer.data.result[0]?.values ?? [];
            return series.flatMap(([at, raw]) => {
              const value = toNumber(raw);
              return value === null ? [] : [{ at: at * 1000, value }];
            });
          })
        ),
    });
  })
);
