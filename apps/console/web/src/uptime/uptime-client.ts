import { UptimeRpcs } from "@homelab/api/uptime";
import { Context, Effect, Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

type UptimeClientShape = RpcClient.FromGroup<
  typeof UptimeRpcs,
  RpcClientError.RpcClientError
>;

export class UptimeClient extends Context.Service<
  UptimeClient,
  UptimeClientShape
>()("console/UptimeClient") {}

const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/uptime`
);

const transport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);

export const UptimeClientLive = Layer.effect(
  UptimeClient,
  RpcClient.make(UptimeRpcs)
).pipe(Layer.provide(transport));
