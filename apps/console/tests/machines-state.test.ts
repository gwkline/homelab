// The fold is the panel's one copy of Kubernetes state; these tests pin
// its contract: SYNC replaces everything (and keeps every pod per
// machine), single events upsert or remove, and rows never bleed across
// machines.
import { it } from "@effect/vitest";
import { KubernetesFake } from "@homelab/k8s/fake";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { ReconnectHooks } from "@homelab/k8s/reconnect";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { Effect, Layer, Option, Stream } from "effect";
import { assert } from "vitest";

import { MachinesState } from "../server/src/machines-state.ts";

// Stream.runHead answers in an Option; a test that needs the value
// fails through the Effect error channel on None instead of silently
// skipping its assertions.
const expectSome = <A>(option: Option.Option<A>): Effect.Effect<A, string> =>
  Option.match(option, {
    onNone: () => Effect.fail("expected Some from the stream"),
    onSome: (value) => Effect.succeed(value),
  });

// The service-level facts: one fold over the fake boundaries answers
// with whole envelopes — live status from the boundary script, pods
// grouped at read time, and usage merged from the grouped metrics
// query against the fold's own capacities.
it.effect("the fold publishes live envelopes with merged usage", () =>
  Effect.gen(function* () {
    const state = yield* MachinesState;
    // Both waits are publish-driven, not clock-driven: the envelope
    // arrives when the boundary script and the usage poll publish.
    const live = yield* state.machineChanges.pipe(
      Stream.filter((watch) => watch.status === "live"),
      Stream.runHead
    );
    const liveWatch = yield* expectSome(live);
    assert.equal(liveWatch.status, "live");

    const withUsage = yield* state.machineChanges.pipe(
      Stream.filter((watch) => watch.usage.length > 0),
      Stream.runHead
    );
    const watch = yield* expectSome(withUsage);
    assert.deepEqual(watch.usageUnavailable, false);
    // The fixture is a believable cluster: five machines, each with the
    // readings its own metrics can answer, none clamped, none over
    // capacity.
    assert.deepEqual(watch.machines.map((entry) => entry.name).toSorted(), [
      "agent-1",
      "agent-2",
      "agent-3",
      "build-1",
      "server",
    ]);
    assert.deepEqual(watch.usageIssues, []);
    for (const entry of watch.usage) {
      for (const percent of [
        entry.cpuPercent,
        entry.diskPercent,
        entry.memoryPercent,
      ]) {
        if (percent !== undefined) {
          assert.deepEqual(percent <= 100, true);
        }
      }
    }
    // agent-3 has no PersistentVolumeClaim: kubelet_volume_stats never
    // answers for it, so its disk reading is absent — and only that one.
    const agent3 = watch.usage.find((entry) => entry.name === "agent-3");
    assert.deepEqual(agent3?.cpuPercent !== undefined, true);
    assert.deepEqual(agent3?.memoryPercent !== undefined, true);
    assert.deepEqual(agent3?.diskPercent === undefined, true);
    // The builder's disk is filling toward the eviction threshold.
    const builder = watch.usage.find((entry) => entry.name === "build-1");
    assert.deepEqual(
      builder !== undefined &&
        builder.diskPercent !== undefined &&
        builder.diskPercent > 85,
      true
    );

    const first = yield* Stream.runHead(state.podChanges("server"));
    const pods = yield* expectSome(first);
    assert.deepEqual(pods.pods.map((entry) => entry.name).toSorted(), [
      "knowledge-retrieval",
      "panel",
    ]);
    assert.deepEqual(pods.status, "live");

    const allPods = yield* expectSome(
      yield* Stream.runHead(state.allPodChanges)
    );
    assert.deepEqual(
      allPods.pods
        .filter((entry) => entry.name === "panel")
        .map((entry) => entry.namespace)
        .toSorted(),
      ["agents", "sandbox"]
    );
    assert.deepEqual(
      allPods.pods.find(
        (entry) => entry.name === "panel" && entry.namespace === "sandbox"
      )?.nodeName,
      null
    );
  }).pipe(
    Effect.provide(
      MachinesState.layer.pipe(
        Layer.provide(Layer.mergeAll(KubernetesFake, VictoriaMetricsFake))
      )
    )
  )
);

// The fake's first readings, as a list gives them before any watch confirms.
const ListedOnly = Layer.effect(
  Kubernetes,
  Effect.map(Kubernetes, (fake) =>
    Kubernetes.of({
      ...fake,
      watchNodes: () =>
        fake.watchNodes().pipe(
          Stream.take(1),
          Stream.map((event) => ({ ...event, unconfirmed: true as const })),
          Stream.concat(Stream.never)
        ),
      watchPods: () =>
        fake.watchPods().pipe(
          Stream.take(1),
          Stream.map((event) => ({ ...event, unconfirmed: true as const })),
          Stream.concat(Stream.never)
        ),
    })
  )
).pipe(Layer.provide(KubernetesFake));

it.effect("listed machines and pods show without reading live", () =>
  Effect.gen(function* () {
    const state = yield* MachinesState;
    const machines = yield* expectSome(
      yield* state.machineChanges.pipe(
        Stream.filter((watch) => watch.machines.length > 0),
        Stream.runHead
      )
    );
    assert.strictEqual(machines.status, "unconfirmed");
    const pods = yield* expectSome(
      yield* state.allPodChanges.pipe(
        Stream.filter((watch) => watch.pods.length > 0),
        Stream.runHead
      )
    );
    assert.strictEqual(pods.status, "unconfirmed");
  }).pipe(
    Effect.provide(
      MachinesState.layer.pipe(
        Layer.provide(Layer.mergeAll(ListedOnly, VictoriaMetricsFake))
      )
    )
  )
);

// A watch that reports live before it has sent any rows.
const RowsPending = Layer.effect(
  Kubernetes,
  Effect.map(Kubernetes, (fake) => {
    const pending = (hooks?: ReconnectHooks) =>
      Stream.unwrap(
        Effect.as(
          hooks?.onStatus?.({ _tag: "live" }) ?? Effect.void,
          Stream.never
        )
      );
    return Kubernetes.of({
      ...fake,
      watchNodes: pending,
      watchPods: pending,
    });
  })
).pipe(Layer.provide(KubernetesFake));

it.effect("neither machines nor pods read live before any rows", () =>
  Effect.gen(function* () {
    const state = yield* MachinesState;
    const machines = yield* expectSome(
      yield* Stream.runHead(state.machineChanges)
    );
    const pods = yield* expectSome(yield* Stream.runHead(state.allPodChanges));
    assert.deepEqual(
      [machines.status, pods.status],
      ["reconnecting", "reconnecting"]
    );
  }).pipe(
    Effect.provide(
      MachinesState.layer.pipe(
        Layer.provide(Layer.mergeAll(RowsPending, VictoriaMetricsFake))
      )
    )
  )
);
