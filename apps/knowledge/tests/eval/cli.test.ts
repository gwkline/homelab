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
  { timeout: 15_000 },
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
  "reports an unwritable --out path on stderr without writing JSON to stdout",
  () =>
    Effect.gen(function* writeFailure() {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const { exitCode, stderr, stdout } = yield* runCli([
        "--json",
        "--out",
        dir,
      ]);
      assert.equal(exitCode, 1);
      assert.equal(stdout, "");
      assert.match(stderr, /FileSystem\.writeFile/u);
      assert.ok(stderr.includes(dir));
    }).pipe(Effect.provide(NodeServices.layer))
);

it.effect("keeps CLI help and validation output", () =>
  Effect.gen(function* helpAndValidation() {
    const help = yield* runCli(["--help"]);
    assert.equal(help.exitCode, 0, help.stderr);
    assert.match(help.stdout, /retrieval-eval \[flags\]/u);
    assert.equal(help.stderr, "");

    const invalid = yield* runCli(["--out"]);
    assert.equal(invalid.exitCode, 1);
    assert.match(invalid.stdout, /retrieval-eval \[flags\]/u);
    assert.match(invalid.stderr, /Missing value for flag --out/u);
  }).pipe(Effect.provide(NodeServices.layer))
);
