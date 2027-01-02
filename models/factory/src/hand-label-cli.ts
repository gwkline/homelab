// @effect-diagnostics asyncFunction:off -- local eval CLI
import nodePath from "node:path";

import { runCli } from "./cli-run.ts";
import { runHandLabelCli } from "./hand-label.ts";
import { argFlag, argValue, requireArg } from "./io.ts";

const usage = `Usage:
  node --experimental-strip-types models/factory/src/hand-label-cli.ts \\
    --home $EMAIL_CLASSIFIER_HOME \\
    --labeled $EMAIL_CLASSIFIER_HOME/data/labeled_v3.jsonl \\
    [--ids $EMAIL_CLASSIFIER_HOME/data/label_ids.json] [--seed 1] [--no-suggestions]
`;

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.length === 0) {
    process.stdout.write(usage);
    return;
  }
  const home = requireArg(args, "--home");
  const classConfigPath = argValue(args, "--classes");
  const idsPath = argValue(args, "--ids");
  const seedRaw = argValue(args, "--seed");
  await runHandLabelCli({
    home,
    labeledPath:
      argValue(args, "--labeled") ??
      nodePath.join(home, "data", "labeled_v3.jsonl"),
    ...(classConfigPath === undefined ? {} : { classConfigPath }),
    ...(idsPath === undefined ? {} : { idsPath }),
    ...(seedRaw === undefined ? {} : { seed: Number(seedRaw) }),
    suggestions: !argFlag(args, "--no-suggestions"),
  });
};

await runCli(main);
