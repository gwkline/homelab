import { ConsoleRpcs } from "@homelab/api/console";
import { Layer } from "effect";
import { RpcServer } from "effect/rpc";

import { MachinesRpcHandlers } from "./machines-rpc.ts";
import { StorageRpcHandlers } from "./storage-rpc.ts";
import { UptimeRpcHandlers } from "./uptime-rpc.ts";

export const consoleRpc = RpcServer.layerHttp({
  group: ConsoleRpcs,
  path: "/rpc",
  protocol: "websocket",
}).pipe(
  Layer.provide(
    Layer.mergeAll(MachinesRpcHandlers, StorageRpcHandlers, UptimeRpcHandlers)
  )
);
