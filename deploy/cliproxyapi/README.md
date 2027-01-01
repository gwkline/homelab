# Personal and Work sign-in hubs

Each profile has its own CLIProxyAPI instance, Tailscale HTTPS name, keys and persistent OAuth directory. Requests stay in the selected pool, with round-robin routing and one hour of session affinity. Both client keys are available to processes in the personal T3 desktop. These profiles separate account selection, not users or local chat history. Neither key is mounted in the work namespace.

## Bootstrap

1. In the homelab 1Password vault create `cliproxyapi-personal` and `cliproxyapi-work`. Give each an `access-key` and a `management-key`. Generate four independent 48-character random alphanumeric values. Never paste them in chat or a shell command.
2. Review the [Alchemy apps plan](../../tools/apps-iac/README.md#planning-and-deploying-the-app-stack) from the intended commit with the normal core selection. Bootstrap both PVCs, ExternalSecrets, Services, Ingresses and NetworkPolicies, the updated agents default policy, and the personal desktop ConfigMap and egress policy through that stack. Check all four ExternalSecrets are Ready before enabling the new deployer targets.
3. The [deployer](../deployer/README.md) needs a rebuilt ops image with this target list and a manual update of its pinned image. It owns both Deployments and the desktop StatefulSet. The desktop rolls in its normal maintenance window. Keep the auth claims on upgrades. Losing a claim requires signing in again.

From an authorized laptop, find the two HTTPS hostnames and check readiness without reading Secret data.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get externalsecret,ingress,deploy -l app.kubernetes.io/name=cliproxyapi
```

Open `https://<ingress-host>/management.html` on the tailnet. Use the matching management key and complete OAuth in the browser for each account in that profile. Use only authorized accounts for your own traffic. Subscription proxying can risk suspension. Keep Claude subscription traffic in Claude Code.

If a browser callback needs localhost, forward only the callback port from the browser machine during login. For example, for Personal Claude use the following command. Codex browser login uses 1455 instead of 54545.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents port-forward deployment/cliproxyapi-personal 54545:54545
```

## Choose a profile

In the personal desktop's T3 provider settings add separate instances with these executable paths. Pick **Use existing CLI** for Codex. Select the matching instance for a new thread. The same paths work in a terminal. Existing CLI defaults stay intact.

| Profile | Claude Code | Codex |
| --- | --- | --- |
| Personal | `/opt/cliproxyapi/bin/claude-personal` | `/opt/cliproxyapi/bin/codex-personal` |
| Work | `/opt/cliproxyapi/bin/claude-work` | `/opt/cliproxyapi/bin/codex-work` |

The desktop uses cluster DNS over HTTP on port 8317. Other devices use the matching Tailscale HTTPS origin on port 443, with `/v1` appended for Codex. Only the desktop and Tailscale ingress can reach the pods. Keep the management key out of client settings.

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
