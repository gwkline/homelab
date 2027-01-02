import { WorkloadsRpcs } from "@homelab/api/workloads";
import { Context, Effect, Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

export type WorkloadsClientShape = RpcClient.FromGroup<
  typeof WorkloadsRpcs,
  RpcClientError.RpcClientError
>;
export class WorkloadsClient extends Context.Service<
  WorkloadsClient,
  WorkloadsClientShape
>()("console/WorkloadsClient") {
  static readonly layer = Layer.effect(
    WorkloadsClient,
    RpcClient.make(WorkloadsRpcs)
  );
}
const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/workloads`
);
const transport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);
export const WorkloadsClientLive = WorkloadsClient.layer.pipe(
  Layer.provide(transport)
);
