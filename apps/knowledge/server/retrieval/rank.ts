import { Data, Effect, Result, Schema } from "effect";

// BM25's saturation (k1) and length-normalisation (b) constants. They are
// fixed here because both the memory store and the eval harness rank with
// these exact values; a caller that needs another tuning passes it in.
export const BM25_K1 = 1.2;
export const BM25_B = 0.75;

// Splitting a string cannot fail, so tokenize stays synchronous: there is no
// value here that decoding could make safer, and the callers use it in a hot
// loop over every chunk.
export const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0);

export const bm25Idf = (docFrequency: number, totalDocs: number): number =>
  Math.log(1 + (totalDocs - docFrequency + 0.5) / (docFrequency + 0.5));

export const bm25TermScore = (
  termFrequency: number,
  docFrequency: number,
  totalDocs: number,
  docLength: number,
  averageDocLength: number,
  k1 = BM25_K1,
  b = BM25_B
): number => {
  // A term absent from the query result or the corpus contributes nothing;
  // that is a real zero, not a missing reading.
  if (termFrequency <= 0 || totalDocs <= 0 || docFrequency <= 0) {
    return 0;
  }
  const idf = bm25Idf(docFrequency, totalDocs);
  const norm = 1 - b + b * (docLength / averageDocLength);
  return idf * ((termFrequency * (k1 + 1)) / (termFrequency + k1 * norm));
};

export const cosineSimilarity = (
  a: readonly number[],
  b: readonly number[]
): number | null => {
  if (a.length === 0 || a.length !== b.length) {
    return null;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === undefined || y === undefined) {
      return null;
    }
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  // A zero-length vector has no direction, so it has no cosine.
  if (normA === 0 || normB === 0) {
    return null;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
};

// ── Validated boundaries ───────────────────────────────────────────────────
// The functions above keep the legacy sentinels the current stores rely on
// (zero for an absent term, null for an unscoreable pair). The Effects below
// decode the same numbers against their real domains first, so the rebuilt
// store can hand in an impossible setting — a negative count, an average
// length of zero, a vector pair that cannot be compared — and get a typed
// issue instead of a quiet NaN.

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const PositiveCount = Schema.Int.check(Schema.isGreaterThan(0));
const PositiveFinite = Schema.Finite.check(Schema.isGreaterThan(0));
const TuningB = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1)
);

const Bm25IdfInputSchema = Schema.Struct({
  docFrequency: Count,
  totalDocs: PositiveCount,
});

const Bm25TermScoreInputSchema = Schema.Struct({
  averageDocLength: PositiveFinite,
  b: TuningB,
  docFrequency: Count,
  docLength: Count,
  k1: PositiveFinite,
  termFrequency: Count,
  totalDocs: PositiveCount,
});

const VectorSchema = Schema.NonEmptyArray(Schema.Finite);

// Every reason ranking can refuse a value. The kinds stay distinct so a
// caller can tell an invalid tuning from a pair that cannot be compared
// without parsing the message.
export const RankErrorKind = Schema.Literals([
  "invalid-bm25-idf",
  "invalid-bm25-term",
  "invalid-vector",
  "dimension-mismatch",
  "zero-vector",
]);

export class RankError extends Data.TaggedError("RankError")<{
  readonly kind: typeof RankErrorKind.Type;
  readonly message: string;
}> {}

const decodeBm25Idf = Schema.decodeUnknownResult(Bm25IdfInputSchema);
const decodeBm25TermScore = Schema.decodeUnknownResult(
  Bm25TermScoreInputSchema
);
const decodeVector = Schema.decodeUnknownResult(VectorSchema);

export const bm25IdfEffect = (
  docFrequency: number,
  totalDocs: number
): Effect.Effect<number, RankError> =>
  Effect.gen(function* bm25IdfBoundary() {
    const decoded = yield* Effect.fromResult(
      Result.mapError(
        decodeBm25Idf({ docFrequency, totalDocs }),
        (issue) =>
          new RankError({ kind: "invalid-bm25-idf", message: issue.message })
      )
    );
    return bm25Idf(decoded.docFrequency, decoded.totalDocs);
  });

export const bm25TermScoreEffect = (
  termFrequency: number,
  docFrequency: number,
  totalDocs: number,
  docLength: number,
  averageDocLength: number,
  options: { readonly b?: number; readonly k1?: number } = {}
): Effect.Effect<number, RankError> =>
  Effect.gen(function* bm25TermScoreBoundary() {
    const decoded = yield* Effect.fromResult(
      Result.mapError(
        decodeBm25TermScore({
          averageDocLength,
          // The defaults are applied before decoding, so the schema only
          // ever sees a concrete tuning value.
          b: options.b ?? BM25_B,
          docFrequency,
          docLength,
          k1: options.k1 ?? BM25_K1,
          termFrequency,
          totalDocs,
        }),
        (issue) =>
          new RankError({ kind: "invalid-bm25-term", message: issue.message })
      )
    );
    return bm25TermScore(
      decoded.termFrequency,
      decoded.docFrequency,
      decoded.totalDocs,
      decoded.docLength,
      decoded.averageDocLength,
      decoded.k1,
      decoded.b
    );
  });

export const cosineSimilarityEffect = (
  a: readonly number[],
  b: readonly number[]
): Effect.Effect<number, RankError> =>
  Effect.gen(function* cosineSimilarityBoundary() {
    const left = yield* Effect.fromResult(
      Result.mapError(
        decodeVector(a),
        (issue) =>
          new RankError({ kind: "invalid-vector", message: issue.message })
      )
    );
    const right = yield* Effect.fromResult(
      Result.mapError(
        decodeVector(b),
        (issue) =>
          new RankError({ kind: "invalid-vector", message: issue.message })
      )
    );
    if (left.length !== right.length) {
      return yield* new RankError({
        kind: "dimension-mismatch",
        message: `cosine: vectors differ in length, ${left.length} vs ${right.length}`,
      });
    }
    const similarity = cosineSimilarity(left, right);
    if (similarity === null) {
      return yield* new RankError({
        kind: "zero-vector",
        message: "cosine: a zero-magnitude vector has no direction to compare",
      });
    }
    return similarity;
  });
