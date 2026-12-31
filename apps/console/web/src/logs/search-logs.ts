import { LogSearchInput, LogSearchRpcs } from "@homelab/api/log-search";
import { Context, Effect, Layer, Schema } from "effect";
import type { RpcClientError } from "effect/rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { UiRpc } from "effect/ui";

import { RpcWebSocketConstructor } from "../data/rpc-websocket.ts";

type Shape = RpcClient.FromGroup<
  typeof LogSearchRpcs,
  RpcClientError.RpcClientError
>;

const LogSearchClient = Context.Service<Shape>("console/LogSearchClient");

const url = Effect.sync(
  () =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc/logs`
);

const transport = RpcClient.layerProtocolSocket().pipe(
  Layer.provide(Socket.layerWebSocket(url)),
  Layer.provide(RpcWebSocketConstructor),
  Layer.provide(RpcSerialization.layerNdjson)
);

const client = Layer.effect(
  LogSearchClient,
  RpcClient.make(LogSearchRpcs)
).pipe(Layer.provide(transport));

export class SearchLogs extends UiRpc.QueryService<SearchLogs>()(
  "logs/SearchLogs",
  {
    args: {
      ...LogSearchInput.fields,
      live: Schema.Boolean,
      revision: Schema.Natural,
    },
    client: LogSearchClient,
    group: LogSearchRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    refetchInterval: (_, { live }) => (live ? "10 seconds" : undefined),
    request: ({ namespace, query, service }) => ({
      payload: { namespace, query, service },
    }),
    staleTime: "0 seconds",
    tag: "SearchLogs",
  }
) {}

export const SearchLogsLive = SearchLogs.layer.pipe(Layer.provide(client));
