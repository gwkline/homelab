import { it } from "@effect/vitest";
import { MachinesRpcs } from "@homelab/api/machines";
import { PodLogsRpcs } from "@homelab/api/pod-logs";
import {
  KubernetesFake,
  KubernetesLogsDenied,
  KubernetesPodsDenied,
} from "@homelab/k8s/fake";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { Effect, Layer, Option, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { assert } from "vitest";

import { MachinesRpcHandlers } from "../server/src/machines-rpc.ts";
import { MachinesState } from "../server/src/machines-state.ts";
import { PodLogsRpcHandlers } from "../server/src/pod-logs-rpc.ts";

it.effect(
  "WatchPod serves shared folded details to subscribers without opening another watch",
  () => {
    let podWatchOpens = 0;
    const countedKubernetes = Layer.effect(
      Kubernetes,
      Effect.map(Kubernetes, (upstream) =>
        Kubernetes.of({
          ...upstream,
          watchPods: (hooks) => {
            podWatchOpens += 1;
            return upstream.watchPods(hooks).pipe(
              Stream.mapAccum(
                () => false,
                (modified, event) => {
                  if (!modified && event.type === "SYNC") {
                    const pod = event.values.find(
                      (candidate) =>
                        candidate.namespace === "sandbox" &&
                        candidate.name === "mixed-ready"
                    );
                    if (pod !== undefined) {
                      const updated = {
                        ...pod,
                        containers: pod.containers.map((container, index) =>
                          index === 0
                            ? { ...container, restarts: 7 }
                            : container
                        ),
                      };
                      return [
                        true,
                        [event, { type: "MODIFIED", value: updated }] as const,
                      ] as const;
                    }
                  }
                  return [modified, [event] as const] as const;
                }
              )
            );
          },
        })
      )
    ).pipe(Layer.provide(KubernetesFake));
    const deps = Layer.mergeAll(countedKubernetes, VictoriaMetricsFake);
    const state = MachinesState.layer.pipe(Layer.provide(deps));
    const handlers = Layer.mergeAll(
      MachinesRpcHandlers,
      PodLogsRpcHandlers
    ).pipe(Layer.provide(Layer.mergeAll(state, deps)));

    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(MachinesRpcs);
      const read = (namespace: string, name: string, availability: string) =>
        client.WatchPod({ namespace, name }).pipe(
          Stream.filter(
            (watch) =>
              watch.availability === availability &&
              (availability !== "found" ||
                watch.pod?.containers[0]?.restarts === 7)
          ),
          Stream.runHead,
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail("pod detail missing"),
              onSome: Effect.succeed,
            })
          )
        );
      const [first, second] = yield* Effect.all(
        [
          read("sandbox", "mixed-ready", "found"),
          read("sandbox", "mixed-ready", "found"),
        ],
        {
          concurrency: 2,
        }
      );
      assert.equal(first.pod?.namespace, "sandbox");
      assert.equal(first.pod?.name, "mixed-ready");
      assert.equal(second.pod?.name, "mixed-ready");
      assert.equal(first.pod?.containers.length, 2);
      assert.equal(first.pod?.containers[0]?.restarts, 7);
      assert.equal(first.pod?.containers[0]?.ready, false);
      assert.equal(first.pod?.containers[1]?.ready, true);
      assert.equal(first.pod?.owners[0]?.kind, "Job");
      assert.equal(podWatchOpens, 1);

      const missing = yield* read("missing", "not-there", "missing");
      assert.equal(missing.pod, null);
      assert.equal(missing.status, "live");
      const pods = yield* client.WatchPods().pipe(Stream.runHead);
      assert.isTrue(Option.isSome(pods));
      if (Option.isSome(pods)) {
        assert.isAtLeast(pods.value.pods.length, 1);
        assert.notProperty(pods.value.pods[0], "containers");
        assert.notProperty(pods.value.pods[0], "labels");
      }
      const machines = yield* client.WatchMachines().pipe(Stream.runHead);
      assert.isTrue(Option.isSome(machines));
      if (Option.isSome(machines)) {
        assert.notProperty(machines.value, "pods");
      }
      assert.equal(podWatchOpens, 1);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  }
);

