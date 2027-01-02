import { KnowledgeRpcs } from "@homelab/api/knowledge";
import { Context, Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

type Shape = RpcClient.FromGroup<
  typeof KnowledgeRpcs,
  RpcClientError.RpcClientError
>;

export class KnowledgeClient extends Context.Service<KnowledgeClient, Shape>()(
  "console/KnowledgeClient"
) {
  static readonly layer = Layer.effect(
    KnowledgeClient,
    RpcClient.make(KnowledgeRpcs)
  );
}

const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/knowledge`
);

const transport = RpcClient.layerProtocolSocket().pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);

export const KnowledgeClientLive = KnowledgeClient.layer.pipe(
  Layer.provide(transport)
);
