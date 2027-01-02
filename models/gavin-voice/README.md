# gavin-voice

A LoRA fine-tune of **Qwen2.5-7B-Instruct (4-bit)** that writes in Gavin's voice across channels — email, text, and blog — with a re-runnable eval harness so every future re-train can be graded against a baseline.

> **Privacy invariant:** this repo is public. The raw corpus, generated samples and trained adapters belong under `$GAVIN_VOICE_LOCAL` (`~/git-dev/gavin-voice-local` by default), outside the repo. Only code, configs, docs and aggregate metrics belong in Git.

## Layout

```
models/gavin-voice/
├── README.md                     ← you are here
├── SERVING.md                    ← local OpenAI-compatible server + two-register request convention (make serve)
├── Makefile                      ← setup / instructions / train / merge / eval / serve
├── configs/lora_config.template.yaml
├── configs/lora_config.v5-era-capacity.yaml ← v5: rank 32 + era-conditioned corpus (#537 Option 1)
├── configs/lora_config.v8-modality.yaml ← v8: modality-conditioned corpus (rank16/lr1e-5; see docs/corpus-v8-outcome.md)
├── configs/lora_config.v9-rank32.yaml ← v9: rank-32 completion cell on corpus v8 (#557 lever 1; see docs/corpus-v9-outcome.md)
├── configs/lora_config.v9b-rebalance.yaml ← v9b: email-register rebalance (#557 lever 2, rank16/lr1e-5)
├── scripts/
│   ├── setup_env.sh              ← venv (uv, python 3.12) + base model download
│   ├── extract_texts.py          ← chat.db texts (streamtyped blobs)
│   ├── docs/extract-gmail-sent.ts.md ← Gmail Sent sandbox snippet (Executor MCP)
│   ├── extract-blog.ts           ← gwkline/personal-site content
│   ├── build_corpus.py           ← clean/dedupe → channels → train/valid/holdout (v5: era-conditioned prompts)
│   ├── build_corpus_v8.py        ← v8: all-time era-tagged email × recent text + register-naming prompt families
│   ├── build_corpus_v9.py        ← v9b: email-register rebalance (v8 rebuilt byte-identical + untagged recent email oversampled to ~1:1, train-side only)
│   ├── gmail_drain_v4.py         ← full-history Gmail Sent drain (executor MCP, resumable)
│   ├── leak-check.ts             ← pre-train twin-leak gate (both holdouts)
│   ├── derive_secondary_v5.py    ← era-tagged prompts for the old-era secondary diagnostic holdout
│   ├── mix_instructions.py       ← alpaca-cleaned instruction mix (#511)
│   ├── train.sh                  ← render config → mlx_lm.lora
│   └── bootstrap_judge_key.sh     ← opencode-go judge key (Gavin's Mac only)
└── evals/
    ├── eval.py                   ← one-command harness (make eval)
    ├── judge.py                  ← glm-5.3 style judge via opencode-go
    └── results/  ← baseline-v{1,2,2.1,2wide,3,4,4.1,4.1-secondary}.json, scorecard-v{2,2.1,3,4,4.1}.md, holdout-clean-proof.json — aggregate-only metrics (never sample text)
```

Everything heavy or personal is written to `$GAVIN_VOICE_LOCAL` (default `~/git-dev/gavin-voice-local`): `corpus/`, `data/`, `checkpoints/`, `samples/`, `evals/` outputs, the downloaded base model, the venv, and the merged full model (`models/gavin-voice-merged-v3`, produced by `make merge`).

## Corpus (Phase 1)

