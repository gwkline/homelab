import { readFileSync } from "node:fs";

import { Effect, Result, Schema } from "effect";

import { pathMatchesPrefixes } from "../../src/search/path-prefix.ts";
import { bm25TermScore, cosineSimilarity, tokenize } from "./rank.ts";
import type {
  ChannelResults,
  ChunkRecord,
  CitationAnchor,
  RankedCandidate,
  RetrievalStore,
  SearchFilters,
  SearchOptions,
} from "./store.ts";
import { RetrievalStoreError, SearchOptionsSchema } from "./store.ts";

export const MemoryChunkInputSchema = Schema.Struct({
  anchors: Schema.Array(
    Schema.Struct({
      end: Schema.optional(Schema.Natural),
      start: Schema.optional(Schema.Natural),
      type: Schema.Literals(["offset", "heading"]),
      value: Schema.optional(Schema.NonEmptyString),
    })
  ),
  chunkId: Schema.NonEmptyString,
  embedding: Schema.optional(Schema.NullOr(Schema.Array(Schema.Finite))),
  tags: Schema.Array(Schema.String),
  text: Schema.NonEmptyString,
});
export type MemoryChunkInput = typeof MemoryChunkInputSchema.Type;

export const MemoryVersionInputSchema = Schema.Struct({
  chunks: Schema.Array(MemoryChunkInputSchema),
  provenance: Schema.Struct({
    ingestedAt: Schema.String,
    ingestionEventId: Schema.NonEmptyString,
  }),
  version: Schema.Struct({
    commit: Schema.NullOr(Schema.String),
    createdAt: Schema.String,
    status: Schema.Literals(["current", "superseded", "deleted"]),
    versionId: Schema.NonEmptyString,
  }),
});
export type MemoryVersionInput = typeof MemoryVersionInputSchema.Type;

export const MemoryDocumentInputSchema = Schema.Struct({
  documentId: Schema.NonEmptyString,
  namespace: Schema.String,
  source: Schema.Struct({
    kind: Schema.Literals(["github", "file", "url", "web", "git", "note"]),
    path: Schema.NullOr(Schema.String),
    sourceId: Schema.NonEmptyString,
    url: Schema.NullOr(Schema.String),
  }),
  title: Schema.String,
  versions: Schema.Array(MemoryVersionInputSchema),
});
export type MemoryDocumentInput = typeof MemoryDocumentInputSchema.Type;

// The embedder is a function, not data, so it declares its own guard. Tests
// inject one to control the vector channel without an embedding service.
const EmbedderSchema = Schema.declare<(text: string) => number[]>(
  (input): input is (text: string) => number[] => typeof input === "function"
);

export const MemoryStoreOptionsSchema = Schema.Struct({
  documents: Schema.Array(MemoryDocumentInputSchema),
  embedder: Schema.optionalKey(EmbedderSchema),
  embeddingDimensions: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0))
  ),
});
export type MemoryStoreOptions = typeof MemoryStoreOptionsSchema.Type;

const SeedFileSchema = Schema.Struct({
  documents: Schema.Array(MemoryDocumentInputSchema),
});

// Deterministic bag-of-words hashing embedder: not semantic, but exercises
// the vector channel without an embedding service.

// 32-bit XOR without bitwise operators (the lint config forbids them);
// arithmetically identical to `a ^ b` for 32-bit integers.
const xorUint32 = (a: number, b: number): number => {
  const modulus = 4_294_967_296;
  let x = ((a % modulus) + modulus) % modulus;
  let y = ((b % modulus) + modulus) % modulus;
  let result = 0;
  let place = 1;
  for (let i = 0; i < 32; i += 1) {
    const bitX = x % 2;
    const bitY = y % 2;
    if (bitX !== bitY) {
      result += place;
    }
    x = (x - bitX) / 2;
    y = (y - bitY) / 2;
    place *= 2;
  }
  return result >= 2_147_483_648 ? result - modulus : result;
};

