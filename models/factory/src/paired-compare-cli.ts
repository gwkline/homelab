// @effect-diagnostics asyncFunction:off -- local eval CLI
import { runCli } from "./cli-run.ts";
import { argFlag, argValue, requireArg } from "./io.ts";
import { comparePredictionFiles } from "./paired-compare.ts";

const usage = `Usage:
  node --experimental-strip-types models/factory/src/paired-compare-cli.ts \\
    --a $EMAIL_CLASSIFIER_HOME/eval/predictions/candidate.jsonl \\
    --b $EMAIL_CLASSIFIER_HOME/eval/predictions/incumbent.jsonl \\
    [--n-boot 10000] [--seed 1] [--exclude-filter-archive] [--exclude-filter-handled] [--classes path] \\
    [--reply-a reply-candidate.jsonl --reply-b reply-incumbent.jsonl]
`;

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.length === 0) {
    process.stdout.write(usage);
    return;
  }
  const nBootRaw = argValue(args, "--n-boot");
  const seedRaw = argValue(args, "--seed");
  const classConfigPath = argValue(args, "--classes");
  const replyPathA = argValue(args, "--reply-a");
  const replyPathB = argValue(args, "--reply-b");
  const report = await comparePredictionFiles({
    excludeFilterArchive: argFlag(args, "--exclude-filter-archive"),
    excludeFilterHandled: argFlag(args, "--exclude-filter-handled"),
    pathA: requireArg(args, "--a"),
    pathB: requireArg(args, "--b"),
    ...(classConfigPath === undefined ? {} : { classConfigPath }),
    ...(nBootRaw === undefined ? {} : { nBoot: Number(nBootRaw) }),
    ...(seedRaw === undefined ? {} : { seed: Number(seedRaw) }),
    ...(replyPathA === undefined ? {} : { replyPathA }),
    ...(replyPathB === undefined ? {} : { replyPathB }),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
};

await runCli(main);
