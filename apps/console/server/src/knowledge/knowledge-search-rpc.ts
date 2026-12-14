import { KnowledgeRpcs } from "@homelab/api/knowledge";
import { Effect } from "effect";

import { KnowledgeSearchService } from "./knowledge-search.ts";

export const KnowledgeSearchRpcHandlers = KnowledgeRpcs.toLayerHandler(
  "SearchKnowledge",
  Effect.gen(function* () {
    const search = yield* KnowledgeSearchService;
    return search;
  })
);
