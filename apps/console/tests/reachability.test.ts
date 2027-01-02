import { it } from "@effect/vitest";
import {
  ProbeReport,
  reachabilityChecks,
  reachabilityVerdict,
  staleAfterSeconds,
} from "@homelab/api/reachability";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import type { InstantSample } from "@homelab/victoriametrics/victoriametrics";
import { DateTime, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import {
  evidenceFor,
  ReachabilityStore,
  ReachabilityStoreLive,
} from "../server/src/reachability-store.ts";
import type { LatestProbe } from "../server/src/reachability-store.ts";
import { getUptimeStatus } from "../server/src/uptime-rpc.ts";

const midnight = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-13T00:00:00Z")
);
const hour = 3_600_000;

interface Reading {
  readonly desired: number;
  readonly kind: "deployment" | "statefulset";
  readonly name: string;
  readonly ready: number;
}

// `now` is what the instant queries see; `past` only the range queries.
const metricsOf = (now: readonly Reading[], past: readonly Reading[] = []) => {
  const read = (promql: string, readings: readonly Reading[]) => {
    const desired = /spec_replicas|statefulset_replicas/u.test(promql);
    return readings
      .filter(({ kind }) => promql.includes(`kube_${kind}_`))
      .map((reading) => ({
        labels: { [reading.kind]: reading.name, namespace: "agents" },
        value: desired ? reading.desired : reading.ready,
      }));
  };
  return Layer.succeed(
    VictoriaMetrics,
    VictoriaMetrics.of({
      queryInstant: () => Effect.succeed(null),
      queryInstantLabeled: ({ promql }) => Effect.succeed(read(promql, now)),
      querySeries: () => Effect.succeed([]),
      querySeriesLabeled: ({ promql }) =>
        Effect.succeed(
          read(promql, [...now, ...past]).map(({ labels, value }) => ({
            labels,
            samples: [{ at: midnight, value }],
          }))
        ),
    })
  );
};

const probes = (entries: readonly (readonly [string, LatestProbe])[]) =>
  Layer.succeed(ReachabilityStore, {
    latest: Effect.succeed(new Map(entries)),
    record: () => Effect.void,
  });

const workload = (
  name: string,
  desired: number,
  ready: number,
  kind: Reading["kind"] = "statefulset"
): Reading => ({ desired, kind, name, ready });

it.effect("keeps history-only workloads out of current totals", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(midnight + 1.5 * hour);
    const answer = yield* getUptimeStatus(7).pipe(
      Effect.provide(
        Layer.mergeAll(
          metricsOf(
            [workload("t3code", 1, 0), workload("hermes", 0, 0)],
            [workload("grafana", 1, 1, "deployment")]
          ),
          probes([])
        )
      )
    );
    const find = (name: string) =>
      answer.services.find((service) => service.name === name);
    assert.equal(find("grafana")?.membership, "history");
    assert.equal(find("grafana")?.currentStatus, "unknown");
    assert.equal(find("grafana")?.uptimePercent, 100);
    assert.equal(find("grafana")?.lastObservedAt, "2026-12-13T00:00:00.000Z");
    assert.equal(find("executor")?.membership, "current");
    assert.equal(find("executor")?.currentStatus, "unknown");
    assert.equal(find("executor")?.lastObservedAt, null);
    assert.equal(find("hermes")?.currentStatus, "scaled-to-zero");
    // Only t3code's outage sample counts: grafana's healthy one is history.
    assert.equal(answer.overallUptimePercent, 0);
  })
);

it.effect("tells same-named workloads of different kinds apart", () =>
  Effect.gen(function* () {
    const answer = yield* getUptimeStatus(7).pipe(
      Effect.provide(
        Layer.mergeAll(
          metricsOf([
            workload("executor", 1, 1),
            workload("executor", 1, 0, "deployment"),
          ]),
          probes([])
        )
      )
    );
    const found = answer.services.filter(({ name }) => name === "executor");
    assert.deepEqual(
      found.map(({ checks, id }) => [id, checks.length]),
      [
        ["agents/Deployment/executor", 0],
        ["agents/StatefulSet/executor", 1],
      ]
    );
  })
);

