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

type Body = ReadableStreamDefaultController<Uint8Array>;
type Watch = "watchList" | "plain";

// `lists` answers each list in turn, the last one for good; with none, a list
// sends its headers and never its body. `send` and `close` act on the latest
// plain watch, `list` on the latest WatchList, and `cancelled` names each
// watch whose body the client has given up on.
export const relisting = (
  watched: Watched,
  server: "refuses" | "ignores",
  lists: readonly (readonly unknown[])[],
  plainStatus = 200
) =>
  Effect.gen(function* () {
    const statuses: string[] = [];
    const published: ResourceEvent<unknown>[] = [];
    const bodies: Record<Watch, Body[]> = { plain: [], watchList: [] };
    const cancelled: Watch[] = [];
    const gone = new Set<Body>();
    let listed = 0;
    const open = (watch: Watch, status: number) => {
      let own: Body | undefined;
      return new Response(
        new ReadableStream<Uint8Array>({
          cancel: () => {
            cancelled.push(watch);
            if (own !== undefined) {
              gone.add(own);
            }
          },
          start: (controller) => {
            own = controller;
            bodies[watch].push(controller);
          },
        }),
        { status }
      );
    };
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
        return open("watchList", server === "refuses" ? 422 : 200);
      }
      return open("plain", plainStatus);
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
    // A line crosses several fibers before it is published.
    const settled = Effect.repeat(delivered, { times: 5 });
    const onLatest = (watch: Watch, act: (body: Body) => void) =>
      Effect.andThen(
        delivered,
        Effect.andThen(
          Effect.sync(() => {
            const body = bodies[watch].at(-1);
            if (body !== undefined && !gone.has(body)) {
              act(body);
            }
          }),
          settled
        )
      );
    const write = (line: unknown) => (body: Body) =>
      body.enqueue(new TextEncoder().encode(`${lineJson(line)}\n`));
    return {
      cancelled,
      close: onLatest("plain", (body) => body.close()),
      list: (line: unknown) => onLatest("watchList", write(line)),
      published,
      send: (line: unknown) => onLatest("plain", write(line)),
      statuses,
      watchLists: () => bodies.watchList.length,
    };
  });
