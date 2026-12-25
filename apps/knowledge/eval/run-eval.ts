import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Cause, Console, Effect, Option, PlatformError } from "effect";
import { CliError, Command, Flag } from "effect/cli";
import { FileSystem } from "effect/FileSystem";
import * as Schema from "effect/Schema";

import {
  ComparisonReportSchema,
  compareChannels,
  CorpusReportSchema,
  DEFAULT_RETRIEVAL_CONFIG,
  runCorpusEval,
} from "./compare.ts";
import {
  CI_SUBSET_QUERY_IDS,
  EVAL_CHUNKS,
  EVAL_CORPUS_QUERIES,
} from "./corpus.ts";
import { EVAL_FIXTURES } from "./fixtures.ts";
import { collectRunMetadata, EvalRunMetadataSchema } from "./run-meta.ts";
import {
  EVAL_THRESHOLDS,
  EvalThresholdsSchema,
  evaluateThresholds,
  ThresholdFailureSchema,
} from "./thresholds.ts";

/**
 * Compares BM25-only, vector-only, and fused retrieval, records provenance,
 * and gates on thresholds.
 *
 *   npm run eval                 human-readable summary, full dataset
 *   npm run eval -- --json       machine-readable JSON on stdout
 *   npm run eval -- --subset     cheap deterministic CI subset
 *   npm run eval -- --out f.json also write the JSON run record to a file
 *
 * Exits non-zero when the threshold gate fails.
 */

export const EvalRunSchema = Schema.Struct({
  corpus: Schema.mutableKey(CorpusReportSchema),
  fixtures: Schema.mutableKey(ComparisonReportSchema),
  metadata: Schema.mutableKey(EvalRunMetadataSchema),
  schema: Schema.mutableKey(Schema.Literal("retrieval-eval-v1")),
  thresholdFailures: Schema.mutableKey(
    Schema.mutable(Schema.Array(ThresholdFailureSchema))
  ),
  thresholdPassed: Schema.mutableKey(Schema.Boolean),
  thresholds: Schema.mutableKey(EvalThresholdsSchema),
});
export type EvalRun = typeof EvalRunSchema.Type;

const buildRun = Effect.fnUntraced(function* evaluate(useSubset: boolean) {
  const corpusQueries = useSubset
    ? EVAL_CORPUS_QUERIES.filter((query) =>
        CI_SUBSET_QUERY_IDS.includes(query.id)
      )
    : EVAL_CORPUS_QUERIES;
  const corpus = runCorpusEval(
    EVAL_CHUNKS,
    corpusQueries,
    DEFAULT_RETRIEVAL_CONFIG
  );
  const fixtures = compareChannels(EVAL_FIXTURES, DEFAULT_RETRIEVAL_CONFIG.k);
  const gate = evaluateThresholds(corpus, fixtures);
  const metadata = yield* collectRunMetadata(
    DEFAULT_RETRIEVAL_CONFIG,
    useSubset ? "ci" : "full"
  );
  return {
    corpus,
    fixtures,
    metadata,
    schema: "retrieval-eval-v1",
    thresholdFailures: gate.failures,
    thresholdPassed: gate.passed,
    thresholds: EVAL_THRESHOLDS,
  } satisfies EvalRun;
});

const row = (left: string, columns: string[], widths: number[]): string =>
  [
    left.padEnd(widths[0] ?? 0),
    ...columns.map((c, i) => c.padStart(widths[i + 1] ?? 0)),
  ].join("");

