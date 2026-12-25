import { Effect, ManagedRuntime } from "effect";
import { SqlClient } from "effect/sql";

import { sqlLayer } from "../server/postgres.ts";
import { migrateKnowledgeSchema } from "../src/schema/index.ts";

export interface ChunkFixture {
  chunkId: string;
  documentId: string;
  /** pgvector literal, e.g. `[1,0,0]`. */
  embedding?: string | null;
  embeddingModel?: string | null;
  namespace: string;
  superseded?: boolean;
  text: string;
}

/** Each fixture document has exactly one version, `<documentId>:v1`. */
export const fixtureVersionId = (documentId: string): string =>
  `${documentId}:v1`;

export const makeTestSql = async (url: string) =>
  ManagedRuntime.make(
    await Effect.runPromise(
      sqlLayer({
        applicationName: "knowledge-test",
        max: 1,
        statementTimeoutMs: 30_000,
        url,
      })
    )
  );

/**
 * Inserts raw chunk rows together with the namespace, document, and version
 * rows the schema's foreign keys demand, in a handful of set-based
 * statements so large corpora stay fast. Parents that already exist are
 * reused.
 */
export const insertChunkFixtures = Effect.fnUntraced(function* insertChunks(
  chunks: readonly ChunkFixture[]
) {
  const sql = yield* SqlClient.SqlClient;
  const documents = new Map(
    chunks.map((chunk) => [chunk.documentId, chunk.namespace])
  );
  yield* sql.unsafe(
    `INSERT INTO knowledge_namespace (name)
SELECT DISTINCT unnest($1::text[])
ON CONFLICT DO NOTHING`,
    [[...new Set(documents.values())]]
  );
  yield* sql.unsafe(
    `INSERT INTO document (id, namespace, source, external_id, content_hash)
SELECT d.id, d.namespace, 'test', d.id, md5(d.id)
FROM unnest($1::text[], $2::text[]) AS d(id, namespace)
ON CONFLICT DO NOTHING`,
    [[...documents.keys()], [...documents.values()]]
  );
  yield* sql.unsafe(
    `INSERT INTO document_version (id, document_id, version, content_hash)
SELECT d.id || ':v1', d.id, 1, md5(d.id)
FROM unnest($1::text[]) AS d(id)
ON CONFLICT DO NOTHING`,
    [[...documents.keys()]]
  );
  yield* sql.unsafe(
    `INSERT INTO chunks
  (chunk_id, document_id, version_id, namespace, text, content_hash, chunker_version, embedding, embedding_model, valid_to)
SELECT c.chunk_id, c.document_id, c.document_id || ':v1', c.namespace, c.text,
       md5(c.chunk_id), 'test-fixture', c.embedding::vector, c.model,
       CASE WHEN c.superseded THEN now() END
FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[])
  AS c(chunk_id, document_id, namespace, text, embedding, model, superseded)`,
    [
      chunks.map((chunk) => chunk.chunkId),
      chunks.map((chunk) => chunk.documentId),
      chunks.map((chunk) => chunk.namespace),
      chunks.map((chunk) => chunk.text),
      chunks.map((chunk) => chunk.embedding ?? null),
      chunks.map((chunk) => chunk.embeddingModel ?? null),
      chunks.map((chunk) => chunk.superseded === true),
    ]
  );
});

/** Brings the database at `url` up to the current schema, as ingest does. */
export const migrateDatabase = async (url: string): Promise<void> => {
  const layer = await Effect.runPromise(
    sqlLayer({
      applicationName: "knowledge-test",
      max: 1,
      statementTimeoutMs: 30_000,
      url,
    })
  );
  await Effect.runPromise(migrateKnowledgeSchema.pipe(Effect.provide(layer)));
};
