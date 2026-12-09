import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";

import { chunkError } from "./errors.ts";
import type { ChunkError } from "./errors.ts";
import {
  assembleChunks,
  scanLines,
  segmentMarkdown,
  segmentText,
  splitOversized,
} from "./layout.ts";
import type { Segment } from "./layout.ts";
import {
  CHUNKER_VERSION,
  DEFAULT_MAX_CHARS,
  ChunkerOptionsSchema,
  NormalizedDocumentVersionSchema,
} from "./schema.ts";
import type {
  ChunkFormat,
  ChunkIdentity,
  ChunkerOptions as ChunkerOptionsType,
  CitationAnchor,
  NormalizedDocumentVersion as NormalizedDocumentVersionType,
  PreparedChunk,
} from "./schema.ts";

export const sha256Hex = (value: string): string =>
  createHash("sha256").update(value, "utf-8").digest("hex");

/**
 * Mixes document, chunker version, position, and content hash, so any content
 * or chunker change derives a new id instead of mutating a chunk in place.
 */
export const deriveChunkId = (identity: ChunkIdentity): string => {
  const version = identity.chunkerVersion ?? CHUNKER_VERSION;
  const digest = createHash("sha256")
    .update(
      `${identity.documentId}\u0000${version}\u0000${identity.idx}\u0000${identity.contentHash}`,
      "utf-8"
    )
    .digest("hex");
  return `k_${digest.slice(0, 32)}`;
};

const isSpaceChar = (char: string | undefined): boolean =>
  char !== undefined && /[ \t\r\n]/u.test(char);

// The line containing an offset, 1-based. `lineStarts` is sorted by
// construction, so the search never invents a line that does not exist.
const lineAtOffset = (lineStarts: number[], offset: number): number => {
  let low = 0;
  let high = lineStarts.length - 1;
  let found = 0;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if ((lineStarts[mid] ?? 0) <= offset) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found + 1;
};

interface DraftChunk {
  anchors: CitationAnchor[];
  contentHash: string;
  endLine: number;
  endOffset: number;
  startLine: number;
  startOffset: number;
  text: string;
}

const layoutSegments = (
  doc: NormalizedDocumentVersionType,
  format: ChunkFormat,
  maxChars: number
): { lineStarts: number[]; segments: Segment[] } => {
  const lines = scanLines(doc.content);
  const lineStarts = lines.map((line) => line.start);
  if (format === "code") {
    return {
      lineStarts,
      segments: lines.map((line) => ({
        end: line.end,
        headingPath: "",
        kind: "line",
        start: line.start,
      })),
    };
  }
  const raw =
    format === "markdown"
      ? segmentMarkdown(doc.content, lines)
      : segmentText(lines);
  return {
    lineStarts,
    segments: raw.flatMap((segment) =>
      segment.end - segment.start > maxChars
        ? splitOversized(doc.content, segment, maxChars)
        : [segment]
    ),
  };
};

const anchorsFor = (
  format: ChunkFormat,
  headingPath: string,
  start: number,
  end: number,
  startLine: number,
  endLine: number
): CitationAnchor[] => {
  if (format === "code") {
    return [
      {
        end: endLine,
        start: startLine,
        type: "offset",
        value: `L${startLine}-L${endLine}`,
      },
    ];
  }
  const anchors: CitationAnchor[] = [];
  if (headingPath !== "") {
    anchors.push({ type: "heading", value: headingPath });
  }
  anchors.push({ end, start, type: "offset" });
  return anchors;
};

const draftFrom = (
  format: ChunkFormat,
  content: string,
  raw: Segment,
  lineStarts: number[]
): DraftChunk => {
  let { end, start } = raw;
  while (start < end && isSpaceChar(content[start])) {
    start += 1;
  }
  while (end > start && isSpaceChar(content[end - 1])) {
    end -= 1;
  }
  const text = content.slice(start, end);
  const startLine = lineAtOffset(lineStarts, start);
  const lastOffset = end > start ? end - 1 : start;
  const endLine = lineAtOffset(lineStarts, lastOffset);
  return {
    anchors: anchorsFor(
      format,
      raw.headingPath,
      start,
      end,
      startLine,
      endLine
    ),
    contentHash: sha256Hex(text),
    endLine,
    endOffset: end,
    startLine,
    startOffset: start,
    text,
  };
};

const chunkDecoded = (
  doc: NormalizedDocumentVersionType,
  options: ChunkerOptionsType
): PreparedChunk[] => {
  const format = options.format ?? doc.format ?? "text";
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const { lineStarts, segments } = layoutSegments(doc, format, maxChars);
  return assembleChunks(segments, maxChars)
    .map((raw) => draftFrom(format, doc.content, raw, lineStarts))
    .filter((draft) => draft.text.length > 0)
    .map((draft, idx) => ({
      ...draft,
      chunkId: deriveChunkId({
        contentHash: draft.contentHash,
        documentId: doc.documentId,
        idx,
      }),
      chunkerVersion: CHUNKER_VERSION,
      documentId: doc.documentId,
      idx,
      namespace: doc.namespace,
      versionId: doc.versionId,
    }));
};

const decodeDocument = Schema.decodeUnknownEffect(
  NormalizedDocumentVersionSchema
);
const decodeOptions = Schema.decodeUnknownEffect(ChunkerOptionsSchema);

/**
 * Chunks one decoded-version payload. Both the document and the options are
 * decoded at this boundary, so a bad document or policy fails on the Effect
 * channel instead of throwing out of ingest.
 */
export const chunkDocumentVersion = (
  input: unknown,
  options: unknown = {}
): Effect.Effect<PreparedChunk[], ChunkError> =>
  Effect.gen(function* chunkDocumentVersionEffect() {
    const document = yield* decodeDocument(input).pipe(
      Effect.mapError((error) => chunkError("document", error.message))
    );
    const resolved = yield* decodeOptions(options).pipe(
      Effect.mapError((error) => chunkError("options", error.message))
    );
    return chunkDecoded(document, resolved);
  });
