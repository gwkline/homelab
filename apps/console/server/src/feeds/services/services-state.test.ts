import { it } from "@effect/vitest";
import { KubernetesError } from "@homelab/k8s/errors";
import type { ResourceEvent } from "@homelab/k8s/errors";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import type { ReconnectHooks, ReconnectStatus } from "@homelab/k8s/reconnect";
import type { KindSpec } from "@homelab/k8s/registry";
import { Effect, Layer, Stream } from "effect";
import { assert } from "vitest";

import { ServicesState } from "./services-state.ts";

const stamp = "2026-12-10T09:00:00Z";

const serviceJson = (
  name: string,
  namespace: string,
  selector: Readonly<Record<string, string>>
): unknown => ({
  metadata: { creationTimestamp: stamp, name, namespace },
  spec: {
    clusterIP: "10.43.0.2",
    ports: [{ name: "http", port: 80, targetPort: 8080 }],
    selector,
    type: "ClusterIP",
  },
  status: { loadBalancer: { ingress: [] } },
});

const ingressJson = (name: string, serviceName: string): unknown => ({
  metadata: { creationTimestamp: stamp, name, namespace: "agents" },
  spec: {
    ingressClassName: "tailscale",
    rules: [
      {
        host: name,
        http: {
          paths: [
            {
              backend: { service: { name: serviceName, port: { number: 80 } } },
              path: "/",
              pathType: "Prefix",
            },
          ],
        },
      },
    ],
    tls: [{ hosts: [name] }],
  },
  status: {
    loadBalancer: { ingress: [{ hostname: `${name}.tailtest.example` }] },
  },
});

const podJson = (
  name: string,
  namespace: string,
  labels: Readonly<Record<string, string>>
): unknown => ({
  metadata: { creationTimestamp: stamp, labels, name, namespace },
  spec: {
    containers: [{ image: "example", name: "main" }],
    nodeName: "server",
  },
  status: {
    containerStatuses: [
      {
        name: "main",
        ready: true,
        restartCount: 0,
        state: { running: { startedAt: stamp } },
      },
    ],
    phase: "Running",
  },
});

const services = [
  serviceJson("console", "agents", { app: "console" }),
  serviceJson("knowledge", "agents", { app: "knowledge" }),
  serviceJson("ghost", "agents", { app: "ghost" }),
  serviceJson("external", "agents", {}),
];
const ingresses = [
  ingressJson("console", "console"),
  ingressJson("knowledge", "knowledge"),
];
const pods = [
  podJson("console", "agents", { app: "console" }),
  podJson("console-worker", "agents", { app: "console", tier: "worker" }),
  podJson("knowledge", "agents", { app: "knowledge" }),
  podJson("stray", "sandbox", { app: "console" }),
];

const report = (
  hooks: ReconnectHooks | undefined,
  status: ReconnectStatus
): Effect.Effect<void> =>
  hooks?.onStatus === undefined ? Effect.void : hooks.onStatus(status);

const syncOfMany = <A>(
  spec: KindSpec<A>,
  values: readonly unknown[]
): Stream.Stream<ResourceEvent<A>, KubernetesError> =>
  Stream.fromEffect(
    Effect.map(Effect.forEach(values, spec.decode), (decoded) => ({
      type: "SYNC" as const,
      values: decoded,
    }))
  );

const live = <A, E>(
  hooks: ReconnectHooks | undefined,
  stream: Stream.Stream<A, E>
): Stream.Stream<A, E> =>
  Stream.unwrap(Effect.as(report(hooks, { _tag: "live" }), stream));

const degraded = <A>(
  spec: KindSpec<A>,
  hooks: ReconnectHooks | undefined,
  mode: "reconnecting" | "denied",
  values: readonly unknown[]
): Stream.Stream<ResourceEvent<A>, KubernetesError> => {
  const status: ReconnectStatus =
    mode === "denied"
      ? { _tag: "permanent", reason: "forbidden" }
      : { _tag: "reconnecting", reason: "dropped" };
  const end =
    mode === "denied"
      ? Stream.fail(
          new KubernetesError({
            kind: "watch",
            message: "fixture: forbidden",
            status: 403,
          })
        )
      : Stream.never;
  return Stream.concat(
    syncOfMany(spec, values),
    Stream.unwrap(Effect.as(report(hooks, status), end))
  );
};

