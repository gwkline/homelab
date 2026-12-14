import { KnowledgeRpcs } from "@homelab/api/knowledge";
import { Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { KnowledgeSearchRpcHandlers } from "./knowledge-search-rpc.ts";
import type { KnowledgeSearchService } from "./knowledge-search.ts";

export const knowledgeSearchRpcLayer = <E>(
  knowledgeSearch: Layer.Layer<KnowledgeSearchService, E>
) =>
  RpcServer.layerHttp({
    disableTracing: true,
    group: KnowledgeRpcs,
    path: "/rpc/knowledge",
    protocol: "websocket",
  }).pipe(
    Layer.provide(KnowledgeSearchRpcHandlers),
    Layer.provide(knowledgeSearch),
    Layer.provide(RpcSerialization.layerNdjson)
  );
