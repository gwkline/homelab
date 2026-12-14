import { it } from "@effect/vitest";
import type { NodeEvent } from "@homelab/k8s/errors";
import { machineFixture } from "@homelab/k8s/fake";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { ReconnectHooks } from "@homelab/k8s/reconnect";
import type { KindSpec } from "@homelab/k8s/registry";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import type { Cause } from "effect";
import {
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Ref,
  Stream,
} from "effect";
import { assert } from "vitest";

import { MachinesState } from "../server/src/machines-state.ts";

const expectSome = <A>(option: Option.Option<A>): Effect.Effect<A, string> =>
  Option.match(option, {
    onNone: () => Effect.fail("expected Some from the stream"),
    onSome: (value) => Effect.succeed(value),
  });

it.live(
  "the shared machine feed bounds lag and reconnects from current state",
  () =>
    Effect.gen(function* () {
      const nodeQueue = yield* Ref.make<Queue.Queue<
        NodeEvent,
        Cause.Done
      > | null>(null);
      const opened = yield* Deferred.make<null>();
      let instantPolls = 0;
      let rangePolls = 0;
      const kubernetes = Layer.succeed(Kubernetes)(
        Kubernetes.of({
          watchKind: <A>(_spec: KindSpec<A>) => Stream.empty,
          watchNodes: (hooks?: ReconnectHooks) =>
            Stream.callback<NodeEvent>((queue) =>
              Effect.gen(function* () {
                if (hooks?.onStatus) {
                  yield* hooks.onStatus({ _tag: "live" });
                }
                yield* Ref.set(nodeQueue, queue);
                yield* Deferred.succeed(opened, null);
              })
            ),
          watchPods: (_hooks?: ReconnectHooks) => Stream.never,
        })
      );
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
        Layer.provide(Layer.mergeAll(kubernetes, metrics))
      );
      yield* Effect.provide(
        Effect.gen(function* () {
          const firstRead = yield* Deferred.make<null>();
          const releaseSlow = yield* Deferred.make<null>();
          const fastLatest = yield* Ref.make<string | null>(null);
          const slowLatest = yield* Ref.make<string | null>(null);
          const fastCount = yield* Ref.make(0);
          const slowCount = yield* Ref.make(0);
          const state = yield* MachinesState;
          yield* Effect.forkScoped(
            state.machineChanges.pipe(
              Stream.runForEach((watch) =>
                Effect.andThen(
                  Ref.update(fastCount, (count) => count + 1),
                  Ref.set(fastLatest, watch.machines.at(-1)?.name ?? null)
                )
              )
            )
          );
          const slowSubscriber = yield* Effect.forkScoped(
            state.machineChanges.pipe(
              Stream.runForEach((watch) =>
                Effect.gen(function* () {
                  yield* Ref.update(slowCount, (count) => count + 1);
                  yield* Ref.set(
                    slowLatest,
                    watch.machines.at(-1)?.name ?? null
                  );
                  if ((yield* Ref.get(slowLatest)) === null) {
                    yield* Deferred.succeed(firstRead, null);
                    yield* Deferred.await(releaseSlow);
                  }
                })
              )
            )
          );
          yield* Deferred.await(opened);
          yield* Deferred.await(firstRead);

          const total = 512;
          const queue = yield* Ref.get(nodeQueue);
          if (queue === null) {
            return yield* Effect.fail("node watch queue was not opened");
          }
          for (let index = 0; index < total; index += 1) {
            yield* Queue.offer(queue, {
              type: "SYNC",
              values: [machineFixture(`snapshot-${index}`, true)],
            });
          }
          const latest = `snapshot-${total - 1}`;
          const waitForLatest = (): Effect.Effect<void> =>
            Effect.flatMap(state.machines, (watch) =>
              watch.machines[0]?.name === latest
                ? Effect.void
                : Effect.andThen(Effect.sleep("1 millis"), waitForLatest())
            );
          yield* Effect.timeout(waitForLatest(), "5 seconds");
          const waitForFastLatest = (): Effect.Effect<void> =>
            Effect.flatMap(Ref.get(fastLatest), (name) =>
              name === latest
                ? Effect.void
                : Effect.andThen(Effect.sleep("1 millis"), waitForFastLatest())
            );
          yield* Effect.timeout(waitForFastLatest(), "5 seconds");
          assert.equal(yield* Ref.get(fastLatest), latest);
          const observedFast = yield* Ref.get(fastCount);
          assert.equal(observedFast > 1, true);
          assert.equal(yield* Ref.get(slowLatest), null);
          assert.equal(yield* Ref.get(slowCount), 1);

          yield* Deferred.succeed(releaseSlow, null);
          const waitForSlowLatest = (): Effect.Effect<void> =>
            Effect.flatMap(Ref.get(slowLatest), (name) =>
              name === latest
                ? Effect.void
                : Effect.andThen(Effect.sleep("1 millis"), waitForSlowLatest())
            );
          yield* Effect.timeout(waitForSlowLatest(), "5 seconds");
          yield* Fiber.interrupt(slowSubscriber);
          assert.equal(yield* Ref.get(slowCount), 2);
          const resumed = yield* state.machineChanges.pipe(Stream.runHead);
          const current = yield* expectSome(resumed);
          assert.equal(current.machines[0]?.name, latest);
          const noExtra = yield* Effect.timeoutOption(
            state.machineChanges.pipe(Stream.drop(1), Stream.runHead),
            "20 millis"
          );
          assert.equal(Option.isNone(noExtra), true);
          assert.equal(instantPolls, 3);
          assert.equal(rangePolls, 2);
        }),
        layer
      ).pipe(Effect.scoped);
    })
);
