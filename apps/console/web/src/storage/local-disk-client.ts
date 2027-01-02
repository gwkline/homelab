import { LocalDiskRpcs } from "@homelab/api/local-disk";
import { Context, Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

export type LocalDiskClientShape = RpcClient.FromGroup<
  typeof LocalDiskRpcs,
  RpcClientError.RpcClientError
>;

export class LocalDiskClient extends Context.Service<
  LocalDiskClient,
  LocalDiskClientShape
>()("console/LocalDiskClient") {
  static readonly layer = Layer.effect(
    LocalDiskClient,
    RpcClient.make(LocalDiskRpcs)
  );
}

const wsUrl = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/local-storage`
);

export const LocalDiskTransport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(wsUrl)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);
