import { it } from "@effect/vitest";
import { VictoriaMetricsDown } from "@homelab/victoriametrics/fake";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import type { RangeQuery } from "@homelab/victoriametrics/victoriametrics";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { getUptimeStatus } from "../server/src/uptime-rpc.ts";

const midnight = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-13T00:00:00Z")
);
const hour = 3_600_000;

const series = (
  kind: string,
  name: string,
  values: readonly (readonly [number, number])[]
) => ({
  labels: { [kind]: name, namespace: "agents" },
  samples: values.map(([offset, value]) => ({
    at: midnight + offset * hour,
    value,
  })),
});

const provideMetrics = (
  querySeriesLabeled: VictoriaMetrics["Service"]["querySeriesLabeled"]
) =>
  Effect.provideService(
    VictoriaMetrics,
    VictoriaMetrics.of({
      queryInstant: () => Effect.succeed(null),
      queryInstantLabeled: () => Effect.succeed([]),
      querySeries: () => Effect.succeed([]),
      querySeriesLabeled,
    })
  );

const responseFor = (promql: string) => {
  if (promql.includes("kube_deployment_spec_replicas")) {
    return [
      series("deployment", "api", [
        [-1, 2],
        [0, 2],
        [1, 2],
        [2, 2],
      ]),
      series("deployment", "idle", [[2, 0]]),
    ];
  }
  if (promql.includes("kube_deployment_status_replicas_available")) {
    return [
      series("deployment", "api", [
        [-1, 0],
        [1, 2],
        [2, 1],
      ]),
      series("deployment", "idle", [[2, 0]]),
    ];
  }
  if (promql.includes("kube_statefulset_replicas")) {
    return [
      series("statefulset", "db", [
        [1, 1],
        [2, 1],
      ]),
    ];
  }
  if (promql.includes("kube_statefulset_status_replicas_ready")) {
    return [
      series("statefulset", "db", [
        [1, 1],
        [2, 1],
      ]),
    ];
  }
  if (promql.includes("kube_daemonset_status_desired_number_scheduled")) {
    return [
      series("daemonset", "agent", [
        [1, 1],
        [2, 1],
      ]),
    ];
  }
  return [series("daemonset", "agent", [[1, 1]])];
};

it.effect(
  "pairs hourly samples across UTC dates without filling gaps or counting idle workloads",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(midnight + 2.5 * hour);
      const requests: RangeQuery[] = [];
      const answer = yield* getUptimeStatus(7).pipe(
        provideMetrics((query) => {
          requests.push(query);
          return Effect.succeed(responseFor(query.promql));
        })
      );
      assert.equal(requests.length, 6);
      for (const query of requests) {
        assert.equal(query.stepSeconds, 3600);
        assert.equal(query.startSeconds, (midnight - 144 * hour) / 1000);
        assert.equal(query.endSeconds, (midnight + 2 * hour) / 1000);
      }
      assert.equal(answer.generatedAt, "2026-12-13T02:30:00.000Z");
      assert.equal(answer.overallStatus, "degraded");
      assert.closeTo(answer.overallUptimePercent ?? -1, (100 * 5) / 6, 0.001);
      assert.deepEqual(
        answer.services.map((service) => [service.name, service.currentStatus]),
        [
          ["api", "degraded"],
          ["agent", "unknown"],
          ["db", "operational"],
          ["idle", "scaled-to-zero"],
        ]
      );
      const [api, , db, idle] = answer.services;
      assert.equal(api?.days.length, 7);
      assert.deepEqual(api?.days.slice(-3), [
        {
          date: "2026-12-11",
          downtimeMinutes: null,
          sampleCount: 0,
          status: "no-data",
          uptimePercent: null,
        },
        {
          date: "2026-12-12",
          downtimeMinutes: 60,
          sampleCount: 1,
          status: "outage",
          uptimePercent: 0,
        },
        {
          date: "2026-12-13",
          downtimeMinutes: 0,
          sampleCount: 2,
          status: "degraded",
          uptimePercent: 100,
        },
      ]);
      assert.equal(api?.errorBudgetRemainingPercent, 0);
      assert.equal(db?.errorBudgetRemainingPercent, 100);
      assert.equal(idle?.uptimePercent, null);
    })
);

it.effect("returns unknown uptime on a successful empty 30-day query", () =>
  Effect.gen(function* () {
    const answer = yield* getUptimeStatus().pipe(
      provideMetrics(() => Effect.succeed([]))
    );
    assert.equal(answer.windowDays, 30);
    assert.equal(answer.metricsAvailable, true);
    assert.equal(answer.overallStatus, "unknown");
    assert.equal(answer.overallUptimePercent, null);
    assert.deepEqual(answer.services, []);
  })
);

it.effect("reports metrics unavailable instead of failing the RPC", () =>
  Effect.gen(function* () {
    const answer = yield* getUptimeStatus().pipe(
      Effect.provide(VictoriaMetricsDown)
    );
    assert.equal(answer.metricsAvailable, false);
    assert.equal(answer.overallStatus, "unknown");
    assert.equal(answer.overallUptimePercent, null);
    assert.deepEqual(answer.services, []);
  })
);
