// slop: this adapter keeps five bounded metric readings and their validation together
import { StorageHistory } from "@homelab/api/storage";
import type { StorageRange, StorageSnapshot } from "@homelab/api/storage";
import type { SeriesPoint } from "@homelab/domain/series";
import type { MetricsError } from "@homelab/victoriametrics/errors";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Clock, Effect } from "effect";

import {
  metricQuery,
  observedAtQuery,
  usedQuery,
  volumeSnapshot,
} from "./storage-snapshot.ts";

const RANGE_SECONDS: Record<StorageRange, number> = {
  "1h": 3600,
  "24h": 86_400,
  "6h": 21_600,
  "7d": 604_800,
};
const KUBE_NAMESPACE = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const PVC_NAME = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;
const NODE_NAME = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;

const claimSelector = (
  namespace: string,
  claim: string,
  node?: string
): string | null =>
  namespace.length <= 63 &&
  claim.length <= 253 &&
  KUBE_NAMESPACE.test(namespace) &&
  PVC_NAME.test(claim) &&
  (node === undefined || (node.length <= 253 && NODE_NAME.test(node)))
    ? `{namespace="${namespace}",persistentvolumeclaim="${claim}"${node === undefined ? "" : `,node="${node}"`}}`
    : null;

const historyStateOf = (
  error: MetricsError
): typeof StorageHistory.Type.state => {
  if (error.status === 401 || error.status === 403) {
    return "denied";
  }
  return error.kind === "decode" ? "failed" : "unavailable";
};

export const getStorageSnapshot = (): Effect.Effect<
  StorageSnapshot,
  never,
  VictoriaMetrics
> =>
  Effect.gen(function* () {
    const vm = yield* VictoriaMetrics;
    const now = yield* Clock.currentTimeMillis;
    const usedPromql = usedQuery;
    const [used, available, capacity, previous, observedAt] = yield* Effect.all(
      [
        Effect.result(vm.queryInstantLabeled({ promql: usedPromql })),
        Effect.result(
          vm.queryInstantLabeled({
            promql: metricQuery("kubelet_volume_stats_available_bytes"),
          })
        ),
        Effect.result(
          vm.queryInstantLabeled({
            promql: metricQuery("kubelet_volume_stats_capacity_bytes"),
          })
        ),
        Effect.result(
          vm.queryInstantLabeled({
            promql: metricQuery("kubelet_volume_stats_used_bytes offset 24h"),
          })
        ),
        Effect.result(vm.queryInstantLabeled({ promql: observedAtQuery })),
      ],
      { concurrency: 5 }
    );
    return volumeSnapshot(
      used,
      available,
      capacity,
      previous,
      observedAt,
      new Date(now).toISOString()
    );
  });

export const getVolumeHistory = (
  namespace: string,
  claim: string,
  range: StorageRange = "24h",
  node?: string
): Effect.Effect<typeof StorageHistory.Type, never, VictoriaMetrics> =>
  Effect.gen(function* () {
    const selector = claimSelector(namespace, claim, node);
    if (selector === null) {
      return StorageHistory.make({ points: [], state: "failed" });
    }
    const vm = yield* VictoriaMetrics;
    const endSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const span = RANGE_SECONDS[range];
    return yield* Effect.match(
      vm.querySeries({
        endSeconds,
        promql: `max(kubelet_volume_stats_used_bytes${selector})`,
        startSeconds: endSeconds - span,
        // slop: enforce a sampling interval that keeps the chart at most about 121 points
        stepSeconds: Math.max(60, Math.ceil(span / 120 / 60) * 60),
      }),
      {
        onFailure: (error) =>
          StorageHistory.make({ points: [], state: historyStateOf(error) }),
        onSuccess: (samples: readonly SeriesPoint[]) =>
          StorageHistory.make({
            points: samples.slice(-121),
            state: samples.length === 0 ? "no-samples" : "ok",
          }),
      }
    );
  });
