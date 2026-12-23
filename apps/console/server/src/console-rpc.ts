import { ConsoleRpcs } from "@homelab/api/console";
import { UptimeRpcs } from "@homelab/api/uptime";
import { Layer } from "effect";
import { RpcServer } from "effect/rpc";

import { MachinesRpcHandlers } from "./machines-rpc.ts";
import { StorageRpcHandlers } from "./storage-rpc.ts";
import { UptimeRpcHandlers } from "./uptime-rpc.ts";

export const consoleRpc = RpcServer.layerHttp({
  group: ConsoleRpcs,
  path: "/rpc",
  protocol: "websocket",
}).pipe(Layer.provide(Layer.mergeAll(MachinesRpcHandlers, StorageRpcHandlers)));

export const uptimeRpc = RpcServer.layerHttp({
  group: UptimeRpcs,
  path: "/rpc/uptime",
  protocol: "websocket",
}).pipe(Layer.provide(UptimeRpcHandlers));
