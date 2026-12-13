"""Isolated GPU-only classifier endpoint; never log email contents."""
import json
import math
import os
import threading
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field
import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

MODEL_DIR = Path(os.environ.get('NEURAL_MODEL_DIR', '/srv/nas/files/email-classifier-local/artifacts/neural-fused-v4'))
PROMPT = ("Predict the one action Gavin takes on this email: respond, archive, or "
          "mark-read. Answer with exactly one word, nothing else.\n\n"
          "From: {f}\nSubject: {s}\nBody: {n}")
LABELS = ('respond', 'archive', 'mark-read')
app = FastAPI()
lock = threading.Lock()
state = {}

class Email(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    from_: str = Field(alias='from')
    subject: str = ''
    snippet: str = ''

@app.on_event('startup')
def start():
    assert torch.cuda.is_available(), 'CUDA unavailable; refusing CPU fallback'
    torch.set_num_threads(4)
    torch.backends.cuda.matmul.allow_tf32 = False
    tok = AutoTokenizer.from_pretrained(str(MODEL_DIR), local_files_only=True)
    model = AutoModelForCausalLM.from_pretrained(str(MODEL_DIR), dtype=torch.float32, local_files_only=True)
    model.eval()
    model.to('cuda:0')
    meta = json.load(open(MODEL_DIR / 'threshold.json'))
    state.update(tok=tok, model=model, threshold=float(meta['respond_threshold']), version=meta['version'])
    print('GPU_CLASSIFIER_LOADED', torch.cuda.get_device_name(0), 'version', meta['version'], flush=True)

@app.get('/readyz')
def ready():
    return {'ok': bool(state), 'device': 'cuda:0', 'gpu': torch.cuda.get_device_name(0), 'version': state.get('version')}

@app.post('/predict')
def predict(email: Email):
    if not state:
        raise HTTPException(status_code=503, detail='model not loaded')
    with lock:
        t = time.perf_counter()
        tok, model = state['tok'], state['model']
        text = tok.apply_chat_template([{'role': 'user', 'content': PROMPT.format(f=email.from_, s=email.subject, n=email.snippet)}], add_generation_prompt=True, tokenize=False)
        prompt_ids = tok.encode(text, add_special_tokens=False)
        scores = {}
        with torch.inference_mode():
            for label in LABELS:
                label_ids = tok.encode(label, add_special_tokens=False)
                ids = torch.tensor([prompt_ids + label_ids], dtype=torch.long, device='cuda:0')
                logits = model(ids).logits[0]
                logprobs = torch.log_softmax(logits.float(), dim=-1)
                scores[label] = sum(float(logprobs[len(prompt_ids) + k - 1, token]) for k, token in enumerate(label_ids))
        peak = max(scores.values())
        exps = {k: math.exp(v - peak) for k, v in scores.items()}
        z = sum(exps.values())
        probs = {k: exps[k] / z for k in exps}
        label = 'respond' if probs['respond'] >= state['threshold'] else max((k for k in probs if k != 'respond'), key=probs.get)
        return {'label': label, 'probabilities': {k: round(v, 4) for k, v in probs.items()}, 'model_version': state['version'], 'latency_ms': round((time.perf_counter() - t) * 1000, 1), 'device': 'cuda:0'}
