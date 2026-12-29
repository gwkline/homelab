import { Data, Effect, Result, Schema } from "effect";

// Reciprocal Rank Fusion (Cormack et al. 2009). BM25 scores and vector
// distances are not comparable, so fusion trusts only ranks: each channel
// contributes 1 / (k + rank). The result is pure and deterministic; the
// Effect carries the validation failures a handmade ranking can have.

/** Higher values flatten the curve so deep ranks matter more. */
export const DEFAULT_RRF_K = 60;

/** Only the first `windowSize` candidates of each channel participate. */
export const DEFAULT_WINDOW_SIZE = 100;

// A channel name is an open grammar: retrieval scores with bm25 and vector
// today, but fusion only needs a stable key for the rank map, so a new
// channel is another ranking rather than a change here.
const ChannelRankingSchema = Schema.Struct({
  candidates: Schema.Array(Schema.String),
  channel: Schema.String,
});
export type ChannelRanking = typeof ChannelRankingSchema.Type;

// The knobs stay numbers at the structural boundary so a non-finite k is a
// readable fusion failure rather than a generic decode issue. The defaults
// apply when the caller omits a knob.
const FusionOptionsSchema = Schema.Struct({
  // @effect-diagnostics-next-line schemaNumber:off -- non-finite k gets a specific FusionError below
  k: Schema.optional(Schema.Number),
  // @effect-diagnostics-next-line schemaNumber:off -- non-finite window sizes get a specific FusionError below
  windowSize: Schema.optional(Schema.Number),
});
export type FusionOptions = typeof FusionOptionsSchema.Type;

export interface FusedCandidate {
  readonly chunkId: string;
  readonly score: number;
  /** Per contributing channel; channels that missed the chunk are absent. */
  readonly ranks: Record<string, number>;
}

// Every reason a ranking can be refused. The kinds stay distinct so a
// caller can tell a bad setting from a malformed channel without parsing
// the message.
export const FusionErrorKind = Schema.Literals([
  "invalid-input",
  "invalid-options",
  "empty-channel",
  "duplicate-channel",
  "duplicate-candidate",
]);

export class FusionError extends Data.TaggedError("FusionError")<{
  readonly kind: typeof FusionErrorKind.Type;
  readonly message: string;
}> {}

const decodeRankings = Schema.decodeUnknownResult(
  Schema.Array(ChannelRankingSchema)
);
const decodeOptions = Schema.decodeUnknownResult(FusionOptionsSchema);

/** Ties break on best single-channel rank, then chunk id. */
const compareFusedCandidates = (
  a: FusedCandidate,
  b: FusedCandidate
): number => {
  if (a.score !== b.score) {
    return b.score - a.score;
  }
  const bestA = Math.min(...Object.values(a.ranks));
  const bestB = Math.min(...Object.values(b.ranks));
  if (bestA !== bestB) {
    return bestA - bestB;
  }
  if (a.chunkId !== b.chunkId) {
    return a.chunkId < b.chunkId ? -1 : 1;
  }
  return 0;
};

/**
 * Fuse per-channel rankings into one ordering. A chunk repeated within one
 * channel is refused; the same chunk across channels merges.
 */
export const fuseReciprocalRank = (
  rankings: readonly ChannelRanking[],
  options: FusionOptions = {}
): Effect.Effect<readonly FusedCandidate[], FusionError> =>
  Effect.gen(function* fuse() {
    const decodedRankings = yield* Effect.fromResult(
      Result.mapError(
        decodeRankings(rankings),
        (issue) =>
          new FusionError({ kind: "invalid-input", message: issue.message })
      )
    );
    const decodedOptions = yield* Effect.fromResult(
      Result.mapError(
        decodeOptions(options),
        (issue) =>
          new FusionError({ kind: "invalid-options", message: issue.message })
      )
    );

    const k = decodedOptions.k ?? DEFAULT_RRF_K;
    const windowSize = decodedOptions.windowSize ?? DEFAULT_WINDOW_SIZE;
    if (!Number.isFinite(k) || k <= 0) {
      return yield* new FusionError({
        kind: "invalid-options",
        message: `fusion: k must be a finite number > 0, got ${k}`,
      });
    }
    if (!Number.isInteger(windowSize) || windowSize < 1) {
      return yield* new FusionError({
        kind: "invalid-options",
        message: `fusion: windowSize must be an integer >= 1, got ${windowSize}`,
      });
    }

    const windowed = new Map<string, readonly string[]>();
    for (const { channel, candidates } of decodedRankings) {
      if (channel.length === 0) {
        return yield* new FusionError({
          kind: "empty-channel",
          message: "fusion: channel name must be non-empty",
        });
      }
      if (windowed.has(channel)) {
        return yield* new FusionError({
          kind: "duplicate-channel",
          message: `fusion: duplicate channel "${channel}"`,
        });
      }
      const windowSlice = candidates.slice(0, windowSize);
      const seen = new Set<string>();
      for (const chunkId of windowSlice) {
        if (seen.has(chunkId)) {
          return yield* new FusionError({
            kind: "duplicate-candidate",
            message: `fusion: duplicate candidate "${chunkId}" in channel "${channel}"`,
          });
        }
        seen.add(chunkId);
      }
      windowed.set(channel, windowSlice);
    }

    const hits = new Map<string, Map<string, number>>();
    for (const [channel, candidates] of windowed) {
      for (const [index, chunkId] of candidates.entries()) {
        const byChannel = hits.get(chunkId) ?? new Map<string, number>();
        byChannel.set(channel, index + 1);
        hits.set(chunkId, byChannel);
      }
    }

    const fused: FusedCandidate[] = [];
    for (const [chunkId, ranks] of hits) {
      // Sum in sorted channel order so the float total is order-independent.
      const ordered = [...ranks.entries()].toSorted((x, y) =>
        x[0] < y[0] ? -1 : 1
      );
      let score = 0;
      for (const [, rank] of ordered) {
        score += 1 / (k + rank);
      }
      fused.push({ chunkId, ranks: Object.fromEntries(ranks), score });
    }

    return fused.toSorted(compareFusedCandidates);
  });
