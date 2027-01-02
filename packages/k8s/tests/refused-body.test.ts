// A refused answer's body is never read. Left unfinished, it holds its
// connection until the request is aborted.
import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { KubernetesActions } from "../src/actions/actions.ts";
import { KubernetesActionsLive } from "../src/actions/live.ts";
import { Kubernetes } from "../src/kubernetes.ts";
import { KubernetesLive } from "../src/live.ts";
import { objectYaml } from "../src/yaml.ts";

const wiring = Layer.mergeAll(
  FetchHttpClient.layer,
  NodeFileSystem.layer,
  ConfigProvider.layer(
    ConfigProvider.fromEnvRecord({ CONSOLE_K8S_BASE: "http://fixture" })
  )
);

const reads = [
  [
    "an object read",
    objectYaml({ kind: "pods", name: "p", namespace: "ns" }).pipe(
      Effect.provide(wiring)
    ),
  ],
  [
    "a pod log",
    Effect.flatMap(Kubernetes, (kubernetes) =>
      Stream.runDrain(
        kubernetes.podLogs?.({
          container: "app",
          follow: false,
          namespace: "ns",
          pod: "p",
          previous: false,
          tailLines: 1,
        }) ?? Stream.empty
      )
    ).pipe(Effect.provide(KubernetesLive.pipe(Layer.provide(wiring)))),
  ],
  [
    "an action",
    Effect.flatMap(KubernetesActions, (actions) =>
      actions.deleteJob({ dryRun: true, name: "j", namespace: "sandbox" })
    ).pipe(Effect.provide(KubernetesActionsLive.pipe(Layer.provide(wiring)))),
  ],
] as const;

for (const [what, read] of reads) {
  it.effect.prop(
    `${what} aborts a refused answer it will not read`,
    [Schema.Literals([401, 403, 404, 422, 500])],
    ([status]) =>
      Effect.gen(function* () {
        const signals: AbortSignal[] = [];
        yield* read.pipe(
          Effect.provideService(FetchHttpClient.Fetch, (_, init) => {
            if (init?.signal) {
              signals.push(init.signal);
            }
            return Promise.resolve(
              new Response(new ReadableStream(), { status })
            );
          }),
          Effect.flip
        );
        assert.deepEqual(
          signals.map(({ aborted }) => aborted),
          [true]
        );
      }),
    { arbitrary: { runs: 5 } }
  );
}
