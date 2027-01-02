// The internal feeds between the fold and the RPC layer: whole state
// plus the watch status, and the shaping of those feeds into the
// contract's envelopes.
import { MachinesWatch, PodsWatch } from "@homelab/api/machines";
import type {
  MachineUsage,
  MachineUsageIssue,
  TrendSample,
  WatchStatus,
} from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import { podSummaryOf } from "@homelab/domain/pod";
import { statusAfter } from "@homelab/k8s/errors";
import type { ResourceEvent } from "@homelab/k8s/errors";
import type { ReconnectStatus } from "@homelab/k8s/reconnect";
import { Effect, Ref, Stream } from "effect";

import { podsOnMachine } from "./machines-folds.ts";

type Pod = Parameters<typeof podSummaryOf>[0];
type PodSummary = ReturnType<typeof podSummaryOf>;

// The internal machine feed, shaped into the contract's envelope.
export const machineFeedToWatch = (feed: MachineFeed): MachinesWatch =>
  MachinesWatch.make({
    lastUpdatedAt: feed.lastUpdatedAt,
    machines: [...feed.machines.values()],
    since: feed.since,
    status: feed.status,
    usage: feed.usage,
    usageIssues: feed.usageIssues,
    usageLastUpdatedAt: feed.usageLastUpdatedAt,
    usageTrend: feed.usageTrend,
    usageUnavailable: feed.usageUnavailable,
  });

export const allPodFeedToWatch = (feed: PodFeed): PodsWatch =>
  PodsWatch.make({
    lastUpdatedAt: feed.lastUpdatedAt,
    pods: [...feed.pods.values()].map(podSummaryOf),
    since: feed.since,
    status: feed.status,
  });

export interface MachineFeed {
  readonly lastUpdatedAt: string | null;
  readonly machines: ReadonlyMap<string, Machine>;
  readonly since: string | null;
  readonly status: WatchStatus;
  readonly usage: readonly MachineUsage[];
  readonly usageIssues: readonly MachineUsageIssue[];
  readonly usageLastUpdatedAt: string | null;
  // The cluster trend rides every envelope: it changes rarely, but the
  // envelope is whole state and the strip deserves the same freshness
  // story as the rows.
  readonly usageTrend: {
    readonly cpu: readonly TrendSample[];
    readonly memory: readonly TrendSample[];
    readonly cpuStale: boolean;
    readonly memoryStale: boolean;
  };
  readonly usageUnavailable: boolean;
}

export interface PodFeed {
  readonly lastUpdatedAt: string | null;
  readonly pods: ReadonlyMap<string, Pod>;
  readonly since: string | null;
  readonly status: WatchStatus;
}

// A reconnect status becomes the envelope's facts: which state the
// reader is looking at and when it began.
const statusFor = (
  update: ReconnectStatus,
  since: string
): {
  readonly since: string;
  readonly status: WatchStatus;
} => {
  if (update._tag === "reconnecting") {
    return { since, status: "reconnecting" };
  }
  if (update._tag === "permanent") {
    return { since, status: "permission-denied" };
  }
  return { since, status: "live" };
};

export const statusPublisher =
  (
    ref: Ref.Ref<{
      readonly since: string | null;
      readonly status: WatchStatus;
    }>,
    publish: Effect.Effect<void>,
    now: Effect.Effect<string>
  ) =>
  (update: ReconnectStatus) =>
    Effect.gen(function* () {
      // Live is published with the rows that show it, never ahead of them.
      if (update._tag === "live") {
        return;
      }
      yield* Ref.set(ref, statusFor(update, yield* now));
      yield* publish;
    });

// An event moves the status only when it changes what the reader is looking at.
export const confirmStatus = (
  ref: Ref.Ref<{
    readonly since: string | null;
    readonly status: WatchStatus;
  }>,
  event: ResourceEvent<unknown>,
  since: string
) =>
  Ref.update(ref, (current) => {
    const status: WatchStatus = statusAfter(event, current.status);
    return status === current.status ? current : { since, status };
  });

// Emits only when this machine's pod rows changed by reference, or when
// the status the page must state changed. lastUpdatedAt alone never
// justifies a send: it ages on every cluster event anywhere.
export const dedupePodEnvelopes =
  (
    machine: string
  ): ((self: Stream.Stream<PodFeed>) => Stream.Stream<PodsWatch>) =>
  (self: Stream.Stream<PodFeed>) =>
    // mapAccum flattens the values array, so emitting [] skips the
    // element entirely — the dedupe is the empty emission.
    Stream.mapAccum(
      self,
      () => null,
      (last: PodFeed | null, feed: PodFeed) => {
        const rowsOf = (f: PodFeed): readonly PodSummary[] =>
          podsOnMachine(f.pods, machine);
        const rowsChanged =
          last === null ||
          rowsOf(last).length !== rowsOf(feed).length ||
          rowsOf(last).some((pod, index) => pod !== rowsOf(feed)[index]);
        const statusChanged =
          last === null ||
          last.status !== feed.status ||
          last.since !== feed.since;
        const emit = rowsChanged || statusChanged;
        // Keep the latest feed either way, so a later real change carries
        // the freshest lastUpdatedAt and status with it.
        return [feed, emit ? [feed] : ([] as const)] as const;
      }
    ).pipe(
      Stream.map((feed: PodFeed): PodsWatch =>
        PodsWatch.make({
          lastUpdatedAt: feed.lastUpdatedAt,
          pods: podsOnMachine(feed.pods, machine),
          since: feed.since,
          status: feed.status,
        })
      )
    );
