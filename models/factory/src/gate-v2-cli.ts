// @effect-diagnostics asyncFunction:off -- local eval CLI
import nodePath from "node:path";

import { runCli } from "./cli-run.ts";
import { appendGateV2Slice, buildGateV2, buildReplySlice } from "./gate-v2.ts";
import { argFlag, argValue, gitRoot, requireArg } from "./io.ts";

const usage = `Usage:
  node --experimental-strip-types models/factory/src/gate-v2-cli.ts build \\
    --home $EMAIL_CLASSIFIER_HOME \\
    --labeled $EMAIL_CLASSIFIER_HOME/data/labeled_v3.jsonl \\
    --v1-gate $EMAIL_CLASSIFIER_HOME/data/gate_ids.json \\
    --train $EMAIL_CLASSIFIER_HOME/data/labeled_v3_train.jsonl \\
    [--filters $EMAIL_CLASSIFIER_HOME/data/filter_senders.json] \\
    [--exclude-filter-archive] [--exclude-filter-handled] [--seed 1] [--source-commit SHA]

  node --experimental-strip-types models/factory/src/gate-v2-cli.ts reply-slice \\
    --home $EMAIL_CLASSIFIER_HOME \\
    --labeled $EMAIL_CLASSIFIER_HOME/data/labeled_v3.jsonl \\
    --v1-gate $EMAIL_CLASSIFIER_HOME/data/gate_ids.json \\
    --train $EMAIL_CLASSIFIER_HOME/data/labeled_v3_train.jsonl

  node --experimental-strip-types models/factory/src/gate-v2-cli.ts append \\
    --home $EMAIL_CLASSIFIER_HOME \\
    --labeled $EMAIL_CLASSIFIER_HOME/data/weekly.jsonl \\
    --slice week-2026-11-03 \\
    --v1-gate $EMAIL_CLASSIFIER_HOME/data/gate_ids.json \\
    --train $EMAIL_CLASSIFIER_HOME/data/labeled_v3_train.jsonl

Never modifies gate_ids.json. Frozen v2 rows stay byte-identical across appends.
`;

const summarize = (manifest: {
  ids: readonly string[];
  counts: unknown;
  sha256: string;
  source_commit: string;
  train_excluding_gate_v2: string | null;
  frozen: { era_reply: unknown; sha256: string };
  slices: readonly { name: string; sha256: string }[];
}) =>
  JSON.stringify(
    {
      counts: manifest.counts,
      era_reply: manifest.frozen.era_reply,
      frozen_sha256: manifest.frozen.sha256,
      ids: manifest.ids.length,
      sha256: manifest.sha256,
      slices: manifest.slices,
      source_commit: manifest.source_commit,
      train_excluding_gate_v2: manifest.train_excluding_gate_v2,
    },
    null,
    2
  );

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.length === 0) {
    process.stdout.write(usage);
    return;
  }
  const command =
    args[0] === "append" || args[0] === "build" || args[0] === "reply-slice"
      ? args[0]
      : "build";
  const home = requireArg(args, "--home");
  const labeled =
    argValue(args, "--labeled") ??
    nodePath.join(home, "data", "labeled_v3.jsonl");
  const v1 =
    argValue(args, "--v1-gate") ?? nodePath.join(home, "data", "gate_ids.json");
  const train =
    argValue(args, "--train") ??
    nodePath.join(home, "data", "labeled_v3_train.jsonl");
  const sourceCommit = argValue(args, "--source-commit");
  const filterPath = argValue(args, "--filters");
  const repoRoot = gitRoot(process.cwd());
  if (command === "reply-slice") {
    const slice = await buildReplySlice({
      home,
      labeledPath: labeled,
      repoRoot,
      trainPaths: [train],
      v1GatePath: v1,
    });
    process.stdout.write(`${JSON.stringify(slice, null, 2)}\n`);
    return;
  }
  if (command === "append") {
    const manifest = await appendGateV2Slice({
      home,
      labeledPath: labeled,
      repoRoot,
      sliceName: requireArg(args, "--slice"),
      trainPaths: [train],
      v1GatePath: v1,
      ...(filterPath === undefined ? {} : { filterPath }),
      ...(sourceCommit === undefined ? {} : { sourceCommit }),
    });
    process.stdout.write(`${summarize(manifest)}\n`);
    return;
  }
  const seedRaw = argValue(args, "--seed");
  const manifest = await buildGateV2({
    excludeFilterArchive: argFlag(args, "--exclude-filter-archive"),
    excludeFilterHandled: argFlag(args, "--exclude-filter-handled"),
    home,
    labeledPath: labeled,
    repoRoot,
    trainPaths: [train],
    v1GatePath: v1,
    ...(filterPath === undefined ? {} : { filterPath }),
    ...(seedRaw === undefined ? {} : { seed: Number(seedRaw) }),
    ...(argValue(args, "--sample-size") === undefined
      ? {}
      : { sampleSize: Number(argValue(args, "--sample-size")) }),
    ...(sourceCommit === undefined ? {} : { sourceCommit }),
  });
  process.stdout.write(`${summarize(manifest)}\n`);
};

await runCli(main);
