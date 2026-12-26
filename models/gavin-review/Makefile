# gavin-review: a LoRA fine-tune of Qwen2.5-Coder-7B-Instruct (4-bit) capturing
# Gavin's code-review and engineering-taste register across PR reviews, ADRs,
# and commit history, targeting his M3 36 GB MacBook.
MAKEFILE_DIR := $(dir $(abspath $(lastword $(MAKEFILE_LIST))))
GAVIN_REVIEW_LOCAL ?= /Users/gkline/git-dev/gavin-review-local
PY := $(GAVIN_REVIEW_LOCAL)/venv/bin/python
BASE_MODEL ?= $(GAVIN_REVIEW_LOCAL)/models/Qwen2.5-Coder-7B-Instruct-4bit
ADAPTER ?= $(GAVIN_REVIEW_LOCAL)/checkpoints/adapter_v1
MERGED ?= $(GAVIN_REVIEW_LOCAL)/models/gavin-review-merged-v1
TAG ?= v1
PORT ?= 8933
COMMIT ?= 0
COMMIT_FLAG := $(if $(filter 1 true yes,$(COMMIT)),--commit,)
ALLOW_REMOTE_JUDGE ?= 0
JUDGE_FLAG := $(if $(filter 1 true yes,$(ALLOW_REMOTE_JUDGE)),--allow-remote-judge,)

.PHONY: setup extract build leak-check data eval-baseline train eval merge serve serve-adapter

## Create the (gitignored, outside-repo) venv and download the 4-bit base model.
setup:
	bash "$(MAKEFILE_DIR)scripts/setup_env.sh"

## Extract GitHub PR reviews/comments (via gh) and local ADRs + commits (via git).
extract:
	GAVIN_REVIEW_LOCAL="$(GAVIN_REVIEW_LOCAL)" node "$(MAKEFILE_DIR)scripts/extract-reviews.ts"
	GAVIN_REVIEW_LOCAL="$(GAVIN_REVIEW_LOCAL)" node "$(MAKEFILE_DIR)scripts/extract-git.ts"

## Clean, dedupe, and build train/valid/frozen-holdout JSONL splits.
build:
	GAVIN_REVIEW_LOCAL="$(GAVIN_REVIEW_LOCAL)" node "$(MAKEFILE_DIR)scripts/build-corpus.ts"

## Audit train/valid against the frozen holdout (sha256 + twin-leak checks).
leak-check:
	GAVIN_REVIEW_LOCAL="$(GAVIN_REVIEW_LOCAL)" node "$(MAKEFILE_DIR)scripts/leak-check.ts"

## Full data prep pipeline: extract -> build -> leak-check.
data:
	$(MAKE) -f "$(MAKEFILE_DIR)Makefile" extract
	$(MAKE) -f "$(MAKEFILE_DIR)Makefile" build
	$(MAKE) -f "$(MAKEFILE_DIR)Makefile" leak-check

## Run the pre-training base-model eval on the frozen holdout (strictly local/offline by default).
eval-baseline:
	GAVIN_REVIEW_LOCAL="$(GAVIN_REVIEW_LOCAL)" "$(PY)" "$(MAKEFILE_DIR)evals/eval.py" \
	    --base-model "$(BASE_MODEL)" --base-only --tag baseline $(COMMIT_FLAG) $(JUDGE_FLAG)

## Train the LoRA adapter (renders configs/lora_config.template.yaml).
train:
	GAVIN_REVIEW_LOCAL="$(GAVIN_REVIEW_LOCAL)" BASE_MODEL="$(BASE_MODEL)" \
	    ADAPTER="$(ADAPTER)" bash "$(MAKEFILE_DIR)scripts/train.sh"

## Run the standing eval harness comparing fine-tuned adapter against base model (strictly local/offline by default).
eval:
	GAVIN_REVIEW_LOCAL="$(GAVIN_REVIEW_LOCAL)" "$(PY)" "$(MAKEFILE_DIR)evals/eval.py" \
	    --base-model "$(BASE_MODEL)" --adapter "$(ADAPTER)" --tag "$(TAG)" $(COMMIT_FLAG) $(JUDGE_FLAG)

## Fuse base + adapter into a standalone model on disk (never committed).
merge:
	"$(PY)" -m mlx_lm fuse --model "$(BASE_MODEL)" \
	    --adapter-path "$(ADAPTER)" --save-path "$(MERGED)" --dequantize

## Serve the merged model as a local OpenAI-compatible API.
serve:
	"$(PY)" -m mlx_lm.server --model "$(MERGED)" --host 127.0.0.1 --port "$(PORT)"

## Serve base + adapter directly without writing a fused fp16 copy on disk.
serve-adapter:
	"$(PY)" -m mlx_lm.server --model "$(BASE_MODEL)" --adapter-path "$(ADAPTER)" \
	    --host 127.0.0.1 --port "$(PORT)"
