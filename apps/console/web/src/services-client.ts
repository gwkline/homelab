import { ServicesRpcs } from "@homelab/api/services";
import { Context, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient } from "effect/rpc";

export type ServicesClientShape = RpcClient.FromGroup<
  typeof ServicesRpcs,
  RpcClientError.RpcClientError
>;

export class ServicesClient extends Context.Service<
  ServicesClient,
  ServicesClientShape
>()("console/ServicesClient") {
  static readonly layer = Layer.effect(
    ServicesClient,
    RpcClient.make(ServicesRpcs)
  );
}
