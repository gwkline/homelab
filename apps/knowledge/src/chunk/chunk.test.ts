import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { parseAnchors } from "../search/pgvector.ts";
import { ChunkError } from "./errors.ts";
import {
  chunkDocumentVersion,
  CHUNKER_VERSION,
  DEFAULT_MAX_CHARS,
  deriveChunkId,
  sha256Hex,
} from "./index.ts";

const doc = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  content: "para one\n\npara two",
  documentId: "doc-1",
  namespace: "homelab-docs",
  versionId: "v1",
  ...overrides,
});

const MARKDOWN_DOC = `# Install

First paragraph with enough words to stand alone as a chunk.

## Prerequisites

- item one
- item two

\`\`\`bash
export FOO=1
## not a heading inside a fence
\`\`\`

Closing paragraph in the prerequisites section.

## Next steps

Run the installer and verify the cluster is healthy afterwards.`;

// --- determinism + identity ---

it.effect(
  "chunking is deterministic: same content, same chunks, byte for byte",
  () =>
    Effect.gen(function* run() {
      const first = yield* chunkDocumentVersion(
        doc({ content: MARKDOWN_DOC, format: "markdown" })
      );
      const second = yield* chunkDocumentVersion(
        doc({ content: MARKDOWN_DOC, format: "markdown" })
      );
      assert.deepEqual(second, first);
      assert.isAbove(first.length, 1, "fixture must produce multiple chunks");
    })
);

it.effect(
  "chunk ids mix document, chunker version, position, and content hash",
  () =>
    Effect.sync(() => {
      const base = {
        contentHash: sha256Hex("same text"),
        documentId: "doc-1",
        idx: 0,
      };
      const id = deriveChunkId(base);
      assert.match(id, /^k_[0-9a-f]{32}$/u);
      assert.equal(
        deriveChunkId({ ...base, chunkerVersion: CHUNKER_VERSION }),
        id
      );
      assert.notEqual(deriveChunkId({ ...base, documentId: "doc-2" }), id);
      assert.notEqual(deriveChunkId({ ...base, idx: 1 }), id);
      assert.notEqual(
        deriveChunkId({ ...base, contentHash: sha256Hex("other") }),
        id
      );
      assert.notEqual(
        deriveChunkId({ ...base, chunkerVersion: "chunk-v2" }),
        id
      );
    })
);

it.effect(
  "reprocessing an unchanged version re-derives identical chunk ids",
  () =>
    Effect.gen(function* run() {
      const input = doc({ content: MARKDOWN_DOC, format: "markdown" });
      const first = yield* chunkDocumentVersion(input);
      const second = yield* chunkDocumentVersion(
        doc({ content: MARKDOWN_DOC, format: "markdown" })
      );
      assert.deepEqual(
        second.map((chunk) => chunk.chunkId),
        first.map((chunk) => chunk.chunkId)
      );
    })
);

it.effect("every chunk text is an exact content slice at its offsets", () =>
  Effect.gen(function* run() {
    for (const format of ["markdown", "text", "code"] as const) {
      const content =
        format === "code" ? "a b c\nlonger line two\n\nx" : MARKDOWN_DOC;
      const chunks = yield* chunkDocumentVersion(doc({ content, format }), {
        maxChars: 40,
      });
      assert.isAbove(chunks.length, 0);
      for (const chunk of chunks) {
        assert.equal(
          chunk.text,
          content.slice(chunk.startOffset, chunk.endOffset)
        );
        assert.isBelow(chunk.startOffset, chunk.endOffset);
        assert.isAbove(chunk.text.trim().length, 0);
      }
    }
  })
);

// --- citation anchors ---

it.effect("markdown chunks cite their heading chain and char offsets", () =>
  Effect.gen(function* run() {
    const chunks = yield* chunkDocumentVersion(
      doc({ content: MARKDOWN_DOC, format: "markdown" })
    );
    const paths = chunks.map(
      (chunk) =>
        chunk.anchors.find((anchor) => anchor.type === "heading")?.value ?? null
    );
    assert.deepEqual(paths, [
      "Install",
      "Install > Prerequisites",
      "Install > Prerequisites",
      "Install > Prerequisites",
      "Install > Next steps",
    ]);
    for (const chunk of chunks) {
      const offset = chunk.anchors.find((anchor) => anchor.type === "offset");
      assert.ok(offset, "every markdown chunk carries an offset anchor");
      assert.equal(
        offset?.type === "offset" ? offset.start : null,
        chunk.startOffset
      );
      assert.equal(
        offset?.type === "offset" ? offset.end : null,
        chunk.endOffset
      );
    }
  })
);

it.effect("fenced code stays whole and its headings stay code", () =>
  Effect.gen(function* run() {
    const content =
      '# Section\n\nIntro sentence.\n\n```bash\nfor i in 1 2 3\ndo echo "$i"\ndone\n```\n\nAfter.\n';
    const chunks = yield* chunkDocumentVersion(
      doc({ content, format: "markdown" })
    );
    const fenced = chunks.find((chunk) => chunk.text.includes("do echo"));
    assert.ok(fenced, "fence must be chunked");
    assert.ok(
      fenced.text.startsWith("```bash") &&
        fenced.text.trimEnd().endsWith("```"),
      `fence must stay atomic: ${JSON.stringify(fenced.text)}`
    );
    // The `for` heading-like lines inside the fence never split it.
    assert.equal(
      fenced.anchors.find((anchor) => anchor.type === "heading")?.value,
      "Section"
    );
  })
);

