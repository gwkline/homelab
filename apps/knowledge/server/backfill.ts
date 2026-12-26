import process from "node:process";
import { parseArgs } from "node:util";

import { Effect, ManagedRuntime } from "effect";

import { backfillEmbeddings } from "../src/embed/backfill.ts";
import { sinkEmbeddingConfigFromEnv } from "./ingest/knowledge-sink.ts";
import { sqlLayer, sqlQuery } from "./postgres.ts";

const settings = () => {
  const { values } = parseArgs({
    args: process.argv.slice(3),
    options: {
      "batch-size": { type: "string" },
      cursor: { type: "string" },
      "dry-run": { type: "boolean" },
      "max-chunks": { type: "string" },
      "max-failures": { type: "string" },
      namespace: { type: "string" },
    },
  });
  const { cursor, namespace } = values;
  return {
    batchSize: Number(values["batch-size"] ?? "32"),
    ...(cursor === undefined ? {} : { cursor }),
    dryRun: values["dry-run"] ?? false,
    ...(values["max-chunks"] === undefined
      ? {}
      : { maxChunks: Number(values["max-chunks"]) }),
    maxFailures: Number(values["max-failures"] ?? "0"),
    ...(namespace === undefined ? {} : { namespace }),
  };
};

const run = async () => {
  const options = settings();
  const { env } = process;
  const url = env["KNOWLEDGE_INGEST_DATABASE_URL"] ?? env["DATABASE_URL"];
  if (!url || (!options.dryRun && !env["KNOWLEDGE_EMBEDDING_PROVIDER"])) {
    console.error(
      "Set KNOWLEDGE_INGEST_DATABASE_URL (or DATABASE_URL) and, for writes, KNOWLEDGE_EMBEDDING_PROVIDER"
    );
    return 1;
  }
  const config = await Effect.runPromise(sinkEmbeddingConfigFromEnv(env));
  const runtime = ManagedRuntime.make(
    await Effect.runPromise(
      sqlLayer({
        applicationName: "knowledge-backfill",
        max: 1,
        statementTimeoutMs: 30_000,
        url,
      })
    )
  );
  try {
    const summary = await Effect.runPromise(
      backfillEmbeddings(sqlQuery(runtime), config, options)
    );
    console.log(JSON.stringify(summary));
    return summary.failed > options.maxFailures ? 1 : 0;
  } finally {
    await runtime.dispose();
  }
};

try {
  process.exitCode = await run();
} catch {
  console.error(
    "Knowledge backfill failed; check the arguments, database, and embedding configuration"
  );
  process.exitCode = 1;
}
