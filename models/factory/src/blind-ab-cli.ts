// @effect-diagnostics asyncFunction:off -- local eval CLI
import { mkdir, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import {
  collectVotesCli,
  generateFromEndpoint,
  loadGenerations,
  loadHoldout,
  prepareDetectPairs,
  prepareKeepItems,
  preparePreferPairs,
  scoreDetect,
  scoreKeep,
  scorePrefer,
  writeAbRun,
} from "./blind-ab.ts";
import type { GenerationItem, HoldoutItem } from "./blind-ab.ts";
import { runCli } from "./cli-run.ts";
import { argValue, gitRoot, refuseRepoPath, requireArg } from "./io.ts";

const usage = `Usage:
  node --experimental-strip-types models/factory/src/blind-ab-cli.ts prepare \\
    --holdout $GAVIN_VOICE_LOCAL/evals/holdout.jsonl \\
    --a $GAVIN_VOICE_LOCAL/evals/results-v4/generations.json --a-arm ft \\
    --b $GAVIN_VOICE_LOCAL/evals/results-v3/generations.json --b-arm ft \\
    --out-dir $GAVIN_VOICE_LOCAL/evals/ab/v4-vs-v3

  node --experimental-strip-types models/factory/src/blind-ab-cli.ts prepare \\
    --mode detect --holdout ... --a generations.json --out-dir ...

  node --experimental-strip-types models/factory/src/blind-ab-cli.ts vote \\
    --pairs $OUT/pairs.json --votes $OUT/votes.jsonl [--mode prefer|detect|keep]

  node --experimental-strip-types models/factory/src/blind-ab-cli.ts score \\
    --key $OUT/key.json --votes $OUT/votes.jsonl [--mode prefer|detect|keep]
`;

const generateAll = async (
  holdout: readonly HoldoutItem[],
  baseUrl: string
): Promise<GenerationItem[]> => {
  const out: GenerationItem[] = [];
  for (const item of holdout) {
    // oxlint-disable-next-line no-await-in-loop -- local models serve one request at a time
    const text = await generateFromEndpoint(baseUrl, item.prompt);
    out.push({
      channel: item.channel,
      id: item.id,
      prompt: item.prompt,
      text,
    });
  }
  return out;
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.length === 0) {
    process.stdout.write(usage);
    return;
  }
  const [command] = args;
  const mode = (argValue(args, "--mode") ?? "prefer") as
    | "prefer"
    | "detect"
    | "keep";
  if (command === "prepare") {
    const holdout = await loadHoldout(requireArg(args, "--holdout"));
    const outDir = requireArg(args, "--out-dir");
    const seedRaw = argValue(args, "--seed");
    const seed = seedRaw === undefined ? undefined : Number(seedRaw);
    if (mode === "keep") {
      const items = prepareKeepItems({
        candidate: argValue(args, "--a-url")
          ? await generateAll(holdout, requireArg(args, "--a-url"))
          : await loadGenerations(
              requireArg(args, "--a"),
              argValue(args, "--a-arm")
            ),
        holdout,
      });
      refuseRepoPath(nodePath.resolve(outDir), gitRoot(process.cwd()));
      await mkdir(outDir, { recursive: true });
      await writeFile(
        nodePath.join(outDir, "candidates.json"),
        `${JSON.stringify(items, null, 2)}\n`
      );
      process.stdout.write(
        `wrote unlabeled candidate texts under ${nodePath.resolve(outDir)}\n`
      );
      return;
    }
    const prepared =
      mode === "detect"
        ? prepareDetectPairs({
            holdout,
            model: argValue(args, "--a-url")
              ? await generateAll(holdout, requireArg(args, "--a-url"))
              : await loadGenerations(
                  requireArg(args, "--a"),
                  argValue(args, "--a-arm")
                ),
            ...(seed === undefined ? {} : { seed }),
          })
        : preparePreferPairs({
            baseline: argValue(args, "--b-url")
              ? await generateAll(holdout, requireArg(args, "--b-url"))
              : await loadGenerations(
                  requireArg(args, "--b"),
                  argValue(args, "--b-arm")
                ),
            challenger: argValue(args, "--a-url")
              ? await generateAll(holdout, requireArg(args, "--a-url"))
              : await loadGenerations(
                  requireArg(args, "--a"),
                  argValue(args, "--a-arm")
                ),
            holdout,
            ...(seed === undefined ? {} : { seed }),
          });
    await writeAbRun({
      key: prepared.key,
      outDir,
      pairs: prepared.pairs,
      repoRoot: gitRoot(process.cwd()),
    });
    process.stdout.write(
      `wrote unlabeled pairs under ${nodePath.resolve(outDir)}\n`
    );
    return;
  }
  if (command === "vote") {
    await collectVotesCli({
      mode,
      pairsPath: requireArg(args, "--pairs"),
      repoRoot: gitRoot(process.cwd()),
      votesPath: requireArg(args, "--votes"),
    });
    return;
  }
  if (command === "score") {
    const votes = requireArg(args, "--votes");
    let report: unknown;
    if (mode === "keep") {
      report = await scoreKeep(votes);
    } else if (mode === "detect") {
      report = await scoreDetect({
        keyPath: requireArg(args, "--key"),
        votesPath: votes,
      });
    } else {
      report = await scorePrefer({
        keyPath: requireArg(args, "--key"),
        votesPath: votes,
      });
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  throw new Error(usage);
};

await runCli(main);
