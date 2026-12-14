import { KnowledgeRpcs } from "@homelab/api/knowledge";
import { Schema } from "effect";
import { UiRpc } from "effect/ui";

import { KnowledgeClient } from "./knowledge-client.ts";

const SearchArgs = Schema.Struct({
  mode: Schema.Literals(["bm25", "hybrid", "vector"]),
  query: Schema.String.check(Schema.isMaxLength(500)),
  revision: Schema.Natural,
  topK: Schema.Literals([5, 10, 20]),
});

export class SearchKnowledge extends UiRpc.QueryService<SearchKnowledge>()(
  "knowledge/SearchKnowledge",
  {
    args: SearchArgs.fields,
    client: KnowledgeClient,
    group: KnowledgeRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    request: ({ mode, query, topK }) => ({
      payload: { mode, query, topK },
    }),
    staleTime: "0 seconds",
    tag: "SearchKnowledge",
  }
) {}
