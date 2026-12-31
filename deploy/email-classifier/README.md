# email-classifier deployment

Inference API for `models/email-classifier/` in the `email-agent` namespace. The Service and Tailnet Ingress reach the Effect HttpApi gateway on port 8080. The FastAPI inference worker binds to `127.0.0.1:8081` inside the same pod. Its code arrives as a ConfigMap; the venv, trained model, and embedding-model snapshot are operator-delivered onto the state PVC. The model artifacts are Gmail-derived and must never travel through this public repo or GHCR.

The gateway's `/healthz` stays up while the worker waits for the model; `/readyz` and predictions need a ready worker. When the worker serves a neural bundle, the gateway can send predictions to the configured tailnet GPU first. It connects to the pinned tailnet IP, checks TLS against the configured DNS name, and only accepts a well-formed reply for the worker's model version. If the peer is unconfigured or fails any check, the local worker predicts on CPU.

No secrets: no secret references anywhere in this base, so there is no row to add to `docs/secrets-inventory.md`.

## Bootstrap (once per cluster)

From the homelab checkout, use Node 24 with dependencies installed (`bun install --frozen-lockfile`). Use only a trusted model archive from your own training pipeline; loading a joblib model can execute code.

```sh
KC=~/kubeconfig-homelab  # name it on every command, per AGENTS.md

# 1. namespace (PSA restricted + sigstore opt-in, like its siblings)
kubectl --kubeconfig "$KC" apply -k deploy/namespaces/base

# 2. the base: PVC, netpols, service, deployment, code ConfigMaps.
#    The deployment waits quietly for the model; order does not matter.
kubectl --kubeconfig "$KC" apply -k deploy/email-classifier/base

# 3. Start the temporary pod; delete any old populate pod before applying.
kubectl --kubeconfig "$KC" apply -f deploy/email-classifier/populate/populate.yaml

# 4. from the machine holding the trained artifacts (EMAIL_CLASSIFIER_HOME):
tar -czf /tmp/model.tgz -C "$EMAIL_CLASSIFIER_HOME/artifacts" model
KUBECONFIG="$KC" node deploy/email-classifier/src/populate-main.ts --model /tmp/model.tgz

# 5. After the CLI prints POPULATE_DONE, delete the temporary pod.
kubectl --kubeconfig "$KC" delete pod -n email-agent email-classifier-populate
```

The CLI waits for the pod, builds the CPU-only venv on the PVC, streams the archive through kubectl, and verifies that joblib can load the model. The deployment's wait loop notices the model within ~10s and starts serving.

## Side-by-side venv upgrade (rollback-safe)

Merging this tooling does not upgrade the live worker. Run this separately from the checkout on the operator machine. Ensure the existing `email-classifier-populate` ConfigMap has the patched requirements, the state volume has room for both venvs, and the node can accommodate a second worker during the canary. Run one upgrade at a time.

Use an existing, trusted held-out prediction file from the private evaluation data. Each JSONL row needs `from`, `subject`, `snippet` and the expected `label`; an optional `probabilities` object holds expected probabilities for all labels. Keep the file out of git and CI. The canary loads the same artifacts offline, bypasses the GPU gateway, and prints only aggregate results. Label changes fail the comparison, as does probability drift above 0.01 by default. Use `--require-neural` when neural serving is expected so a classical fallback cannot pass.

```sh
KC="$HOME/kubeconfig-homelab"
CLI=deploy/email-classifier/src/upgrade-venv-main.ts
GOLDEN="$HOME/path/to/private/golden-predictions.jsonl"
VENV=venv-transformers-525
BACKUP=venv-before-transformers-525

kubectl --kubeconfig "$KC" apply -f deploy/email-classifier/populate/upgrade-venv.yaml
KUBECONFIG="$KC" node "$CLI" build --venv "$VENV"
KUBECONFIG="$KC" node "$CLI" compare --venv "$VENV" --golden "$GOLDEN" --require-neural
```

