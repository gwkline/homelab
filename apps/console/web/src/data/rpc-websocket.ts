import { Effect, Layer } from "effect";
import { Socket } from "effect/socket";

const withOpenReplay = (native: Socket.WebSocketLike): Socket.WebSocketLike => {
  const openListeners = new Map<
    (event: Socket.WebSocketEvent) => void,
    (event: Socket.WebSocketEvent) => void
  >();
  const listeners: Pick<
    Socket.WebSocketLike,
    "addEventListener" | "removeEventListener"
  > = {
    addEventListener(type, listener, options) {
      if (type !== "open") {
        native.addEventListener(type, listener, options);
        return;
      }
      if (openListeners.has(listener)) {
        return;
      }
      const onOpen = (event: Socket.WebSocketEvent) => {
        if (options?.once) {
          openListeners.delete(listener);
        }
        listener(event);
      };
      openListeners.set(listener, onOpen);
      if (native.readyState !== globalThis.WebSocket.OPEN) {
        native.addEventListener("open", onOpen, options);
        return;
      }
      // Effect 4.2.1 snapshots readyState before yielding on Scope.addFinalizer
      // and uses that stale value to decide whether to wait for an open event.
      queueMicrotask(() => {
        if (
          openListeners.get(listener) === onOpen &&
          native.readyState === globalThis.WebSocket.OPEN
        ) {
          onOpen(new Event("open"));
        }
      });
    },
    removeEventListener(type, listener) {
      if (type !== "open") {
        native.removeEventListener(type, listener);
        return;
      }
      const onOpen = openListeners.get(listener);
      if (onOpen) {
        openListeners.delete(listener);
        native.removeEventListener("open", onOpen);
      }
    },
  };
  return new Proxy(native, {
    get(target, key) {
      if (key === "addEventListener" || key === "removeEventListener") {
        return listeners[key];
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, key, value) {
      return Reflect.set(target, key, value, target);
    },
  });
};

export const RpcWebSocketConstructor = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.map(
    Socket.WebSocketConstructor,
    (make) => (url, options) => withOpenReplay(make(url, options))
  )
).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));
