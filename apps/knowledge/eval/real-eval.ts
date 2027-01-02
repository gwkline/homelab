import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import process from "node:process";
import { parseArgs } from "node:util";

import { Effect, ManagedRuntime, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { sinkEmbeddingConfigFromEnv } from "../server/ingest/knowledge-sink.ts";
import { sqlLayer, sqlQuery } from "../server/postgres.ts";
import { CONFIG_DEFAULTS } from "../server/retrieval/config.ts";
import { PgRetrievalStore } from "../server/retrieval/pg-store.ts";
import type {
  ChannelResults,
  ChunkRecord,
  RetrievalStore,
} from "../server/retrieval/store.ts";
import type { EmbeddingWorkerConfig } from "../src/embed/engine.ts";
import { DEFAULT_EMBEDDING_MODEL } from "../src/embed/providers.ts";
import { processDocumentVersion } from "../src/ingest/index.ts";
import {
  KNOWLEDGE_SCHEMA_VERSION,
  migrateKnowledgeSchema,
} from "../src/schema/index.ts";
import { fuseReciprocalRank } from "../src/search/fusion.ts";
import {
  GOLDEN_CATEGORIES,
  GOLDEN_DOCS,
  GOLDEN_QUERIES,
  GOLDEN_SET_VERSION,
} from "./golden-set.ts";
import type { GoldenDoc, GoldenQuery } from "./golden-set.ts";
import { mrrAtK, noAnswerCorrectness, recallAtK } from "./metrics.ts";

const modes = ["hybrid", "bm25", "vector"] as const;
type Mode = (typeof modes)[number];
const TopK = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(CONFIG_DEFAULTS.maxTopK)
);
const evidenceFloor = { bm25: 4, cosine: 0.6 } as const;

export const REAL_EVAL_THRESHOLDS = {
  citationAccuracy: 1,
  mrrAtK: 0.85,
  noAnswerCorrectRate: 0.8,
  recallAtK: 0.9,
} as const;

const blobUrl = (doc: GoldenDoc, sha: string) =>
  `https://github.com/${doc.repo}/blob/${sha}/${doc.externalId.split("/").map(encodeURIComponent).join("/")}`;

type Citation = Pick<ChunkRecord, "source" | "version">;
type Quality = Readonly<
  Record<keyof typeof REAL_EVAL_THRESHOLDS, number | null>
>;
const validCitation = ({ source, version }: Citation, doc: GoldenDoc) =>
  source.kind === "github" &&
  source.path === doc.externalId &&
  source.sourceId === doc.repo &&
  source.url === blobUrl(doc, doc.commitSha) &&
  version.status === "current" &&
  version.commit === doc.commitSha &&
  version.commit !== doc.superseded?.commitSha;

export const scoreGoldenQuery = (
  query: GoldenQuery,
  docs: ReadonlyMap<string, GoldenDoc>,
  results: readonly Citation[],
  k: number
): Quality => {
  const relevant = [...query.relevantExternalIds];
  const top = results.slice(0, k);
  if (relevant.length === 0) {
    return {
      citationAccuracy: null,
      mrrAtK: null,
      noAnswerCorrectRate: noAnswerCorrectness(top.length),
      recallAtK: null,
    };
  }
  const paths = top.map(({ source }) => source.path ?? "");
  const cited = top.filter(
    ({ source }) => source.path !== null && relevant.includes(source.path)
  );
  const correct = cited.filter((citation) => {
    const doc = docs.get(citation.source.path ?? "");
    return doc !== undefined && validCitation(citation, doc);
  }).length;
  return {
    citationAccuracy: cited.length === 0 ? null : correct / cited.length,
    mrrAtK: mrrAtK(paths, relevant, k),
    noAnswerCorrectRate: null,
    recallAtK: recallAtK([...new Set(paths)], relevant, k),
  };
};

type Observation = Quality & { readonly latencyMs: number };
const average = (values: readonly (number | null)[]) => {
  const seen = values.filter((value) => value !== null);
  return seen.length === 0
    ? null
    : seen.reduce((sum, value) => sum + value, 0) / seen.length;
};

const aggregate = (rows: readonly Observation[]) => {
  const sorted = rows.map((row) => row.latencyMs).toSorted((a, b) => a - b);
  const percentile = (p: number) =>
    sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return {
    citationAccuracy: average(rows.map((row) => row.citationAccuracy)),
    latencyMs: {
      mean: average(sorted),
      p50: percentile(0.5),
      p95: percentile(0.95),
    },
    mrrAtK: average(rows.map((row) => row.mrrAtK)),
    noAnswerCorrectRate: average(rows.map((row) => row.noAnswerCorrectRate)),
    queries: rows.length,
    recallAtK: average(rows.map((row) => row.recallAtK)),
  };
};

