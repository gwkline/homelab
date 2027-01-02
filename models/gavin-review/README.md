# gavin-review

A LoRA fine-tune of **Qwen2.5-Coder-7B-Instruct (4-bit)** that captures Gavin's code-review and engineering-taste register across pull request reviews, architecture decision records (ADRs), and commit rationale — with a standing, re-runnable eval harness targeting his M3 36 GB MacBook.

> **Privacy invariant:** this repo is public. The raw corpus (extracted PR comments, git commit history, ADRs, and generated review samples) and model weights live ONLY under `$GAVIN_REVIEW_LOCAL` (`~/git-dev/gavin-review-local`), outside the repo, and the `.gitignore` entries keep it that way. Only code, configs, and aggregate metrics are committed.

## Layout

```
models/gavin-review/
├── README.md                          ← you are here
├── Makefile                           ← setup / data / eval-baseline / train / eval / merge / serve
├── package.json                       ← workspace scripts + Effect v4 deps
├── tsconfig.json
├── configs/
│   └── lora_config.template.yaml      ← M3 36 GB MLX LoRA config template
├── scripts/
│   ├── setup_env.sh                   ← uv venv (Python 3.12, mlx-lm) + 4-bit base model download
│   ├── corpus-io.ts                   ← shared $GAVIN_REVIEW_LOCAL path + UTF-8/JSONL helpers
│   ├── extract-reviews.ts             ← GitHub PR inline comments, conversation comments and top-level reviews via gh
│   ├── extract-git.ts                 ← local git ADRs + substantive commits
│   ├── build-corpus.ts                ← clean/dedupe → train/valid/frozen holdout + stats
│   ├── leak-check.ts                  ← pre-train twin-leak + holdout sha256 gate
│   └── train.sh                       ← render config template → mlx_lm.lora
├── evals/
│   ├── eval.py                        ← standing harness (offline by default; opt-in remote judge)
│   ├── judge.py                       ← opt-in glm-5.3 engineering-taste judge via OpenCode
│   └── results/                       ← aggregate-only baseline JSONs (never sample text)
└── tests/
    ├── extractors.test.ts             ← unit tests for PR review, ADR, and git commit extraction
    ├── corpus-pipeline.test.ts        ← unit tests for corpus builder, frozen holdout, and leak gate
    ├── eval-privacy.test.ts           ← Vitest runner for offline-default / opt-in judge privacy tests
    └── test_eval_privacy.py           ← Python unit tests proving zero HTTP calls by default
```

Everything heavy or personal is written to `$GAVIN_REVIEW_LOCAL` (default `/Users/gkline/git-dev/gavin-review-local`): `corpus/`, `data/`, `checkpoints/`, `samples/`, `evals/`, `models/`, `logs/`, `config/`, and `venv/`.

## Corpus channels

| Channel | Source | Conditioning | Notes |
| --- | --- | --- | --- |
| `review` | GitHub PR inline comments, conversation comments and top-level reviews via `gh` (`GAVIN_REVIEW_REPOS`) | File path + diff hunk (or PR title/body) | Drops one-word approvals ("LGTM", "+1"), bots, and trivial replies |
| `adr` | `docs/adr/*.md` across local checkouts (`GAVIN_REVIEW_REPO_DIRS`) | ADR title + Context section | Targets the Decisions / rationale section |
| `commit` | Substantive commits by Gavin (`git log`) | Commit subject + diff stat/snippet | Drops merges, version bumps, and empty-body commits |

### Training-data design

1. **Unconditional engineering taste.** Every training example is emitted twice: once with the generic system prompt `"You are a helpful assistant."` and once with no system prompt at all. Never a "review like Gavin" system prompt.
2. **Channel conditioning in the user turn.** Three to four phrasing variants per channel carrying the real diff hunk, ADR context, or commit patch so the model does not overfit a single prompt template.
3. **Frozen holdout + leak gate.** `build-corpus.ts` creates `evals/holdout.jsonl` and `evals/holdout.sha256` once, then preserves them byte-for-byte on every subsequent rebuild while excluding matching rows from train/valid. `make leak-check` verifies zero assistant twins, context-prefix twins, source-ID twins, and exact holdout sha256 before training.
4. **1024-token sequences** so full diff hunks and multi-paragraph review rationales fit cleanly (`max_seq_length: 1024`).

## Training (M3 36 GB MacBook)

`make train` renders `configs/lora_config.template.yaml` and launches `mlx_lm.lora` on `Qwen2.5-Coder-7B-Instruct-4bit`:

- 4-bit base (~4.3 GB resident), LoRA on the last 16 blocks (`rank: 16`, `scale: 16.0`, `dropout: 0.0`)
- `learning_rate: 1.0e-5`, `batch_size: 2`, `max_seq_length: 1024`, `mask_prompt: true` (loss on assistant tokens only)
- `grad_checkpoint: false` (carries forward the `gavin-voice` M3 stability lesson: `grad_checkpoint: true` on 4-bit Qwen2.5 correlated with NaN at iter 40–60)
- Checkpoints every 40 iterations under `$GAVIN_REVIEW_LOCAL/checkpoints/adapter_v1` so interrupted runs resume cleanly via `--resume-adapter-file`

## Eval harness

