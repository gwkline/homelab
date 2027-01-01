# Ask the homelab

Open **Chat** in Console or from the command palette. Pick a chat model, then type a message or choose a starter prompt. Press Enter to send or Shift+Enter for a new line. For homelab questions, Homelab and Mac chat models run a bounded tool-calling loop. Console still gathers machine, pod, metrics and optional log observations up front, then lets the model call `search_knowledge` and any allowlisted Executor tools. Check **Tools used** for the calls that ran, and **Sources and coverage** for the evidence behind an answer and whether a feed was missing or stale. Clearly casual messages and Gavin Voice turns do not gather new Console evidence or offer tools. The conversation isn't saved or added to the URL.

On desktop, choose **Full-page chat** to hide the Console panel and give the conversation more room. Choose **Show Console panel** or pick a destination in the sidebar to restore it. On smaller screens, the header switches between Chat and the panel. Switching views keeps your draft and conversation.

Ask can suggest reviewing a delete for a failing, controller-owned pod seen in the live watch. That suggestion never executes by itself and does not mean deletion will fix the problem. Console's ordinary action permissions, name confirmation, target UID check and audit all still apply.

## Model setup

The deployment points Ask at Qwen3 8B on the homelab's RTX 3060 Ti ([deploy/chat-model](../../deploy/chat-model/README.md)); questions to that model fail until that base is applied. The page links directly to Issues, Logs, and Knowledge search when no model is configured. [Configure the private Gavin Voice origins](../../deploy/console/README.md) to make either register selectable. The Knowledge endpoint serves embeddings only, and the email classifier is an agent tool, not a chat model. For the evidence-backed models the Console server reads these environment variables:

