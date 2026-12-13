// slop: this adapter keeps five bounded metric readings and their validation together
import { StorageHistory } from "@homelab/api/storage";
import type { StorageSnapshot } from "@homelab/api/storage";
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

const HISTORY_HOURS = 24;
const HISTORY_STEP_SECONDS = 300;
const KUBE_NAMESPACE = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const PVC_NAME = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;

const claimSelector = (namespace: string, claim: string): string | null =>
  namespace.length <= 63 &&
  claim.length <= 253 &&
  KUBE_NAMESPACE.test(namespace) &&
  PVC_NAME.test(claim)
    ? `{namespace="${namespace}",persistentvolumeclaim="${claim}"}`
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
  claim: string
): Effect.Effect<typeof StorageHistory.Type, never, VictoriaMetrics> =>
  Effect.gen(function* () {
    const selector = claimSelector(namespace, claim);
    if (selector === null) {
      return StorageHistory.make({ points: [], state: "failed" });
    }
    const vm = yield* VictoriaMetrics;
    const endSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    return yield* Effect.match(
      vm.querySeries({
        endSeconds,
        promql: `max(kubelet_volume_stats_used_bytes${selector})`,
        startSeconds: endSeconds - HISTORY_HOURS * 60 * 60,
        stepSeconds: HISTORY_STEP_SECONDS,
      }),
      {
        onFailure: (error) =>
          StorageHistory.make({ points: [], state: historyStateOf(error) }),
        onSuccess: (samples: readonly SeriesPoint[]) =>
          StorageHistory.make({
            points: samples.slice(
              (-HISTORY_HOURS * 60 * 60) / HISTORY_STEP_SECONDS - 1
            ),
            state: samples.length === 0 ? "no-samples" : "ok",
          }),
      }
    );
  });