export const gateRealEval = (quality: Quality) => {
  const failures = (
    Object.keys(REAL_EVAL_THRESHOLDS) as (keyof Quality)[]
  ).flatMap((metric) => {
    const actual = quality[metric];
    const minimum = REAL_EVAL_THRESHOLDS[metric];
    return actual !== null && Number.isFinite(actual) && actual >= minimum
      ? []
      : [{ actual, metric, minimum }];
  });
  return { failures, passed: failures.length === 0 };
};

const rank = async (channels: ChannelResults, mode: Mode, k: number) => {
  const bm25 = mode === "vector" ? [] : channels.bm25;
  const vector = mode === "bm25" ? [] : channels.vector;
  const bestBm25 = bm25[0]?.bm25Score ?? null;
  const bestCosine = vector[0]?.vectorScore ?? null;
  const abstained =
    (bestBm25 ?? -Infinity) < evidenceFloor.bm25 &&
    (bestCosine ?? -Infinity) < evidenceFloor.cosine;
  const supported = { abstained, bestBm25, bestCosine };
  if (abstained) {
    return { ...supported, chunks: [] };
  }
  const byId = new Map(
    [...bm25, ...vector].map(({ chunk }) => [chunk.chunkId, chunk])
  );
  const fused = await Effect.runPromise(
    fuseReciprocalRank(
      [
        { candidates: bm25.map(({ chunk }) => chunk.chunkId), channel: "bm25" },
        {
          candidates: vector.map(({ chunk }) => chunk.chunkId),
          channel: "vector",
        },
      ],
      { k: CONFIG_DEFAULTS.rrfK }
    )
  );
  const chunks = fused.slice(0, k).flatMap(({ chunkId }) => {
    const chunk = byId.get(chunkId);
    return chunk === undefined ? [] : [chunk];
  });
  return { ...supported, chunks };
};

const evaluateQuery = async (
  store: RetrievalStore,
  namespace: string,
  question: string,
  mode: Mode,
  k: number
) => {
  const start = performance.now();
  const queryEmbedding =
    mode === "bm25" ? null : await store.embedQuery?.(question);
  if (
    queryEmbedding === undefined ||
    (mode !== "bm25" && queryEmbedding === null)
  ) {
    throw new Error("query embedding unavailable");
  }
  const channels = await store.search({
    filters: {
      includeSuperseded: false,
      pathPrefixes: [],
      sourceIds: [],
      tags: [],
    },
    limitPerChannel: CONFIG_DEFAULTS.channelWindowFactor * k,
    namespace,
    query: question,
    queryEmbedding,
  });
  return {
    ...(await rank(channels, mode, k)),
    latencyMs: performance.now() - start,
  };
};

type QueryResult = Omit<Awaited<ReturnType<typeof evaluateQuery>>, "chunks"> &
  Quality &
  Pick<GoldenQuery, "category" | "id"> & {
    readonly returned: readonly {
      readonly commit: string | null;
      readonly externalId: string | null;
      readonly url: string | null;
    }[];
  };

export const evaluateGoldenSet = async (
  store: RetrievalStore,
  options: {
    readonly k: number;
    readonly namespace: string;
  }
) => {
  const k = Schema.decodeUnknownSync(TopK)(options.k);
  const docs = new Map(GOLDEN_DOCS.map((doc) => [doc.externalId, doc]));
  const reports = [];
  for (const mode of modes) {
    const details: QueryResult[] = [];
    for (const query of GOLDEN_QUERIES) {
      // oxlint-disable-next-line no-await-in-loop -- isolate latency for each search
      const { chunks, ...evidence } = await evaluateQuery(
        store,
        options.namespace,
        query.question,
        mode,
        k
      );
      details.push({
        ...scoreGoldenQuery(query, docs, chunks, k),
        ...evidence,
        category: query.category,
        id: query.id,
        returned: chunks.map(({ source, version }) => ({
          commit: version.commit,
          externalId: source.path,
          url: source.url,
        })),
      });
    }
    reports.push({
      details,
      mode,
      overall: aggregate(details),
      perCategory: Object.fromEntries(
        GOLDEN_CATEGORIES.map((category) => [
          category,
          aggregate(details.filter((row) => row.category === category)),
        ])
      ),
    });
  }
  const hybrid = reports.find((report) => report.mode === "hybrid");
  if (hybrid === undefined) {
    throw new Error("missing hybrid report");
  }
  return {
    evidenceFloor,
    gate: gateRealEval(hybrid.overall),
    k,
    reports,
    thresholds: REAL_EVAL_THRESHOLDS,
  };
};