export const hashEmbed = (text: string, dimensions = 64): number[] => {
  const vector = Array.from({ length: dimensions }, () => 0);
  for (const token of tokenize(text)) {
    let hash = 2_166_136_261;
    for (let i = 0; i < token.length; i += 1) {
      hash = xorUint32(hash, token.codePointAt(i) ?? 0);
      hash = Math.imul(hash, 16_777_619);
    }
    const index = Math.abs(hash) % dimensions;
    const slot = vector[index];
    if (slot !== undefined) {
      vector[index] = slot + 1;
    }
  }
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (norm === 0) {
    return vector;
  }
  return vector.map((v) => v / norm);
};

const decodeOptions = Schema.decodeUnknownResult(SearchOptionsSchema);

const storeError = (kind: "decode" | "invalid-input", message: string) =>
  new RetrievalStoreError({ kind, message });

// Anchor provenance is mandatory: a chunk with no anchor cannot be cited, so
// it never enters the store. The legacy constructor keeps the old message and
// a typed error rather than inventing an anchor.
const assertAnchors = (
  chunk: MemoryChunkInput
): readonly [CitationAnchor, ...CitationAnchor[]] => {
  const [first, ...rest] = chunk.anchors;
  if (first === undefined) {
    throw new RetrievalStoreError({
      kind: "invalid-input",
      message: `chunk ${chunk.chunkId} has no citation anchors; provenance is mandatory`,
    });
  }
  return [first, ...rest];
};

const chunkVisible = (chunk: ChunkRecord, filters: SearchFilters): boolean => {
  if (chunk.version.status === "deleted") {
    return false;
  }
  if (chunk.version.status === "superseded" && !filters.includeSuperseded) {
    return false;
  }
  for (const tag of filters.tags) {
    if (!chunk.tags.includes(tag)) {
      return false;
    }
  }
  if (
    filters.sourceIds.length > 0 &&
    !filters.sourceIds.includes(chunk.source.sourceId)
  ) {
    return false;
  }
  if (
    chunk.source.path !== null &&
    !pathMatchesPrefixes(chunk.source.path, filters.pathPrefixes ?? [])
  ) {
    return false;
  }
  return true;
};

const searchBm25 = (
  chunks: ChunkRecord[],
  options: SearchOptions
): RankedCandidate[] => {
  const queryTerms = [...new Set(tokenize(options.query))];
  if (queryTerms.length === 0 || chunks.length === 0) {
    return [];
  }
  const docs = chunks.map((chunk) => {
    const tokens = tokenize(`${chunk.title} ${chunk.text}`);
    const counts = new Map<string, number>();
    for (const token of tokens) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    return { chunk, counts, length: tokens.length };
  });
  const totalDocs = docs.length;
  const averageDocLength =
    docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(totalDocs, 1);
  const docFrequency = new Map<string, number>();
  for (const term of queryTerms) {
    let df = 0;
    for (const doc of docs) {
      if ((doc.counts.get(term) ?? 0) > 0) {
        df += 1;
      }
    }
    docFrequency.set(term, df);
  }
  const scored: RankedCandidate[] = [];
  for (const doc of docs) {
    let score = 0;
    for (const term of queryTerms) {
      const df = docFrequency.get(term) ?? 0;
      score += bm25TermScore(
        doc.counts.get(term) ?? 0,
        df,
        totalDocs,
        doc.length,
        averageDocLength
      );
    }
    if (score > 0) {
      scored.push({ bm25Score: score, chunk: doc.chunk, vectorScore: null });
    }
  }
  scored.sort((a, b) => {
    const sa = a.bm25Score ?? 0;
    const sb = b.bm25Score ?? 0;
    if (sb !== sa) {
      return sb - sa;
    }
    return a.chunk.chunkId.localeCompare(b.chunk.chunkId);
  });
  return scored.slice(0, options.limitPerChannel);
};

