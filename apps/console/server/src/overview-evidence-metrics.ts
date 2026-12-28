import type { OverviewEvidence } from "@homelab/api/overview-evidence";
import { Clock, Effect, Schema } from "effect";

import type {
  EvidenceInputs,
  InputFailure,
} from "./overview-evidence-inputs.ts";
import { overviewFreshnessMs } from "./overview-evidence-rpc.ts";
import { epoch, iso } from "./overview-evidence-time.ts";

const claims = ["data-work-t3code-ssd", "t3state-work-t3code-ssd"] as const;
const gib = 1024 ** 3;
const metricMatrix = <F extends Schema.Struct.Fields>(labels: F) =>
  Schema.Struct({
    data: Schema.Struct({
      result: Schema.Array(
        Schema.Struct({
          metric: Schema.Struct(labels),
          values: Schema.Array(Schema.Tuple([Schema.Finite, Schema.String])),
        })
      ),
      resultType: Schema.Literal("matrix"),
    }),
    status: Schema.Literal("success"),
  });

const workSsd = metricMatrix({
  job: Schema.Literal("kubelet"),
  namespace: Schema.Literal("work"),
  node: Schema.Literal("agent-1"),
  persistentvolumeclaim: Schema.Literals(claims),
});
// Same source and conservative agreement rule as work-ssd-headroom. A range
// preserves the real scrape timestamp, unlike a plain instant vector.
const workSsdQuery = `kubelet_volume_stats_available_bytes{job="kubelet",namespace="work",node="agent-1",persistentvolumeclaim=~"${claims.join("|")}"}[300s]`;

const nodeReady = metricMatrix({
  node: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9.-]{0,252}$/u)),
});
const readinessQuery =
  'kube_node_status_condition{job="kube-state-metrics",condition="Ready",status="true"}[5m]';
const evictions = metricMatrix({ pod: Schema.Literal("work-t3code-0") });
const evictionQuery =
  'kube_pod_status_reason{job="kube-state-metrics",namespace="work",pod="work-t3code-0",reason="Evicted"}[7d]';
const ephemeralLimit = metricMatrix({
  container: Schema.Literal("work-t3code"),
});
const ephemeralLimitQuery =
  'kube_pod_container_resource_limits{job="kube-state-metrics",namespace="work",pod="work-t3code-0",container="work-t3code",resource="ephemeral_storage",unit="byte"}[5m]';
const podStats = Schema.Struct({
  pods: Schema.Array(
    Schema.Struct({
      "ephemeral-storage": Schema.optionalKey(
        Schema.Struct({
          time: Schema.String,
          usedBytes: Schema.optionalKey(Schema.Finite),
        })
      ),
      podRef: Schema.Struct({ name: Schema.String, namespace: Schema.String }),
    })
  ),
});

const failed = (failure: InputFailure) =>
  failure === "denied" ? "denied" : "unavailable";
const sample = (pair: readonly [number, string] | undefined, now: number) => {
  if (!pair) {
    return null;
  }
  const [seconds, value] = pair;
  const ms = seconds * 1000;
  const bytes = Number(value);
  return ms >= 0 &&
    ms <= now &&
    value.trim() !== "" &&
    Number.isFinite(bytes) &&
    bytes >= 0
    ? { bytes, ms }
    : null;
};
const isRecent = (ms: number, now: number) => now - ms <= overviewFreshnessMs;

const usedBytes = (summary: typeof podStats.Type, now: number) => {
  const work = summary.pods.filter(
    ({ podRef }) =>
      podRef.namespace === "work" && podRef.name === "work-t3code-0"
  );
  const storage = work[0]?.["ephemeral-storage"];
  if (
    work.length !== 1 ||
    storage?.usedBytes === undefined ||
    storage.usedBytes < 0
  ) {
    return null;
  }
  const sampledAt = epoch(storage.time);
  return sampledAt <= now && isRecent(sampledAt, now)
    ? storage.usedBytes
    : null;
};

