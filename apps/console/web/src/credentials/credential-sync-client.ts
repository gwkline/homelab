import { ExternalSecretsRpcs } from "@homelab/api/external-secrets";
import { Context, Effect, Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";

type Shape = RpcClient.FromGroup<
  typeof ExternalSecretsRpcs,
  RpcClientError.RpcClientError
>;
export class CredentialsClient extends Context.Service<
  CredentialsClient,
  Shape
>()("console/CredentialsClient") {
  static readonly layer = Layer.effect(
    CredentialsClient,
    RpcClient.make(ExternalSecretsRpcs)
  );
}
const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/external-secrets`
);
const transport = RpcClient.layerProtocolSocket({
  retryTransientErrors: true,
}).pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
  Layer.provide(RpcSerialization.layerNdjson)
);

export const CredentialsClientLive = CredentialsClient.layer.pipe(
  Layer.provide(transport)
);