const printHuman = Effect.fnUntraced(function* printReport(run: EvalRun) {
  const m = run.metadata;
  yield* Console.log("retrieval eval (#59) — corpus + fixtures");
  yield* Console.log(
    `git ${m.gitSha}${m.gitDirty ? " (dirty)" : ""} | schema ${m.schemaVersion} | embedding ${m.embeddingModel} | chunker ${m.chunkerVersion} | dataset ${m.datasetVersion} | subset ${m.subset}`
  );
  yield* Console.log(
    `config: k=${m.retrievalConfig.k} rrfK=${m.retrievalConfig.rrfK} window=${m.retrievalConfig.windowSize} abstainBelow(bm25=${m.retrievalConfig.abstainBelow.bm25}, vector=${m.retrievalConfig.abstainBelow.vector}) vector(efSearch=${m.retrievalConfig.vectorEfSearch}, candidates=${m.retrievalConfig.vectorCandidateCount})`
  );
  yield* Console.log("");
  yield* Console.log(
    "corpus (top-k over committed chunks; aggregates over answerable queries):"
  );
  yield* Console.log(
    row(
      "strategy",
      ["recall", "mrr", "p", "citation", "no-answer", "latency ms"],
      [12, 8, 7, 8, 10, 11, 12]
    )
  );
  for (const strategy of run.corpus.strategies) {
    yield* Console.log(
      row(
        strategy.strategy,
        [
          strategy.aggregate.recall.toFixed(3),
          strategy.aggregate.mrr.toFixed(3),
          strategy.aggregate.precision.toFixed(3),
          strategy.citationAccuracy.toFixed(3),
          strategy.noAnswerCorrectRate.toFixed(3),
          strategy.latencyMs.mean.toFixed(2),
        ],
        [12, 8, 7, 8, 10, 11, 12]
      )
    );
  }
  yield* Console.log("");
  yield* Console.log(
    `fixtures (fusion scenarios, top-${run.fixtures.k}) — per-query metrics:`
  );
  const fixtureHeader = ["query / strategy", "recall", "mrr", "p"];
  yield* Console.log(
    row(fixtureHeader[0] ?? "", fixtureHeader.slice(1), [34, 9, 7, 7])
  );
  for (const strategy of run.fixtures.strategies) {
    for (const [queryId, metrics] of Object.entries(strategy.perQuery)) {
      yield* Console.log(
        row(
          `${queryId}  ${strategy.strategy}`,
          [
            metrics.recall.toFixed(3),
            metrics.mrr.toFixed(3),
            metrics.precision.toFixed(3),
          ],
          [34, 9, 7, 7]
        )
      );
    }
    yield* Console.log(
      row(
        `AGGREGATE  ${strategy.strategy}`,
        [
          strategy.aggregate.recall.toFixed(3),
          strategy.aggregate.mrr.toFixed(3),
          strategy.aggregate.precision.toFixed(3),
        ],
        [34, 9, 7, 7]
      )
    );
    yield* Console.log("");
  }
  yield* Console.log(
    `threshold gate: ${run.thresholdPassed ? "PASS" : "FAIL"} (floors: corpus recall>=${EVAL_THRESHOLDS.corpus.recallAtK}, mrr>=${EVAL_THRESHOLDS.corpus.mrrAtK}, no-answer>=${EVAL_THRESHOLDS.corpus.noAnswerCorrectRate}; fixtures recall>=${EVAL_THRESHOLDS.fixtures.recallAtK}, mrr>=${EVAL_THRESHOLDS.fixtures.mrrAtK})`
  );
  for (const failure of run.thresholdFailures) {
    yield* Console.log(
      `  FAIL ${failure.scope}: ${failure.check} = ${failure.actual.toFixed(3)} < required ${failure.required}`
    );
  }
  yield* Console.log(
    "Note: heavier reranking (cross-encoder, LLM listwise) stays deferred — " +
      "revisit only if this harness shows fused retrieval lagging a single " +
      "channel on real retriever output (#63)."
  );
});

const thresholdGateFailed = { _tag: "ThresholdGateFailed" } as const;
const setFailureExitCode = Effect.sync(() => {
  process.exitCode = 1;
});

const command = Command.make(
  "retrieval-eval",
  {
    json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
    out: Flag.optional(Flag.String("out")),
    subset: Flag.Boolean("subset").pipe(Flag.withDefault(false)),
  },
  Effect.fnUntraced(function* execute({ json, out, subset }) {
    const run = yield* buildRun(subset);
    const outPath = Option.getOrUndefined(out);
    const serialized = JSON.stringify(run, null, 2);
    if (outPath) {
      const fs = yield* FileSystem;
      yield* fs.writeFileString(outPath, `${serialized}\n`);
    }
    yield* json ? Console.log(serialized) : printHuman(run);
    if (!run.thresholdPassed) {
      return yield* Effect.fail(thresholdGateFailed);
    }
  })
).pipe(
  Command.withDescription("Compare retrieval strategies and gate on thresholds")
);

if (
  process.argv[1] !== undefined &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  NodeRuntime.runMain(
    Command.run(command, { version: "0.1.0" }).pipe(
      Effect.catchTag("ThresholdGateFailed", () => setFailureExitCode),
      Effect.provide(ProcessLive),
      Effect.provide(NodeServices.layer),
      Effect.catchCause((cause) => {
        const error = Cause.squash(cause);
        if (Cause.hasInterruptsOnly(cause) || CliError.isCliError(error)) {
          return Effect.failCause(cause);
        }
        return Console.error(
          PlatformError.isPlatformError(error) ? error.message : error
        ).pipe(Effect.andThen(setFailureExitCode));
      })
    ),
    { disableErrorReporting: true }
  );
}
