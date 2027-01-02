import { Context, Effect, Layer, Stream } from "effect";
import { RpcClientDefect, RpcClientError } from "effect/rpc/RpcClientError";

import { MachinesClient } from "../client.ts";
import type { MachinesClientShape } from "../client.ts";

// A handler that crashes on the server reaches the client as a defect, which
// takes the whole page down. As a typed failure, only the section reading it
// fails.
const crashed = (cause: unknown) =>
  new RpcClientError({
    reason: new RpcClientDefect({ cause, message: "Machine read crashed" }),
  });
const guardEffect = <A, E>(read: Effect.Effect<A, E>) =>
  Effect.catchDefect(read, (cause) => Effect.fail(crashed(cause)));
const guardStream = <A, E>(read: Stream.Stream<A, E>) =>
  Stream.catchDefect(read, (cause) => Stream.fail(crashed(cause)));

const guard = (client: MachinesClientShape) => ({
  GetMachineFleetSnapshot: () => guardEffect(client.GetMachineFleetSnapshot()),
  GetMachineLoad: (payload: { readonly machine: string }) =>
    guardEffect(client.GetMachineLoad(payload)),
  WatchMachinePods: (payload: { readonly machine: string }) =>
    guardStream(client.WatchMachinePods(payload)),
  WatchMachines: () => guardStream(client.WatchMachines()),
});

export class MachineReads extends Context.Service<
  MachineReads,
  ReturnType<typeof guard>
>()("console/MachineReads") {
  static readonly layer = Layer.effect(
    MachineReads,
    Effect.map(MachinesClient, guard)
  );
}
