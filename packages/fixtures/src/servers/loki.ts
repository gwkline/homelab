import { Effect } from "effect";
// The fixture Loki server: the world's log lines over the real
// query_range wire format. The console's log client lands with its
// task; this serves the shape it will consume — nanosecond timestamps,
// one stream per pod, lines inside the requested window.
import type { HttpServerRequest } from "effect/http";
import { HttpRouter, HttpServerResponse } from "effect/http";

import type { ScenarioName } from "../scenario.ts";
import { scenarioWorld } from "../scenario.ts";
import type { FixtureLogLine } from "../types.ts";
import type { Routes } from "./http.ts";

const inWindow = (
  line: FixtureLogLine,
  startNs: number,
  endNs: number
): boolean => line.at * 1_000_000 >= startNs && line.at * 1_000_000 <= endNs;

const serveLogs =
  (lines: readonly FixtureLogLine[]) =>
  (
    request: HttpServerRequest.HttpServerRequest
  ): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
    const params = new URL(request.url, "http://fixture").searchParams;
    const start = Number(params.get("start") ?? Number.NEGATIVE_INFINITY);
    const end = Number(params.get("end") ?? Number.POSITIVE_INFINITY);
    const limit = Number(params.get("limit") ?? 100);
    // One stream per pod, the way Loki actually groups: the query's
    // selector is honored by shape, lines are ordered oldest first.
    const byPod = new Map<string, [number, string][]>();
    for (const line of lines) {
      if (!inWindow(line, start, end)) {
        continue;
      }
      const values = byPod.get(line.pod) ?? [];
      values.push([line.at * 1_000_000, line.line]);
      byPod.set(line.pod, values);
    }
    const result = [...byPod.entries()]
      .toSorted((a, b) => a[0].localeCompare(b[0]))
      .map(([pod, values]) => ({
        stream: { pod },
        values: values.slice(0, limit),
      }));
    return Effect.succeed(
      HttpServerResponse.jsonUnsafe({
        data: { result, stats: {} },
        status: "success",
      })
    );
  };

export const lokiRoutes = (scenario: ScenarioName): Routes =>
  HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      yield* router.add(
        "GET",
        "/loki/api/v1/query_range",
        serveLogs(scenarioWorld(scenario).world.logLines)
      );
    })
  );
