import { LogSearchRpcs } from "@homelab/api/log-search";
import { Effect, Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { LogSearchService } from "./log-search.ts";

const handlers = LogSearchRpcs.toLayerHandler(
  "SearchLogs",
  Effect.map(LogSearchService, (search) => search)
);

export const logSearchRpcLayer = <E>(
  search: Layer.Layer<LogSearchService, E>
) =>
  RpcServer.layerHttp({
    disableTracing: true,
    group: LogSearchRpcs,
    path: "/rpc/logs",
    protocol: "websocket",
  }).pipe(
    Layer.provide(handlers),
    Layer.provide(search),
    Layer.provide(RpcSerialization.layerNdjson)
  );
