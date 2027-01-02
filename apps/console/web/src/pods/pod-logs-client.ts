import { PodLogsRpcs } from "@homelab/api/pod-logs";
import { Context, Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

export type PodLogsClientShape = RpcClient.FromGroup<
  typeof PodLogsRpcs,
  RpcClientError.RpcClientError
>;

export class PodLogsClient extends Context.Service<
  PodLogsClient,
  PodLogsClientShape
>()("console/PodLogsClient") {
  static readonly layer = Layer.effect(
    PodLogsClient,
    RpcClient.make(PodLogsRpcs)
  );
}

const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/pod-logs`
);
const transport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);

export const PodLogsClientLive = PodLogsClient.layer.pipe(
  Layer.provide(transport)
);
