/**
 * Queue worker: claim, run the handler, then complete or fail. Claims are
 * leased via heartbeats; a dead worker's jobs are recovered by others, and
 * complete/fail are guarded on `worker_id` so a zombie cannot clobber the new
 * attempt. Handlers publish idempotently, so recovered re-runs are safe.
 */

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { Result, Schema } from "effect";

import type { Logger } from "../../src/shared/log.ts";
import { WorkerConfigSchema } from "./config.ts";
import type { WorkerConfig } from "./config.ts";
import { retryDelaySeconds } from "./queue.ts";
import { JobOutcomeSchema } from "./store.ts";
import type { ClaimedJob, IngestStore, JobOutcome } from "./store.ts";

export interface JobHandlerContext {
  store: IngestStore;
}

export type JobHandler = (
  job: ClaimedJob,
  context: JobHandlerContext
) => Promise<JobOutcome>;

export interface WorkerDeps {
  config: WorkerConfig;
  handler: JobHandler;
  logger: Logger;
  /**
   * Monotonic clock for the prune interval. Elapsed time is a duration, not a
   * timestamp, so this is `performance.now` and never the wall clock.
   */
  now?: () => number;
  store: IngestStore;
  workerId?: string;
}

export interface CycleResult {
  claimed: number;
  completed: number;
  failed: number;
  lost: number;
  recovered: number;
}

// The config and the handler's answer both cross this module's edge: the
// config comes from the environment or a test helper, and the answer comes
// from a handler this module does not own. Decoding them here means a bad
// value fails as an issue instead of being written to the queue.
const decodeConfig = Schema.decodeUnknownSync(WorkerConfigSchema);
const decodeOutcome = Schema.decodeUnknownResult(JobOutcomeSchema);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const nextWorkerId = (): string => `worker_${randomUUID()}`;

const failedAttempt = async (
  deps: WorkerDeps,
  config: WorkerConfig,
  workerId: string,
  job: ClaimedJob,
  reason: string
): Promise<"failed"> => {
  const delaySeconds = retryDelaySeconds(
    job.attempts,
    config.retryBaseMs,
    config.retryMaxMs
  );
  const state = await deps.store.fail(
    workerId,
    job.jobId,
    reason,
    delaySeconds
  );
  deps.logger.warn("job attempt failed", {
    attempt: job.attempts,
    jobId: job.jobId,
    kind: job.kind,
    next: state ?? "claim-lost",
    reason,
  });
  return "failed";
};

const processJob = async (
  deps: WorkerDeps,
  config: WorkerConfig,
  workerId: string,
  job: ClaimedJob
): Promise<"completed" | "failed" | "lost"> => {
  const heartbeatTimer = setInterval(() => {
    void (async (): Promise<void> => {
      try {
        await deps.store.heartbeat(workerId, [job.jobId]);
      } catch (error) {
        deps.logger.warn("heartbeat failed", {
          jobId: job.jobId,
          reason: messageOf(error),
        });
      }
    })();
  }, config.heartbeatIntervalMs);
  heartbeatTimer.unref();
  try {
    const answer = await deps.handler(job, { store: deps.store });
    const outcome = decodeOutcome(answer);
    if (Result.isFailure(outcome)) {
      // Completing with an unreadable result would strand the job as
      // succeeded with no counts; treat the attempt as failed instead.
      return await failedAttempt(
        deps,
        config,
        workerId,
        job,
        `handler returned an invalid outcome: ${outcome.failure.message}`
      );
    }
    const kept = await deps.store.complete(
      workerId,
      job.jobId,
      outcome.success
    );
    return kept ? "completed" : "lost";
  } catch (error) {
    return await failedAttempt(deps, config, workerId, job, messageOf(error));
  } finally {
    clearInterval(heartbeatTimer);
  }
};

const runCycle = async (
  deps: WorkerDeps,
  config: WorkerConfig,
  workerId: string
): Promise<CycleResult> => {
  const recovered = await deps.store.recoverStale(config.leaseSeconds);
  const jobs = await deps.store.claim({
    limit: config.claimBatchSize,
    workerId,
  });
  const results: ("completed" | "failed" | "lost")[] = [];
  for (const job of jobs) {
    // Sequential on purpose: a batch is a lease-holding unit, not a fan-out.
    const outcome = await processJob(deps, config, workerId, job);
    results.push(outcome);
  }
  return {
    claimed: jobs.length,
    completed: results.filter((outcome) => outcome === "completed").length,
    failed: results.filter((outcome) => outcome === "failed").length,
    lost: results.filter((outcome) => outcome === "lost").length,
    recovered,
  };
};

export const runWorkerCycle = async (
  deps: WorkerDeps
): Promise<CycleResult> => {
  const config = decodeConfig(deps.config);
  return await runCycle(deps, config, deps.workerId ?? nextWorkerId());
};

export interface RunningWorker {
  stop: () => Promise<void>;
  workerId: string;
}

/**
 * Continuous worker: prune (hourly) → recover → claim → process, napping only
 * when a cycle found no work. `stop()` halts after the in-flight cycle settles.
 */
export const startWorker = (deps: WorkerDeps): RunningWorker => {
  const config = decodeConfig(deps.config);
  const now = deps.now ?? ((): number => performance.now());
  const workerId = deps.workerId ?? nextWorkerId();
  let stopped = false;
  let settled: Promise<void> = Promise.resolve();
  let prunedAt = Number.NEGATIVE_INFINITY;
  const prune = async (): Promise<void> => {
    if (now() - prunedAt < config.pruneIntervalMs) {
      return;
    }
    prunedAt = now();
    const pruned = await deps.store.pruneFinished(config.jobRetentionDays);
    if (pruned > 0) {
      deps.logger.info("pruned finished jobs", {
        pruned,
        retentionDays: config.jobRetentionDays,
      });
    }
  };
  const loop = async (): Promise<void> => {
    for (;;) {
      if (stopped) {
        return;
      }
      try {
        await prune();
        const cycle = await runCycle(deps, config, workerId);
        if (cycle.recovered > 0) {
          deps.logger.info("recovered stale claims", {
            recovered: cycle.recovered,
            workerId,
          });
        }
        if (cycle.claimed === 0) {
          await sleep(config.pollIntervalMs);
        }
      } catch (error) {
        deps.logger.error("worker cycle failed", {
          reason: messageOf(error),
          workerId,
        });
        await sleep(config.pollIntervalMs);
      }
    }
  };
  settled = loop();
  return {
    stop: async () => {
      stopped = true;
      await settled;
    },
    workerId,
  };
};
