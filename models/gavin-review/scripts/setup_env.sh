#!/bin/bash
# gavin-review environment setup: dedicated uv venv + 4-bit base model download.
# Everything lands under $GAVIN_REVIEW_LOCAL (outside the repo, gitignored by
# design — the repo clone only carries code, configs, and aggregate metrics).
set -euo pipefail

GAVIN_REVIEW_LOCAL="${GAVIN_REVIEW_LOCAL:-/Users/gkline/git-dev/gavin-review-local}"
BASE_MODEL_REPO="${BASE_MODEL_REPO:-mlx-community/Qwen2.5-Coder-7B-Instruct-4bit}"

mkdir -p "$GAVIN_REVIEW_LOCAL"/{corpus,data,checkpoints,samples,evals,models,logs,config}

# Pin Python 3.12 via uv so mlx/mlx-lm wheels resolve cleanly on macOS.
if [ ! -x "$GAVIN_REVIEW_LOCAL/venv/bin/python" ]; then
  uv venv --python 3.12 "$GAVIN_REVIEW_LOCAL/venv"
fi
uv pip install --python "$GAVIN_REVIEW_LOCAL/venv/bin/python" mlx mlx-lm

"$GAVIN_REVIEW_LOCAL/venv/bin/python" - <<'EOF'
import mlx.core as mx
import mlx_lm
print("mlx", mx.__version__, "mlx-lm", mlx_lm.__version__, "ready")
EOF

MODEL_DIR="$GAVIN_REVIEW_LOCAL/models/$(basename "$BASE_MODEL_REPO")"
if [ ! -f "$MODEL_DIR/model.safetensors" ] && [ ! -f "$MODEL_DIR/model.safetensors.index.json" ]; then
  "$GAVIN_REVIEW_LOCAL/venv/bin/hf" download "$BASE_MODEL_REPO" --local-dir "$MODEL_DIR" \
    || "$GAVIN_REVIEW_LOCAL/venv/bin/huggingface-cli" download "$BASE_MODEL_REPO" --local-dir "$MODEL_DIR"
fi
echo "setup complete: venv + model at $MODEL_DIR"
