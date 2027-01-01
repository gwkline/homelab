import { Duration, Effect, Schema } from "effect";

import type { KnowledgeSearchService } from "../knowledge/knowledge-search.ts";
import { searchKnowledgeEvidence } from "./ask-evidence.ts";
import type { AgentTool } from "./tool.ts";
import { jsonResult, textResult } from "./tool.ts";

const Query = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
});
const decodeQuery = Schema.decodeUnknownEffect(Query);

export interface KnowledgeState {
  coverage: string[];
  evidence: {
    readonly href: string;
    readonly id: string;
    readonly kind?: "knowledge";
    readonly label: string;
    readonly summary: string;
  }[];
}

export const searchKnowledgeTool = (
  search: KnowledgeSearchService["Service"],
  state: KnowledgeState,
  timeout: Duration.Duration = Duration.seconds(15)
): AgentTool => ({
  access: "read",
  description:
    "Search indexed homelab docs and runbooks. Use focused terms. Returns matching excerpts and coverage.",
  execute: (args) =>
    decodeQuery(args).pipe(
      Effect.flatMap(({ query }) =>
        searchKnowledgeEvidence(query.trim(), search).pipe(
          Effect.flatMap((result) => {
            if (result.available && result.evidence.length === 0) {
              return jsonResult({
                coverage: state.coverage,
                evidence: state.evidence.map(({ id, label, summary }) => ({
                  id,
                  label,
                  summary,
                })),
              });
            }
            state.coverage = state.coverage.map((item) =>
              item.startsWith("Knowledge:") ? result.coverage : item
            );
            if (!state.coverage.some((item) => item.startsWith("Knowledge:"))) {
              state.coverage = [result.coverage, ...state.coverage];
            }
            state.evidence = [
              ...result.evidence,
              ...state.evidence.filter(({ kind }) => kind !== "knowledge"),
            ];
            return jsonResult({
              coverage: state.coverage,
              evidence: state.evidence.map(({ id, label, summary }) => ({
                id,
                label,
                summary,
              })),
            });
          })
        )
      ),
      Effect.orElseSucceed(() =>
        textResult(
          "search_knowledge needs a non-empty query of at most 500 characters.",
          false
        )
      )
    ),
  name: "search_knowledge",
  parameters: {
    additionalProperties: false,
    properties: {
      query: {
        description: "Focused search terms for docs and runbooks.",
        type: "string",
      },
    },
    required: ["query"],
    type: "object",
  },
  timeout,
});
