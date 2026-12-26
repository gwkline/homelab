import { Effect, Schema } from "effect";

import { KNOWLEDGE_NAMESPACE_PATTERN } from "../schema/index.ts";
import { toPgvectorLiteral } from "../search/pgvector.ts";
import { embedChunkTexts } from "./engine.ts";
import type { EmbeddingWorkerConfig } from "./engine.ts";

type Query = (
  text: string,
  params: readonly unknown[]
) => Effect.Effect<readonly Record<string, unknown>[], unknown>;

const Options = Schema.Struct({
  batchSize: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(10_000)
  ),
  cursor: Schema.optionalKey(Schema.NonEmptyString),
  dryRun: Schema.Boolean,
  maxChunks: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  maxFailures: Schema.Natural,
  namespace: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(KNOWLEDGE_NAMESPACE_PATTERN))
  ),
});
export type BackfillOptions = typeof Options.Type;

export interface BackfillSummary {
  readonly failed: number;
  readonly lastChunkId: string | null;
  readonly model: string;
  readonly remaining: number;
  readonly scanned: number;
  readonly updated: number;
}

const ChunkRows = Schema.Array(
  Schema.Struct({
    chunk_id: Schema.NonEmptyString,
    content_hash: Schema.String,
    text: Schema.String,
  })
);
const UpdatedRows = Schema.Array(
  Schema.Struct({ chunk_id: Schema.NonEmptyString })
);
const RemainingRows = Schema.Tuple([
  Schema.Struct({
    remaining: Schema.NumberFromString.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0)
    ),
  }),
]);

const eligible = `valid_to IS NULL AND (embedding IS NULL OR embedding_model IS DISTINCT FROM $1)
  AND ($2::text IS NULL OR namespace = $2)`;
const scanSql = `SELECT chunk_id, content_hash, text FROM chunks
WHERE ${eligible} AND ($3::text IS NULL OR chunk_id > $3)
ORDER BY chunk_id ASC LIMIT $4`;
const updateSql = `UPDATE chunks c SET embedding = b.vector::vector, embedding_model = $1
FROM unnest($2::text[], $3::text[], $4::text[]) AS b(id, content_hash, vector)
WHERE c.chunk_id = b.id AND c.content_hash = b.content_hash AND c.valid_to IS NULL
  AND (c.embedding IS NULL OR c.embedding_model IS DISTINCT FROM $1)
RETURNING c.chunk_id`;
const remainingSql = `SELECT count(*)::text AS remaining FROM chunks WHERE ${eligible}`;

export const backfillEmbeddings = Effect.fn("backfillEmbeddings")(
  function* backfill(
    query: Query,
    config: EmbeddingWorkerConfig,
    input: BackfillOptions
  ) {
    const options = yield* Schema.decodeUnknownEffect(Options)(input);
    const { model } = config.provider;
    const scope = [model, options.namespace ?? null];
    let lastChunkId = options.cursor ?? null;
    let scanned = 0;
    let updated = 0;
    let failed = 0;
    while (
      scanned < (options.maxChunks ?? Infinity) &&
      failed <= options.maxFailures
    ) {
      const limit = Math.min(
        options.batchSize,
        (options.maxChunks ?? Infinity) - scanned
      );
      const rows = yield* query(scanSql, [...scope, lastChunkId, limit]).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ChunkRows))
      );
      const last = rows.at(-1);
      if (last === undefined) {
        break;
      }
      lastChunkId = last.chunk_id;
      scanned += rows.length;
      if (!options.dryRun) {
        const { embeddings, failures } = yield* embedChunkTexts(
          rows.map((row) => row.text),
          config
        );
        failed += failures.size;
        const candidates = rows.flatMap((row, index) => {
          const vector = embeddings.get(index);
          return vector === undefined
            ? []
            : [{ ...row, vector: toPgvectorLiteral(vector) }];
        });
        if (candidates.length > 0) {
          const written = yield* query(updateSql, [
            model,
            candidates.map((row) => row.chunk_id),
            candidates.map((row) => row.content_hash),
            candidates.map((row) => row.vector),
          ]).pipe(Effect.flatMap(Schema.decodeUnknownEffect(UpdatedRows)));
          updated += written.length;
        }
      }
    }
    const [{ remaining }] = yield* query(remainingSql, scope).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(RemainingRows))
    );
    return {
      failed,
      lastChunkId,
      model,
      remaining,
      scanned,
      updated,
    } satisfies BackfillSummary;
  }
);
