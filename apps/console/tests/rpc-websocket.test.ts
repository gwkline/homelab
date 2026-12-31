import { it, live } from "@effect/vitest";
import { JobsRpcs } from "@homelab/api/jobs";
import type { JobsWatch } from "@homelab/api/jobs";
import {
  Cause,
  Effect,
  Fiber,
  Layer,
  Option,
  Schedule,
  Scheduler,
  Schema,
  Stream,
} from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { afterEach, expect, vi } from "vitest";

import { RpcWebSocketConstructor } from "../web/src/data/rpc-websocket.ts";
import { FakeWebSocket, stubSocket } from "./support/rpc-websocket.ts";

const URL = "ws://localhost/rpc/jobs";
const snapshot: JobsWatch = {
  cronJobs: [],
  cronJobStatus: "live",
  jobs: [],
  jobStatus: "live",
  lastUpdatedAt: "2026-12-09T10:00:00Z",
  status: "live",
};

const isRequest = Schema.is(
  Schema.Struct({
    _tag: Schema.Literal("Request"),
    id: Schema.Finite,
    tag: Schema.String,
  })
);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

live.each([
  {
    constructorLayer: Socket.layerWebSocketConstructorGlobal,
    missesOpen: true,
  },
  { constructorLayer: RpcWebSocketConstructor, missesOpen: false },
])(
  "opens the WatchJobs stream after a scheduler yield (stock: $missesOpen)",
  ({ constructorLayer, missesOpen }) =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const events: string[] = [];
      const requests: unknown[] = [];
      const reachedOpenWait = Promise.withResolvers<null>();
      let yieldBeforeOpen = false;

      const base = new Scheduler.MixedScheduler();
      const scheduler: Scheduler.Scheduler = {
        executionMode: base.executionMode,
        makeDispatcher: () => base.makeDispatcher(),
        shouldYield(fiber) {
          if (!yieldBeforeOpen) {
            return base.shouldYield(fiber);
          }
          yieldBeforeOpen = false;
          events.push("yield");
          return true;
        },
      };

      const native = new FakeWebSocket();
      const listen = native.addEventListener.bind(native);
      vi.spyOn(native, "addEventListener").mockImplementation((...args) => {
        listen(...args);
        if (args[0] === "close") {
          expect(native.readyState).toBe(FakeWebSocket.CONNECTING);
          yieldBeforeOpen = true;
          queueMicrotask(() => {
            events.push("open event");
            native.open();
          });
        } else if (args[0] === "open") {
          events.push("native open listener");
        }
      });
      const parser = RpcSerialization.ndjson.makeUnsafe();
      native.send.mockImplementation((data) => {
        expect(native.readyState).toBe(FakeWebSocket.OPEN);
        const [frame] = parser.decode(data);
        if (!isRequest(frame)) {
          return;
        }
        requests.push(frame);
        native.dispatchEvent(
          new MessageEvent("message", {
            data: `${JSON.stringify({
              _tag: "Chunk",
              requestId: frame.id,
              values: [snapshot],
            })}\n`,
          })
        );
      });
      stubSocket(native);

      const observedConstructor = Layer.effect(
        Socket.WebSocketConstructor,
        Effect.map(
          Socket.WebSocketConstructor,
          (make) =>
            (url, constructorOptions): Socket.WebSocketLike => {
              const socket = make(url, constructorOptions);
              return {
                addEventListener(type, listener, options) {
                  if (type === "open") {
                    events.push("open listener");
                    reachedOpenWait.resolve(null);
                  }
                  socket.addEventListener(type, listener, options);
                },
                close: socket.close.bind(socket),
                get readyState() {
                  events.push(`readyState=${socket.readyState}`);
                  return socket.readyState;
                },
                removeEventListener: socket.removeEventListener.bind(socket),
                send: socket.send.bind(socket),
              };
            }
        )
      ).pipe(Layer.provide(constructorLayer));
      const transport = RpcClient.layerProtocolSocket({
        retryPolicy: Schedule.recurs(0),
      }).pipe(
        Layer.provide(Socket.layerWebSocket(URL, { openTimeout: 100 })),
        Layer.provide(observedConstructor),
        Layer.provide(RpcSerialization.layerNdjson)
      );
      const result = yield* Effect.forkScoped(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcClient.make(JobsRpcs);
            return yield* Stream.runHead(client.WatchJobs());
          })
        ).pipe(
          Effect.provide(transport),
          Effect.provideService(Scheduler.Scheduler, scheduler),
          Effect.exit
        )
      );
      yield* Effect.promise(() => reachedOpenWait.promise);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(100));
      expect(events.slice(0, 5)).toEqual([
        "readyState=0",
        "yield",
        "open event",
        "readyState=1",
        "open listener",
      ]);
      const exit = yield* Fiber.join(result);
      if (missesOpen) {
        expect(
          exit._tag === "Failure" && Cause.findErrorOption(exit.cause)
        ).toMatchObject(
          Option.some({ reason: { _tag: "SocketOpenError", kind: "Timeout" } })
        );
        expect(events).toContain("native open listener");
        expect(requests).toEqual([]);
      } else {
        expect(exit).toMatchObject({
          _tag: "Success",
          value: Option.some(snapshot),
        });
        expect(events).not.toContain("native open listener");
        expect(requests).toEqual([
          expect.objectContaining({ tag: "WatchJobs" }),
        ]);
      }
    })
);

