import { ActionActor } from "@homelab/api/actions";
import { KnowledgeRpcs } from "@homelab/api/knowledge";
import { Effect } from "effect";

import { KnowledgeCorpus } from "./knowledge-corpus.ts";
import { KnowledgeSearchService } from "./knowledge-search.ts";

export const KnowledgeSearchRpcHandlers = KnowledgeRpcs.toLayer(
  Effect.gen(function* () {
    const search = yield* KnowledgeSearchService;
    const corpus = yield* KnowledgeCorpus;
    return {
      GetKnowledgeJob: ({ jobId }) => corpus.job(jobId),
      ListKnowledgeSources: () => Effect.flatMap(ActionActor, corpus.list),
      SearchKnowledge: search,
      SyncKnowledgeSource: ({ sourceId }) =>
        Effect.flatMap(ActionActor, (actor) => corpus.sync(sourceId, actor)),
    };
  })
);