const fakeKubernetes = (
  mode: "live" | "reconnecting" | "denied"
): Layer.Layer<Kubernetes> =>
  Layer.succeed(Kubernetes)(
    Kubernetes.of({
      watchKind: <A>(spec: KindSpec<A>, hooks?: ReconnectHooks | undefined) => {
        if (mode === "live") {
          if (spec.name === "services") {
            return live(hooks, syncOfMany(spec, services));
          }
          if (spec.name === "ingresses") {
            return live(hooks, syncOfMany(spec, ingresses));
          }
          return live(hooks, syncOfMany(spec, pods));
        }
        if (spec.name === "services") {
          return degraded(spec, hooks, mode, services);
        }
        if (spec.name === "ingresses") {
          return degraded(spec, hooks, mode, ingresses);
        }
        return degraded(spec, hooks, mode, pods);
      },
      watchNodes: () => Stream.empty,
      watchPods: () => Stream.empty,
    })
  );

const layerFor = (mode: "live" | "reconnecting" | "denied") =>
  ServicesState.layer.pipe(Layer.provide(fakeKubernetes(mode)));

const joined =
  (status: string) =>
  (watch: {
    readonly ingresses: readonly unknown[];
    readonly services: readonly {
      readonly pods: readonly unknown[];
      readonly service: { readonly name: string };
    }[];
    readonly status: string;
  }) =>
    watch.status === status &&
    watch.ingresses.length === 2 &&
    watch.services.some(
      (entry) => entry.service.name === "console" && entry.pods.length === 2
    );

it.effect(
  "live envelopes join services to their selector's pods and routes",
  () =>
    Effect.gen(function* () {
      const state = yield* ServicesState;
      const watch = yield* state.servicesChanges.pipe(
        Stream.filter(joined("live")),
        Stream.runHead,
        Effect.flatMap((value) => Effect.fromOption(value))
      );
      assert.equal(watch.ingressesStatus, "live");
      const panel = watch.services.find(
        (entry) => entry.service.name === "console"
      );
      assert.deepEqual(panel?.pods.map((entry) => entry.name).toSorted(), [
        "console",
        "console-worker",
      ]);
      assert.deepEqual(
        watch.services.find((entry) => entry.service.name === "ghost")?.pods,
        []
      );
      assert.deepEqual(
        watch.ingresses.map((entry) => entry.ingress.name).toSorted(),
        ["console", "knowledge"]
      );
      assert.deepEqual(watch.ingresses[0]?.routes.length, 1);
      assert.equal(watch.lastUpdatedAt !== null, true);
    }).pipe(Effect.provide(layerFor("live")))
);

it.effect("a reconnecting watch keeps the last state and says so", () =>
  Effect.gen(function* () {
    const state = yield* ServicesState;
    const watch = yield* state.servicesChanges.pipe(
      Stream.filter(joined("reconnecting")),
      Stream.runHead,
      Effect.flatMap((value) => Effect.fromOption(value))
    );
    assert.equal(watch.ingressesStatus, "reconnecting");
    assert.deepEqual(
      watch.services.find((entry) => entry.service.name === "console")?.pods
        .length,
      2
    );
    assert.equal(watch.since !== null, true);
  }).pipe(Effect.provide(layerFor("reconnecting")))
);

it.effect("a denied watch carries the refusal in the data", () =>
  Effect.gen(function* () {
    const state = yield* ServicesState;
    const watch = yield* state.servicesChanges.pipe(
      Stream.filter(joined("permission-denied")),
      Stream.runHead,
      Effect.flatMap((value) => Effect.fromOption(value))
    );
    assert.equal(watch.ingressesStatus, "permission-denied");
    assert.deepEqual(
      watch.services.find((entry) => entry.service.name === "console")?.pods
        .length,
      2
    );
  }).pipe(Effect.provide(layerFor("denied")))
);

it.effect(
  "a late subscriber sees a refusal even when the watch failed before its first event",
  () =>
    Effect.gen(function* () {
      const state = yield* ServicesState;
      const denied = yield* state.servicesChanges.pipe(
        Stream.filter((watch) => watch.status === "permission-denied"),
        Stream.runHead,
        Effect.flatMap((value) => Effect.fromOption(value))
      );
      const replayed = yield* state.servicesChanges.pipe(
        Stream.runHead,
        Effect.flatMap((value) => Effect.fromOption(value))
      );
      assert.deepEqual(replayed, denied);
      assert.isNull(replayed.lastUpdatedAt);
      assert.isNotNull(replayed.since);
    }).pipe(
      Effect.provide(
        ServicesState.layer.pipe(
          Layer.provide(
            Layer.succeed(Kubernetes)(
              Kubernetes.of({
                watchKind: (spec) =>
                  spec.name === "services"
                    ? Stream.fail(
                        new KubernetesError({
                          kind: "list",
                          message: "forbidden",
                          status: 403,
                        })
                      )
                    : Stream.never,
                watchNodes: () => Stream.never,
                watchPods: () => Stream.never,
              })
            )
          )
        )
      )
    )
);
