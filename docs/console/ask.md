# Ask the homelab

Open **Ask the homelab** in Console or from the command palette. Each question combines Knowledge search with observed machine and pod state and Console's VictoriaMetrics usage readings. Mention logs to include a sample of the latest redacted Loki lines from the last hour (agents and sandbox only). Check **Sources and coverage** for the evidence behind an answer and whether a feed was missing or stale. The conversation isn't saved or added to the URL.

Ask can suggest reviewing a delete for a failing, controller-owned pod seen in the live watch. That suggestion never executes by itself and does not mean deletion will fix the problem. Console's ordinary action permissions, name confirmation, target UID check and audit all still apply.

## Model setup

The deployment does not configure a chat model for Ask. The page links directly to Issues, Logs, and Knowledge search while Ask is off. The Knowledge endpoint serves embeddings only, and the email classifier does not generate chat responses. The writing model serves chat on loopback on the training Mac; the Models playground can be configured separately with private origins, but that does not configure Ask. Set these environment variables on the Console server to enable it:

- `CONSOLE_ASK_MODEL_URL`: full OpenAI-compatible chat completions URL, such as `http://chat-model.agents.svc.cluster.local:8080/v1/chat/completions`.
- `CONSOLE_ASK_MODEL`: the model ID exposed by that endpoint.
- `CONSOLE_ASK_MODEL_API_KEY`: optional bearer token. If deploying this with a Kubernetes Secret, supply it through External Secrets and document the new Secret reference in `docs/secrets-inventory.md` before applying it.

Use only a trusted endpoint authorized to receive private prompts, excerpts from Knowledge, cluster observations and, when requested, best-effort redacted logs. Console doesn't send these to a provider by default. When enabling the feature in-cluster, add and manually apply the narrowly scoped NetworkPolicies that let Console reach the chosen endpoint; the existing deny-by-default policy does not grant model access. No manifest or secret changes are needed to ship the inactive page.

The private Hermes API also exposes an OpenAI-compatible chat route, but it runs the Hermes agent with its configured tools. It is reserved for the Console action executor, not a read-only inference backend for Ask.

`npm --prefix apps/console run dev:server` uses the deterministic fixture responder with the same context assembly, no model service or credentials.
