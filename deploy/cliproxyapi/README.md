# Personal and Work sign-in hubs

Each profile has its own CLIProxyAPI instance, Tailscale HTTPS name, keys and persistent OAuth directory. Requests stay in the selected pool, with round-robin routing and one hour of session affinity. Both client keys are available to processes in `t3code` and `t3code-desktop`. These profiles separate account selection, not users or local chat history. Neither key is mounted in the work namespace.

## Bootstrap

1. In the homelab 1Password vault create `cliproxyapi-personal` and `cliproxyapi-work`. Give each an `access-key` and a `management-key`. Generate four independent 48-character random alphanumeric values. Never paste them in chat or a shell command.
2. After the target changes merge and CI publishes the signed ops image, pin that digest in both deployer CronJobs through git. Wait for the pin to land on green main. Applying the previous digest leaves the old target list active.
3. From the repo root on an authorized laptop, update the two shared network policies first. The selector limits the apply to `agents-egress-default` and `t3code-kube-api`. Kustomize resolves the server addresses. Install the [deployer](../deployer/README.md#applied-by-hand) grants and pinned CronJobs once.

```sh
git switch main
git pull --ff-only
KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/policies/base -l homelab.gwkline.io/desktop-bootstrap=true
KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/deployer/base
```

The regular deployer batch provisions the hub Services, Ingresses, claims, ExternalSecrets, network policies, launchers and Deployments, and the `t3code` network policies. The desktop batch owns its ConfigMaps, network policies and StatefulSet during 03:00–06:00 America/New_York. Verify four Ready ExternalSecrets and two available Deployments after reconciliation. Retain both claims on upgrades to preserve OAuth grants.

From an authorized laptop, find the two HTTPS hostnames and check readiness without reading Secret data.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get externalsecret,ingress,deploy -l app.kubernetes.io/name=cliproxyapi
```

Open `https://<ingress-host>/management.html` on the tailnet. Use the matching management key and complete OAuth in the browser for each account in that profile. Use only authorized accounts for your own traffic. Subscription proxying can risk suspension. Keep Claude subscription traffic in Claude Code.

| Provider    | Personal | Work | Credential                         |
| ----------- | -------- | ---- | ---------------------------------- |
| Claude      | yes      | yes  | Browser login, callback port 54545 |
| Codex       | yes      | yes  | Browser login, callback port 1455  |
| Grok        | yes      | yes  | Device code, no port               |
| Antigravity | no       | yes  | Browser login, callback port 51121 |
| OpenCode Go | yes      | no   | 1Password `opencode-go/token`      |
| OpenRouter  | yes      | no   | 1Password `openrouter/token`       |

A browser callback goes to localhost, so forward only that port from the browser machine during login. For example, for Personal Claude:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents port-forward deployment/cliproxyapi-personal 54545:54545
```

OpenCode Go and OpenRouter models need their prefix, such as `opencode-go/glm-5.4` or `openrouter/google/gemini-pro-latest`. Unprefixed names only use a signed-in account. OpenCode Go rejects requests without a session id, so the hub forwards the one that Claude Code, Codex or OpenCode sends. Both model lists live in [providers.ts](providers.ts).

## Choose a profile

Run this once in `t3code` and `t3code-desktop` to add all four as T3 providers. It keeps every provider that is already there, and T3 picks the change up without a restart.

```sh
/opt/cliproxyapi/bin/t3-providers.mjs
```

Select the matching provider for a new thread. The same paths work in a terminal. Existing CLI defaults stay intact.

| Profile | Claude Code | Codex |
| --- | --- | --- |
| Personal | `/opt/cliproxyapi/bin/claude-personal` | `/opt/cliproxyapi/bin/codex-personal` |
| Work | `/opt/cliproxyapi/bin/claude-work` | `/opt/cliproxyapi/bin/codex-work` |

Both pods use cluster DNS over HTTP on port 8317. Other devices use the matching Tailscale HTTPS origin on port 443, with `/v1` appended for Codex. Only those two instances and the Tailscale ingress can reach the hubs. Keep the management key out of client settings.

Check each pool from the desktop without logging keys or model names. An empty list means there are no models to use yet.

```sh
node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
for (const profile of ["personal", "work"]) {
  const key = readFileSync(`/opt/cliproxyapi/${profile}/token`, "utf8");
  const url = `http://cliproxyapi-${profile}.agents.svc.cluster.local:8317/v1/models`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
  if (!response.ok) throw new Error(`${profile} returned ${response.status}`);
  console.log(profile, (await response.json()).data.length, "models");
}
JS
```

OAuth grants persist on the PVC. Server settings are copied from the generated Secret at startup so the proxy can hash its management key. Panel edits to settings are temporary. After rotating keys, wait for both Secrets to refresh, roll the affected Deployment through git and start new client processes.
