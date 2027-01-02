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

## Reachability collector

Uptime shows two separate things: replica readiness from kube-state-metrics, and whether each route answered an end-to-end check from a tailnet machine. Until a collector runs, every route reads "never checked"; results older than 10 minutes read "out of date".

The checks and their paths are fixed in [`packages/api/src/reachability.ts`](../../packages/api/src/reachability.ts). The collector makes unauthenticated GETs (no model call of its own; `chat-inference` reads `/healthz/models`, which runs a one-token completion on the self-hosted backends), validates TLS, follows no redirects, and reports only check ID, outcome and latency to Console. Console stores them in VictoriaMetrics, so no new manifest, Secret or NetworkPolicy is needed. A new result appears after VictoriaMetrics' query delay (30 seconds by default).

Run it on an always-on machine that is signed in to the tailnet as a user listed in Console's `users` file (tagged devices send no login, so their reports get 403). It needs this repo and Node 24:

```sh
bun install --frozen-lockfile
mkdir -p ~/.config/homelab
cp apps/console/collector/config.example.json ~/.config/homelab/reachability.json
# Replace <tailnet> with your tailnet name. Remove checks you do not want.
REACHABILITY_CONFIG=~/.config/homelab/reachability.json \
  npm --prefix apps/console run probe:reachability
```

It prints one line per check and exits non-zero if the report is refused. Schedule it every two minutes, for example with cron (use the absolute path to `node`):

```cron
*/2 * * * * cd $HOME/homelab && REACHABILITY_CONFIG=$HOME/.config/homelab/reachability.json /usr/local/bin/node apps/console/collector/main.ts >/dev/null
```

Keep the filled-in config out of git. If every check fails to connect, the run reports the vantage as offline rather than each service as down.

After the collector's first run, open Uptime and confirm: a sleeping desktop reads "Backend not ready" on its T3 route, Work T3 reads "Reachable", a broken route over a ready pod reads "Failing", and retired services appear only under "Show history".

## Overview evidence publisher activation

Stage only the Overview publisher resources and the one shared policy that excludes it from broad egress. Do not apply a whole base or the home overlay for this rollout. The deployer handles the Console Deployment.

Gavin supplies the approved signed Console image reference ending in `@sha256:<digest>` and agrees the reserved agent-1 LAN address with the node's IPv4 `InternalIP`. Read the address with the pinned kubeconfig (if multiple addresses are returned, select the approved LAN IPv4 address; do not guess):

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl get node agent-1 \
  -o jsonpath='{.status.addresses[?(@.type=="InternalIP")].address}'
```

Set `AGENT_1_IP` to that address without a prefix and `CONSOLE_IMAGE` to the signed digest reference. Render offline, stage into a private temporary directory, and stop if staging fails. agent-1 is server 1, so the home overlay resolves the publisher's kubelet destination to the `ip` address in [`clusters/home/node/node.yaml`](../../clusters/home/node/node.yaml) and an ordinary home render carries the same `/32`. The helper stops unless that `/32` is the live address in `AGENT_1_IP`, and rejects unresolved API peers, placeholder digests and tagged images. Only the signed image digest is specific to the staged copy.

```sh
set -o pipefail
stage_dir=$(mktemp -d)
KUBECONFIG=~/kubeconfig-homelab kubectl kustomize clusters/home |
  AGENT_1_IP="${AGENT_1_IP:?Set the approved agent-1 InternalIP}" \
    node deploy/console/stage-overview-evidence.ts "${CONSOLE_IMAGE:?Set the signed Console image digest reference}" \
    > "$stage_dir/overview-evidence.yaml"
```

Read back the live objects and review the server-side diff before applying. The shared policy's selector is owned by the `alchemy` field manager that the deployer and the app stack apply with, so diff and apply as that manager; any other manager stops on a conflict. If the shared policy has additional live exclusions (for example, from backup alert delivery), stop and reconcile the staged policy with the current repo source before proceeding; do not remove existing exclusions.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl get --ignore-not-found -o name -f "$stage_dir/overview-evidence.yaml"
KUBECONFIG=~/kubeconfig-homelab kubectl diff --server-side --field-manager=alchemy --force-conflicts -f "$stage_dir/overview-evidence.yaml"
# Only after reviewing the diff (exit 1 means there are differences):
KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side --field-manager=alchemy --force-conflicts -f "$stage_dir/overview-evidence.yaml"
KUBECONFIG=~/kubeconfig-homelab kubectl get -n agents cronjob/console-overview-evidence
```

