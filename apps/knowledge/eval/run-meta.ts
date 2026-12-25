import { Process, expectSuccess } from "@homelab/process";
import { Config, DateTime, Effect } from "effect";
import * as Schema from "effect/Schema";

import { KNOWLEDGE_SCHEMA_VERSION } from "../src/schema/index.ts";
import type { RetrievalConfig } from "./compare.ts";
import { RetrievalConfigSchema } from "./compare.ts";
import { DATASET_VERSION } from "./corpus.ts";
import { EMBEDDING_MODEL } from "./rank.ts";

/** Everything that produced a run's numbers; without it runs are not comparable. */
export const EvalRunMetadataSchema = Schema.Struct({
  chunkerVersion: Schema.mutableKey(Schema.String),
  datasetVersion: Schema.mutableKey(Schema.String),
  embeddingModel: Schema.mutableKey(Schema.String),
  generatedAt: Schema.mutableKey(Schema.String),
  gitDirty: Schema.mutableKey(Schema.Boolean),
  gitSha: Schema.mutableKey(Schema.String),
  retrievalConfig: Schema.mutableKey(RetrievalConfigSchema),
  schemaVersion: Schema.mutableKey(Schema.String),
  subset: Schema.mutableKey(Schema.Literals(["ci", "full"])),
});
export type EvalRunMetadata = typeof EvalRunMetadataSchema.Type;

const gitOutput = (args: string[]) =>
  Process.use((process) => process.run({ args, command: "git" })).pipe(
    Effect.flatMap(expectSuccess),
    Effect.map(({ stdout }) => stdout.trim()),
    Effect.orElseSucceed(() => null)
  );

export const collectRunMetadata = Effect.fnUntraced(function* collectMetadata(
  retrievalConfig: RetrievalConfig,
  subset: EvalRunMetadata["subset"]
) {
  const sha = yield* gitOutput(["rev-parse", "HEAD"]);
  const status = yield* gitOutput(["status", "--porcelain"]);
  const generatedAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso));
  // Env override for migrations that identify themselves differently.
  const schemaVersion = yield* Config.String("KNOWLEDGE_SCHEMA_VERSION").pipe(
    Config.withDefault(String(KNOWLEDGE_SCHEMA_VERSION))
  );
  return {
    chunkerVersion: "hand-chunked-v1",
    datasetVersion: DATASET_VERSION,
    embeddingModel: EMBEDDING_MODEL,
    generatedAt,
    gitDirty: status !== null && status.length > 0,
    gitSha: sha ?? "unknown",
    retrievalConfig,
    schemaVersion,
    subset,
  } satisfies EvalRunMetadata;
});
