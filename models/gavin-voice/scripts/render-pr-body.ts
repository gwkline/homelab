import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect } from "effect";

import {
  field,
  isJsonObject,
  metric,
  readReportJson,
  writeReport,
} from "./report-data.ts";
import { ReportError } from "./report-error.ts";

const aggregates = (value: unknown) => {
  if (!isJsonObject(value)) {
    throw new Error("Expected aggregate object");
  }
  return value;
};

const display = (source: unknown, key: string, fallback: string) => {
  const value = field(source, key);
  return value === undefined ? fallback : (metric(value)?.text ?? "None");
};

const renderPrBody = (results: unknown) => {
  const judge = aggregates(field(results, "judge"));
  const baseJudge = Object.hasOwn(judge, "base") ? aggregates(judge.base) : {};
  const ftJudge = Object.hasOwn(judge, "ft") ? aggregates(judge.ft) : {};
  const ppl = aggregates(field(results, "perplexity"));
  const basePpl = aggregates(field(ppl, "base"));
  const ftPpl = aggregates(field(ppl, "ft"));
  if (!Object.hasOwn(basePpl, "overall") || !Object.hasOwn(ftPpl, "overall")) {
    throw new Error("Expected overall perplexity");
  }
  const rows = ["email", "text", "blog"].map(
    (ch) =>
      `| ${ch} | ${display(baseJudge, ch, "–")} | ${display(ftJudge, ch, "–")} | ${display(basePpl, ch, "–")} | ${display(ftPpl, ch, "–")} |`
  );
  const overall = `| overall | – | – | ${display(basePpl, "overall", "–")} | ${display(ftPpl, "overall", "–")} |`;
  return `## What

\`models/gavin-voice/\`: a LoRA fine-tune of **Qwen2.5-7B-Instruct (4-bit)** that writes in Gavin's voice across email / text / blog channels, plus the corpus builders and a one-command eval harness (\`make eval\`) so every future re-train can be graded against a committed baseline.

## Privacy invariant

The repo is public; the corpus and generations are not. Raw channels, checkpoints, samples and eval outputs live only under \`$GAVIN_VOICE_LOCAL\` (\`~/git-dev/gavin-voice-local\`, outside the repo), and \`.gitignore\` entries are defense-in-depth. Committed: code, configs, the 46 MB fp16 adapter, aggregate metrics only. Verified locally with \`gitleaks detect\` (no findings).

## Corpus (Phase 1)

| channel | source | kept |
|---|---|---|
| email | Gmail Sent via Executor MCP (501 fetched) | 326 (auto/calendar noise dropped, quotes stripped) |
| text | \`~/Library/Messages/chat.db\` since 2024-06 (103k rows) | 17,947 bursts / 342 chats (streamtyped attributedBody decoded) |
| blog | \`gwkline/personal-site\` | 10 docs → 8 chunks |
| tweets | — | skipped: no local X/Twitter archive (#510) |

Training data: 6,624 examples (every example twice — generic system prompt AND no system prompt, so the voice is unconditional; channel conditioning in the user turn, 3-4 phrasing variants; 15% validation; 81 held-out eval prompts).

## Training (Phase 2)

\`mlx_lm.lora\`, rank 16 / scale 16 on all attention+MLP projections of the last 16 of 28 blocks (23.1M params, 0.30%), lr 1e-5, seq 512, mask-prompt, 160 iters (~35 padded tok/s on the M3 Pro). Val 9.43 → ~2.97 (iter 40). Two NaN failure modes on the 4-bit base are recorded in the config template so they aren't retried blind (lr 1e-4/scale 32/all-layers; lr 5e-5 + grad-checkpoint).

## Eval baseline (Phase 3)

\`make eval\` → held-out generations with fine-tune vs base (no system prompt), perplexity on held-out real text, length/format distribution match, and a glm-5.3 LLM judge (via opencode-go) rating "does this sound like Gavin" 1–5 against three real exemplars per channel.

| channel | judge: base | judge: ft | ppl: base | ppl: ft |
|---|---|---|---|---|
${rows.join("\n")}
${overall}

(Aggregates only — full side-by-side samples + markdown report stay in \`$GAVIN_VOICE_LOCAL/evals/results-v1/report.md\`.)

## Re-run

\`\`\`sh
make setup && make train && make eval TAG=v2   # re-baseline and diff
\`\`\`

## Follow-ups

- #510 tweets channel once an X archive exists
- #511 mix ~20-30% general instruction data
- #512 stronger adapter run (seq 1024, 600 iters, 8-bit/fp16 base)
- #513 automated eval sweep + baseline diff after every re-train

No cluster/deploy inputs changed — no manual apply needed; \`ci\` should only run the standard checks for an app-untouched change.
`;
};

const render = Effect.gen(function* render() {
  const [input, output] = process.argv.slice(2);
  if (input === undefined) {
    return yield* new ReportError({
      message: "Usage: render-pr-body.ts RESULTS_JSON OUTPUT_MD",
    });
  }
  const results = yield* readReportJson(input);
  const body = yield* Effect.try({
    catch: () =>
      new ReportError({
        message:
          "Invalid PR body aggregates: expected judge and perplexity data with base and fine-tuned overall perplexity",
      }),
    try: () => renderPrBody(results),
  });
  if (output === undefined) {
    return yield* new ReportError({
      message: "Usage: render-pr-body.ts RESULTS_JSON OUTPUT_MD",
    });
  }
  yield* writeReport(output, body);
  yield* Console.log(`wrote ${output}`);
});

NodeRuntime.runMain(
  render.pipe(
    Effect.tapError((failure) => Console.error(failure.message)),
    Effect.provide(NodeServices.layer)
  ),
  { disableErrorReporting: true }
);
