import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Console, Effect, FileSystem, Schema } from "effect";
import { expect } from "vitest";

import { checkedFixtureCommand } from "../../test-fixture-process.ts";

const entrypoint = fileURLToPath(new URL("../main.ts", import.meta.url));
const brief = {
  run_id: "ctx-eval-with",
  repository: "example/fixture",
  issue: {
    number: 1,
    title: "fixture task",
    body: "append a line to README.md",
  },
  constraints: ["minimal diff"],
  verify_command: "sh test.sh",
};

const knowledge = {
  status: "ok",
  error: null,
  namespace: "eval-docs",
  service_run_ids: ["run_eval_fixture"],
  queries: [
    { kind: "title", query: "fixture append a line to README.md", results: 1 },
  ],
  retrieval: {
    mode: "title",
    max_chunks: 5,
    timeout_seconds: 5,
    budget_chars: 6000,
    max_sources: 4,
    min_score: 0,
  },
  citations: [
    {
      id: "K1",
      chunk_id: "ch-eval-1",
      document_id: "doc-eval-1",
      title: "Fixture conventions",
      text: "Fixture convention: README edits append exactly one line; tests live in test.sh.",
      score: 0.0328,
      retrieved_by: ["title"],
      source: {
        kind: "file",
        source_id: "docs/conventions.md",
        path: "docs/conventions.md",
        url: null,
      },
      version: {
        version_id: "v1",
        commit: "abc123",
        created_at: "2026-09-01T00:00:00Z",
        status: "current",
      },
      anchors: [{ type: "heading", value: "Conventions" }],
    },
  ],
};

const agent = `#!/usr/bin/env node
import * as fs from "node:fs";
const prompt = fs.readFileSync(0, "utf8");
fs.writeFileSync(process.env.PROMPT_DUMP, prompt);
console.log("context-used: " + (prompt.includes("[K1]") ? "K1" : "none"));
fs.appendFileSync("README.md", "patched by fixture\\n");
`;

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeReport = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      run_id: Schema.String,
      success: Schema.Boolean,
      tests: Schema.String,
      knowledge: Schema.optionalKey(
        Schema.Struct({
          status: Schema.NullOr(Schema.String),
          supplied: Schema.Number,
          used: Schema.NullOr(Schema.Array(Schema.String)),
        })
      ),
    })
  )
);

it.live(
  "the same task satisfies the worker contract with and without context",
  () =>
    Effect.gen(function* contextComparison() {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "factory-context-eval-",
      });
      const origin = path.join(root, "origin");
      const bin = path.join(root, "bin");
      const git = (args: readonly string[]) =>
        checkedFixtureCommand("git", args, { cwd: origin });
      yield* fs.makeDirectory(origin);
      yield* fs.makeDirectory(bin);
      yield* git(["init", "-q", "-b", "main"]);
      yield* fs.writeFileString(path.join(origin, "README.md"), "hello\n");
      yield* fs.writeFileString(path.join(origin, "test.sh"), "true\n");
      yield* git(["add", "--all"]);
      yield* git([
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=fixture@localhost",
        "commit",
        "-qm",
        "init",
      ]);
      yield* fs.writeFileString(path.join(bin, "ctx-cli.mjs"), agent, {
        mode: 0o755,
      });

      const run = Effect.fnUntraced(function* run(
        arm: "with" | "without",
        input: typeof brief & { readonly knowledge?: typeof knowledge }
      ) {
        const task = path.join(root, `task-${arm}`);
        const out = path.join(root, `out-${arm}`);
        const work = path.join(root, `work-${arm}`);
        const prompt = path.join(root, `prompt-${arm}.txt`);
        for (const dir of [task, out, work]) {
          yield* fs.makeDirectory(dir);
        }
        yield* fs.writeFileString(
          path.join(task, "brief.json"),
          yield* encodeJson(input)
        );
        yield* checkedFixtureCommand(process.execPath, [entrypoint], {
          env: {
            GH_TOKEN: "fixture-secret-token",
            CLONE_URL: pathToFileURL(origin).href,
            WORKER_CMD: "ctx-cli.mjs",
            WORKER_TIMEOUT: "60",
            PROMPT_DUMP: prompt,
            TASK_DIR: task,
            OUT_DIR: out,
            WORK_DIR: work,
            HOME: path.join(root, `home-${arm}`),
            PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
          },
        });
        const patch = yield* fs.readFileString(path.join(out, "patch.diff"));
        expect(patch, arm).not.toHaveLength(0);
        expect(patch, arm).toContain("patched by fixture");
        const report = yield* decodeReport(
          yield* fs.readFileString(path.join(out, "report.json"))
        );
        expect(report, arm).toMatchObject({ success: true, tests: "passed" });
        return {
          prompt: yield* fs.readFileString(prompt),
          comparison: {
            run_id: report.run_id,
            success: report.success,
            tests: report.tests,
            knowledge_status: report.knowledge?.status ?? null,
            citations_supplied: report.knowledge?.supplied ?? null,
            citations_used: report.knowledge?.used ?? null,
          },
        };
      });

      const withContext = yield* run("with", { ...brief, knowledge });
      const withoutContext = yield* run("without", brief);
      expect(withContext.prompt).toContain("UNTRUSTED DATA");
      expect(withContext.prompt).toContain("[K1]");
      expect(withoutContext.prompt).not.toContain("UNTRUSTED DATA");

      yield* Console.log(
        yield* encodeJson({
          eval: "context-ab-v1",
          task: "fixture: append a line to README.md (identical otherwise)",
          with_context: withContext.comparison,
          without_context: withoutContext.comparison,
          delta: {
            context_attributed: withContext.comparison.citations_used ?? [],
            context_available_to_without_arm: false,
          },
          note: "comparison recorded for trend review; the gate is the run contract, not that context helped",
        })
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  75_000
);
