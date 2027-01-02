#!/bin/bash
# Render the LoRA config template with $GAVIN_VOICE_LOCAL and launch mlx-lm
# LoRA training. Checkpoints are saved under $GAVIN_VOICE_LOCAL/checkpoints
# so a killed run can resume (--resume-adapter-file) or be picked up as-is.
set -euo pipefail

GAVIN_VOICE_LOCAL="${GAVIN_VOICE_LOCAL:-$HOME/git-dev/gavin-voice-local}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$GAVIN_VOICE_LOCAL"/{checkpoints,logs}
GAVIN_VOICE_LOCAL="$(cd "$GAVIN_VOICE_LOCAL" && pwd)"

requested_adapter="${ADAPTER:-}"
if [ -n "$requested_adapter" ]; then
  case "$ADAPTER" in
    /*) ;;
    *) ADAPTER="$PWD/$ADAPTER" ;;
  esac
else
  ADAPTER="$(mktemp -d "$GAVIN_VOICE_LOCAL/checkpoints/adapter_run.XXXXXXXX")"
fi

if [ "${POST_TRAIN_EVAL:-1}" != 0 ]; then
  name="$(basename "$ADAPTER")"
  TAG="${TAG:-${name#adapter_}}"
  for output in "$HERE/evals/results/baseline-$TAG.json" "$GAVIN_VOICE_LOCAL/evals/results-$TAG"; do
    if [ -e "$output" ] || [ -L "$output" ]; then
      printf 'Eval output already exists for TAG=%s: %s\n' "$TAG" "$output" >&2
      exit 1
    fi
  done
fi

if [ -n "$requested_adapter" ]; then
  mkdir -p "$(dirname "$ADAPTER")"
  mkdir "$ADAPTER"
fi

cd "$GAVIN_VOICE_LOCAL"
sed "s|__GAVIN_VOICE_LOCAL__|.|g" \
  "$HERE/configs/lora_config.template.yaml" > "$ADAPTER/lora_config.yaml"
printf 'Training output: %s\n' "$ADAPTER"
./venv/bin/mlx_lm.lora -c "$ADAPTER/lora_config.yaml" --train \
  --adapter-path "$ADAPTER" 2>&1 | tee -a "$GAVIN_VOICE_LOCAL/logs/train.log"

if [ "${POST_TRAIN_EVAL:-1}" != 0 ]; then
  make -C "$HERE" eval-sweep GAVIN_VOICE_LOCAL="$GAVIN_VOICE_LOCAL" ADAPTER="$ADAPTER" TAG="$TAG"
fi
