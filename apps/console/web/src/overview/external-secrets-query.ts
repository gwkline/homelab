import { ExternalSecretsRpcs } from "@homelab/api/external-secrets";
import { Context, Effect, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { UiRpc } from "effect/ui";

const ExternalSecretsClient = Context.Service<
  "console/ExternalSecretsClient",
  RpcClient.FromGroup<typeof ExternalSecretsRpcs, RpcClientError.RpcClientError>
>("console/ExternalSecretsClient");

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

export class WatchExternalSecrets extends UiRpc.StreamService<WatchExternalSecrets>()(
  "overview/WatchExternalSecrets",
  {
    client: ExternalSecretsClient,
    group: ExternalSecretsRpcs,
    idleTimeToLive: "30 seconds",
    persist: false,
    tag: "WatchExternalSecrets",
  }
) {
  static readonly live = this.layer.pipe(
    Layer.provide(
      Layer.effect(ExternalSecretsClient, RpcClient.make(ExternalSecretsRpcs))
    ),
    Layer.provide(transport)
  );
}