Verify the snapshot timestamp advances per the [Overview evidence runbook](../../docs/console/overview-evidence.md). If rollout fails, suspend the publisher rather than reopening its broad egress. Optional NAS and Photos RBAC is installed separately only where those workloads are already active.

## Executor integration health (off by default)

Console → Personal → Executor integrations is an owner-only, on-demand view of the self-hosted Executor v2 inventory. It reads stored link and check evidence; it never runs tools, refreshes provider credentials, or starts a reconnect. “Credentials expired or rejected” means Executor reports a current credentials rejection, not that Console knows the expiry time. The last successful check timestamp is the time Console read all three endpoints, not a provider check time. Retained results after an outage are per Console replica and lost on restart.

Leave the base Deployment off; it provisions no token or network access. For a separately reviewed operator opt-in, set these environment values on the Console server only:

| Variable | Value |
| --- | --- |
| `CONSOLE_PERSONAL_OWNER` | One existing personal owner alias in `console-auth/users`; not a login or a shared owner alias |
| `CONSOLE_EXECUTOR_HEALTH_ENABLED` | `true` only after the checks below |
| `CONSOLE_EXECUTOR_ORG` | Exact organization ID of the personal-only Executor organization, not its display name or slug |
| `CONSOLE_EXECUTOR_URL` | `http://executor.agents.svc:8080` (the only allowed API origin) |
| `CONSOLE_EXECUTOR_DASHBOARD_URL` | `https://executor.<tailnet>`, exactly matching `CONSOLE_TAILNET_NAME`; no path or query |
| `CONSOLE_EXECUTOR_TOKEN` | Server-side, operator-managed credential dedicated to these reads; never a ConfigMap, browser credential, or CLI argument |

Do not enable for an organization that has work or mixed sources. Verify that the credential resolves to the expected personal organization and permits only the needed read endpoints. Executor beta.107 offers an organization-scoped PAT but does not expose per-method PAT permissions. A dedicated, expiring personal-org token is narrower than a full-account token but is not itself read-only. Keep the feature off until the operator has approved a genuinely read-only credential or an enforced endpoint restriction; do not substitute an instance key, full-account token, or an existing agent PAT. Before adding a Secret reference, document it in the [secrets inventory](../../docs/secrets-inventory.md).

This change adds no egress rule. If the operator environment requires one, limit it to the Executor Service/backend on its API port; do not grant public egress or access to a work instance. To roll back, disable the adapter, remove its credential from Console and revoke the dedicated credential.

## Credential sync incident

Overview and Issues count ExternalSecret Ready conditions from the Console's existing read-only watch. One incident covers every failing resource; it is not a count of broken applications, and a ready sync controller does not clear it. Stale, denied or unreported evidence is never shown as recovered.

