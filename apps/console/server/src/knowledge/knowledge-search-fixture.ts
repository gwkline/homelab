import type { KnowledgeSearchResult } from "@homelab/api/knowledge";
import { Effect, Layer } from "effect";

import { KnowledgeSearchService } from "./knowledge-search.ts";

export type KnowledgeFixtureState = "available" | "denied" | "unconfigured";

const available: KnowledgeSearchResult = {
  _tag: "available",
  response: {
    hits: [
      {
        anchors: [
          { type: "heading", value: "Console integration" },
          { end: 420, start: 180, type: "offset" },
        ],
        fusedRank: 1,
        fusedScore: 0.031,
        namespace: "homelab-docs",
        sourceHref:
          "https://github.com/gwkline/homelab/blob/abc1234/docs/knowledge.md",
        sourceId: "gwkline/homelab",
        sourceKind: "github",
        sourcePath: "docs/knowledge.md",
        text: [
          "The Console uses its **authenticated server adapter** to search indexed documentation.",
          "",
          "- Results stay in memory and link back to the source.",
          "- Use `hybrid` to match both keywords and related ideas.",
          "",
          "To run the Console with fixture data:",
          "",
          "```sh",
          "npm --prefix apps/console run dev:server",
          "```",
        ].join("\n"),
        title: "Knowledge search integration",
        versionCommit: "abc1234",
        versionStatus: "current",
      },
      {
        anchors: [{ type: "heading", value: "Retrieval" }],
        fusedRank: 2,
        fusedScore: 0.018,
        namespace: "homelab-docs",
        sourceHref: null,
        sourceId: "fixture-notes",
        sourceKind: "note",
        sourcePath: null,
        text: "Search returns **matched passages** and their source locations. It does not generate a new answer.",
        title: "Cited retrieval",
        versionCommit: null,
        versionStatus: "current",
      },
    ],
    mode: "hybrid",
    namespace: "homelab-docs",
    totalCandidates: 2,
  },
};

export const KnowledgeSearchFixture = (state: KnowledgeFixtureState) =>
  Layer.succeed(KnowledgeSearchService, (input) => {
    if (input.query.trim().length === 0) {
      return Effect.succeed({ _tag: "idle" as const });
    }
    if (state === "available") {
      return Effect.succeed(
        input.query.trim().toLowerCase() === "fixture-no-matches"
          ? {
              ...available,
              response: { ...available.response, hits: [], totalCandidates: 0 },
            }
          : available
      );
    }
    return Effect.succeed({ _tag: state });
  });
