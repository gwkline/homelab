import { StorageTrends } from "@homelab/api/storage";
import type {
  StorageRange,
  StorageTrendSeries,
  StorageTrends as Trends,
} from "@homelab/api/storage";
import type { MetricSeries } from "@homelab/domain/metrics";
import type { MetricsError } from "@homelab/victoriametrics/errors";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Clock, Effect } from "effect";

const LIMIT = 250;
const NAMESPACE = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const CLAIM = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;
const NODE = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;
const spanOf: Record<StorageRange, number> = {
  "1h": 60 * 60,
  "24h": 24 * 60 * 60,
  "6h": 6 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
};
// slop: keep range samples at or above one minute so each selected range returns at most about 121 timestamps
const stepOf = (span: number) => Math.max(60, Math.ceil(span / 120 / 60) * 60);

const validLabels = (
  labels: Readonly<Record<string, string>>
): labels is Readonly<Record<string, string>> & {
  readonly namespace: string;
  readonly persistentvolumeclaim: string;
} => {
  const { namespace, persistentvolumeclaim: claim, node } = labels;
  return (
    namespace !== undefined &&
    claim !== undefined &&
    namespace.length <= 63 &&
    claim.length <= 253 &&
    NAMESPACE.test(namespace) &&
    CLAIM.test(claim) &&
    (node === undefined ||
      node === "" ||
      (node.length <= 253 && NODE.test(node)))
  );
};

const metricState = (error: MetricsError): Trends["state"] => {
  if (error.status === 401 || error.status === 403) {
    return "denied";
  }
  return error.kind === "decode" ? "failed" : "unavailable";
};

const identityKey = (namespace: string, claim: string, node: string | null) =>
  JSON.stringify([namespace, claim, node]);

const identityOrder = (a: StorageTrendSeries, b: StorageTrendSeries) =>
  a.namespace.localeCompare(b.namespace) ||
  a.claim.localeCompare(b.claim) ||
  (a.node ?? "").localeCompare(b.node ?? "");

const deltaOf = (entry: StorageTrendSeries) => {
  const first = entry.points.at(0);
  const last = entry.points.at(-1);
  return first === undefined || last === undefined || entry.points.length < 2
    ? null
    : last.value - first.value;
};

const candidateSelector = (labels: Readonly<Record<string, string>>) => {
  if (!validLabels(labels)) {
    return null;
  }
  const { namespace, persistentvolumeclaim: claim } = labels;
  const node = labels.node ?? "";
  return `{namespace="${namespace}",persistentvolumeclaim="${claim}",node="${node}"}`;
};

// oxlint-disable complexity -- this boundary projection validates candidate labels and range samples while keeping shared filesystem points from being summed.
// slop: one projection validates metric labels and points, deduplicates filesystem readings, and ranks the bounded result
export const trendsFromSeries = (
  input: readonly MetricSeries[],
  range: StorageRange,
  queriedAt: string,
  startAt: number,
  endAt: number,
  candidateKeys?: ReadonlySet<string>,
  capped = false,
  partialCandidates = false
): Trends => {
  const groups = new Map<
    string,
    {
      claim: string;
      namespace: string;
      node: string | null;
      samples: Map<number, number>;
    }
  >();
  let invalid = partialCandidates;
  for (const series of input) {
    if (!validLabels(series.labels)) {
      invalid = true;
      continue;
    }
    const {
      namespace,
      persistentvolumeclaim: claim,
      node: rawNode,
    } = series.labels;
    const node = rawNode === undefined || rawNode === "" ? null : rawNode;
    const key = identityKey(namespace, claim, node);
    if (candidateKeys !== undefined && !candidateKeys.has(key)) {
      invalid = true;
      continue;
    }
    const group = groups.get(key) ?? {
      claim,
      namespace,
      node,
      samples: new Map<number, number>(),
    };
    for (const point of series.samples) {
      if (
        point.at < startAt ||
        point.at > endAt ||
        point.value < 0 ||
        !Number.isFinite(point.value)
      ) {
        invalid = true;
        continue;
      }
      // slop: duplicate label-and-time series use the maximum observed value so shared filesystems are never summed
      group.samples.set(
        point.at,
        Math.max(group.samples.get(point.at) ?? 0, point.value)
      );
    }
    groups.set(key, group);
  }
  const candidates: StorageTrendSeries[] = [...groups.values()].flatMap(
    (group) => {
      const points = [...group.samples]
        .toSorted(([a], [b]) => a - b)
        .map(([at, value]) => ({ at, value }));
      return points.length === 0
        ? []
        : [
            {
              claim: group.claim,
              namespace: group.namespace,
              node: group.node,
              points,
            },
          ];
    }
  );
  const series = candidates
    .toSorted((a, b) => {
      const left = deltaOf(a);
      const right = deltaOf(b);
      if (left === null) {
        return right === null ? identityOrder(a, b) : 1;
      }
      if (right === null) {
        return -1;
      }
      return right - left || identityOrder(a, b);
    })
    .slice(0, LIMIT);
  let state: Trends["state"];
  if (invalid) {
    state = series.length === 0 ? "failed" : "partial";
  } else if (series.length === 0) {
    state = "empty";
  } else if (capped || series.some((entry) => entry.points.length < 2)) {
    state = "partial";
  } else {
    state = "available";
  }
  return { queriedAt, range, series, state };
};

