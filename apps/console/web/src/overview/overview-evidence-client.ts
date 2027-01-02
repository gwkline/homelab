import { OverviewEvidenceRpcs } from "@homelab/api/overview-evidence";
import { Context, Effect, Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

export class OverviewEvidenceClient extends Context.Service<
  OverviewEvidenceClient,
  RpcClient.FromGroup<
    typeof OverviewEvidenceRpcs,
    RpcClientError.RpcClientError
  >
>()("console/OverviewEvidenceClient") {}

const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/overview-evidence`
);

const transport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);

export const OverviewEvidenceClientLive = Layer.effect(
  OverviewEvidenceClient,
  RpcClient.make(OverviewEvidenceRpcs)
).pipe(Layer.provide(transport));
