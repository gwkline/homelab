// A watch over a server that answers every request afresh, without a WatchList
// end marker, under the test's clock.
import { NodeFileSystem } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import type { ResourceEvent } from "../src/errors.ts";
import { Kubernetes } from "../src/kubernetes.ts";
import { KubernetesLive } from "../src/live.ts";
import { delivered } from "./held-watch.ts";
import type { Watched } from "./held-watch.ts";

const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

// `lists` answers each list in turn, the last one for good; with none, a list
// sends its headers and never its body. `send` and `close` act on the latest
// plain watch.
export const relisting = (
  watched: Watched,
  server: "refuses" | "ignores",
  lists: readonly (readonly unknown[])[]
) =>
  Effect.gen(function* () {
    const statuses: string[] = [];
    const published: ResourceEvent<unknown>[] = [];
    const plains: ReadableStreamDefaultController<Uint8Array>[] = [];
    let listed = 0;
    let watchLists = 0;
    const respond = (input: unknown) => {
      const url = String(input);
      if (!url.includes("watch=true")) {
        const items = lists[Math.min(listed, lists.length - 1)];
        listed += 1;
        return new Response(
          items === undefined
            ? new ReadableStream()
            : lineJson({ items, metadata: { resourceVersion: "1" } })
        );
      }
      if (url.includes("sendInitialEvents=true")) {
        watchLists += 1;
        return new Response(new ReadableStream(), {
          status: server === "refuses" ? 422 : 200,
        });
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start: (controller) => {
            plains.push(controller);
          },
        })
      );
    };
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
      Effect.provideService(FetchHttpClient.Fetch, (input) =>
        Promise.resolve(respond(input))
      ),
      Effect.forkScoped
    );
    const onLatest = (
      act: (plain: ReadableStreamDefaultController<Uint8Array>) => void
    ) =>
      Effect.andThen(
        delivered,
        Effect.andThen(
          Effect.sync(() => {
            const plain = plains.at(-1);
            if (plain !== undefined) {
              act(plain);
            }
          }),
          delivered
        )
      );
    return {
      close: onLatest((plain) => plain.close()),
      published,
      send: (line: unknown) =>
        onLatest((plain) =>
          plain.enqueue(new TextEncoder().encode(`${lineJson(line)}\n`))
        ),
      statuses,
      watchLists: () => watchLists,
    };
  });
