// One watch over a response a test writes line by line, under its clock.
import { NodeFileSystem } from "@effect/platform-node";
import { ConfigProvider, Data, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import type { KubernetesError, ResourceEvent } from "../src/errors.ts";
import { Kubernetes } from "../src/kubernetes.ts";
import { KubernetesLive } from "../src/live.ts";
import type { ReconnectHooks } from "../src/reconnect.ts";

class Cancelled extends Data.TaggedError("Cancelled")<object> {}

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

// `listed` is what a list answers with; without it the list fails, and only
// the WatchList publishes. `send` writes to the WatchList and `plain` to the
// plain watch from the list, which otherwise stays silent.
export const heldWatch = (watched: Watched, listed?: readonly unknown[]) =>
  Effect.gen(function* () {
    const body = new TransformStream<Uint8Array, Uint8Array>();
    const writer = body.writable.getWriter();
    const plainBody = new TransformStream<Uint8Array, Uint8Array>();
    const plainWriter = plainBody.writable.getWriter();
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
      // One response each: a retry must not reach a second, empty body.
      Effect.provideService(FetchHttpClient.Fetch, (input) => {
        const url = String(input);
        if (!url.includes("watch=true")) {
          return Promise.resolve(
            new Response(
              lineJson({
                items: listed ?? [],
                metadata: { resourceVersion: "1" },
              }),
              { status: listed === undefined ? 404 : 200 }
            )
          );
        }
        return Promise.resolve(
          new Response(
            url.includes("sendInitialEvents=true")
              ? body.readable
              : plainBody.readable
          )
        );
      }),
      Effect.forkScoped
    );
    const writeTo =
      (target: WritableStreamDefaultWriter<Uint8Array>) => (line: unknown) =>
        Effect.andThen(
          // A dropped attempt cancels the body, and later lines go nowhere.
          Effect.tryPromise({
            catch: () => new Cancelled(),
            try: () =>
              target.write(new TextEncoder().encode(`${lineJson(line)}\n`)),
          }).pipe(Effect.ignore, Effect.forkScoped({ startImmediately: true })),
          delivered
        );
    const send = writeTo(writer);
    const plain = writeTo(plainWriter);
    return { plain, published, send, statuses };
  });

// A server that keeps talking without ever ending its snapshot: never silent
// long enough to time out, so only the attempt's age ends it.
export const neverEnding = (
  watch: Effect.Success<ReturnType<typeof heldWatch>>,
  sent: (index: number) => unknown
) =>
  Effect.gen(function* () {
    for (let index = 0; index < 67; index += 1) {
      assert.deepEqual(watch.statuses, []);
      yield* watch.send(sent(index));
      yield* TestClock.adjust("9 seconds");
    }
    yield* delivered;
    assert.deepEqual(watch.published, []);
    // Later attempts find the one response spent, and report that too.
    assert.strictEqual(watch.statuses[0], "reconnecting");
  });
