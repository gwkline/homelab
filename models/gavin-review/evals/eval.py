#!/usr/bin/env python3
"""gavin-review standing eval harness and baseline runner.

    # Pre-training baseline on the frozen holdout:
    python evals/eval.py --base-only --tag baseline
    # or: make eval-baseline

    # Compare a fine-tuned adapter against the base model:
    python evals/eval.py --adapter $GAVIN_REVIEW_LOCAL/checkpoints/adapter_v1 --tag v1
    # or: make eval TAG=v1

What it does:
  1. Loads held-out prompts per channel (review / adr / commit) plus standing
     engineering-taste probes from $GAVIN_REVIEW_LOCAL/evals/holdout.jsonl.
  2. Generates responses with NO system prompt (measuring unconditional taste).
  3. Computes:
       - perplexity (mean NLL) on held-out real responses
       - format & directness stats (avg/median chars, code block rate, bullet
         rate, generic AI hedge rate)
       - OPTIONAL remote LLM judge (OFF by default; requires explicit
         --allow-remote-judge opt-in and OPENCODE_GO_API_KEY in the process
         environment)
  4. Writes results.json, generations.json, and report.md under
     $GAVIN_REVIEW_LOCAL/evals/results-<tag>/ (outside the repo).
     With --commit, writes an AGGREGATE-ONLY baseline JSON into
     evals/results/baseline-<tag>.json (scores and counts only, never text).
"""
import argparse
import datetime
import json
import os
import re
import statistics
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

LOCAL = Path(
    os.environ.get("GAVIN_REVIEW_LOCAL", "/Users/gkline/git-dev/gavin-review-local")
)

MAX_TOKENS = {"review": 256, "adr": 420, "commit": 256}
GEN_PER_CHANNEL = {"review": 8, "adr": 4, "commit": 6}
PPL_PER_CHANNEL = {"review": 20, "adr": 10, "commit": 15}
N_JUDGE = 8

HEDGE_RE = re.compile(
    r"\b(great job|nice work|overall looks good|looks great overall|"
    r"just a small nit|you might want to consider|feel free to ignore|"
    r"happy to discuss|lgtm!)\b",
    re.I,
)
BULLET_RE = re.compile(r"^\s*(?:[-*]|\d+\.)\s+", re.M)


def load_holdout(name="holdout"):
    path = LOCAL / "evals" / f"{name}.jsonl"
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").split("\n")
        if line.strip()
    ]


def load_model(path, adapter=None):
    from mlx_lm import load

    return load(str(path), adapter_path=str(adapter) if adapter else None)


def chat_prefix(tokenizer, user, system=None):
    msgs = []
    if system:
        msgs.append({"role": "system", "content": system})
    msgs.append({"role": "user", "content": user})
    return tokenizer.apply_chat_template(
        msgs, tokenize=False, add_generation_prompt=True
    )


def generate_one(model, tokenizer, prompt, channel, temp=0.0):
    from mlx_lm import generate
    from mlx_lm.sample_utils import make_sampler

    full = chat_prefix(tokenizer, prompt)
    sampler = make_sampler(temp=temp, top_p=1.0) if temp else None
    out = generate(
        model,
        tokenizer,
        prompt=full,
        max_tokens=MAX_TOKENS.get(channel, 256),
        sampler=sampler,
        verbose=False,
    )
    return out.strip()


def seq_nll(model, tokenizer, user, real, im_end_id):
    """Mean NLL of `real` (assistant turn incl. closing token) under the model."""
    import mlx.core as mx
    from mlx.nn import log_softmax

    prefix_ids = tokenizer.encode(chat_prefix(tokenizer, user))
    body_ids = tokenizer.encode(real)
    ids = prefix_ids + body_ids + [im_end_id]
    if len(ids) < 8 or len(ids) > 2048:
        return None
    x = mx.array(ids)[None]
    logits = model(x)
    logprobs = log_softmax(logits)
    tgt = x[0, 1:]
    lp = mx.take_along_axis(logprobs[0, :-1], tgt[:, None], axis=-1)[:, 0]
    span = lp[len(prefix_ids) - 1 : len(ids) - 1]
    if span.size == 0:
        return None
    return float(-span.mean())


def fmt_stats(texts):
    if not texts:
        return {"n": 0}
    return {
        "n": len(texts),
        "avg_chars": round(statistics.mean(len(t) for t in texts)),
        "median_chars": round(statistics.median(len(t) for t in texts)),
        "code_block_rate": round(statistics.mean("```" in t for t in texts), 2),
        "bullet_rate": round(statistics.mean(bool(BULLET_RE.search(t)) for t in texts), 2),
        "hedge_rate": round(statistics.mean(bool(HEDGE_RE.search(t)) for t in texts), 2),
    }


