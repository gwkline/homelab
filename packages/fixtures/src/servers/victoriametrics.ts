import { Effect } from "effect";
// The fixture VictoriaMetrics server: the world's metric series served
// over the real instant and range query wire format. It answers shape,
// not the query language — a query naming a node gets that node's
// series; a query naming none gets an honest empty result. The metrics
// outage is not a 503 here: the scenario just leaves the server
// unbooted, so the client surfaces the real connection refusal.
import type { HttpServerRequest } from "effect/http";
import { HttpRouter, HttpServerResponse } from "effect/http";

import type { ScenarioName } from "../scenario.ts";
import { scenarioWorld } from "../scenario.ts";
import type { FixtureWorld } from "../types.ts";
import type { Routes } from "./http.ts";

// The node a query names, the way the console's per-machine queries
// carry it: node="build-1" inside the selector. A query without one
// names nothing here, and the empty answer says so.
const namedNode = (promql: string): string | null =>
  /node="(?<node>[^"]+)"/u.exec(promql)?.groups?.node ?? null;

// Answers are built synchronously: nothing here needs an effect, but
// the router wants one, so each handler wraps its answer in succeed.
const serveQuery =
  (world: FixtureWorld) =>
  (
    request: HttpServerRequest.HttpServerRequest
  ): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
    const params = new URL(request.url, "http://fixture").searchParams;
    const node = namedNode(params.get("query") ?? "");
    const series = world.metricSeries.find(
      (candidate) => candidate.labels.node === node
    );
    const end = Number(params.get("end") ?? Number.POSITIVE_INFINITY);
    const start = Number(params.get("start") ?? Number.NEGATIVE_INFINITY);
    if (series === undefined) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe({
          data: {
            result: [],
            resultType: params.has("start") ? "matrix" : "vector",
          },
          status: "success",
        })
      );
    }
    const inWindow = series.samples.filter(
      (sample) => sample.at / 1000 >= start && sample.at / 1000 <= end
    );
    const metric = { node: series.labels.node };
    if (params.has("start")) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe({
          data: {
            result: [
              {
                metric,
                values: inWindow.map((sample) => [
                  sample.at / 1000,
                  String(sample.value),
                ]),
              },
            ],
            resultType: "matrix",
          },
          status: "success",
        })
      );
    }
    const last = inWindow.at(-1);
    return Effect.succeed(
      HttpServerResponse.jsonUnsafe({
        data: {
          result:
            last === undefined
              ? []
              : [{ metric, value: [last.at / 1000, String(last.value)] }],
          resultType: "vector",
        },
        status: "success",
      })
    );
  };

export const victoriaMetricsRoutes = (scenario: ScenarioName): Routes =>
  HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      const serve = serveQuery(scenarioWorld(scenario).world);
      yield* router.add("GET", "/api/v1/query", serve);
      yield* router.add("GET", "/api/v1/query_range", serve);
    })
  );