const makeAdapter = Effect.map(Socket.WebSocketConstructor, (make) =>
  make(URL)
).pipe(Effect.provide(RpcWebSocketConstructor));

it.effect.each([
  { state: "CONNECTING", calls: 1 },
  { state: "OPEN", calls: 1 },
  { state: "CLOSING", calls: 0 },
  { state: "CLOSED", calls: 0 },
] as const)(
  "delivers open once only when appropriate ($state)",
  ({ state, calls }) =>
    Effect.gen(function* () {
      const native = new FakeWebSocket();
      native.readyState = FakeWebSocket[state];
      const nativeListener = vi.fn();
      native.addEventListener("open", nativeListener);
      stubSocket(native);
      const socket = yield* makeAdapter;
      const listener = vi.fn();
      socket.addEventListener("open", listener, { once: true });
      socket.addEventListener("open", listener, { once: true });
      expect(listener).not.toHaveBeenCalled();
      if (state === "CONNECTING") {
        native.open();
      }
      yield* Effect.promise(() => Promise.resolve());
      expect(listener).toHaveBeenCalledTimes(calls);
      expect(nativeListener).toHaveBeenCalledTimes(
        state === "CONNECTING" ? 1 : 0
      );
      if (state === "CONNECTING") {
        native.dispatchEvent(new Event("open"));
        expect(listener).toHaveBeenCalledTimes(1);
      }
    })
);

it.effect.each(["remove", "close"])("cancels deferred open on %s", (action) =>
  Effect.gen(function* () {
    const native = new FakeWebSocket();
    native.open();
    stubSocket(native);
    const socket = yield* makeAdapter;
    const listener = vi.fn();
    socket.addEventListener("open", listener, { once: true });
    if (action === "remove") {
      socket.removeEventListener("open", listener);
    } else {
      native.close();
    }
    yield* Effect.promise(() => Promise.resolve());
    expect(listener).not.toHaveBeenCalled();
  })
);

it.effect.each([
  { constructorLayer: Socket.layerWebSocketConstructorGlobal, name: "stock" },
  { constructorLayer: RpcWebSocketConstructor, name: "adapter" },
])("preserves binary frame order ($name)", ({ constructorLayer }) =>
  Effect.gen(function* () {
    const native = new FakeWebSocket();
    native.open();
    stubSocket(native);
    const socket = yield* Socket.makeWebSocket(URL).pipe(
      Effect.provide(constructorLayer)
    );
    const { pull } = yield* socket.reader;

    const encoder = new TextEncoder();
    const firstFrame = encoder.encode("A").buffer;
    const secondFrame = encoder.encode("B").buffer;
    const firstConversion = Promise.withResolvers<ArrayBuffer>();
    native.receiveBinary(firstFrame, firstConversion.promise);
    native.receiveBinary(secondFrame, Promise.resolve(secondFrame));
    queueMicrotask(() => firstConversion.resolve(firstFrame));

    const received: string[] = [];
    const decoder = new TextDecoder();
    while (received.length < 2) {
      for (const frame of yield* pull) {
        received.push(
          typeof frame === "string" ? frame : decoder.decode(frame)
        );
      }
    }
    expect({ binaryType: native.binaryType, received }).toEqual({
      binaryType: "arraybuffer",
      received: ["A", "B"],
    });
  })
);

it.effect("preserves optional native backpressure controls", () =>
  Effect.gen(function* () {
    const native = Object.assign(new FakeWebSocket(), {
      isPaused: true,
      pause: vi.fn(),
      resume: vi.fn(),
    });
    native.open();
    stubSocket(native);
    const socket = yield* Socket.makeWebSocket(URL, { highWaterMark: 1 }).pipe(
      Effect.provide(RpcWebSocketConstructor)
    );
    const { pull } = yield* socket.reader;
    expect(native.resume).toHaveBeenCalledTimes(1);
    native.dispatchEvent(new MessageEvent("message", { data: "A" }));
    expect(native.pause).toHaveBeenCalledTimes(1);
    expect(yield* pull).toEqual(["A"]);
    expect(native.resume).toHaveBeenCalledTimes(2);
  })
);
