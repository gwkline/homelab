import { it } from "@effect/vitest";
import type { NodeEvent, PodEvent } from "@homelab/k8s/errors";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { ReconnectHooks } from "@homelab/k8s/reconnect";
import type { KindSpec } from "@homelab/k8s/registry";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { Deferred, Effect, Layer, Ref, Stream } from "effect";
import { assert } from "vitest";

import { MachinesState } from "../server/src/machines-state.ts";

it.live("closing the server scope cancels open Kubernetes watch requests", () =>
  Effect.gen(function* () {
    const opened = yield* Deferred.make<null>();
    const canceled = yield* Deferred.make<null>();
    const openCount = yield* Ref.make(0);
    const cancelCount = yield* Ref.make(0);
    const onOpen = Effect.gen(function* () {
      const count = yield* Ref.updateAndGet(openCount, (value) => value + 1);
      if (count === 2) {
        yield* Deferred.succeed(opened, null);
      }
    });
    const onCancel = Effect.gen(function* () {
      const count = yield* Ref.updateAndGet(cancelCount, (value) => value + 1);
      if (count === 2) {
        yield* Deferred.succeed(canceled, null);
      }
    });
    const watch = <A>() =>
      Stream.callback<A>(() => Effect.acquireRelease(onOpen, () => onCancel));
    const kubernetes = Layer.succeed(Kubernetes)(
      Kubernetes.of({
        watchKind: <A>(_spec: KindSpec<A>) => Stream.empty,
        watchNodes: (hooks?: ReconnectHooks) =>
          Stream.unwrap(
            Effect.andThen(
              hooks?.onStatus ? hooks.onStatus({ _tag: "live" }) : Effect.void,
              Effect.succeed(watch<NodeEvent>())
            )
          ),
        watchPods: (hooks?: ReconnectHooks) =>
          Stream.unwrap(
            Effect.andThen(
              hooks?.onStatus ? hooks.onStatus({ _tag: "live" }) : Effect.void,
              Effect.succeed(watch<PodEvent>())
            )
          ),
      })
    );
    const layer = MachinesState.layer.pipe(
      Layer.provide(Layer.mergeAll(kubernetes, VictoriaMetricsFake))
    );
    const server = Effect.gen(function* () {
      yield* MachinesState;
      yield* Deferred.await(opened);
      assert.equal(yield* Ref.get(openCount), 2);
      // This guards false positives: both requests are demonstrably open
      // before closing the server scope.
      assert.equal(yield* Ref.get(cancelCount), 0);
    }).pipe(Effect.provide(layer), Effect.scoped);

    yield* server;
    yield* Deferred.await(canceled);
    assert.equal(yield* Ref.get(cancelCount), 2);
    assert.equal(yield* Ref.get(openCount), 2);
    yield* Effect.yieldNow;
    assert.equal(yield* Ref.get(openCount), 2);
  })
);
