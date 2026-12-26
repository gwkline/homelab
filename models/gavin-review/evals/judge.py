#!/usr/bin/env python3
"""LLM-judge for gavin-review evals, via opencode-go/glm-5.3.

Rates 1-5 how closely a candidate code review, ADR decision, or commit rationale
matches Gavin's engineering taste and direct review register against real
exemplars from the same channel.

Auth: reads OPENCODE_GO_API_KEY from the environment. On Gavin's Mac,
`scripts/bootstrap_judge_key.sh` extracts it from the local agent process
env into $GAVIN_REVIEW_LOCAL/config/.judge_env (mode 600, never committed);
eval.py sources that file first.
"""
import json
import os
import re
import time
import urllib.error
import urllib.request

BASE_URL = "https://opencode.ai/zen/go/v1/chat/completions"
MODEL = os.environ.get("JUDGE_MODEL", "glm-5.3")
SESSION_HEADER = os.environ.get("JUDGE_SESSION", "gavin-review-eval")

RUBRIC = """You are a precise engineering-taste and code-review style judge. You will be given REAL examples of an engineering leader's writing on one channel (review / adr / commit), and ONE candidate response on the same channel.

Rate how convincingly the candidate reflects the same engineer's voice and technical judgment, on 1-5:
1 = clearly generic AI output or a different engineer (verbose praise, hedging, vague platitudes, wrong register)
2 = some technical overlap but mostly off in tone or focus
3 = plausible in places, inconsistent directness or architectural focus
4 = close; small phrasing or depth tells give it away
5 = indistinguishable from the engineer's own review/rationale style

Judge engineering register and taste: directness, concrete invariants/edge cases/security/eval discipline, concise structure, absence of filler ("Great job!", "Overall looks good!"), and technical specificity. Ignore whether the candidate's subject matter matches the real examples.

Respond ONLY with JSON: {"score": <int 1-5>, "why": "<=20 words"}"""


def _parse(text: str) -> dict:
    m = re.search(r"\{[^{}]*\"score\"[^{}]*\}", text, re.S)
    if m:
        try:
            d = json.loads(m.group(0))
            if isinstance(d.get("score"), (int, float)) and 1 <= d["score"] <= 5:
                return {"score": int(d["score"]), "why": str(d.get("why", ""))[:200]}
        except json.JSONDecodeError:
            pass
    return {"score": None, "why": "unparseable: " + text[:120]}


def judge(
    channel: str,
    candidate: str,
    exemplars: list,
    timeout: int = 120,
    retries: int = 3,
) -> dict:
    """Return {"score": 1-5, "why": str} for candidate vs exemplars."""
    key = os.environ.get("OPENCODE_GO_API_KEY", "")
    if not key:
        return {
            "score": None,
            "why": "OPENCODE_GO_API_KEY not set; run scripts/bootstrap_judge_key.sh",
        }
    ex_block = "\n\n".join(
        f"REAL EXAMPLE {i + 1}:\n{e[:1200]}" for i, e in enumerate(exemplars[:3])
    )
    prompt = (
        f"Channel: {channel}\n\n{ex_block}\n\n"
        f"CANDIDATE:\n{candidate[:1800]}\n\n{RUBRIC}"
    )
    body = json.dumps(
        {"model": MODEL, "messages": [{"role": "user", "content": prompt}]}
    ).encode()
    req = urllib.request.Request(
        BASE_URL,
        data=body,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "x-opencode-session": SESSION_HEADER,
            "User-Agent": "gavin-review-eval/1.0",
        },
    )
    last = None
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                data = json.load(r)
            return _parse(data["choices"][0]["message"]["content"])
        except (
            urllib.error.URLError,
            urllib.error.HTTPError,
            KeyError,
            json.JSONDecodeError,
            TimeoutError,
            OSError,
        ) as e:
            last = e
            time.sleep(15 * (attempt + 1))
    return {"score": None, "why": f"judge call failed: {last}"}


if __name__ == "__main__":
    import sys

    print(judge(sys.argv[1], sys.argv[2], [sys.argv[3]]))
