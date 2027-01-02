import { ModelsRpcs } from "@homelab/api/models";
import { Context, Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

export class ModelsClient extends Context.Service<
  ModelsClient,
  RpcClient.FromGroup<typeof ModelsRpcs, RpcClientError.RpcClientError>
>()("console/ModelsClient") {}

const socketUrl = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/models`
);

// One socket for the page: the server only accepts a correction from the
// connection that received the prediction.
export const ModelsClientLive = Layer.effect(
  ModelsClient,
  RpcClient.make(ModelsRpcs)
).pipe(
  Layer.provide(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(socketUrl)),
      Layer.provide(RpcWebSocketConstructor),
      Layer.provide(RpcSerialization.layerNdjson)
    )
  )
);