All default eval commands are **strictly local and offline** — no holdout exemplars or generated samples leave your machine, even if `OPENCODE_GO_API_KEY` is present in your shell environment.

- `make eval-baseline` runs `evals/eval.py --base-only --tag baseline` locally against the frozen holdout before training so you have a base-model score to beat.
- `make eval TAG=v1` scores the fine-tuned adapter against the base model locally on:
  1. **Perplexity** on held-out real reviews, ADRs, and commits (lower = closer to Gavin's register)
  2. **Format & directness hygiene** (average/median length, code-block rate, bullet rate, and AI-hedge rate — catching generic filler like "Great job!" or "Overall looks good")
- Pass `COMMIT=1` (or `--commit`) to write an aggregate-only JSON (`evals/results/baseline-<tag>.json`) into the repo — metrics and counts only, never sample text.

### Opt-in remote LLM judge

Remote LLM-as-a-judge scoring is **off by default** and requires an explicit opt-in flag (`--allow-remote-judge` on `evals/eval.py`, or `ALLOW_REMOTE_JUDGE=1` on `make eval` / `make eval-baseline`):

- **Provider & endpoint:** OpenCode (`https://opencode.ai/zen/go/v1/chat/completions`), model `glm-5.3` by default (overridable via `JUDGE_MODEL`).
- **Data sent when opted in:** up to 3 real holdout exemplar responses per channel (`review`, `adr`, `commit`, truncated to 1200 chars each) and up to 8 generated candidate responses per channel (truncated to 1800 chars each), along with the channel name and scoring rubric.
- **Credentials:** supply `OPENCODE_GO_API_KEY` explicitly in the process environment or via 1Password CLI injection (e.g. `op run -- make eval TAG=v1 ALLOW_REMOTE_JUDGE=1`). No credential file is ever read from or written to the repo or `$GAVIN_REVIEW_LOCAL`.

## Quickstart (on Gavin's MacBook)

Install workspace dependencies once at the repo root (`bun install --frozen-lockfile`), then from `models/gavin-review`:

```sh
make setup           # uv venv (Python 3.12 + mlx-lm) + Qwen2.5-Coder-7B-Instruct-4bit
make data            # extract PR reviews + ADRs/commits → build splits → leak-check
make eval-baseline   # score the base model on the frozen holdout before training
make train           # LoRA fine-tune on M3 36 GB
make eval TAG=v1     # score adapter_v1 vs base (add COMMIT=1 to write aggregate baseline)
make serve-adapter   # local OpenAI-compatible endpoint on 127.0.0.1:8933
```

Environment overrides:

- `GAVIN_REVIEW_LOCAL` — local data/weights root (default `/Users/gkline/git-dev/gavin-review-local`)
- `GAVIN_REVIEW_REPOS` — comma-separated GitHub `owner/repo` list for `gh` extraction (default `gwkline/homelab,gwkline/personal-site`)
- `GAVIN_REVIEW_MAX_PRS` — number of most recently updated PRs per repo to inspect for conversation comments and review summaries (default 100). Inline comments are collected across the repo.
- `GAVIN_REVIEW_AUTHOR` — GitHub login for PR review extraction (default `gwkline`)
- `GAVIN_REVIEW_REPO_DIRS` — comma-separated local checkout directories for ADR + commit extraction (default `$HOME/git-dev/homelab,$HOME/git-dev/personal-site`)
- `GAVIN_REVIEW_GIT_AUTHORS` — comma-separated git author filters (default `Gavin,gwkline`)

## Blind A/B and keep ratings

There is no recorded baseline yet. Score the adapter against base `Qwen2.5-Coder-7B-Instruct` with the shared harness; bars are in [../GOALS.md](../GOALS.md). Votes and pairs stay under `$GAVIN_REVIEW_LOCAL`.

```sh
node --experimental-strip-types ../factory/src/blind-ab-cli.ts prepare \
  --holdout "$GAVIN_REVIEW_LOCAL/evals/holdout.jsonl" \
  --a "$GAVIN_REVIEW_LOCAL/evals/results-v1/generations.json" --a-arm ft \
  --b "$GAVIN_REVIEW_LOCAL/evals/results-v1/generations.json" --b-arm base \
  --out-dir "$GAVIN_REVIEW_LOCAL/evals/ab/v1-vs-base"
node --experimental-strip-types ../factory/src/blind-ab-cli.ts vote \
  --pairs "$GAVIN_REVIEW_LOCAL/evals/ab/v1-vs-base/pairs.json" \
  --votes "$GAVIN_REVIEW_LOCAL/evals/ab/v1-vs-base/votes.jsonl"
node --experimental-strip-types ../factory/src/blind-ab-cli.ts score \
  --key "$GAVIN_REVIEW_LOCAL/evals/ab/v1-vs-base/key.json" \
  --votes "$GAVIN_REVIEW_LOCAL/evals/ab/v1-vs-base/votes.jsonl"
# keep/discard pass over adapter generations:
node --experimental-strip-types ../factory/src/blind-ab-cli.ts vote --mode keep \
  --pairs "$GAVIN_REVIEW_LOCAL/evals/ab/v1-vs-base/pairs.json" \
  --votes "$GAVIN_REVIEW_LOCAL/evals/ab/v1-keep.jsonl"
```