Stop on any build or comparison failure. A failed build can leave a partial directory; use an unused name when retrying. After a passing report, schedule the switch and restart. Record the printed previous venv: on the first switch it is the backup name, and on subsequent switches it is the prior symlink target. Do not delete it.

```sh
KUBECONFIG="$KC" node "$CLI" promote --venv "$VENV" --backup-name "$BACKUP" --restart

# Only if reverting: set PREVIOUS to the previous venv directory name printed by promote.
PREVIOUS="$BACKUP"
KUBECONFIG="$KC" node "$CLI" rollback --venv "$PREVIOUS" --restart

# After verifying the rollout or rollback:
kubectl --kubeconfig "$KC" delete pod -n email-agent email-classifier-venv-upgrade
```

With `--restart`, the CLI waits for rollout status; verify the running worker's version and readiness afterward. Without `--restart`, the link changes immediately, but the CLI does not restart the worker. Verify the GPU host runtime separately when it is back online, and check the Dependabot alert rescan separately. A green source check or canary does not mean production is patched.

## Tests

Run `npx vitest run deploy/email-classifier` with a Python venv on `PATH` and `pip install -r deploy/email-classifier/requirements-test.txt` applied to that venv. The gateway tests stub the worker and GPU peer; the worker contract test exercises FastAPI with fake models.

## Tailnet front door (Mac-side briefing)

`base/ingress.yaml` exposes the same Service through the Tailscale Ingress (`ingressClassName: tailscale`, TLS terminated at the proxy) as `https://email-classifier.<tailnet>.ts.net` — the same pattern as the headlamp and knowledge front doors. Ingress policies admit same-namespace callers, the Tailscale proxy, and the Console and email-triage pods in `agents`. Email triage calls the ClusterIP Service on port 80; the policy admits TCP 8080, the Service's pod target port.

This is the front door the 8:01 AM email-briefing cron (Mac-side, delivered via photon) uses to score the morning's unread mail: it POSTs each message's `from` / `subject` / `snippet` to `/predict` and renders the predicted action suggestion-only in the briefing. The classifier never archives, marks, sends or deletes anything — it labels the briefing; acting on mail stays with the cron's existing suggestion/confirmation flow.

The prediction log (the feedback loop that will feed a v3) lives on the Mac at `~/git-dev/email-classifier-local/predictions/` — never in this repo.

## Neural serving mode (v4, 2026-11-19)

