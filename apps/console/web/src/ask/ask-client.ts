import { AskRpcs } from "@homelab/api/ask";
import { Context, Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

type Shape = RpcClient.FromGroup<typeof AskRpcs, RpcClientError.RpcClientError>;

export class AskClient extends Context.Service<AskClient, Shape>()(
  "console/AskClient"
) {}

const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/ask`
);

export const AskClientLive = Layer.effect(
  AskClient,
  RpcClient.make(AskRpcs)
).pipe(
  Layer.provide(RpcClient.layerProtocolSocket()),
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);