it.effect("reports a failing route beside a healthy backend", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(midnight);
    const answer = yield* getUptimeStatus(7).pipe(
      Effect.provide(
        Layer.mergeAll(
          metricsOf([workload("executor", 1, 1)]),
          probes([
            [
              "executor-health",
              {
                latencyMs: 90,
                observedAtSeconds: midnight / 1000,
                outcome: "server-error",
              },
            ],
          ])
        )
      )
    );
    const executor = answer.services.find(({ name }) => name === "executor");
    assert.equal(executor?.currentStatus, "operational");
    assert.equal(executor?.checks[0]?.state, "server-error");
    assert.equal(
      reachabilityVerdict("operational", "server-error"),
      "route-failing"
    );
    assert.equal(
      reachabilityVerdict("outage", "unreachable"),
      "backend-unready"
    );
    assert.equal(
      reachabilityVerdict("scaled-to-zero", "unreachable"),
      "scaled-to-zero"
    );
    assert.equal(
      reachabilityVerdict("operational", "vantage-unavailable"),
      "unverified"
    );
  })
);

it("marks old, absent and unreadable evidence apart", () => {
  const [check] = reachabilityChecks;
  assert.ok(check);
  const latest = new Map<string, LatestProbe>([
    [check.id, { latencyMs: 5, observedAtSeconds: 1000, outcome: "ok" }],
  ]);
  const fresh = (1000 + staleAfterSeconds) * 1000;
  assert.equal(evidenceFor(check, latest, fresh).state, "ok");
  const stale = evidenceFor(check, latest, fresh + 1000);
  assert.equal(stale.state, "stale");
  assert.equal(stale.lastOutcome, "ok");
  assert.equal(evidenceFor(check, new Map(), fresh).state, "not-probed");
  assert.equal(evidenceFor(check, null, fresh).state, "evidence-unavailable");
});

it("refuses reports naming anything outside the allowlist", () => {
  const decodes = Schema.is(ProbeReport);
  const result = { checkId: "console-ready", latencyMs: 1, outcome: "ok" };
  assert.ok(decodes({ results: [result] }));
  assert.notOk(
    decodes({ results: [{ ...result, checkId: "https://example.test" }] })
  );
  assert.notOk(
    decodes({
      results: Array.from(
        { length: reachabilityChecks.length + 1 },
        () => result
      ),
    })
  );
});

it.effect("reads back the latest result it wrote to VictoriaMetrics", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(midnight);
    let written = "";
    const client = HttpClient.make((request) => {
      assert.ok(request.url.endsWith("/api/v1/import/prometheus"));
      assert.equal(request.body._tag, "Uint8Array");
      if (request.body._tag === "Uint8Array") {
        written = new TextDecoder().decode(request.body.body);
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))
      );
    });
    const sample = (outcome: string, value: number): InstantSample => ({
      labels: { check: "console-ready", outcome },
      value,
    });
    const metrics = Layer.succeed(
      VictoriaMetrics,
      VictoriaMetrics.of({
        queryInstant: () => Effect.succeed(null),
        queryInstantLabeled: ({ promql }) =>
          Effect.succeed(
            promql.includes("checked_seconds")
              ? [sample("ok", 100), sample("timeout", 200)]
              : [sample("ok", 12), sample("timeout", -1)]
          ),
        querySeries: () => Effect.succeed([]),
        querySeriesLabeled: () => Effect.succeed([]),
      })
    );
    const latest = yield* Effect.gen(function* () {
      const store = yield* ReachabilityStore;
      yield* store.record([
        { checkId: "console-ready", latencyMs: null, outcome: "timeout" },
      ]);
      return yield* store.latest;
    }).pipe(
      Effect.provide(
        ReachabilityStoreLive.pipe(
          Layer.provide(metrics),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client))
        )
      )
    );
    assert.include(
      written,
      `console_reachability_checked_seconds{check="console-ready",outcome="timeout"} ${midnight / 1000}`
    );
    assert.deepEqual(latest.get("console-ready"), {
      latencyMs: null,
      observedAtSeconds: 200,
      outcome: "timeout",
    });
  })
);
