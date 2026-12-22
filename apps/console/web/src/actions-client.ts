import { ActionRpcs } from "@homelab/api/actions";
import { Context, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";

export class ActionClient extends Context.Service<
  ActionClient,
  RpcClient.FromGroup<typeof ActionRpcs, RpcClientError.RpcClientError>
>()("console/ActionClient") {}

export const ActionClientLive = Layer.effect(
  ActionClient,
  RpcClient.make(ActionRpcs)
).pipe(
  Layer.provide(RpcClient.layerProtocolHttp({ url: "/rpc/actions" })),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(RpcSerialization.layerJson)
);
