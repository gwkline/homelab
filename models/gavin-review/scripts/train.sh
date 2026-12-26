#!/bin/bash
# Render the LoRA config template with $GAVIN_REVIEW_LOCAL and launch mlx-lm
# LoRA training. Checkpoints are saved under $GAVIN_REVIEW_LOCAL/checkpoints
# so a killed run can resume (--resume-adapter-file) or be picked up as-is.
set -euo pipefail

GAVIN_REVIEW_LOCAL="${GAVIN_REVIEW_LOCAL:-/Users/gkline/git-dev/gavin-review-local}"
BASE_MODEL="${BASE_MODEL:-$GAVIN_REVIEW_LOCAL/models/Qwen2.5-Coder-7B-Instruct-4bit}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ADAPTER="${ADAPTER:-$GAVIN_REVIEW_LOCAL/checkpoints/adapter_v1}"

if [ ! -f "$GAVIN_REVIEW_LOCAL/evals/leak-check.json" ]; then
  echo "warning: $GAVIN_REVIEW_LOCAL/evals/leak-check.json not found — run 'make leak-check' before training" >&2
fi

mkdir -p "$GAVIN_REVIEW_LOCAL/config" "$GAVIN_REVIEW_LOCAL/logs" "$ADAPTER"
sed \
  -e "s|__GAVIN_REVIEW_LOCAL__|$GAVIN_REVIEW_LOCAL|g" \
  -e "s|__BASE_MODEL__|$BASE_MODEL|g" \
  "$HERE/configs/lora_config.template.yaml" > "$GAVIN_REVIEW_LOCAL/config/lora_config.yaml"

cd "$GAVIN_REVIEW_LOCAL"
./venv/bin/mlx_lm.lora -c config/lora_config.yaml --train \
  --adapter-path "$ADAPTER" 2>&1 | tee -a "$GAVIN_REVIEW_LOCAL/logs/train.log"
