import { Namespace } from "@homelab/domain/namespace";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { WatchStatus } from "./live.ts";

export const NamespacesWatch = Schema.Struct({
  lastUpdatedAt: Schema.NullOr(Schema.String),
  namespaces: Schema.Array(Namespace),
  status: WatchStatus,
});
export type NamespacesWatch = typeof NamespacesWatch.Type;

export const NamespacesRpcs = RpcGroup.make(
  Rpc.make("WatchNamespaces", { stream: true, success: NamespacesWatch })
);
