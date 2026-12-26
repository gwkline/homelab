import { createHash } from "node:crypto";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Schema } from "effect";
import { Command } from "effect/cli";

import {
  corpusRoot,
  decodeText,
  formatJsonPretty,
  isEntrypoint,
  normalize,
  parseJsonl,
  readText,
  strip,
} from "./corpus-io.ts";

const holdoutRowSchema = Schema.Struct({
  channel: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  real: Schema.optionalKey(Schema.NullOr(Schema.String)),
  source_id: Schema.optionalKey(Schema.String),
});

const exampleRowSchema = Schema.Struct({
  messages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        content: Schema.optionalKey(Schema.NullOr(Schema.String)),
        role: Schema.optionalKey(Schema.String),
      })
    )
  ),
});

type HoldoutRow = typeof holdoutRowSchema.Type;
type ExampleRow = typeof exampleRowSchema.Type;

const hits = (count: number) => ({ hits: count, pass: count === 0 });

const assistantOf = (row: ExampleRow) =>
  row.messages?.find(({ role }) => role === "assistant")?.content ?? "";

const userOf = (row: ExampleRow) =>
  row.messages?.find(({ role }) => role === "user")?.content ?? "";

export const checkSplits = (
  holdout: readonly HoldoutRow[],
  train: readonly ExampleRow[],
  valid: readonly ExampleRow[]
) => {
  const holdoutReals = new Set<string>();
  const holdoutPrefixes: string[] = [];
  const holdoutSources = new Set<string>();

  for (const row of holdout) {
    if (row.real) {
      const normalized = normalize(row.real);
      if (normalized) {
        holdoutReals.add(normalized);
        const prefix = [...normalized].slice(0, 80).join("");
        if ([...prefix].length >= 20) {
          holdoutPrefixes.push(prefix);
        }
      }
    }
    if (row.source_id && !row.source_id.startsWith("probe:")) {
      holdoutSources.add(strip(row.source_id));
    }
  }

  const allExamples = [...train, ...valid];
  let assistantTwin = 0;
  let contextPrefixTwin = 0;
  let sourceIdTwin = 0;
  let emptyAssistant = 0;

  for (const example of allExamples) {
    const assistant = normalize(assistantOf(example));
    const user = userOf(example);
    const normalizedUser = normalize(user);
    if (!assistant) {
      emptyAssistant += 1;
    }
    if (holdoutReals.has(assistant)) {
      assistantTwin += 1;
    }
    if (holdoutPrefixes.some((prefix) => normalizedUser.includes(prefix))) {
      contextPrefixTwin += 1;
    }
    if ([...holdoutSources].some((id) => user.includes(id))) {
      sourceIdTwin += 1;
    }
  }

  const trainAssistants = new Set(
    train.map((row) => normalize(assistantOf(row))).filter(Boolean)
  );
  let trainValidOverlap = 0;
  for (const row of valid) {
    const normalized = normalize(assistantOf(row));
    if (normalized && trainAssistants.has(normalized)) {
      trainValidOverlap += 1;
    }
  }

  return {
    assistant_twin: hits(assistantTwin),
    context_prefix_twin: hits(contextPrefixTwin),
    empty_assistant: hits(emptyAssistant),
    source_id_twin: hits(sourceIdTwin),
    train_valid_overlap: hits(trainValidOverlap),
  };
};

export const auditCorpus = Effect.fnUntraced(function* auditCorpus(
  root: string,
  expectedShaOverride?: string
) {
  const fs = yield* FileSystem.FileSystem;
  const trainPath = path.join(root, "data", "train.jsonl");
  const validPath = path.join(root, "data", "valid.jsonl");
  const holdoutPath = path.join(root, "evals", "holdout.jsonl");
  const holdoutShaPath = path.join(root, "evals", "holdout.sha256");

  const train = yield* readText(trainPath).pipe(
    Effect.flatMap((raw) => parseJsonl(exampleRowSchema, raw, trainPath))
  );
  const valid = yield* readText(validPath).pipe(
    Effect.flatMap((raw) => parseJsonl(exampleRowSchema, raw, validPath))
  );

  const holdoutBytes = yield* fs.readFile(holdoutPath);
  const holdout = yield* decodeText(holdoutBytes).pipe(
    Effect.flatMap((raw) => parseJsonl(holdoutRowSchema, raw, holdoutPath))
  );
  const actualSha = createHash("sha256").update(holdoutBytes).digest("hex");

  const expectedSha =
    expectedShaOverride ??
    ((yield* fs.exists(holdoutShaPath))
      ? strip(yield* readText(holdoutShaPath))
      : "");

  const splitChecks = checkSplits(holdout, train, valid);
  const checks = {
    ...splitChecks,
    holdout_sha: {
      actual: actualSha,
      expected: expectedSha,
      pass: Boolean(expectedSha) && actualSha === expectedSha,
    },
    non_empty_splits: {
      pass: train.length > 0 && valid.length > 0,
      train: train.length,
      valid: valid.length,
    },
  };

  const pass = Object.values(checks).every((entry) => entry.pass);
  const report = {
    checks,
    overall: pass ? "PASS" : "FAIL",
    rows: {
      holdout: holdout.length,
      train: train.length,
      valid: valid.length,
    },
  };

  const reportPath = path.join(root, "evals", "leak-check.json");
  const formatted = formatJsonPretty(report);
  yield* fs.writeFileString(reportPath, formatted);
  yield* Console.log(formatted);
  yield* Console.log(`wrote ${reportPath}`);

  return pass ? 0 : 1;
});

if (isEntrypoint(process.argv[1], import.meta.filename)) {
  const command = Command.make("leak-check", {}, () =>
    Effect.gen(function* runLeakCheck() {
      const root = yield* corpusRoot;
      const code = yield* auditCorpus(root);
      yield* Effect.sync(() => {
        process.exitCode = code;
      });
    })
  ).pipe(
    Command.withDescription(
      "Audit train/valid splits against the frozen gavin-review holdout."
    )
  );
  NodeRuntime.runMain(
    Command.run(command, { version: "1.0.0" }).pipe(
      Effect.provide(NodeServices.layer)
    )
  );
}