const ingestGoldenDocs = (namespace: string, config: EmbeddingWorkerConfig) =>
  Effect.gen(function* seedGoldenCorpus() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO knowledge_namespace (name) VALUES (${namespace})`;
    for (const [index, doc] of GOLDEN_DOCS.entries()) {
      const versions =
        doc.superseded === undefined ? [doc] : [doc.superseded, doc];
      for (const { commitSha, content } of versions) {
        const documentId = `${namespace}-doc-${index}`;
        const result = yield* processDocumentVersion(
          {
            commit: commitSha,
            content,
            documentId,
            externalId: doc.externalId,
            format: "markdown",
            namespace,
            source: "git",
            title: doc.title,
            url: blobUrl(doc, commitSha),
            versionId: `${documentId}-${commitSha}`,
          },
          { config }
        );
        if (result.status !== "ok" || result.embeddedCount === 0) {
          return yield* Effect.fail(
            new Error("golden document embedding failed")
          );
        }
      }
    }
  });

export const runPostgresGoldenEval = async (
  databaseUrl: string,
  config: EmbeddingWorkerConfig,
  options: { readonly k: number; readonly keepNamespace: boolean }
) => {
  const namespace = `eval-golden-${randomUUID()}`;
  const runtime = ManagedRuntime.make(
    await Effect.runPromise(
      sqlLayer({
        applicationName: "knowledge-real-eval",
        max: 2,
        statementTimeoutMs: 30_000,
        url: databaseUrl,
      })
    )
  );
  try {
    await runtime.runPromise(migrateKnowledgeSchema);
    try {
      await runtime.runPromise(ingestGoldenDocs(namespace, config));
      const store = new PgRetrievalStore(sqlQuery(runtime), {
        provider: config.provider,
      });
      return {
        ...(await evaluateGoldenSet(store, { k: options.k, namespace })),
        dataset: GOLDEN_SET_VERSION,
        model: config.provider.model,
        namespace,
        schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      };
    } finally {
      if (!options.keepNamespace) {
        await runtime.runPromise(
          Effect.gen(function* clean() {
            const sql = yield* SqlClient.SqlClient;
            yield* sql.withTransaction(
              Effect.gen(function* deleteCorpus() {
                yield* sql`DELETE FROM document WHERE namespace = ${namespace}`;
                yield* sql`DELETE FROM knowledge_namespace WHERE name = ${namespace}`;
              })
            );
          })
        );
      }
    }
  } finally {
    await runtime.dispose();
  }
};

const main = async () => {
  const { values } = parseArgs({
    options: {
      json: { type: "boolean" },
      k: { type: "string" },
      "keep-namespace": { type: "boolean" },
      out: { type: "string" },
    },
  });
  const k = Schema.decodeUnknownSync(TopK)(
    Number(values.k ?? CONFIG_DEFAULTS.defaultTopK)
  );
  const { env } = process;
  const databaseUrl = env["KNOWLEDGE_EVAL_DATABASE_URL"] ?? env["DATABASE_URL"];
  if (
    !databaseUrl ||
    env["KNOWLEDGE_EMBEDDING_PROVIDER"] !== "openai" ||
    !env["KNOWLEDGE_EMBEDDING_BASE_URL"] ||
    env["KNOWLEDGE_EMBEDDING_MODEL"] !== DEFAULT_EMBEDDING_MODEL
  ) {
    console.error(
      `Set KNOWLEDGE_EVAL_DATABASE_URL (or DATABASE_URL), KNOWLEDGE_EMBEDDING_PROVIDER=openai, KNOWLEDGE_EMBEDDING_BASE_URL, and KNOWLEDGE_EMBEDDING_MODEL=${DEFAULT_EMBEDDING_MODEL}`
    );
    return 1;
  }
  const config = await Effect.runPromise(sinkEmbeddingConfigFromEnv(env));
  const report = await runPostgresGoldenEval(databaseUrl, config, {
    k,
    keepNamespace: values["keep-namespace"] ?? false,
  });
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (values.out !== undefined) {
    await writeFile(values.out, serialized);
  }
  if (values.json) {
    process.stdout.write(serialized);
  } else {
    console.log(
      `${report.dataset} · ${report.model} · @${k} · ${report.namespace}`
    );
    for (const { mode, overall } of report.reports) {
      console.log(`${mode}: ${JSON.stringify(overall)}`);
    }
    console.log(
      `hybrid threshold gate: ${report.gate.passed ? "PASS" : "FAIL"}`
    );
    for (const { actual, metric, minimum } of report.gate.failures) {
      console.log(`  ${metric}: ${actual} < ${minimum}`);
    }
  }
  return report.gate.passed ? 0 : 1;
};

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch {
    console.error(
      "Real evaluation failed; check CLI arguments, Postgres, the embedding endpoint, and output path."
    );
    process.exitCode = 1;
  }
}
