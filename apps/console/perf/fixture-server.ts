// Isolated performance fixture entry. It serves a deterministic 10k-machine
// watch through the same server and RPC stream as production without wiring a
// fixture switch into the production entry.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { NodeEvent, PodEvent, ResourceEvent } from "@homelab/k8s/errors";
import { machineFixture } from "@homelab/k8s/fake";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { ReconnectHooks } from "@homelab/k8s/reconnect";
import type { KindSpec } from "@homelab/k8s/registry";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { Config, Effect, FileSystem, Layer, Schedule, Stream } from "effect";

import { consoleServer } from "../server/src/server.ts";

const live = <A, E>(
  hooks: ReconnectHooks | undefined,
  stream: Stream.Stream<A, E>
): Stream.Stream<A, E> =>
  hooks?.onStatus === undefined
    ? Stream.concat(stream, Stream.never)
    : Stream.unwrap(
        Effect.andThen(
          hooks.onStatus({ _tag: "live" }),
          Effect.succeed(Stream.concat(stream, Stream.never))
        )
      );

const fixtureServer = (
  values: readonly ReturnType<typeof machineFixture>[]
) => {
  const kubernetes = Layer.succeed(Kubernetes)(
    Kubernetes.of({
      watchKind: <A>(_spec: KindSpec<A>, hooks?: ReconnectHooks) =>
        live<ResourceEvent<A>, never>(
          hooks,
          Stream.succeed<ResourceEvent<A>>({ type: "SYNC", values: [] })
        ),
      watchNodes: (hooks) =>
        live<NodeEvent, never>(hooks, Stream.succeed({ type: "SYNC", values })),
      watchPods: (hooks) =>
        live<PodEvent, never>(
          hooks,
          Stream.succeed({ type: "SYNC", values: [] })
        ),
    })
  );

  return Layer.launch(consoleServer(kubernetes, VictoriaMetricsFake));
};

NodeRuntime.runMain(
  Effect.gen(function* () {
    const heapReport = yield* Config.String("CONSOLE_HEAP_REPORT").pipe(
      Config.withDefault("")
    );
    const rows = yield* Config.String("CONSOLE_PERF_ROWS").pipe(
      Config.withDefault("10000")
    );
    const values = Array.from({ length: Number(rows) }, (_, index) =>
      machineFixture(`agent-${index}`, true)
    );
    return yield* Effect.scoped(
      Effect.gen(function* () {
        let heapPeak = process.memoryUsage().heapUsed;
        if (heapReport !== "") {
          yield* Effect.forkScoped(
            Effect.repeat(
              Effect.sync(() => {
                heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
              }),
              Schedule.spaced("10 millis")
            )
          );
          const fs = yield* FileSystem.FileSystem;
          yield* Effect.addFinalizer(() =>
            Effect.orDie(fs.writeFileString(heapReport, `${heapPeak}\n`))
          );
        }
        return yield* fixtureServer(values);
      })
    );
  }).pipe(Effect.provide(NodeServices.layer))
);