export const collectCapacity = (
  input: EvidenceInputs,
  base: OverviewEvidence["workT3Capacity"],
  now: number
) =>
  Effect.gen(function* () {
    const results = yield* Effect.all(
      {
        eviction: Effect.result(input.metric(evictionQuery, now, evictions)),
        limit: Effect.result(
          input.metric(ephemeralLimitQuery, now, ephemeralLimit)
        ),
        pod: input.workPodStats(podStats).pipe(
          Effect.flatMap((summary) =>
            Effect.map(Clock.currentTimeMillis, (receivedAt) =>
              usedBytes(summary, receivedAt)
            )
          ),
          Effect.orElseSucceed(() => null)
        ),
        ssd: Effect.result(input.metric(workSsdQuery, now, workSsd)),
      },
      { concurrency: "unbounded" }
    );
    const capacity: {
      -readonly [
        K in keyof OverviewEvidence["workT3Capacity"]
      ]: OverviewEvidence["workT3Capacity"][K];
    } = {
      ...base,
      colocatedPvcClaims: claims,
      ephemeralLimitBytes: null,
      ephemeralUsedBytes: results.pod,
      lastEvictionCause: null,
    };
    if (
      results.limit._tag === "Success" &&
      results.limit.success.data.result.length === 1
    ) {
      const limit = sample(
        results.limit.success.data.result[0]?.values.at(-1),
        now
      );
      if (limit && isRecent(limit.ms, now)) {
        capacity.ephemeralLimitBytes = limit.bytes;
      }
    }
    if (
      results.eviction._tag === "Success" &&
      results.eviction.success.data.result.some(({ values }) =>
        values.some((pair) => sample(pair, now)?.bytes === 1)
      )
    ) {
      capacity.lastEvictionCause =
        "Evicted; storage-specific cause not recorded.";
    }
    if (results.ssd._tag === "Failure") {
      const status = failed(results.ssd.failure);
      return {
        capacity: { ...capacity, state: status },
        observedAt: null,
        status,
      } as const;
    }
    const series = results.ssd.success.data.result;
    const stamps = series.map(({ values }) => sample(values.at(-1), now));
    const valid = stamps.filter((value) => value !== null);
    const values = valid.map(({ bytes }) => bytes);
    if (
      series.length !== claims.length ||
      new Set(series.map(({ metric }) => metric.persistentvolumeclaim)).size !==
        claims.length ||
      valid.length !== claims.length ||
      Math.max(...values) - Math.min(...values) > gib
    ) {
      return {
        capacity: { ...capacity, state: "partial" },
        observedAt: null,
        status: "unavailable",
      } as const;
    }
    const oldest = Math.min(...valid.map(({ ms }) => ms));
    const observedAt = iso(oldest);
    if (!isRecent(oldest, now)) {
      return {
        capacity: { ...capacity, observedAt, state: "partial" },
        observedAt,
        status: "stale",
      } as const;
    }
    return {
      capacity: {
        ...capacity,
        observedAt,
        sharedSsdAvailableBytes: Math.min(...values),
        state: "available",
      },
      observedAt,
      status: "live",
    } as const;
  });

export const collectConnectivity = (
  input: EvidenceInputs,
  base: OverviewEvidence["connectivity"],
  now: number
) =>
  Effect.gen(function* () {
    const result = yield* Effect.result(
      input.metric(readinessQuery, now, nodeReady)
    );
    if (result._tag === "Failure") {
      return {
        connectivity: base,
        observedAt: null,
        status: failed(result.failure),
      } as const;
    }
    const nodes = result.success.data.result.flatMap(({ metric, values }) => {
      const ready = sample(values.at(-1), now);
      return !ready || (ready.bytes !== 0 && ready.bytes !== 1)
        ? []
        : [
            {
              lastSeenAt: iso(ready.ms),
              node: metric.node,
              ready: ready.bytes === 1,
              reason: ready.bytes === 1 ? null : "Node did not report Ready",
            },
          ];
    });
    if (
      nodes.length === 0 ||
      new Set(nodes.map(({ node }) => node)).size !==
        result.success.data.result.length
    ) {
      return {
        connectivity: base,
        observedAt: null,
        status: "unavailable",
      } as const;
    }
    const oldest = Math.min(
      ...nodes.map(({ lastSeenAt }) => epoch(lastSeenAt))
    );
    return {
      connectivity: { ...base, nodeConditions: nodes },
      observedAt: iso(oldest),
      status: isRecent(oldest, now) ? "live" : "stale",
    } as const;
  });
