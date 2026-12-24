import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Schema from "effect/Schema";

import { CI_SUBSET_QUERY_IDS } from "../../eval/corpus.ts";
import { EvalRunSchema } from "../../eval/run-eval.ts";

const cli = fileURLToPath(new URL("../../eval/run-eval.ts", import.meta.url));
const readRun = Schema.decodeUnknownSync(Schema.fromJsonString(EvalRunSchema));

const runCli = Effect.fnUntraced(function* spawnEval(
  args: string[],
  nodeArgs: string[] = []
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [...nodeArgs, cli, ...args])
  );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      child.stdout.pipe(Stream.decodeText(), Stream.mkString),
      child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      child.exitCode,
    ],
    { concurrency: "unbounded" }
  );
  return { exitCode, stderr, stdout };
}, Effect.scoped);

it.effect(
  "subsets the corpus and writes the same JSON to stdout and --out",
  () =>
    Effect.gen(function* subsetAndWrite() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const out = path.join(dir, "run record.json");
      const result = yield* runCli(["--json", "--subset", "--out", out]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(yield* fs.readFileString(out), result.stdout);
      const run = readRun(result.stdout);
      assert.equal(run.schema, "retrieval-eval-v1");
      assert.equal(run.metadata.subset, "ci");
      assert.equal(run.thresholdPassed, true);
      assert.deepEqual(run.thresholdFailures, []);
      for (const strategy of run.corpus.strategies) {
        assert.deepEqual(Object.keys(strategy.perQuery), CI_SUBSET_QUERY_IDS);
      }
    }).pipe(Effect.provide(NodeServices.layer))
);

it.effect("prints the full human-readable report by default", () =>
  Effect.gen(function* humanReport() {
    const { exitCode, stdout, stderr } = yield* runCli([]);
    assert.equal(exitCode, 0, stderr);
    assert.equal(stderr, "");
    const lines = stdout.split("\n");
    assert.equal(lines[0], "retrieval eval (#59) — corpus + fixtures");
    assert.match(lines[1] ?? "", / \| subset full$/u);
    assert.ok(
      lines.includes(
        "strategy      recall    mrr       p  citation  no-answer  latency ms"
      )
    );
    assert.ok(
      lines.includes("fixtures (fusion scenarios, top-5) — per-query metrics:")
    );
    assert.ok(
      lines.includes(
        "threshold gate: PASS (floors: corpus recall>=0.9, mrr>=0.8, no-answer>=1; fixtures recall>=0.8, mrr>=0.8)"
      )
    );
  }).pipe(Effect.provide(NodeServices.layer))
);

it.effect("prints the failed threshold report and exits with code 1", () =>
  Effect.gen(function* thresholdFailure() {
    const thresholds = new URL("../../eval/thresholds.ts", import.meta.url)
      .href;
    const preload = `import { EVAL_THRESHOLDS } from ${JSON.stringify(thresholds)}; EVAL_THRESHOLDS.corpus.recallAtK = 2;`;
    const { exitCode, stdout, stderr } = yield* runCli(
      ["--json"],
      ["--import", `data:text/javascript,${encodeURIComponent(preload)}`]
    );
    assert.equal(exitCode, 1, stderr);
    assert.equal(stderr, "");
    const run = readRun(stdout);
    assert.equal(run.metadata.subset, "full");
    assert.equal(run.thresholdPassed, false);
    assert.deepEqual(run.thresholdFailures, [
      { actual: 1, check: "recall@k", required: 2, scope: "corpus/fused" },
    ]);
  }).pipe(Effect.provide(NodeServices.layer))
);

it.effect(
  "exits nonzero without printing a report if --out cannot be written",
  () =>
    Effect.gen(function* writeFailure() {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const { exitCode, stdout } = yield* runCli(["--json", "--out", dir]);
      assert.equal(exitCode, 1);
      assert.equal(stdout.includes('"schema": "retrieval-eval-v1"'), false);
    }).pipe(Effect.provide(NodeServices.layer))
);
