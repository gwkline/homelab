/**
 * Periodic GitHub sync owned by knowledge-ingest. The reconcile CronJob is
 * not in the deployer's target list, so a merge never starts it; this loop
 * rides the ingest Deployment the deployer already rolls out.
 *
 * File sources have no crawler. The loop still reports them when they fall
 * behind so a stopped publisher is visible in the ingest logs.
 */

import type { Logger } from "../../src/shared/log.ts";
import { sourceIsStale } from "./staleness.ts";
import type { IngestStore } from "./store.ts";

export const DEFAULT_SYNC_INTERVAL_MS = 30 * 60 * 1000;

export interface SourceScheduler {
  readonly stop: () => void;
}

export const syncRegisteredSources = async (
  store: IngestStore,
  logger: Logger,
  now: () => number = Date.now
): Promise<{ enqueued: number; stale: number }> => {
  const sources = await store.listSources();
  let enqueued = 0;
  let stale = 0;
  for (const source of sources) {
    if (sourceIsStale(source, now())) {
      stale += 1;
      logger.warn("knowledge source is stale", {
        kind: source.kind,
        lastSyncAt: source.lastSyncAt,
        namespace: source.namespace,
        sourceId: source.sourceId,
      });
    }
    if (source.kind !== "github") {
      continue;
    }
    try {
      // Sequential enqueue keeps a large source list from stampeding the
      // worker; the git sync itself is incremental.
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      const { duplicate, job } = await store.enqueueSourceSync(
        source.sourceId,
        source.namespace
      );
      if (!duplicate) {
        enqueued += 1;
      }
      logger.info("scheduled github source sync", {
        duplicate,
        jobId: job.jobId,
        namespace: source.namespace,
        sourceId: source.sourceId,
      });
    } catch (error) {
      logger.error("scheduled github source sync failed", {
        namespace: source.namespace,
        reason: error instanceof Error ? error.message : String(error),
        sourceId: source.sourceId,
      });
    }
  }
  logger.info("source sync schedule complete", { enqueued, stale });
  return { enqueued, stale };
};

export const startSourceScheduler = (options: {
  readonly intervalMs: number;
  readonly logger: Logger;
  readonly store: IngestStore;
}): SourceScheduler | null => {
  if (options.intervalMs <= 0) {
    return null;
  }
  let running = false;
  const tick = (): void => {
    if (running) {
      return;
    }
    running = true;
    void (async () => {
      try {
        await syncRegisteredSources(options.store, options.logger);
      } finally {
        running = false;
      }
    })();
  };
  tick();
  const timer = setInterval(tick, options.intervalMs);
  timer.unref();
  return {
    stop: () => {
      clearInterval(timer);
    },
  };
};