| Channel | Source | Kept | Notes |
| --- | --- | --- | --- |
| email | Gmail Sent (2,215/2,215 fetched, 2013→) | 472 used by v3; **1,468 in corpus v4** | v4 (2026-11-19 mandate): min-date LIFTED — all sent mail back to account start (the 1,313-id 2013-2020 tail drained); 512/1,468 prompts thread-aware; drops by reason only |
| text | `chat.db`, full history (2022-05→) | 16,934 used by v3; **34,712 in corpus v4** | v4: date window lifted (580 chats); same v2.2 decode/tapback rules; ~6k sampled for training |
| blog | personal-site posts + project pages | 10 docs / 8 chunks | split into ~2.8k-char chunks |
| persona | personal knowledge base (namespace `personal`) | facts block + 20 anchors | v3 (#533): identity facts retrieved at corpus-build time, baked in as a third (persona-facts system prompt) email/blog variant plus identity-anchor Q&A mixed like instruction data — the model stays self-contained at inference, no retrieval at serve time |
| instruction | yahma/alpaca-cleaned | 2,280 examples (25% of train) | v2 (#511): anchors email/blog coherence and factual grounding |
| tweet | — | 0 | no local X/Twitter archive export existed; see follow-up issue |

Stats live in `$GAVIN_VOICE_LOCAL/corpus/stats.json`.

> **v4 outcome (2026-11-19):** corpus v4 is built and leak-checked (PASS, all 13 checks — two NEW twin-leak classes found and fixed on the expanded data), and the eval-gated retrain was run honestly: three candidates (v4 val-best @280, the @520 second dip, and a v4.1 half-lr continuation), all evaluated on the same frozen instrument. **None beat v3 on both judge bars** (best email 2.88 vs 2.57, but text 3.0-3.75 vs 3.88) — the full-history text blend trades recent-era text fidelity for old-era coverage. **adapter_v3 remains the promoted keeper and the serving model.** Full gate table and mechanisms: [docs/corpus-v4-outcome.md](docs/corpus-v4-outcome.md).
>
> **v5 (2026-11-19, #537 Option 1):** the era-handling decision after the v4 miss — era-conditioned prompts. OLD-era rows (text < 2024-06, email < 2023-09; 3,067 text + 1,064 email rows) carry a year tag in the user turn so both era voices coexist in one model; recent rows stay byte-identical to v4, so the untagged form maps to the recent-era voice the frozen holdout measures. No rows dropped or weighted by date. Same 21,036-example composition as v4 (verified), leak checks 13/13 PASS, holdout sha untouched. Plus the capacity lever: LoRA rank 16 → 32. Gate table and outcome: [docs/corpus-v5-outcome.md](docs/corpus-v5-outcome.md).

### Training-data design (the pirate-LoRA lessons, as requirements)

1. **Unconditional voice.** Every training example appears twice: with the generic system prompt `"You are a helpful assistant."` and with no system prompt at all. There is never a "write like Gavin" prompt — the style must survive any framing.
2. **Channel conditioning in the user turn.** e.g. `Reply to this email thread: "Re: …"` / `Reply to this text from a friend: "…"` / `Write a blog post about: "…"`, with 3–4 phrasing variants per channel so the model doesn't key on a template.
3. **Held-out eval, frozen and CLEAN (v2.1, #528).** The v1 holdout (20 emails, 55 texts, 1 project writeup + 5 task-style probes like "Text a friend that I'm running 15 min late") is the standing eval split — never regenerated by `build_corpus.py`, which excludes anything matching it (subject/topic/text/title) from training. Its text exemplars carried the v1-era streamtyped `+`-prefix leak, so v2.1 ran a one-time in-place clean (`scripts/clean_holdout.py`, rules imported from `build_corpus.py`: per-line strip `^\+.` before tapback-check, tapback/junk rows dropped, incoming context stripped): 86→81 rows, ZERO `+`-prefixed exemplars verified programmatically, sha256 `14013551…` (proof: `evals/results/holdout-clean-proof.json`). That clean exposed 2 holdout-twin rows inside v2's training data (the dirty reals had never matched the clean corpus, so the exclusion missed them) — the corpus rebuild excludes them; v2's pre-clean scores were graded against its own training rows.
4. **512–1024-token sequences** so full emails hold coherence (`max_seq_length: 512`).
5. **Instruction mix (v2):** ~25% general instruction data (alpaca-cleaned, same two-variant format) — v1 skipped this and its email/blog generations hallucinated content.

## Training (Phase 2)

`make train` → `mlx_lm.lora` LoRA on the 4-bit base:

- rank 16, scale 16 (alpha = 2 x rank's worth of effective step at lr 1e-5)
- LoRA on all attention + MLP projections (q,k,v,o,gate,up,down) of the last 16 of 28 blocks → 23.1M trainable params (0.30%)
- lr 1e-5, batch 4, max seq 512 (in the 512–1024 spec band), `--mask-prompt` (loss on assistant tokens only), 200 iters (v2; v1 was a 160-iter budget run), val every 40, save-every 40 — v2's val-best checkpoint was iter-40 (val 1.565; val at the 200-iter endpoint had regressed to 1.931)
- **NaN warning:** LoRA on the 4-bit base went NaN twice — lr 1e-4/scale 32/all layers at iter 40, and lr 5e-5/scale 16 with `grad_checkpoint: true` at iter 60. The stable recipe is lr 1e-5 with `grad_checkpoint: false`; both failures are recorded in the config template so they aren't retried blind.
- each invocation prints a fresh `$GAVIN_VOICE_LOCAL/checkpoints/adapter_run.*` directory; choose a different new directory with `make train ADAPTER=/absolute/path`. Training refuses to reuse an existing directory. Checkpoints are saved every 40 iterations for resuming manually with MLX's `--resume-adapter-file`.

To use a versioned recipe from `configs/` directly with MLX, run it from `$GAVIN_VOICE_LOCAL` so model and data paths resolve relative to that directory.

**Why 7B:** memory was never the constraint on this machine (the 4-bit base is ~4.3 GB resident); throughput was the only cost, and a budget run is feasible at seq 512. If future corpora grow 5×, drop to `Qwen2.5-3B-Instruct-4bit` (same scripts, ~3× faster) and re-baseline.

Run the adapter directly with the 4-bit base:

```sh
$GAVIN_VOICE_LOCAL/venv/bin/mlx_lm.generate \
  --model $GAVIN_VOICE_LOCAL/models/Qwen2.5-7B-Instruct-4bit \
  --adapter-path "$GAVIN_VOICE_LOCAL/checkpoints/adapter_v3-valbest" \
  --max-tokens 200 --prompt "Text a friend that I'm running 15 minutes late."
```

Or serve the merged model as a local OpenAI-compatible API — see [SERVING.md](SERVING.md) (`make serve`, port 8931, Mac-local only).

**Two registers, request-selectable (2026-11-21, #557 disposition):** the user's preferred old voice ships as a second endpoint — **8931 = current voice** (untagged prompts), **8932 = classic/old voice** (year tag in the user turn, e.g. `It's 2017. …` or `Reply to this 2016 email thread: …`, including the old email voice). Both run as launchd agents, Mac-local only. Ten single-adapter candidates (v5 → v9b) never passed both judge bars, so the two-register serving design is the delivery of that preference, not a stopgap. Per-channel worked examples, the honest blog caveat (judge-unmeasured, live readbacks generic), and readback verification: [SERVING.md](SERVING.md).

## Eval harness (Phase 3)

`make eval` (or `evals/eval.py --adapter … --tag vX`) does three things and writes `results.json` + a readable `report.md` under `$GAVIN_VOICE_LOCAL/evals/results-<tag>/`:

1. **Generations** on held-out prompts per channel with the fine-tune AND the base model (no system prompt — measuring the unconditional voice).
2. **Automatic scores:** perplexity of held-out real text; length/format distribution match (avg chars, signature rate, multiline rate, exclamations) vs real messages.
3. **LLM judge:** glm-5.3 via opencode-go rates each generation 1–5 on "does this sound like Gavin" against three real exemplars per channel. Auth: `OPENCODE_GO_API_KEY` (on Gavin's Mac, `make bootstrap-key` extracts it from the local agent environment into a mode-600 file outside the repo).

With `--commit`, an aggregate-only baseline (`evals/results/baseline-<tag>.json`) is written into the repo — scores and counts only, never sample text — so each re-train is diffable against v1/v2.

On the primary holdout with the default base model, `--skip-base` reuses the historical judge, perplexity and length/format aggregates from `baseline-v1clean.json` (the cleaned holdout). It does not regenerate the base samples. Omit the flag for a fresh comparison, including on other splits or models.

After successful `make train`, `make eval-sweep` runs the primary eval with `--skip-base --commit` and writes `summary.md` in the private results directory. It compares against the latest other primary baseline and flags judge drops greater than 0.1 or perplexity increases greater than 0.05. By default the tag is the adapter directory name without a leading `adapter_`; set `TAG` explicitly to use a different version, or set `POST_TRAIN_EVAL=0` to train without evaluating. Rerun a sweep with `make eval-sweep TAG=<version> ADAPTER=<path>`.

The summary is printed locally and optionally sent to `GAVIN_VOICE_BRIEFING_WEBHOOK_URL` as JSON with a `text` field or piped to `GAVIN_VOICE_BRIEFING_CMD` on standard input. Only the aggregate comparison is sent; private samples stay under `$GAVIN_VOICE_LOCAL`. The sweep needs the Node 24 workspace dependencies as well as the Python eval environment and judge credentials.

For a blind human comparison of the fine-tune against the Write-like-Gavin v1 RAG rewrite on synthetic data, see [its evaluation notes](../../apps/write-like-gavin/README.md#fine-tune-vs-v1-rag-synthetic).

Promotion vs adapter v3 is the blind A/B in [../GOALS.md](../GOALS.md), not the glm-5.3 judge. Email and text are scored separately. Votes stay under `$GAVIN_VOICE_LOCAL`.

```sh
node --experimental-strip-types ../factory/src/blind-ab-cli.ts prepare \
  --holdout "$GAVIN_VOICE_LOCAL/evals/holdout.jsonl" \
  --a "$GAVIN_VOICE_LOCAL/evals/results-candidate/generations.json" --a-arm ft \
  --b "$GAVIN_VOICE_LOCAL/evals/results-v3/generations.json" --b-arm ft \
  --out-dir "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3"
node --experimental-strip-types ../factory/src/blind-ab-cli.ts vote \
  --pairs "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3/pairs.json" \
  --votes "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3/votes.jsonl"
node --experimental-strip-types ../factory/src/blind-ab-cli.ts score \
  --key "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3/key.json" \
  --votes "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3/votes.jsonl"
# real-vs-model detection:
node --experimental-strip-types ../factory/src/blind-ab-cli.ts prepare --mode detect \
  --holdout "$GAVIN_VOICE_LOCAL/evals/holdout.jsonl" \
  --a "$GAVIN_VOICE_LOCAL/evals/results-candidate/generations.json" --a-arm ft \
  --out-dir "$GAVIN_VOICE_LOCAL/evals/ab/candidate-detect"
```

### Build the private blind split

Run `python3 scripts/build_pairs.py` with the personal Gmail Sent batches in `$GAVIN_VOICE_LOCAL/corpus/email_batches` and the monthly chat.db transcripts in `~/git-dev/personal-knowledge/imessage`. The script reads local exports only. It pairs the first quoted email with the reply above it, skips GovDash and automated mail, and uses adjacent text turns within two hours after the last `texts_raw.jsonl` timestamp.

Both outputs use `channel`, `prompt` (including the incoming message) and `real` (the cleaned reply). Keep `data/pairs-v2.jsonl` for training and pass `evals/blind-v1.jsonl` to the factory commands above with generations for that same split. The script prints counts and SHA-256 hashes and refuses to replace a different blind split. Run the synthetic tests with `python3 -m unittest discover -s scripts -p test_build_pairs.py`.

The split excludes existing corpus turns and frozen examples, checks both sides of each blind pair against saved training and validation content, and keeps email topics selected for blind evaluation out of the new training file. Older training sets can still cover the same topic. The email sample skews short because the original corpus already includes most longer replies.

### Regenerate aggregate reports

From the repository root, use Node 24 and the root `bun install --frozen-lockfile` install. Set `GAVIN_VOICE_LOCAL` to the existing local eval directory (the scorecard defaults to `~/git-dev/gavin-voice-local`).

```sh
node models/gavin-voice/scripts/scorecard.ts --tag v2 --baseline v1
node models/gavin-voice/scripts/render-pr-body.ts \
  "$GAVIN_VOICE_LOCAL/evals/results-v2/results.json" \
  "$GAVIN_VOICE_LOCAL/evals/results-v2/pr-body.md"
```

The scorecard compares two `results.json` files and writes `scorecard.md` next to the newer run. For a shared base pass, use `--base-tag`; to reproduce the v3 gate, use `--bars text:2.75,email:2.5,blog:none`. If `generations.json` is present, the scorecard includes hygiene counts only. Both reporters omit prompts, generations and judge notes; the private side-by-side `report.md` is still written only by the Python eval harness.

## Rebuild / re-train from scratch

Install the corpus tooling with Node.js 24 and `bun install --frozen-lockfile` at the repository root before running the commands below from `models/gavin-voice`.

```sh
make setup                       # venv + base model
make instructions                # alpaca-cleaned download + instruction mix (#511)
# corpus (v4 full history, no date windows):
#   scripts/gmail_drain_v4.py list && scripts/gmail_drain_v4.py fetch
#     (complete in:sent drain via the executor MCP endpoint, resumable,
#      quota-backoff; see docs/extract-gmail-sent.ts.md)
#   scripts/extract_texts.py && make extract-blog
#   scripts/build_corpus.py
make leak-check                  # twin-leak gate — must PASS pre-train
make train ADAPTER="$GAVIN_VOICE_LOCAL/checkpoints/adapter_candidate"  # use a fresh path
make merge                       # fused fp16 model for serving
make serve                       # local OpenAI-compatible endpoint (SERVING.md)
```
