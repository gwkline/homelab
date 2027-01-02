# Personal model goals

These are the bars a candidate must clear before it counts as a real improvement. Factory rollout gates in `models/factory` still apply to live reconciled outcomes; this file is the offline instrument for the three personal models. Datasets, gates, per-row predictions, votes, and checkpoints stay outside git.

A candidate is judged only on the eval named next to its target. Point estimates without the named interval do not promote.

## email-classifier

The classifier exists to get the inbox to zero. Gate v2 uses four classes from `models/factory/classifier-classes.json`: `reply` (he needs to write back), `wait_for_gavin` (needs his eyes but not a reply), `archive` (clear it), and `unsubscribe` (sender he never engages with). The live serving model and the v1 gate stay unchanged. v4's old labels still score through the mapping `respond → reply` and `archive`/`mark-read` → `not-needed`.

Over the 90 days to 2027-01-01, filters skipped 87.4% of incoming mail. The post-filter stream is about 78 emails/week. In a 373-message sample, 83.4% were archived without reply, 0.8% were replied to, and 15.8% were still in the inbox. Recent replies are too rare to carry a reply-recall bar on the stream itself.

**Instrument:** frozen gate v2, built by `models/factory` gate-v2 and stored under `$EMAIL_CLASSIFIER_HOME`. Gate v1 (`data/gate_ids.json`) stays frozen and is never rewritten. The split is by thread. The primary gate is a hand-labeled random sample of about 300 recent post-filter emails. A `govdash` tag is reported as its own slice. Rows a filter would already have handled carry `filter_handled` and stay out of the stream metrics.

**Headline, post-filter stream only**

- needs-Gavin recall ≥ 0.95, with a confidence interval. needs-Gavin is `reply` + `wait_for_gavin` treated as one positive class.
- auto-clear ≥ 0.80 of the post-filter stream, at that recall. Auto-clear is the share of post-filter mail routed to `archive` or `unsubscribe` (or legacy `not-needed`). Report the auto-clear rate at the operating threshold that meets the recall goal, and the recall/auto-clear curve.

**Separate reply slice**

- reply recall ≥ 0.90 is measured on a historical reply-heavy slice of older mail. Report it separately. It never stands in for the post-filter stream.

**Secondary**

- per-class P/R/F1 on the stream
- unsubscribe precision ≥ 0.90 (a wrong unsubscribe is costly)

**How to score**

1. Build the ~300-message post-filter sample and the historical reply slice. Hand-label from a message-id list, in random order.
2. Emit per-row predictions (`models/email-classifier/src/emit_predictions.py`). Each row carries date, era, govdash, `filter_handled`, and optional needs-Gavin scores.
3. Compare stream prediction files with the paired-bootstrap tool. Score reply recall on the reply-slice files only.

Until gate v2 exists, v1 remains the historical scorecard. v1 cannot decide these targets.

Prospective growth appends a new slice. Frozen rows and their sha256 stay unchanged; the manifest records the new combined sha256.

## gavin-voice

**Instrument:** blind side-by-side A/B on the frozen holdout, email and text scored separately. The glm-5.3 judge stays a diagnostic; reruns drift enough that it is not the promotion bar.

**Primary**

- ≥ 70% win rate vs adapter v3 over ≥ 90 decided votes (ties excluded), email and text each meeting the bar.
- Real-vs-model detection accuracy ≤ 60% (chance is 50%) on the same holdout, email and text separately.

**How to score**

Use the shared blind A/B harness. Votes live under `$GAVIN_VOICE_LOCAL`. About 49 decided votes give 80% power to detect a true 70% win rate against chance (one-sided α = 0.025); about 90 decided votes do the same for a true 65% rate. The goal still requires ≥ 90 decided votes.

## gavin-review

**Instrument:** blind side-by-side A/B of the adapter against base `Qwen2.5-Coder-7B-Instruct` on the frozen holdout, plus a keep/discard rating of generated comments. There is no recorded baseline yet; the first scored run is the baseline.

**Primary**

- ≥ 70% blind win vs the base model.
- ≥ 40% of generated comments rated keep.

**How to score**

Same harness as gavin-voice, outputs under `$GAVIN_REVIEW_LOCAL`. Keep ratings are a separate pass over the adapter's generations.

## What this file does not change

Serving, deploy manifests, and training recipes stay as they are. A model that misses these bars stays on the laptop.
