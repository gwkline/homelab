import { NamespacesRpcs } from "@homelab/api/namespaces";
import { Context, Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

export type NamespacesClientShape = RpcClient.FromGroup<
  typeof NamespacesRpcs,
  RpcClientError.RpcClientError
>;
export class NamespacesClient extends Context.Service<
  NamespacesClient,
  NamespacesClientShape
>()("console/NamespacesClient") {
  static readonly layer = Layer.effect(
    NamespacesClient,
    RpcClient.make(NamespacesRpcs)
  );
}
const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/namespaces`
);
const Transport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);
export const NamespacesClientLive = NamespacesClient.layer.pipe(
  Layer.provide(Transport)
);
