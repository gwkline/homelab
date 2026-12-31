// One watch over a response a test writes line by line, under its clock.
import { NodeFileSystem } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import type { KubernetesError, ResourceEvent } from "../src/errors.ts";
import { Kubernetes } from "../src/kubernetes.ts";
import { KubernetesLive } from "../src/live.ts";
import type { ReconnectHooks } from "../src/reconnect.ts";

const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const end = {
  object: {
    metadata: {
      annotations: { "k8s.io/initial-events-end": "true" },
      resourceVersion: "1",
    },
  },
  type: "BOOKMARK",
};

// Lets the socketless response reach its reader before time moves.
export const delivered = Effect.promise(
  () => new Promise((resolve) => setImmediate(resolve))
);

export type Watched = (
  kubernetes: Kubernetes["Service"],
  hooks: ReconnectHooks
) => Stream.Stream<ResourceEvent<unknown>, KubernetesError, never>;

export const heldWatch = (watched: Watched) =>
  Effect.gen(function* () {
    const body = new TransformStream<Uint8Array, Uint8Array>();
    const writer = body.writable.getWriter();
    const statuses: string[] = [];
    const published: ResourceEvent<unknown>[] = [];
    yield* Effect.flatMap(Kubernetes, (kubernetes) =>
      watched(kubernetes, {
        onStatus: (status) =>
          Effect.sync(() => {
            statuses.push(status._tag);
          }),
      }).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            published.push(event);
          })
        )
      )
    ).pipe(
      Effect.provide(
        KubernetesLive.pipe(
          Layer.provide([
            FetchHttpClient.layer,
            NodeFileSystem.layer,
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord({
                CONSOLE_K8S_BASE: "http://fixture",
                CONSOLE_K8S_TOKEN: "synthetic",
              })
            ),
          ])
        )
      ),
      // One response only: a retry must not reach a second, empty body.
      Effect.provideService(FetchHttpClient.Fetch, () =>
        Promise.resolve(new Response(body.readable))
      ),
      Effect.forkScoped
    );
    const send = (line: unknown) =>
      Effect.andThen(
        Effect.sync(() => {
          void writer.write(new TextEncoder().encode(`${lineJson(line)}\n`));
        }),
        delivered
      );
    return { published, send, statuses };
  });
