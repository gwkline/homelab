# Console model inference

Console proxies inference server-side. Browser requests use the Console's existing same-origin, allowlisted tailnet login. The browser never receives model endpoint addresses. Console does not log or store inference inputs or outputs unless an operator explicitly saves a corrected email example through console-actions.

## Deployment

Manually apply the Console and email-classifier bases (or `clusters/home`) with the homelab kubeconfig. The image deployer does not apply the Console Leases, PodDisruptionBudgets, RBAC, admission bindings or cross-namespace policies. Apply those resources before rolling out the new image. On both the home and trial overlays, Console and console-actions each prefer to spread two replicas across hosts, but both replicas can schedule on one available node. Roll out the email-classifier code ConfigMap so its readiness endpoint can report the loaded model's version and device.

Gavin Voice stays **Not configured** until its Mac's two loopback MLX listeners are published by an operator on private, HTTPS tailnet origins. Scope the tailnet access rule to Console, ensure the cluster can route to the peer, and allow Console egress to only the designated peer IP and port. Do not expose the listeners publicly or enable logging of request/response bodies on the proxy. The Mac-local adapter setup is documented in [Serving](../../models/gavin-voice/SERVING.md).

Supply these values in the optional `console-voice-endpoints` ConfigMap in `agents`, then restart Console so it reloads the environment:

| Key | Value |
| --- | --- |
| `CONSOLE_MODELS_VOICE_CURRENT_URL` | Private base origin serving the current adapter (Mac loopback 8931) |
| `CONSOLE_MODELS_VOICE_CLASSIC_URL` | Private base origin serving the classic adapter (Mac loopback 8932) |
| `CONSOLE_MODELS_VOICE_CURRENT_VERSION` | Display version for the current adapter |
| `CONSOLE_MODELS_VOICE_CLASSIC_VERSION` | Display version for the classic adapter |
| `CONSOLE_MODELS_VOICE_DEVICE` | Display device, e.g. Apple GPU |

Each origin serves `GET /health` and `POST /v1/chat/completions`. The email classifier's base is configured via `CONSOLE_MODELS_EMAIL_URL` and its `/readyz` and `/predict` endpoints report its status and inference metadata.

Configured Gavin Voice registers appear in the Console Chat model picker. Agent clients using an allowlisted Console bearer token can discover the email classifier at `GET /api/tools` and invoke `POST /api/tools/classify-email` with `subject`, `sender`, and `body_preview`. This runs a prediction only; it does not act on mail or save feedback.

### Optional MacBook chat backend

Create the optional `console-ask-mac` ConfigMap in `agents` after the Console Deployment references it. The deployer does not create this ConfigMap or any required network policy. After creating or changing the ConfigMap, manually restart `deploy/console` to reload its environment.

| Key | Value |
| --- | --- |
| `CONSOLE_ASK_MAC_URL` | Private HTTPS chat completions URL, including `/v1/chat/completions` |
| `CONSOLE_ASK_MAC_MODEL` | Default Mac model ID as reported by `/v1/models` |
| `CONSOLE_ASK_MAC_MODELS` | Optional comma-separated additional model IDs or aliases |

Console must be able to resolve and route to the Mac's tailnet endpoint. Restrict the tailnet grant to the Console egress identity and manually apply a narrowly scoped egress policy for only that destination and port (or the dedicated egress proxy it uses). The existing Console ingress does not provide tailnet egress. Do not put any bearer token in the ConfigMap. See [MacBook setup](../../docs/console/ask.md#macbook-setup-omlx--tailscale-serve) for the serving and rollout steps.

To enable agent bearer access, provision `console-tool-auth/tokens` in 1Password and have an operator apply the reviewed `console-tool-auth` ExternalSecret in `agents`. The deployer rolls out the Console Deployment but does not apply its ExternalSecrets. Agents must reach Console through its private Tailscale ingress. Until the optional Secret is synced, bearer calls are denied; allowlisted browser access is unchanged.

## Corrected examples

Before rolling out from the PVC-backed version, export its existing `/model-feedback/console-feedback.jsonl` from a pod that still mounts it into the private training home. Keep the old claim until the export is verified; the new Console pods do not mount it.

`SaveEmailFeedback` now saves corrected examples as immutable ConfigMaps in `console-audit` via console-actions. These records contain private email text. Restrict namespace read and backup access accordingly. To export the new examples in order into the private training home (where `EMAIL_CLASSIFIER_HOME` points), not the git checkout:

```sh
umask 077
set -o pipefail
kubectl --kubeconfig "$HOME/kubeconfig-homelab" -n console-audit get configmaps \
  -l homelab.gwkline.io/model-feedback=true -o json \
  | jq -r '.items | sort_by(.metadata.creationTimestamp, .metadata.name)[] | .data.example' \
  > "$EMAIL_CLASSIFIER_HOME/data/console-feedback-cluster.jsonl"
```

Read the export with `EMAIL_CLASSIFIER_FEEDBACK`, or concatenate the one-time PVC export followed by the cluster export into `$EMAIL_CLASSIFIER_HOME/data/console-feedback.jsonl`. The v4 trainer's `prep` step uses these examples for fitting, not validation or held-out datasets. For repeated identical examples the trainer keeps the last row.

## Overview evidence

`GET /api/overview/evidence` gathers the Overview's capacity, protected-data, deploy and Ingress placement facts with the Console's existing read access, and shares each result for 30 seconds. It needs a tool token or an allowlisted same-origin tailnet login. A source it cannot read shows as unavailable.

Two facts need something outside the Console:

- **Eligible commit and deferred workloads** come from the deployer's pass record. Until the deployer CronJobs run an ops image that writes them, the Overview shows them as not recorded. Point both images in `deploy/deployer/base` at that build, then run `kubectl apply -k deploy/deployer/base` ([deployer README](../deployer/README.md#applied-by-hand)).
- **Route checks** need a reachability probe reporting to the Console. Without one, routes add nothing to incidents.

Work T3's ephemeral usage is cAdvisor's `container_fs_usage_bytes`, which counts the container's writable filesystem and not `emptyDir` volumes.
