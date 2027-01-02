import { ConsoleRpcs } from "@homelab/api/console";
import { UptimeRpcs } from "@homelab/api/uptime";
import { Layer } from "effect";
import { RpcServer } from "effect/rpc";

import { MachinesRpcHandlers } from "./machines-rpc.ts";
import { reachabilityRoutes } from "./reachability-route.ts";
import type { ReachabilityStore } from "./reachability-store.ts";
import { StorageRpcHandlers } from "./storage-rpc.ts";
import { UptimeRpcHandlers } from "./uptime-rpc.ts";

export const consoleRpc = RpcServer.layerHttp({
  group: ConsoleRpcs,
  path: "/rpc",
  protocol: "websocket",
}).pipe(Layer.provide(Layer.mergeAll(MachinesRpcHandlers, StorageRpcHandlers)));

const uptimeRpc = RpcServer.layerHttp({
  group: UptimeRpcs,
  path: "/rpc/uptime",
  protocol: "websocket",
}).pipe(Layer.provide(UptimeRpcHandlers));

// The page and the collector's report route share one evidence store.
export const uptimeRoutes = <E, R>(
  reachability: Layer.Layer<ReachabilityStore, E, R>
) =>
  Layer.mergeAll(uptimeRpc, reachabilityRoutes).pipe(
    Layer.provide(reachability)
  );
