import { it } from "@effect/vitest";
import { MachinesRpcs } from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import type { SeriesPoint } from "@homelab/domain/series";
import { metricsError } from "@homelab/victoriametrics/errors";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Effect, Layer, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { assert } from "vitest";

import { MachinesRpcHandlers } from "../server/src/machines-rpc.ts";
import { MachinesState } from "../server/src/machines-state.ts";

const machine: Machine = {
  name: "node-a",
  arch: "amd64",
  cordoned: false,
  cpuCores: 4,
  created: "",
  internalIp: null,
  kernelVersion: "",
  kubeletVersion: "",
  memoryBytes: 8000,
  os: "linux",
  podCapacity: 100,
  ready: true,
  roles: [],
  conditions: [],
};

const points = {
  cpu: [{ at: 1_700_000_000_000, value: 1.5 }],
  memory: [{ at: 1_700_000_000_000, value: 4000 }],
  disk: [{ at: 1_700_000_000_000, value: 67 }],
} satisfies Record<string, readonly SeriesPoint[]>;

type Family = keyof typeof points;
const family = (promql: string): Family => {
  if (promql.includes("container_cpu_usage_seconds_total")) {
    return "cpu";
  }
  if (promql.includes("container_memory_working_set_bytes")) {
    return "memory";
  }
  if (promql.includes("kubelet_volume_stats_available_bytes")) {
    return "disk";
  }
  return assert.fail(`Unexpected query: ${promql}`);
};

const runLoad = (options: {
  readonly capacity?: Machine;
  readonly cpu?: number;
  readonly diskMissing?: boolean;
  readonly diskRangeFails?: boolean;
  readonly name?: string;
}) => {
  const calls: string[] = [];
  let queriedAt: number | undefined;
  const state = Layer.succeed(
    MachinesState,
    MachinesState.of({
      machines: Effect.succeed({
        lastUpdatedAt: null,
        machines: [options.capacity ?? machine],
        since: null,
        status: "live",
        usage: [],
        usageIssues: [],
        usageLastUpdatedAt: null,
        usageTrend: {
          cpu: [],
          memory: [],
          cpuStale: false,
          memoryStale: false,
        },
        usageUnavailable: false,
      }),
      machineChanges: Stream.empty,
      podChanges: () => Stream.empty,
      allPodChanges: Stream.empty,
      podDetailChanges: () => Stream.empty,
      podsOnMachine: () => Effect.succeed([]),
    })
  );
  const vm = Layer.succeed(
    VictoriaMetrics,
    VictoriaMetrics.of({
      queryInstant: ({ promql }) => {
        const key = family(promql);
        calls.push(`instant:${key}`);
        if (key === "cpu") {
          return Effect.succeed(options.cpu ?? 2);
        }
        if (key === "memory") {
          return Effect.succeed(4000);
        }
        return Effect.succeed(options.diskMissing ? null : 67);
      },
      queryInstantLabeled: () => Effect.die("Unexpected labeled query"),
      querySeries: ({ promql, startSeconds, endSeconds, stepSeconds }) => {
        const key = family(promql);
        calls.push(`range:${key}`);
        queriedAt = endSeconds * 1000;
        assert.equal(endSeconds - startSeconds, 86_400);
        assert.equal(stepSeconds, 300);
        return key === "disk" && options.diskRangeFails
          ? Effect.fail(metricsError("query", "fake failure"))
          : Effect.succeed(points[key]);
      },
      querySeriesLabeled: () => Effect.succeed([]),
    })
  );
  const handlers = MachinesRpcHandlers.pipe(
    Layer.provide(Layer.merge(state, vm))
  );
  return Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(MachinesRpcs);
    const result = yield* Effect.exit(
      client.GetMachineLoad({ machine: options.name ?? "node-a" })
    );
    return { calls, result, queriedAt };
  }).pipe(Effect.provide(handlers), Effect.scoped);
};

it.effect(
  "retains CPU and memory readings and histories when disk instant has no samples",
  () =>
    Effect.gen(function* () {
      const { calls, result, queriedAt } = yield* runLoad({
        diskMissing: true,
      });
      assert.equal(result._tag, "Success");
      if (result._tag !== "Success") {
        return;
      }
      assert.deepEqual(result.value, {
        queriedAt,
        cpu: { _tag: "ok", value: 50 },
        memory: { _tag: "ok", value: 50 },
        disk: { _tag: "no-samples" },
        cpuHistory: { _tag: "ok", points: points.cpu },
        memoryHistory: { _tag: "ok", points: points.memory },
        diskHistory: { _tag: "ok", points: points.disk },
      });
      assert.equal(calls.length, 6);
    })
);

it.effect(
  "keeps disk instant and sibling histories when disk range fails",
  () =>
    Effect.gen(function* () {
      const { result, queriedAt } = yield* runLoad({ diskRangeFails: true });
      assert.equal(result._tag, "Success");
      if (result._tag !== "Success") {
        return;
      }
      assert.deepEqual(result.value, {
        queriedAt,
        cpu: { _tag: "ok", value: 50 },
        memory: { _tag: "ok", value: 50 },
        disk: { _tag: "ok", value: 67 },
        cpuHistory: { _tag: "ok", points: points.cpu },
        memoryHistory: { _tag: "ok", points: points.memory },
        diskHistory: { _tag: "failed" },
      });
    })
);

it.effect("preserves zero and over-capacity CPU percentages", () =>
  Effect.gen(function* () {
    for (const [cpu, expected] of [
      [0, 0],
      [5, 125],
    ] as const) {
      const { result } = yield* runLoad({ cpu });
      assert.equal(result._tag, "Success");
      if (result._tag === "Success") {
        assert.deepEqual(result.value.cpu, { _tag: "ok", value: expected });
        assert.deepEqual(result.value.memory, { _tag: "ok", value: 50 });
      }
    }
  })
);

it.effect(
  "fails readings with invalid capacities without losing histories or disk",
  () =>
    Effect.gen(function* () {
      const { result } = yield* runLoad({
        capacity: { ...machine, cpuCores: 0, memoryBytes: -1 },
      });
      assert.equal(result._tag, "Success");
      if (result._tag !== "Success") {
        return;
      }
      assert.deepEqual(result.value.cpu, { _tag: "failed" });
      assert.deepEqual(result.value.memory, { _tag: "failed" });
      assert.deepEqual(result.value.disk, { _tag: "ok", value: 67 });
      assert.deepEqual(result.value.cpuHistory, {
        _tag: "ok",
        points: points.cpu,
      });
      assert.deepEqual(result.value.memoryHistory, {
        _tag: "ok",
        points: points.memory,
      });
    })
);

it.effect("rejects unknown machines before making any metrics calls", () =>
  Effect.gen(function* () {
    const { calls, result } = yield* runLoad({ name: "unknown" });
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") {
      const error = yield* Effect.flip(Effect.failCause(result.cause));
      assert.equal(error._tag, "MachineHistoryError");
      assert.equal(error.machine, "unknown");
    }
    assert.deepEqual(calls, []);
  })
);