const searchVector = (
  chunks: ChunkRecord[],
  options: SearchOptions
): RankedCandidate[] => {
  if (!options.queryEmbedding) {
    return [];
  }
  const scored: RankedCandidate[] = [];
  for (const chunk of chunks) {
    if (!chunk.embedding) {
      continue;
    }
    const similarity = cosineSimilarity(
      options.queryEmbedding,
      chunk.embedding
    );
    if (similarity !== null && similarity > 0) {
      scored.push({ bm25Score: null, chunk, vectorScore: similarity });
    }
  }
  scored.sort((a, b) => {
    const sa = a.vectorScore ?? 0;
    const sb = b.vectorScore ?? 0;
    if (sb !== sa) {
      return sb - sa;
    }
    return a.chunk.chunkId.localeCompare(b.chunk.chunkId);
  });
  return scored.slice(0, options.limitPerChannel);
};

export class MemoryStore implements RetrievalStore {
  private readonly chunks: ChunkRecord[];
  private readonly embedder: (text: string) => number[];

  constructor(options: MemoryStoreOptions) {
    const decoded = Schema.decodeUnknownSync(MemoryStoreOptionsSchema)(options);
    this.embedder =
      decoded.embedder ??
      ((input) => hashEmbed(input, decoded.embeddingDimensions));
    const chunks: ChunkRecord[] = [];
    for (const doc of decoded.documents) {
      for (const version of doc.versions) {
        for (const chunk of version.chunks) {
          chunks.push({
            anchors: assertAnchors(chunk),
            chunkId: chunk.chunkId,
            documentId: doc.documentId,
            embedding: chunk.embedding === undefined ? null : chunk.embedding,
            namespace: doc.namespace,
            provenance: version.provenance,
            source: doc.source,
            tags: chunk.tags,
            text: chunk.text,
            title: doc.title,
            version: version.version,
          });
        }
      }
    }
    this.chunks = chunks;
  }

  get size(): number {
    return this.chunks.length;
  }

  embedQuery(query: string): number[] | null {
    const embedding = this.embedder(query);
    return embedding.some((v) => v !== 0) ? embedding : null;
  }

  /** The Effect primary: options decode in the error channel. */
  searchEffect(
    options: SearchOptions
  ): Effect.Effect<ChannelResults, RetrievalStoreError> {
    const { chunks } = this;
    return Effect.gen(function* search() {
      const decoded = yield* Effect.fromResult(
        Result.mapError(decodeOptions(options), (issue) =>
          storeError("decode", issue.message)
        )
      );
      const namespaces = decoded.namespaces ?? [decoded.namespace];
      const visible = chunks.filter(
        (chunk) =>
          (namespaces.length === 0 || namespaces.includes(chunk.namespace)) &&
          chunkVisible(chunk, decoded.filters)
      );
      return {
        bm25: searchBm25(visible, decoded),
        vector: searchVector(visible, decoded),
      };
    });
  }

  /** Promise adapter for store callers outside the Effect runtime. */
  search(options: SearchOptions): Promise<ChannelResults> {
    return Effect.runPromise(this.searchEffect(options));
  }
}

// Seed fixture for local/dev runs without DATABASE_URL; same shape as
// MemoryStoreOptions.documents.
export const memoryStoreFromSeedFile = (path: string): MemoryStore => {
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new RetrievalStoreError({
      kind: "invalid-input",
      message: `KNOWLEDGE_SEED_FILE ${path} unreadable: ${reason}`,
    });
  }
  let seed: typeof SeedFileSchema.Type;
  try {
    seed = Schema.decodeUnknownSync(SeedFileSchema)(JSON.parse(raw));
  } catch (error) {
    throw new RetrievalStoreError({
      kind: "decode",
      message: `KNOWLEDGE_SEED_FILE ${path} must be {"documents": [...]}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    });
  }
  return new MemoryStore({ documents: seed.documents });
};
