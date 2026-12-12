import { MachinesRpcs } from "@homelab/api/machines";
import { Context, Layer } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient } from "effect/rpc";

// The shape the panel's queries and commands share: an object client for
// the machine group whose transport failures stay typed.
export type MachinesClientShape = RpcClient.FromGroup<
  typeof MachinesRpcs,
  RpcClientError.RpcClientError
>;

// The one service the web app's UiRpc layers need; the entry module
// provides the transport beneath it (WebSocket), a test provides an
// in-memory client.
export class MachinesClient extends Context.Service<
  MachinesClient,
  MachinesClientShape
>()("console/MachinesClient") {
  static readonly layer = Layer.effect(
    MachinesClient,
    RpcClient.make(MachinesRpcs)
  );
}
