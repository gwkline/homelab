import { ServicesRpcs } from "@homelab/api/services";
import { Context, Effect, Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

export type ServicesClientShape = RpcClient.FromGroup<
  typeof ServicesRpcs,
  RpcClientError.RpcClientError
>;

export class ServicesClient extends Context.Service<
  ServicesClient,
  ServicesClientShape
>()("console/ServicesClient") {
  static readonly layer = Layer.effect(
    ServicesClient,
    RpcClient.make(ServicesRpcs)
  );
}

const servicesWsUrl = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/services`
);

const ServicesTransport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(servicesWsUrl)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);

export const ServicesClientLive = ServicesClient.layer.pipe(
  Layer.provide(ServicesTransport)
);