- `CONSOLE_ASK_MODEL_URL`: full OpenAI-compatible chat completions URL, such as `http://chat-model.agents.svc.cluster.local:8080/v1/chat/completions`.
- `CONSOLE_ASK_MODEL`: the default model ID exposed by that endpoint.
- `CONSOLE_ASK_MODELS`: optional comma-separated additional model IDs or aliases.
- `CONSOLE_ASK_MODEL_API_KEY`: optional bearer token.
- `CONSOLE_ASK_MAC_URL` and `CONSOLE_ASK_MAC_MODEL`: optional second endpoint and default model ID, for example an Apple Silicon Mac running [oMLX](https://github.com/jundot/omlx) with a private Tailscale HTTPS URL ending in `/v1/chat/completions`.
- `CONSOLE_ASK_MAC_MODELS` and `CONSOLE_ASK_MAC_API_KEY`: optional additional model IDs or aliases and bearer token for the Mac.
- `CONSOLE_ASK_TIMEOUT_SECONDS`: whole-turn timeout (defaults to 25). Increase it if cold loads or CPU offload are slow.
- `CONSOLE_ASK_MAX_STEPS`: maximum model calls in one turn, including tool rounds (defaults to 6).
- `CONSOLE_ASK_STEP_TIMEOUT_SECONDS`: timeout for one model call (defaults to 45).
- `CONSOLE_ASK_TOOL_TIMEOUT_SECONDS`: timeout for one tool call (defaults to 20).
- `EXECUTOR_MCP_URL`, `EXECUTOR_CLIENT_ID` and `EXECUTOR_CLIENT_TOKEN`: optional Executor MCP endpoint, client identity and bearer token. Ask lists tools only when the URL, token and allowlist are all set.
- `CONSOLE_ASK_EXECUTOR_TOOLS`: comma-separated Executor tool names, or `*` for every listed tool. Empty means no Executor tools.
- `CONSOLE_ASK_MUTATING_TOOLS`: `true` to offer Executor tools that are not marked read-only. Defaults to `false`. Console's confirmed Kubernetes actions stay on the existing action path.

Ask checks `/v1/models` when the page opens and every 15 seconds while it's open. Discovered IDs are added to the configured IDs and aliases. The configured Homelab models remain selectable if their listing request fails. Mac models only appear if the Mac answers that request; this doesn't guarantee it can load every listed model. If the Mac disconnects, the picker falls back to the first available model for the **next** submission; an in-flight question is never resent to another backend automatically. Follow-ups include recent turns even when you switch models.

If deploying keys with Kubernetes Secrets, supply them through External Secrets and document new references in `docs/secrets-inventory.md` before applying them. For a Mac endpoint, keep the inference listener private (e.g. Tailscale Serve to loopback, not Funnel) and restrict access to Console's identity. Expose only local chat models; runtimes with cloud forwarding should have it disabled (e.g. [Ollama local-only mode](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)).

Use only a trusted endpoint authorized to receive private prompts, excerpts from Knowledge, cluster observations and, when requested, best-effort redacted logs. Console doesn't send these to a provider by default. For another in-cluster endpoint, add and manually apply the narrowly scoped NetworkPolicies that let Console reach it; the existing deny-by-default ingress policy does not grant model access.

The private Hermes API also exposes an OpenAI-compatible chat route, but it runs the Hermes agent with its configured tools. It is reserved for the Console action executor, not the chat-model backend for Ask.

Ask's chat-model llama.cpp server needs Jinja chat templates for native tool calls. The pinned build enables `--jinja` by default; the chat-model Deployment also sets it explicitly. If a backend ignores `tools` and still returns the old `{"tool":"search_knowledge","query":"..."}` JSON, Ask accepts that one search as a fallback.

### MacBook setup (oMLX + Tailscale Serve)

On the Mac, install [oMLX](https://github.com/jundot/omlx) and put a local MLX model in `~/models`. Start oMLX on loopback and publish it with private Tailscale Serve (not Funnel). Choose an unused HTTPS port so you don't replace an existing Serve listener.

```sh
omlx serve --model-dir "$HOME/models" --host 127.0.0.1 --port 8000
# In another terminal:
tailscale serve --bg --https=8443 http://127.0.0.1:8000
curl -fsS http://127.0.0.1:8000/v1/models | jq -r '.data[].id'
```

Use the HTTPS origin printed by Serve and a model ID from that list. Before rollout, [permit Console's outbound path](../../deploy/console/README.md#optional-macbook-chat-backend) and confirm the same private origin's `/v1/models` responds from that path. The Mac must be awake and connected for its models to show up.

Once the deployed Console references `console-ask-mac`, an operator can create the optional ConfigMap and restart Console using the homelab kubeconfig. Replace the example origin and model ID with the actual values. Leave `CONSOLE_ASK_MAC_MODELS` unset to rely on discovery.

```sh
MAC_ORIGIN='https://replace-with-serve-hostname:8443'
kubectl --kubeconfig "$HOME/kubeconfig-homelab" -n agents create configmap console-ask-mac \
  --from-literal=CONSOLE_ASK_MAC_URL="$MAC_ORIGIN/v1/chat/completions" \
  --from-literal=CONSOLE_ASK_MAC_MODEL=Qwen3-30B-A3B-4bit
kubectl --kubeconfig "$HOME/kubeconfig-homelab" -n agents rollout restart deploy/console
kubectl --kubeconfig "$HOME/kubeconfig-homelab" -n agents rollout status deploy/console
```

Open **Chat**, pick a **Mac MLX** model and try a short prompt. The **Homelab** model is still available.

## What to try locally

| Hardware | Starting model | What to expect |
| --- | --- | --- |
| RTX 3060 Ti (8 GB VRAM) | [Qwen3.5 4B](https://ollama.com/library/qwen3.5:4b) or [Gemma 4 E2B](https://ollama.com/library/gemma4:e2b) | Start with Q4 and about 4K context. These have more headroom than a 9B model for the runtime and context cache. |
| Same GPU, prioritizing speed | [Liquid AI LFM3 1.7B](https://ollama.com/library/lfm3) | A newer, very small text model (about 1.1 GB at Q4). Try it for simple questions; compare it with a larger model on questions that need several sources. |
| Same GPU, willing to wait | [Qwen3.5 9B Q4_K_M](https://ollama.com/library/qwen3.5:9b-q4_K_M) or [Gemma 4 E4B Q4_K_M](https://ollama.com/library/gemma4:e4b-it-q4_K_M) | Tight on 8 GB. Reduce context or allow CPU offload if the runtime can't keep the model on the GPU. Check `ollama ps` rather than assuming the whole model fits. |
| Apple Silicon Mac, 16–24 GB unified memory | [Qwen3.5 9B MLX 4-bit](https://huggingface.co/mlx-community/Qwen3.5-9B-4bit) | A smaller starting point. Use the exact ID or alias reported by the Mac server. |
| Apple Silicon M3 MacBook, 36 GB unified memory | [Qwen3 30B-A3B MLX 4-bit](https://huggingface.co/mlx-community/Qwen3-30B-A3B-4bit) or [Qwen3 14B MLX 4-bit](https://huggingface.co/mlx-community/Qwen3-14B-4bit) | Try the larger mixture-of-experts model first for quality. Start with a short context and use 14B if Gavin Voice or other apps need more memory. |
| Apple Silicon Mac, roughly 48 GB or more unified memory | [Qwen4 35B-A3B MLX 4-bit, text-only](https://huggingface.co/mlx-community/Qwen4-35B-A3B-4bit-text) | [Qwen4 is available](https://huggingface.co/Qwen/Qwen4-35B-A3B), but this conversion alone used about 32 GB in the model card's short test and requires a compatible runtime. Three billion active parameters does not mean three billion parameters in memory. Not an 8 GB GPU model. |

For Ollama, start with `ollama pull qwen3.5:4b`, set that as `CONSOLE_ASK_MODEL`, and point Console to the Ollama host's private port 11434 at `/v1/chat/completions`. If the GPU host has ample system RAM and speed isn't important, [Qwen3.8 27B Q4](https://ollama.com/library/qwen3.8:27b) is a newer offload experiment (about 18 GB of weights, plus runtime overhead); it won't fit entirely in VRAM.

These are starting points, not benchmarks on your hardware. Start with a short prompt, confirm the model can return an answer within the timeout, then try a question that includes logs. If thinking consumes the model's output budget before it answers, try a non-thinking model or disable thinking in the runtime's model configuration.

`npm --prefix apps/console run dev:server` uses the deterministic fixture responder with the same context assembly, no model service or credentials.
