import { ProbeOutcome, staleAfterSeconds } from "@homelab/api/reachability";
import type {
  ProbeResult,
  ReachabilityCheck,
  ReachabilityEvidence,
} from "@homelab/api/reachability";
import { serviceId } from "@homelab/api/service-identity";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Config, Context, DateTime, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { ReachabilityStoreError } from "./reachability-error.ts";

export interface LatestProbe {
  readonly latencyMs: number | null;
  readonly observedAtSeconds: number;
  readonly outcome: ProbeOutcome;
}

export type LatestProbes = ReadonlyMap<string, LatestProbe>;

export class ReachabilityStore extends Context.Service<
  ReachabilityStore,
  {
    readonly latest: Effect.Effect<LatestProbes, ReachabilityStoreError>;
    readonly record: (
      results: readonly ProbeResult[]
    ) => Effect.Effect<void, ReachabilityStoreError>;
  }
>()("console/ReachabilityStore") {}

export const evidenceFor = (
  { id, service }: ReachabilityCheck,
  probes: LatestProbes | null,
  nowMillis: number
): ReachabilityEvidence => {
  const probe = probes?.get(id);
  const base = { checkId: id, serviceId: serviceId(service) };
  if (probe === undefined) {
    return {
      ...base,
      lastOutcome: null,
      latencyMs: null,
      observedAt: null,
      state: probes === null ? "evidence-unavailable" : "not-probed",
    };
  }
  const { latencyMs, observedAtSeconds, outcome } = probe;
  return {
    ...base,
    lastOutcome: outcome,
    latencyMs,
    observedAt: DateTime.formatIso(
      DateTime.makeUnsafe(observedAtSeconds * 1000)
    ),
    state:
      nowMillis / 1000 - observedAtSeconds > staleAfterSeconds
        ? "stale"
        : outcome,
  };
};

// The collector's results live in VictoriaMetrics, so both Console replicas
// read the same evidence and a restart keeps it. The check time is the
// sample value: an instant query does not return when a sample was written.
const checkedMetric = "console_reachability_checked_seconds";
const latencyMetric = "console_reachability_latency_ms";

const lines = (results: readonly ProbeResult[], seconds: number) =>
  results
    .flatMap(({ checkId, latencyMs, outcome }) => {
      const labels = `{check="${checkId}",outcome="${outcome}"}`;
      return [
        `${checkedMetric}${labels} ${seconds}`,
        `${latencyMetric}${labels} ${latencyMs ?? -1}`,
      ];
    })
    .join("\n");

const isOutcome = Schema.is(ProbeOutcome);

export const ReachabilityStoreLive = Layer.effect(
  ReachabilityStore,
  Effect.gen(function* () {
    const base = yield* Config.String("VICTORIA_METRICS_BASE").pipe(
      Config.withDefault("http://victoriametrics.agents.svc.cluster.local:8428")
    );
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const metrics = yield* VictoriaMetrics;
    const read = (metric: string) =>
      metrics.queryInstantLabeled({
        promql: `max by (check, outcome) (last_over_time(${metric}[7d]))`,
      });
    return {
      latest: Effect.all([read(checkedMetric), read(latencyMetric)], {
        concurrency: 2,
      }).pipe(
        Effect.mapError(
          () => new ReachabilityStoreError({ operation: "read" })
        ),
        Effect.map(([checked, latency]) => {
          const latest = new Map<string, LatestProbe>();
          for (const { labels, value } of checked) {
            const { check, outcome } = labels;
            if (
              check === undefined ||
              !isOutcome(outcome) ||
              (latest.get(check)?.observedAtSeconds ?? 0) >= value
            ) {
              continue;
            }
            const measured = latency.find(
              (sample) =>
                sample.labels.check === check &&
                sample.labels.outcome === outcome
            )?.value;
            latest.set(check, {
              latencyMs:
                measured === undefined || measured < 0 ? null : measured,
              observedAtSeconds: value,
              outcome,
            });
          }
          return latest;
        })
      ),
      record: (results) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const seconds = Math.floor(DateTime.toEpochMillis(now) / 1000);
          yield* HttpClientRequest.post(
            `${base.replace(/\/$/u, "")}/api/v1/import/prometheus`
          ).pipe(
            HttpClientRequest.bodyText(lines(results, seconds)),
            client.execute,
            Effect.timeout("5 seconds")
          );
        }).pipe(
          Effect.mapError(
            () => new ReachabilityStoreError({ operation: "write" })
          )
        ),
    };
  })
);

export const reachabilityLive = <E, R>(
  metrics: Layer.Layer<VictoriaMetrics, E, R>
) =>
  ReachabilityStoreLive.pipe(
    Layer.provide(metrics),
    Layer.provide(FetchHttpClient.layer)
  );
