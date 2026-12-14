import { it } from "@effect/vitest";
import type { MachineUsage, MachineUsageIssue } from "@homelab/api/machines";
import type { Machine } from "@homelab/domain/machine";
import { KubernetesFake } from "@homelab/k8s/fake";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { metricsError } from "@homelab/victoriametrics/errors";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Effect, Layer, Option, PubSub, Ref, Stream } from "effect";
import { assert } from "vitest";

import { MachinesState } from "../server/src/machines-state.ts";
import { collectUsageOnce } from "../server/src/machines-usage.ts";

const expectSome = <A>(option: Option.Option<A>): Effect.Effect<A, string> =>
  Option.match(option, {
    onNone: () => Effect.fail("expected Some from the stream"),
    onSome: (value) => Effect.succeed(value),
  });

it.live("the finite fixture replay stays live instead of reconnecting", () =>
  Effect.gen(function* () {
    const kubernetes = yield* Kubernetes;
    const statuses: string[] = [];
    const result = yield* Effect.race(
      Effect.as(
        Stream.runDrain(
          kubernetes.watchNodes({
            onStatus: (status) => Effect.sync(() => statuses.push(status._tag)),
          })
        ),
        "completed"
      ),
      Effect.as(Effect.sleep("10 millis"), "still-open")
    );
    assert.equal(result, "still-open");
    assert.deepEqual(statuses, ["live"]);
  }).pipe(Effect.provide(KubernetesFake))
);

it.effect("a paused sliding subscriber resumes at the latest whole state", () =>
  Effect.gen(function* () {
    const bus = yield* PubSub.sliding<number>(1);
    const subscription = yield* PubSub.subscribe(bus);
    yield* PubSub.publish(bus, 1);
    yield* PubSub.publish(bus, 2);
    yield* PubSub.publish(bus, 3);
    const next = yield* Stream.fromSubscription(subscription).pipe(
      Stream.runHead
    );
    assert.deepEqual(next, Option.some(3));
  }).pipe(Effect.scoped)
);

it.effect(
  "a failed usage poll preserves readings and their last-success time",
  () =>
    Effect.gen(function* () {
      const savedUsage: readonly MachineUsage[] = [
        { cpuPercent: 42, name: "node-a" },
      ];
      const savedIssues: readonly MachineUsageIssue[] = [];
      const machinesRef = yield* Ref.make<ReadonlyMap<string, Machine>>(
        new Map()
      );
      const usageRef = yield* Ref.make(savedUsage);
      const usageIssuesRef = yield* Ref.make(savedIssues);
      const usageUnavailableRef = yield* Ref.make(false);
      const usageUpdateRef = yield* Ref.make<string | null>(
        "2026-12-13T10:00:00Z"
      );
      const result = yield* Effect.exit(
        collectUsageOnce(
          () => Effect.fail(metricsError("query", "fixture failure")),
          {
            machinesRef,
            usageIssuesRef,
            usageRef,
            usageUnavailableRef,
            usageUpdateRef,
          }
        )
      );
      assert.equal(result._tag, "Failure");
      yield* Ref.set(usageUnavailableRef, true);
      assert.deepEqual(yield* Ref.get(usageRef), savedUsage);
      assert.deepEqual(yield* Ref.get(usageIssuesRef), savedIssues);
      assert.equal(yield* Ref.get(usageUpdateRef), "2026-12-13T10:00:00Z");
      assert.equal(yield* Ref.get(usageUnavailableRef), true);
    })
);

it.effect("one metrics poll serves one or ten machine subscribers", () =>
  Effect.gen(function* () {
    for (const subscriberCount of [1, 10]) {
      let instantPolls = 0;
      let rangePolls = 0;
      const metrics = Layer.succeed(
        VictoriaMetrics,
        VictoriaMetrics.of({
          queryInstant: () => Effect.succeed(null),
          queryInstantLabeled: () =>
            Effect.sync(() => {
              instantPolls += 1;
              return [];
            }),
          querySeries: () =>
            Effect.sync(() => {
              rangePolls += 1;
              return [];
            }),
          querySeriesLabeled: () => Effect.succeed([]),
        })
      );
      const layer = MachinesState.layer.pipe(
        Layer.provide(Layer.mergeAll(KubernetesFake, metrics))
      );
      yield* Effect.gen(function* () {
        const state = yield* MachinesState;
        const snapshots = yield* Effect.forEach(
          Array.from({ length: subscriberCount }),
          () => state.machineChanges.pipe(Stream.runHead),
          { concurrency: "unbounded" }
        );
        for (const snapshot of snapshots) {
          yield* expectSome(snapshot);
        }
        yield* Effect.yieldNow;
        assert.equal(instantPolls, 3);
        assert.equal(rangePolls, 2);
      }).pipe(Effect.provide(layer), Effect.scoped);
    }
  })
);
