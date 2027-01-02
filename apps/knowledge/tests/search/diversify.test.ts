import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import { diversifyByDocument } from "../../src/search/diversify.ts";

it("caps how many chunks one document can keep in the fused list", () => {
  const ranked = [
    { chunkId: "a1", documentId: "doc-a" },
    { chunkId: "a2", documentId: "doc-a" },
    { chunkId: "a3", documentId: "doc-a" },
    { chunkId: "b1", documentId: "doc-b" },
    { chunkId: "c1", documentId: "doc-c" },
  ];
  assert.deepEqual(
    diversifyByDocument(ranked, (item) => item.documentId, 4).map(
      (item) => item.chunkId
    ),
    ["a1", "a2", "b1", "c1"]
  );
});