def run_gen_pass(model, tokenizer, entries):
    out = []
    for i, entry in enumerate(entries):
        text = generate_one(model, tokenizer, entry["prompt"], entry["channel"])
        out.append(
            {
                "channel": entry["channel"],
                "prompt": entry["prompt"],
                "gen": text,
                "real": entry.get("real"),
                "source_id": entry.get("source_id"),
            }
        )
        if (i + 1) % 10 == 0:
            print(f"  generated {i + 1}/{len(entries)}", flush=True)
    return out


def run_ppl_pass(model, tokenizer, entries):
    im_end = getattr(tokenizer, "eos_token_id", None)
    if im_end is None:
        im_end = tokenizer.convert_tokens_to_ids("<|im_end|>")
    vals = []
    for entry in entries:
        nll = seq_nll(model, tokenizer, entry["prompt"], entry["real"], im_end)
        if nll is not None:
            vals.append((entry["channel"], nll))
    if not vals:
        return {}
    out = {}
    for ch in sorted({c for c, _ in vals}):
        losses = [v for c, v in vals if c == ch]
        out[ch] = round(statistics.mean(losses), 4)
    out["overall"] = round(statistics.mean(v for _, v in vals), 4)
    return out


def run_judge(all_gens, exemplars, n_per_channel=N_JUDGE):
    sys.path.insert(0, str(Path(__file__).parent))
    from judge import judge

    def one(job):
        ch, which, cand = job
        return ch, which, judge(ch, cand, exemplars.get(ch, []))

    jobs = []
    for which, gens in all_gens.items():
        for ch in GEN_PER_CHANNEL:
            if not exemplars.get(ch):
                continue
            cands = [g["gen"] for g in gens if g["channel"] == ch][:n_per_channel]
            jobs += [(ch, which, c) for c in cands if c]

    if not jobs:
        return {}, {}

    with ThreadPoolExecutor(max_workers=1) as ex:
        results = list(ex.map(one, jobs))

    agg = {}
    for ch, which, r in results:
        if r["score"] is not None:
            agg.setdefault(which, {}).setdefault(ch, []).append(r["score"])
    scores = {
        w: {ch: round(statistics.mean(v), 2) for ch, v in d.items()}
        for w, d in agg.items()
    }
    whys = {"|".join((ch, which)): r for ch, which, r in results}
    return scores, whys


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--adapter", default=str(LOCAL / "checkpoints/adapter_v1"))
    ap.add_argument(
        "--base-model",
        default=str(LOCAL / "models/Qwen2.5-Coder-7B-Instruct-4bit"),
    )
    ap.add_argument("--tag", default="v1")
    ap.add_argument(
        "--base-only",
        action="store_true",
        help="evaluate only the base model (for pre-training make eval-baseline)",
    )
    ap.add_argument(
        "--skip-base",
        action="store_true",
        help="skip the base-model pass when comparing re-trains against a recorded baseline",
    )
    ap.add_argument(
        "--allow-remote-judge",
        action="store_true",
        help=(
            "OPT-IN: upload up to 3 holdout exemplars/channel and generated "
            "candidates to OpenCode (opencode.ai) for LLM judge scoring; "
            "requires OPENCODE_GO_API_KEY in the process environment"
        ),
    )
    ap.add_argument("--holdout", default="holdout")
    ap.add_argument(
        "--commit",
        action="store_true",
        help="write aggregate-only baseline json into evals/results/",
    )
    args = ap.parse_args(argv)

    if args.allow_remote_judge and not os.environ.get("OPENCODE_GO_API_KEY"):
        ap.error(
            "--allow-remote-judge requires OPENCODE_GO_API_KEY in the process "
            "environment (for example via 1Password CLI 'op run' or an explicit "
            "env var)"
        )

    entries = load_holdout(args.holdout)
    with_real = [e for e in entries if e.get("real")]
    probes = [e for e in entries if not e.get("real")]
    by_ch = {}
    for e in with_real:
        by_ch.setdefault(e["channel"], []).append(e)

    gen_entries = []
    for ch, n in GEN_PER_CHANNEL.items():
        gen_entries += by_ch.get(ch, [])[:n]
    gen_entries += probes

    ppl_entries = [
        e for ch, n in PPL_PER_CHANNEL.items() for e in by_ch.get(ch, [])[:n]
    ]

    ft_gens, ppl_ft = [], {}
    base_gens, ppl_base = [], {}

    if not args.base_only:
        print(f"[1/4] generating with fine-tuned model ({len(gen_entries)} prompts)")
        model, tok = load_model(args.base_model, adapter=args.adapter)
        ft_gens = run_gen_pass(model, tok, gen_entries)
        ppl_ft = run_ppl_pass(model, tok, ppl_entries)
        del model

    if args.base_only or not args.skip_base:
        print(f"[2/4] generating with base model ({len(gen_entries)} prompts)")
        model, tok = load_model(args.base_model)
        base_gens = run_gen_pass(model, tok, gen_entries)
        ppl_base = run_ppl_pass(model, tok, ppl_entries)
        del model

    print("[3/4] format and directness hygiene stats")
    real_by_ch = {ch: [e["real"] for e in es] for ch, es in by_ch.items()}
    fmt = {
        ch: {
            "real": fmt_stats(real_by_ch.get(ch, [])),
            "base": fmt_stats([g["gen"] for g in base_gens if g["channel"] == ch]),
            "ft": fmt_stats([g["gen"] for g in ft_gens if g["channel"] == ch]),
        }
        for ch in GEN_PER_CHANNEL
    }

    judge_scores, judge_whys = {}, {}
    if args.allow_remote_judge:
        print("[4/4] LLM judge (opt-in remote: OpenCode / glm-5.3)")
        exemplars = {ch: [e["real"] for e in es[:3]] for ch, es in by_ch.items()}
        payload = {"base": base_gens} if args.base_only else {"base": base_gens, "ft": ft_gens}
        judge_scores, judge_whys = run_judge(payload, exemplars)
    else:
        print("[4/4] LLM judge skipped (local/offline default; pass --allow-remote-judge to opt in)")

    results = {
        "tag": args.tag,
        "mode": "base-only" if args.base_only else "adapter-vs-base",
        "holdout": args.holdout,
        "adapter": None if args.base_only else str(args.adapter),
        "base_model": args.base_model,
        "timestamp": datetime.datetime.now().isoformat(timespec="seconds"),
        "remote_judge_enabled": bool(args.allow_remote_judge),
        "judge_rubric": (
            f"1-5 engineering taste & review register vs 3 real exemplars/channel, "
            f"glm-5.3; n={N_JUDGE} candidates/channel"
        ),
        "judge": judge_scores,
        "perplexity": {"base": ppl_base, "ft": ppl_ft},
        "length_format": fmt,
        "prompts_evaluated": {
            "generation": len(gen_entries),
            "perplexity": len(ppl_entries),
        },
    }

    outdir = LOCAL / "evals" / f"results-{args.tag}"
    outdir.mkdir(parents=True, exist_ok=True)
    (outdir / "results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8"
    )
    (outdir / "generations.json").write_text(
        json.dumps(
            {"base": base_gens, "ft": ft_gens, "judge_notes": judge_whys},
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )

    lines = [
        f"# gavin-review eval — {args.tag}",
        "",
        f"mode: `{results['mode']}`",
        f"base_model: `{args.base_model}`",
        f"adapter: `{results['adapter']}`",
        f"timestamp: {results['timestamp']}",
        "",
        "## Judge scores (1-5, glm-5.3, higher = closer to Gavin)",
        "",
        "| channel | base | fine-tuned |",
        "|---|---|---|",
    ]
    for ch in GEN_PER_CHANNEL:
        b = judge_scores.get("base", {}).get(ch, "-")
        f_ = judge_scores.get("ft", {}).get(ch, "-")
        lines.append(f"| {ch} | {b} | {f_} |")

    lines += [
        "",
        "## Perplexity on held-out real responses (lower = closer)",
        "",
        "| channel | base | fine-tuned |",
        "|---|---|---|",
    ]
    for ch in list(GEN_PER_CHANNEL) + ["overall"]:
        lines.append(f"| {ch} | {ppl_base.get(ch, '-')} | {ppl_ft.get(ch, '-')} |")

    lines += [
        "",
        "## Format & directness hygiene",
        "",
        "| channel | variant | avg chars | median | code block | bullets | hedge rate |",
        "|---|---|---|---|---|---|---|",
    ]
    for ch, d in fmt.items():
        for variant in ("real", "base", "ft"):
            s = d[variant]
            if s.get("n"):
                lines.append(
                    f"| {ch} | {variant} | {s['avg_chars']} | {s['median_chars']} | "
                    f"{s['code_block_rate']} | {s['bullet_rate']} | {s['hedge_rate']} |"
                )

    (outdir / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    if args.commit:
        baseline = {
            k: v
            for k, v in results.items()
            if k
            in (
                "tag",
                "mode",
                "timestamp",
                "judge",
                "perplexity",
                "length_format",
                "prompts_evaluated",
            )
        }
        bdir = Path(__file__).resolve().parent / "results"
        bdir.mkdir(exist_ok=True)
        out_baseline = bdir / f"baseline-{args.tag}.json"
        out_baseline.write_text(
            json.dumps(baseline, indent=2) + "\n", encoding="utf-8"
        )
        print(f"wrote repo baseline: {out_baseline}")

    print(
        json.dumps(
            {"judge": judge_scores, "perplexity": results["perplexity"]}, indent=2
        )
    )
    print(f"\nfull report: {outdir / 'report.md'}")


if __name__ == "__main__":
    main()