export const getStorageTrends = (
  range: StorageRange
): Effect.Effect<Trends, never, VictoriaMetrics> =>
  Effect.gen(function* () {
    const vm = yield* VictoriaMetrics;
    const endMillis = yield* Clock.currentTimeMillis;
    const endSeconds = Math.floor(endMillis / 1000);
    const spanSeconds = spanOf[range];
    const startSeconds = endSeconds - spanSeconds;
    const queriedAt = new Date(endSeconds * 1000).toISOString();
    const candidatesResult = yield* Effect.result(
      vm.queryInstantLabeled({
        promql: `topk(${LIMIT}, max by (namespace, persistentvolumeclaim, node) (delta(kubelet_volume_stats_used_bytes[${range}])))`,
      })
    );
    if (candidatesResult._tag === "Failure") {
      return StorageTrends.make({
        queriedAt,
        range,
        series: [],
        state: metricState(candidatesResult.failure),
      });
    }
    const selectors = new Map<string, string>();
    let partialCandidates = false;
    for (const candidate of candidatesResult.success) {
      if (!validLabels(candidate.labels)) {
        partialCandidates = true;
        continue;
      }
      const selector = candidateSelector(candidate.labels);
      if (selector === null) {
        partialCandidates = true;
        continue;
      }
      const { namespace, persistentvolumeclaim: claim } = candidate.labels;
      const node =
        candidate.labels.node === undefined || candidate.labels.node === ""
          ? null
          : candidate.labels.node;
      selectors.set(identityKey(namespace, claim, node), selector);
    }
    if (selectors.size === 0) {
      return StorageTrends.make({
        queriedAt,
        range,
        series: [],
        state: partialCandidates ? "failed" : "empty",
      });
    }
    const capped = candidatesResult.success.length >= LIMIT;
    const candidateKeys = new Set(selectors.keys());
    const query = vm.querySeriesLabeled({
      endSeconds,
      promql: `max by (namespace, persistentvolumeclaim, node) (${[...selectors.values()].map((selector) => `kubelet_volume_stats_used_bytes${selector}`).join(" or ")})`,
      startSeconds,
      stepSeconds: stepOf(spanSeconds),
    });
    return yield* Effect.match(query, {
      onFailure: (error) =>
        StorageTrends.make({
          queriedAt,
          range,
          series: [],
          state: metricState(error),
        }),
      onSuccess: (series) =>
        trendsFromSeries(
          series,
          range,
          queriedAt,
          startSeconds * 1000,
          endSeconds * 1000,
          candidateKeys,
          capped,
          partialCandidates
        ),
    });
  });
