import { JobsRpcs } from "@homelab/api/jobs";
import { Context, Effect, Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

type Shape = RpcClient.FromGroup<
  typeof JobsRpcs,
  RpcClientError.RpcClientError
>;
export class JobsClient extends Context.Service<JobsClient, Shape>()(
  "console/JobsClient"
) {
  static readonly layer = Layer.effect(JobsClient, RpcClient.make(JobsRpcs));
}
const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/jobs`
);
const transport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);
export const JobsClientLive = JobsClient.layer.pipe(Layer.provide(transport));
