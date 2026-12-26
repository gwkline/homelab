import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Schema } from "effect";

import {
  GOLDEN_CATEGORIES,
  GOLDEN_DOCS,
  GOLDEN_QUERIES,
  GOLDEN_SET_VERSION,
  GoldenDocSchema,
  GoldenQuerySchema,
} from "../../eval/golden-set.ts";

it("pins unique operator questions and valid references in every golden category", () => {
  const docs = Schema.decodeUnknownSync(Schema.Array(GoldenDocSchema))(
    GOLDEN_DOCS
  );
  const queries = Schema.decodeUnknownSync(Schema.Array(GoldenQuerySchema))(
    GOLDEN_QUERIES
  );
  assert.equal(GOLDEN_SET_VERSION, "homelab-operator-golden-v1");
  assert.equal(queries.length, 55);
  assert.deepEqual(
    GOLDEN_CATEGORIES.map(
      (category) =>
        queries.filter((query) => query.category === category).length
    ),
    [12, 12, 10, 10, 11]
  );
  assert.equal(new Set(queries.map((query) => query.id)).size, queries.length);
  assert.equal(
    new Set(queries.map((query) => query.question)).size,
    queries.length
  );
  const byId = new Map(docs.map((doc) => [doc.externalId, doc]));
  assert.equal(byId.size, docs.length);
  for (const query of queries) {
    const { relevantExternalIds } = query;
    assert.equal(new Set(relevantExternalIds).size, relevantExternalIds.length);
    if (query.category === "unanswerable") {
      assert.equal(relevantExternalIds.length, 0);
    } else {
      assert.ok(
        relevantExternalIds.length >=
          (query.category === "multi-doc-incident" ? 2 : 1)
      );
    }
    for (const id of relevantExternalIds) {
      const doc = byId.get(id);
      assert.ok(doc, id);
      if (query.category === "stale-conflict") {
        assert.ok(doc.superseded);
        assert.notEqual(doc.commitSha, doc.superseded.commitSha);
        assert.notEqual(doc.content, doc.superseded.content);
      }
    }
  }
});