it.effect(
  "WatchPod reports unavailable while the shared pod watch is denied",
  () => {
    const deps = Layer.mergeAll(KubernetesPodsDenied, VictoriaMetricsFake);
    const state = MachinesState.layer.pipe(Layer.provide(deps));
    const handlers = Layer.mergeAll(
      MachinesRpcHandlers,
      PodLogsRpcHandlers
    ).pipe(Layer.provide(Layer.mergeAll(state, deps)));
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(MachinesRpcs);
      const result = yield* client
        .WatchPod({ namespace: "sandbox", name: "unknown" })
        .pipe(
          Stream.filter((watch) => watch.availability === "unavailable"),
          Stream.runHead,
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail("expected denied pod detail"),
              onSome: Effect.succeed,
            })
          )
        );
      assert.equal(result.pod, null);
      assert.equal(result.status, "permission-denied");
      assert.equal(result.lastUpdatedAt, null);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  }
);

it.effect(
  "WatchPodLogs binds reads to the live Pod and container identity",
  () => {
    const deps = Layer.mergeAll(KubernetesFake, VictoriaMetricsFake);
    const state = MachinesState.layer.pipe(Layer.provide(deps));
    const handlers = Layer.mergeAll(
      MachinesRpcHandlers,
      PodLogsRpcHandlers
    ).pipe(Layer.provide(Layer.mergeAll(state, deps)));
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(MachinesRpcs);
      const logsClient = yield* RpcTest.makeClient(PodLogsRpcs);
      const pod = yield* client
        .WatchPod({ namespace: "sandbox", name: "crashy" })
        .pipe(
          Stream.filter((watch) => watch.availability === "found"),
          Stream.runHead,
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail("missing synthetic Pod"),
              onSome: Effect.succeed,
            })
          )
        );
      assert.equal(pod.status, "live");
      assert.equal(pod.pod?.containers[0]?.name, "main");
      assert.equal(pod.pod?.containers[0]?.restarts, 4);
      const base = {
        container: "main",
        containerRestarts: 4,
        follow: false,
        name: "crashy",
        namespace: "sandbox",
        podUid: pod.pod?.uid ?? "",
        previous: false,
        tailLines: 50,
      };
      const read = (input: typeof base) =>
        logsClient.WatchPodLogs(input).pipe(
          Stream.runHead,
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail("missing log status"),
              onSome: Effect.succeed,
            })
          )
        );
      const current = yield* read(base);
      assert.equal(current.status, "live");
      assert.equal(current.podUid, pod.pod?.uid);
      assert.equal(current.lines[0]?.line, "synthetic container message 1");

      const sameNameReplacement = yield* read({
        ...base,
        podUid: "replacement-uid",
      });
      assert.equal(sameNameReplacement.status, "unavailable");
      assert.deepEqual(sameNameReplacement.lines, []);

      const differentContainer = yield* read({
        ...base,
        container: "not-observed",
      });
      assert.equal(differentContainer.status, "unavailable");

      const restartedContainer = yield* read({
        ...base,
        containerRestarts: 3,
      });
      assert.equal(restartedContainer.status, "unavailable");

      const missingPrevious = yield* read({ ...base, previous: true });
      assert.equal(missingPrevious.status, "previous-missing");
      assert.deepEqual(missingPrevious.lines, []);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  }
);

it.effect(
  "WatchPodLogs reports source denial without exposing response text",
  () => {
    const deps = Layer.mergeAll(KubernetesLogsDenied, VictoriaMetricsFake);
    const state = MachinesState.layer.pipe(Layer.provide(deps));
    const handlers = Layer.mergeAll(
      MachinesRpcHandlers,
      PodLogsRpcHandlers
    ).pipe(Layer.provide(Layer.mergeAll(state, deps)));
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(PodLogsRpcs);
      const result = yield* client
        .WatchPodLogs({
          container: "main",
          containerRestarts: 4,
          follow: false,
          name: "crashy",
          namespace: "sandbox",
          podUid: "sandbox-crashy-uid",
          previous: false,
          tailLines: 50,
        })
        .pipe(
          Stream.runHead,
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail("missing denial status"),
              onSome: Effect.succeed,
            })
          )
        );
      assert.equal(result.status, "denied");
      assert.deepEqual(result.lines, []);
    }).pipe(Effect.provide(handlers), Effect.scoped);
  }
);
