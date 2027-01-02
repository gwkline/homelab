import { EventsRpcs } from "@homelab/api/events";
import { Context, Effect, Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

export type EventsClientShape = RpcClient.FromGroup<
  typeof EventsRpcs,
  RpcClientError.RpcClientError
>;
export class EventsClient extends Context.Service<
  EventsClient,
  EventsClientShape
>()("console/EventsClient") {
  static readonly layer = Layer.effect(
    EventsClient,
    RpcClient.make(EventsRpcs)
  );
}
const eventsWsUrl = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/events`
);
const EventsTransport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(eventsWsUrl)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);
export const EventsClientLive = EventsClient.layer.pipe(
  Layer.provide(EventsTransport)
);
