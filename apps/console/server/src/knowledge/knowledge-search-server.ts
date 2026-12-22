import { KnowledgeRpcs } from "@homelab/api/knowledge";
import { Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { withoutFrameHeaders } from "../action-serialization.ts";
import { actionCallerLayer } from "../action-server.ts";
import type { KnowledgeCorpus } from "./knowledge-corpus.ts";
import { KnowledgeSearchRpcHandlers } from "./knowledge-search-rpc.ts";
import type { KnowledgeSearchService } from "./knowledge-search.ts";

export const knowledgeSearchRpcLayer = <E, C>(
  knowledgeSearch: Layer.Layer<KnowledgeSearchService, E>,
  corpus: Layer.Layer<KnowledgeCorpus, C>
) =>
  RpcServer.layerHttp({
    disableTracing: true,
    group: KnowledgeRpcs,
    path: "/rpc/knowledge",
    protocol: "websocket",
  }).pipe(
    Layer.provide(KnowledgeSearchRpcHandlers),
    Layer.provide(knowledgeSearch),
    Layer.provide(corpus),
    Layer.provide(actionCallerLayer),
    Layer.provide(
      Layer.succeed(
        RpcSerialization.RpcSerialization,
        withoutFrameHeaders(RpcSerialization.ndjson)
      )
    )
  );
