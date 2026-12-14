import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SearchKnowledge } from "./search-knowledge.ts";

const KnowledgePageMessage = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  ModeChanged: { value: Schema.Literals(["bm25", "hybrid", "vector"]) },
  SearchSubmitted: {
    mode: Schema.Literals(["bm25", "hybrid", "vector"]),
    query: Schema.String,
    topK: Schema.Literals([5, 10, 20]),
  },
  TopKChanged: { value: Schema.Literals([5, 10, 20]) },
});

export const KnowledgePageDef = Html.component({
  message: KnowledgePageMessage,
  model: Schema.Struct({
    draft: Schema.String,
    mode: Schema.Literals(["bm25", "hybrid", "vector"]),
    query: Schema.String,
    revision: Schema.Natural,
    topK: Schema.Literals([5, 10, 20]),
  }),
  name: "KnowledgePage",
  props: Schema.Struct({}),
  queries: {
    search: {
      args: ({ model }) => ({
        mode: model.mode,
        query: model.query,
        revision: model.revision,
        topK: model.topK,
      }),
      query: SearchKnowledge,
    },
  },
});
