import { DateTime, Effect, Layer } from "effect";

import { ReachabilityStore } from "./reachability-store.ts";
import type { LatestProbe } from "./reachability-store.ts";

const nowSeconds = Effect.map(DateTime.now, (now) =>
  Math.floor(DateTime.toEpochMillis(now) / 1000)
);

// Synthetic evidence: a healthy route, a failing one over a ready backend,
// an offline desktop, and a result too old to trust.
const seed = [
  ["console-ready", "ok", 0, 42],
  ["executor-health", "server-error", 0, 120],
  ["work-t3code-environment", "ok", 0, 65],
  ["t3code-desktop-environment", "unreachable", 0, null],
  ["t3code-environment", "ok", 3600, 58],
] as const;

export const ReachabilityStoreFixture = Layer.effect(
  ReachabilityStore,
  Effect.gen(function* () {
    const started = yield* nowSeconds;
    const latest = new Map<string, LatestProbe>(
      seed.map(([checkId, outcome, age, latencyMs]) => [
        checkId,
        { latencyMs, observedAtSeconds: started - age, outcome },
      ])
    );
    return {
      latest: Effect.sync(() => new Map(latest)),
      record: (results) =>
        Effect.map(nowSeconds, (observedAtSeconds) => {
          for (const { checkId, latencyMs, outcome } of results) {
            latest.set(checkId, { latencyMs, observedAtSeconds, outcome });
          }
        }),
    };
  })
);