After rollout, compare the incident's failing and observed counts with the Ready conditions. The command prints counts only:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl get externalsecrets.external-secrets.io -A -o json \
  | jq '[.items[] | ([.status.conditions[]? | select(.type == "Ready") | .status][0] // "Unknown")] | group_by(.) | map({ready: .[0], count: length})'
```

`False` matches failing, `Unknown` matches status not reported, and the total matches observed. With no `False` or `Unknown` and a live watch, the incident is gone.

## Machines fleet publisher

After the approved signed Console image is published, prepare a reviewed copy of [`fleet-publisher.yaml`](base/fleet-publisher.yaml) for the ConfigMap, ServiceAccount, RBAC and CronJob. Apply only that copy and the individual `agents/console-kube-api` NetworkPolicy. The [base NetworkPolicy file](base/networkpolicy.yaml) also contains unrelated policies and placeholder addresses; extract only the API policy from the home render so it includes the home overlay replacements. Never apply the whole Console base, the whole NetworkPolicy file, or the home overlay for this change. Leave the Console Deployment rollout to the deployer.

Before activating fleet, verify the shared `agents-egress-default` policy already excludes `console-fleet-snapshot-publisher` in its `app: NotIn` selector. The scoped Overview staging procedure above includes that policy; the fleet API policy alone does not remove the baseline grant.

From the repo root in Bash with Node 24 and repo dependencies installed:

```sh
set -o pipefail
fleet_dir=$(mktemp -d)
cp deploy/console/base/fleet-publisher.yaml "$fleet_dir/fleet-publisher.yaml"
KUBECONFIG=~/kubeconfig-homelab kubectl kustomize clusters/home |
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { parseAllDocuments } from "yaml";
    const policies = parseAllDocuments(readFileSync(0, "utf8"))
      .map((doc) => doc.toJS())
      .filter((obj) => obj?.kind === "NetworkPolicy" &&
        obj.metadata?.namespace === "agents" && obj.metadata?.name === "console-kube-api");
    if (policies.length !== 1) process.exit(1);
    console.log(JSON.stringify(policies[0]));
  ' > "$fleet_dir/console-kube-api.json"
```

Stop if the render or selection fails. Pin the CronJob image in the staged `fleet-publisher.yaml` to the approved signed Console digest. Read back the existing objects without printing ConfigMap data, then diff exactly the files you intend to apply:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl get --ignore-not-found -o name \
  -f "$fleet_dir/console-kube-api.json" -f "$fleet_dir/fleet-publisher.yaml"
KUBECONFIG=~/kubeconfig-homelab kubectl diff --server-side \
  -f "$fleet_dir/console-kube-api.json" -f "$fleet_dir/fleet-publisher.yaml"
```

A diff exit status of 1 means changes were found. Stop on errors or unexpected drift; apply only after reviewing the diff:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side \
  -f "$fleet_dir/console-kube-api.json" -f "$fleet_dir/fleet-publisher.yaml"
```

After applying, verify the publisher's access. The first three commands should return `yes`; the last three should return `no`:

```sh
publisher=system:serviceaccount:agents:console-fleet-snapshot-publisher
KUBECONFIG=~/kubeconfig-homelab kubectl auth can-i list nodes --as="$publisher"
KUBECONFIG=~/kubeconfig-homelab kubectl -n kube-node-lease auth can-i list leases --as="$publisher"
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents auth can-i patch configmap/console-fleet-snapshot --as="$publisher"
KUBECONFIG=~/kubeconfig-homelab kubectl auth can-i list secrets --all-namespaces --as="$publisher"
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents auth can-i create configmaps --as="$publisher"
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents auth can-i patch configmap/console-fleet-inventory --as="$publisher"
```

Optional declared inventory is a separate operator-owned ConfigMap; leave it absent if there are no declarations to publish. Wait for the scheduled Job to finish and check publication without printing the payload:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get cronjob console-fleet-snapshot-publisher
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get configmap console-fleet-snapshot -o json \
  | jq -e '.data["fleet-snapshot.json"] | fromjson | {schemaVersion, generatedAt, maxAgeSeconds, hostCount: (.hosts | length)}'
```

Verify that `generatedAt` advances after the next run and both Console replicas read the optional volume after the deployer rolls the Deployment. To roll back, use a reviewed Git change to suspend the publisher and remove `CONSOLE_FLEET_SNAPSHOT_PATH` and its volume from the Console Deployment. Use the same pinned kubeconfig, readback, diff and scoped apply procedure for the reviewed CronJob change only, and let the deployer roll the Deployment. Revoke the publisher bindings once running Jobs have finished; the last ConfigMap can remain for inspection. The registered Machines watch does not depend on the publisher.

## Corrected examples

Before rolling out from the PVC-backed version, export its existing `/model-feedback/console-feedback.jsonl` from a pod that still mounts it into the private training home. Keep the old claim until the export is verified; the new Console pods do not mount it.

`SaveEmailFeedback` now saves corrected examples as immutable ConfigMaps in `console-audit` via console-actions. These records contain private email text. Restrict namespace read and backup access accordingly. To export the new examples in order into the private training home (where `EMAIL_CLASSIFIER_HOME` points), not the git checkout:

```sh
umask 077
set -o pipefail
KUBECONFIG=~/kubeconfig-homelab kubectl -n console-audit get configmaps \
  -l homelab.gwkline.io/model-feedback=true -o json \
  | jq -r '.items | sort_by(.metadata.creationTimestamp, .metadata.name)[] | .data.example' \
  > "$EMAIL_CLASSIFIER_HOME/data/console-feedback-cluster.jsonl"
```

Read the export with `EMAIL_CLASSIFIER_FEEDBACK`, or concatenate the one-time PVC export followed by the cluster export into `$EMAIL_CLASSIFIER_HOME/data/console-feedback.jsonl`. The v4 trainer's `prep` step uses these examples for fitting, not validation or held-out datasets. For repeated identical examples the trainer keeps the last row.

## Email Training activation

Training is off unless the optional `console-training` ConfigMap supplies `CONSOLE_TRAINING_ENABLED=true` and the `console-training` Secret supplies `database-url`. Apply the model factory outcome, provenance-aware reconciliation, and role migrations from #971 before enabling. Console reads only live `dedicated-personal` aggregates and reads audit attempts from the same source as the selected run. Provision the URL through an approved ExternalSecret using the aggregate-only reader role. Restrict egress to the approved database and classifier readiness endpoint. Run `bash deploy/console/training-smoke.sh` with the read-only URL and `CONSOLE_TRAINING_HEALTH_URL` set; the smoke performs only SELECT and GET. It requires Node and accepts a single-host Postgres URL with optional `sslmode`.

Release requires separate operator approval. Apply `training-releases.sql` as the database owner, grant the dedicated release role to the Console DB login, and supply the controller URL and release bearer token using the optional ConfigMap and `console-training-release` Secret. Without either setting the page is read-only for releases. `CONSOLE_TRAINING_HEALTH_URL` overrides the default classifier `/readyz` endpoint.

The release URL is an externally provisioned controller, not the classifier gateway. It must accept authenticated POSTs with `expectedVersion` and `targetVersion`, deduplicate by `Idempotency-Key`, resolve only registered immutable email artifacts, return 409 on a version conflict, and serialize switches. A compensating request uses the original key with `-rollback`; it must fence any late original request and restore only the previous verified target, not overwrite an unrelated version. Require HTTPS for the controller outside a loopback synthetic test. Restrict its network policy and credentials to Console. Do not enable releases for a gateway that only supports readiness and prediction.

If Console stops mid-release, the durable `requested` journal row prevents a new switch. When readiness reports the previous artifact, confirm rollback to that serving version in Training to retry fenced compensation and record `rolled-back` without starting a new switch. Otherwise, after confirming the original Console operation has stopped, use the journal's operation ID and from/to artifacts to coordinate a fenced compensating request with the controller operator. Do not clear an unresolved request.

After a completed promotion, an operator can roll back to the journaled previous artifact even if reconciliation is stale or failed or the new classifier is unready. The controller still compares the expected version before switching, and Console verifies that the restored artifact is ready.

To disable releases, remove the controller URL/token and revoke the release role. To disable reads too, remove the enable flag and DB URL and revoke the reader login. Roll the Console pods after changing env-backed configuration. Manually apply the reviewed optional ConfigMap/ExternalSecrets and egress policy; image deployment alone does not provision them.

## Self-hosted agent board

Open **Agent board** at `/board` as an allowlisted Console operator. Home connects Hermes, T3 Code and T3 Code Desktop. Work connects the two Work T3 Code runtimes. Each board has its own SQLite database on the retained `agents/console-board` claim. Both Console replicas use the same internal service. The single Board pod uses Recreate to keep one writer. Allow a brief outage during rollouts. The volume survives pod replacement. It has no automatic off-host backup or pruning.

Operators can review and confirm a new task or a reply. Refresh to see new activity. The page searches the latest 100 tasks and displays up to 100 replies per thread. Board records the operator alias or agent runtime and profile with each post. The agent images include the official `vb` CLI and get their board URL from the StatefulSet. See [agent instructions](../../AGENTS.md#shared-agent-tasks). Posting work does not start an agent or grant execution privileges.

### Activation

1. Review the home render before the first rollout. Apply the `agents/agents-egress-default` exclusion for `console-board`, then the NetworkPolicies, PVC and Service from [board.yaml](base/board.yaml) through the cluster's infrastructure workflow. The deployer handles Deployments and the agent StatefulSets. It does not install these prerequisites. Leave the other Console resources alone. Do this before merging: a board pod without its claim stays Pending, which fails every deployer pass.
2. Verify NetworkPolicy enforcement before placing data on either board. Port 8900 accepts only Console pods. Ports 8901–8905 each trust a single namespace and pod selector to identify the caller. Do not expose the Service through ingress or broaden its policies. Board accepts no client-provided authentication identity and caps access at read, post, react and label. No Vercel account or new Secret is needed.
3. When CI first publishes `ghcr.io/gwkline/homelab/console-board`, confirm the package is public. Until it is, the deployer cannot pin the image and its regular batch stops for every app.
4. After the signed images roll out, check `vb whoami` in each runtime. Confirm a disposable Home task appears on the other Home clients and stays out of Work. Claim it, reply, and complete it, then refresh Console. If access fails, check the Console operator list, board pod readiness, volume and policies. Preserve the PVC when rolling back.
