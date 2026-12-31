// A watch over a server that answers every request afresh, without a WatchList
// end marker, under the test's clock.
import { NodeFileSystem } from "@effect/platform-node";
import { ConfigProvider, Effect, Fiber, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import type { ResourceEvent } from "../src/errors.ts";
import { Kubernetes } from "../src/kubernetes.ts";
import { KubernetesLive } from "../src/live.ts";
import { delivered } from "./held-watch.ts";
import type { Watched } from "./held-watch.ts";

const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

type Body = ReadableStreamDefaultController<unknown>;
type Watch = "watchList" | "plain";

// `lists` answers each list in turn, the last one for good; with none, a list
// sends its headers and never its body. `send` and `close` act on the latest
// plain watch, `list` on the latest WatchList, and `cancelled` names each
// watch whose body the client has given up on. `corrupt` sends a watch a chunk
// that is not bytes, which the client's decoder throws on. `relisted` is the
// resourceVersion of every list after the first.
export const relisting = (
  watched: Watched,
  server: "refuses" | "ignores",
  lists: readonly (readonly unknown[])[],
  plainStatus = 200,
  options: {
    listStatus?: number;
    // Present and `undefined` leaves the field out of the list.
    version?: unknown;
    relisted?: unknown;
    watchListStatus?: number;
  } = {}
) =>
  Effect.gen(function* () {
    const { listStatus = 200, watchListStatus = 0 } = options;
    const version = "version" in options ? options.version : "1";
    const relisted = "relisted" in options ? options.relisted : version;
    const statuses: string[] = [];
    const published: ResourceEvent<unknown>[] = [];
    const bodies: Record<Watch, Body[]> = { plain: [], watchList: [] };
    const cancelled: Watch[] = [];
    const gone = new Set<Body>();
    let listed = 0;
    const urls: string[] = [];
    // The bodies of watches, and of refused lists, the client still holds.
    const held = new Set<Watch | "list">();
    const open = (
      watch: Watch,
      status: number,
      signal: AbortSignal | null | undefined
    ) => {
      let own: Body | undefined;
      held.add(watch);
      signal?.addEventListener("abort", () => held.delete(watch));
      return new Response(
        new ReadableStream<unknown>({
          cancel: () => {
            cancelled.push(watch);
            held.delete(watch);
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
    const respond = (input: unknown, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (!url.includes("watch=true")) {
        if (listStatus !== 200) {
          held.add("list");
          init?.signal?.addEventListener("abort", () => held.delete("list"));
          return new Response(new ReadableStream(), { status: listStatus });
        }
        const items = lists[Math.min(listed, lists.length - 1)];
        const resourceVersion = listed === 0 ? version : relisted;
        listed += 1;
        return new Response(
          items === undefined
            ? new ReadableStream()
            : lineJson({ items, metadata: { resourceVersion } })
        );
      }
      if (url.includes("sendInitialEvents=true")) {
        const refusal = server === "refuses" ? 422 : 200;
        return open("watchList", watchListStatus || refusal, init?.signal);
      }
      return open("plain", plainStatus, init?.signal);
    };
    const watching = yield* Effect.flatMap(Kubernetes, (kubernetes) =>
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
      Effect.provideService(FetchHttpClient.Fetch, (input, init) =>
        Promise.resolve(respond(input, init))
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
      dispose: Effect.andThen(Fiber.interrupt(watching), settled),
      held,
      close: onLatest("plain", (body) => {
        body.close();
        gone.add(body);
      }),
      corrupt: (watch: Watch) =>
        onLatest(watch, (body) => body.enqueue("not bytes")),
      list: (line: unknown) => onLatest("watchList", write(line)),
      published,
      send: (line: unknown) => onLatest("plain", write(line)),
      statuses,
      urls,
      watchLists: () => bodies.watchList.length,
    };
  });