it.effect("anchors survive the retrieval-side #56 round trip", () =>
  Effect.gen(function* run() {
    const chunks = yield* chunkDocumentVersion(
      doc({ content: MARKDOWN_DOC, format: "markdown" })
    );
    for (const chunk of chunks) {
      assert.deepEqual(yield* parseAnchors(chunk.anchors, "test"), [
        ...chunk.anchors,
      ]);
    }
    const codeChunks = yield* chunkDocumentVersion(
      doc({ content: "a\nb\nc\nd\n", format: "code" })
    );
    for (const chunk of codeChunks) {
      assert.deepEqual(yield* parseAnchors(chunk.anchors, "test"), [
        ...chunk.anchors,
      ]);
    }
  })
);

it.effect("code chunks cite 1-based line ranges and never split a line", () =>
  Effect.gen(function* run() {
    const lines = Array.from(
      { length: 9 },
      (_, i) => `line ${i + 1} content`
    ).join("\n");
    const chunks = yield* chunkDocumentVersion(
      doc({ content: lines, format: "code" }),
      { maxChars: 30 }
    );
    let expectedLine = 1;
    for (const chunk of chunks) {
      const [anchor] = chunk.anchors;
      assert.equal(anchor?.type, "offset");
      assert.equal(
        anchor?.type === "offset" ? anchor.start : null,
        expectedLine,
        "line ranges must be contiguous"
      );
      const end = anchor?.type === "offset" ? anchor.end : null;
      assert.equal(anchor?.value, `L${expectedLine}-L${end}`);
      const textLines = chunk.text.split("\n");
      assert.equal(end, expectedLine + textLines.length - 1);
      assert.equal(chunk.startLine, expectedLine);
      assert.equal(chunk.endLine, end);
      expectedLine = (end ?? 0) + 1;
    }
    assert.equal(
      expectedLine,
      10,
      "line ranges must cover the file exactly once"
    );
  })
);

it.effect(
  "oversized prose splits at line or sentence boundaries, deterministically",
  () =>
    Effect.gen(function* run() {
      const sentences = Array.from(
        { length: 12 },
        (_, i) => `Sentence number ${i + 1} ends here.`
      ).join(" ");
      const pieces = yield* chunkDocumentVersion(doc({ content: sentences }), {
        maxChars: 60,
      });
      assert.isAbove(pieces.length, 2);
      for (const piece of pieces) {
        assert.ok(
          piece.text.length <= 60 || piece.text.length === sentences.length,
          "only an unbreakable remainder may exceed maxChars"
        );
      }
      const again = yield* chunkDocumentVersion(doc({ content: sentences }), {
        maxChars: 60,
      });
      assert.deepEqual(again, pieces);
      // No content lost: rejoining the pieces reproduces the sentence stream.
      const rejoined = pieces.map((piece) => piece.text).join(" ");
      assert.equal(rejoined.split(/\s+/u).join(" "), sentences);
    })
);

// --- format handling + validation ---

it.effect("text format chunks paragraphs without heading anchors", () =>
  Effect.gen(function* run() {
    const chunks = yield* chunkDocumentVersion(
      doc({ content: "alpha\n\nbeta", format: "text" })
    );
    // Small paragraphs merge up to maxChars; no heading structure exists.
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]?.text, "alpha\n\nbeta");
    assert.deepEqual(
      chunks.flatMap((chunk) =>
        chunk.anchors.filter((anchor) => anchor.type === "heading")
      ),
      []
    );
  })
);

it.effect("empty and whitespace-only content produce no chunks", () =>
  Effect.gen(function* run() {
    assert.deepEqual(yield* chunkDocumentVersion(doc({ content: "" })), []);
    assert.deepEqual(
      yield* chunkDocumentVersion(doc({ content: "  \n\t\n " })),
      []
    );
    // Code chunks raw lines, so a whitespace-only line could survive as a chunk.
    assert.deepEqual(
      yield* chunkDocumentVersion(
        doc({ content: "  \n\t\n ", format: "code" })
      ),
      []
    );
  })
);

it.effect(
  "invalid documents and options fail through the typed error channel",
  () =>
    Effect.gen(function* run() {
      const cases: readonly {
        field: RegExp;
        input: Record<string, unknown>;
        options?: unknown;
      }[] = [
        { field: /documentId/u, input: doc({ documentId: "" }) },
        { field: /versionId/u, input: doc({ versionId: "" }) },
        { field: /namespace/u, input: doc({ namespace: "bad namespace!" }) },
        { field: /content/u, input: doc({ content: undefined }) },
        {
          field: /format/u,
          input: doc(),
          options: { format: "yaml" },
        },
        { field: /maxChars/u, input: doc(), options: { maxChars: 0 } },
        { field: /maxChars/u, input: doc(), options: { maxChars: 1.5 } },
      ];
      for (const { input, options, field } of cases) {
        const error = yield* Effect.flip(chunkDocumentVersion(input, options));
        assert.instanceOf(error, ChunkError);
        assert.match(error.message, field);
      }
    })
);

it.effect("default chunker settings: text format, 1200-char cap", () =>
  Effect.gen(function* run() {
    const content = `${"x".repeat(DEFAULT_MAX_CHARS + 1)}`;
    const chunks = yield* chunkDocumentVersion(doc({ content }));
    assert.equal(chunks.length, 2);
    assert.equal(chunks[0]?.text.length, DEFAULT_MAX_CHARS);
    for (const chunk of chunks) {
      assert.equal(chunk.chunkerVersion, CHUNKER_VERSION);
    }
  })
);