The v4 winner is the fused Qwen2.5-1.5B LoRA classifier (gate respond F1 0.566 vs the classical incumbent's 0.528 — see `models/email-classifier/evals/scorecard.md`). The FastAPI worker (`base/api/main.py`) loads the LM from `NEURAL_MODEL_DIR` (set to `/neural-state/neural-model-v4`, the `email-classifier-neural` PVC) and scores labels exactly like the training eval (`src/train_neural_v4.py`) — label-token log-probs, softmax, and the tuned respond threshold shipped beside the model in `threshold.json`. Serve/eval parity was verified locally before shipping (5/5 gate rows identical through the transformers path).

The classical bundle stays the fallback: if the neural dir is absent, renamed away, or fails to load for any reason, `/predict` answers from the bundle — the service never hard-depends on the LM. The worker requests 1 Gi and allows 10 Gi for the fp32 LM and inference activations.

Ship the neural model out-of-band (never through this repo):

```sh
KC=~/kubeconfig-homelab
POD=$(kubectl --kubeconfig "$KC" get pods -n email-agent -l app=email-classifier \
  -o jsonpath='{.items[0].metadata.name}')

cd "$EMAIL_CLASSIFIER_HOME/artifacts" && tar -czf /tmp/neural.tgz neural-fused-v4
kubectl --kubeconfig "$KC" exec -i -n email-agent "$POD" -- \
  sh -c 'mkdir -p /neural-state/incoming && cat > /neural-state/incoming/model.tgz' </tmp/neural.tgz

kubectl --kubeconfig "$KC" exec -n email-agent "$POD" -- sh -c "
  cd /neural-state
  mkdir neural-model-v4 && tar -xzf incoming/model.tgz -C neural-model-v4 --strip-components=1
  rm incoming/model.tgz
"
kubectl --kubeconfig "$KC" rollout restart deployment/email-classifier -n email-agent
```

**Rollback** (neural off, classical bundle back — no code change):

```sh
kubectl --kubeconfig "$KC" exec -n email-agent "$POD" -- sh -c \
  'mv /neural-state/neural-model-v4 /neural-state/neural-model-v4.disabled'
kubectl --kubeconfig "$KC" rollout restart deployment/email-classifier -n email-agent
```

The threshold rides in `neural-model-v4/threshold.json` (tuned on the frozen VAL carve, never on the gate), so a model refresh just replaces the dir.

## Verify

```sh
kubectl --kubeconfig "$KC" run ec-smoke --rm -i --restart=Never \
	--image=python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b \
	-n email-agent -- python3 - <<'PY'
import json, urllib.request

req = urllib.request.Request(
    "http://email-classifier/predict",
    data=json.dumps({
        "from": "Sarah Chen <sarah@example.org>",
        "subject": "Re: Interview follow-up",
        "snippet": "Do you have availability Thursday to meet the team?",
    }).encode(),
    headers={"Content-Type": "application/json"},
)
print(urllib.request.urlopen(req, timeout=30).read().decode())
PY
```

## Updating

- **Gateway or worker code**: merge a PR. The [deployer](../deployer/README.md) applies this base's Deployment, NetworkPolicies and ConfigMaps with the gateway image pinned by digest; worker code changes roll the deployment via the generated ConfigMap hash. It does this once its RBAC is applied and its pinned ops image includes this target. The Service, Ingress and PVCs are still applied by hand.
- **Model (versioned, rollback-safe)**: re-run the training pipeline on the laptop, then ship the new bundle WITHOUT the one-shot populate pod (the venv already exists on the PVC):

  ```sh
  KC=~/kubeconfig-homelab
  POD=$(kubectl --kubeconfig "$KC" get pods -n email-agent -l app=email-classifier \
    -o jsonpath='{.items[0].metadata.name}')
  NEW=model-v1.5-$(date -u +%Y%m%d-%H%M)

  cd "$EMAIL_CLASSIFIER_HOME/artifacts" && tar -czf /tmp/model.tgz model
  kubectl --kubeconfig "$KC" exec -i -n email-agent "$POD" -- \
    sh -c 'mkdir -p /state/incoming && cat > /state/incoming/model.tgz' </tmp/model.tgz

  kubectl --kubeconfig "$KC" exec -n email-agent "$POD" -- sh -c "
    cd /state/ec-home/artifacts
    mkdir $NEW && tar -xzf /state/incoming/model.tgz -C $NEW --strip-components=1
    rm /state/incoming/model.tgz
    ln -sfn $NEW model   # promote: flip the default symlink
  "
  kubectl --kubeconfig "$KC" rollout restart deployment/email-classifier -n email-agent
  ```

  `artifacts/model` is a symlink to the promoted version dir; every prior version dir stays on the PVC. **Rollback** is therefore two commands and needs no code change (the API serves both bundle generations):

  ```sh
  kubectl --kubeconfig "$KC" exec -n email-agent "$POD" -- \
    sh -c 'cd /state/ec-home/artifacts && ln -sfn model-v1-20261119-0827 model'
  kubectl --kubeconfig "$KC" rollout restart deployment/email-classifier -n email-agent
  ```

  The first deployment of this scheme promoted `model-v1.5-20261119-0920` over `model-v1-20261119-0827` (2026-11-19): respond F1 0.314 → 0.528 on the standing split, archive F1 guardrail held at 0.93. The neural candidate (Qwen2.5-0.5B LoRA) scored 0.390 respond F1 on the same split and did not deploy — eval numbers decide. v4 (2026-11-19): the 1.5B neural **did** clear the bar — respond F1 0.566 vs 0.528 with a better archive guardrail (0.967) — and serves via the neural mode above; the v1.5 bundle remains the classical fallback and the symlink target.
