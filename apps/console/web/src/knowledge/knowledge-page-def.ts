import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { KnowledgeCorpusPanel } from "./knowledge-corpus-panel.ts";
import { SearchKnowledge } from "./search-knowledge.ts";

const KnowledgePageMessage = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  ModeChanged: { value: Schema.Literals(["bm25", "hybrid", "vector"]) },
  SearchSubmitted: {
    mode: Schema.Literals(["bm25", "hybrid", "vector"]),
    query: Schema.String,
    topK: Schema.Literals([5, 10, 20]),
  },
  ToggleContext: { key: Schema.String },
  TopKChanged: { value: Schema.Literals([5, 10, 20]) },
});

export const KnowledgePageDef = Html.component({
  children: () => ({ corpus: Component.child(KnowledgeCorpusPanel, {}) }),
  message: KnowledgePageMessage,
  model: Schema.Struct({
    contextKey: Schema.NullOr(Schema.String),
    draft: Schema.String,
    mode: Schema.Literals(["bm25", "hybrid", "vector"]),
    query: Schema.String,
    revision: Schema.Natural,
    submittedLimit: Schema.Literals([5, 10, 20]),
    submittedMode: Schema.Literals(["bm25", "hybrid", "vector"]),
    topK: Schema.Literals([5, 10, 20]),
  }),
  name: "KnowledgePage",
  props: Schema.Struct({}),
  queries: {
    search: {
      args: ({ model }) => ({
        mode: model.submittedMode,
        query: model.query,
        revision: model.revision,
        topK: model.submittedLimit,
      }),
      query: SearchKnowledge,
    },
  },
});
