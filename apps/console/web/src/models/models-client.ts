import { ModelsRpcs } from "@homelab/api/models";
import { Context, Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

type Shape = RpcClient.FromGroup<
  typeof ModelsRpcs,
  RpcClientError.RpcClientError
>;

export class ModelsClient extends Context.Service<ModelsClient, Shape>()(
  "console/ModelsClient"
) {}

const socketUrl = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/models`
);

const transport = RpcClient.layerProtocolSocket().pipe(
  Layer.provide(Socket.layerWebSocket(socketUrl)),
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
  Layer.provide(RpcSerialization.layerNdjson)
);

export const ModelsClientLive = Layer.effect(
  ModelsClient,
  RpcClient.make(ModelsRpcs)
).pipe(Layer.provide(transport));
