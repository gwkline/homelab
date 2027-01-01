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

## Personal publishers (opt-in)

The Overview and Fleet publisher modes collect nothing unless `CONSOLE_PUBLISH_SCOPE` is exactly `personal`. The `console-overview-evidence` and `console-fleet-snapshot-publisher` CronJobs in `base/` do not set it, so they run without reading or writing anything. Their cluster-wide, work and kubelet grants serve no reader; do not apply them.

[`trial/personal`](trial/personal) is the only activation path and is not part of `clusters/home`. [`personal-scope.ts`](../../apps/console/server/src/personal-scope.ts) is the reviewed allowlist: it produces both the request paths and the RBAC `resourceNames`. It covers the `console`, `executor`, `hermes` and `t3code` workloads in `agents`, and the Executor, Postgres and NAS backup schedules. Changing it is a code review, not configuration.

The publishers only `get` named objects and patch their own ConfigMap. They read no Jobs, so backup state comes from each CronJob's status: a scheduled run with no recorded success shows as unavailable. The Fleet snapshot lists no hosts, so Console assesses no machine and never reports maintenance as safe. Work, Photos, connectivity, deployment and capacity evidence stay unknown.

The two ConfigMaps are the ones the cluster-wide collectors wrote, so they can still hold such a payload. Console therefore rejects any snapshot without `coverage.scope: "personal"`, however fresh: Overview evidence reads as unavailable and the Fleet snapshot as malformed. The tag alone is not trusted. A tagged snapshot is rejected too if it names a workload outside the allowlist, or carries anything a personal publisher does not write. Only `CONSOLE_PERSONAL_EVIDENCE_ONLY=false` accepts untagged snapshots; the Deployment pins it to `true`. A Fleet file is never current for longer than 15 minutes, whatever age it declares.

The scope limits what these two CronJobs collect and which published snapshots Console accepts. It does not limit the Console server's own live views, which Overview and Machines also read through the server's cluster-wide account.

Manual steps, none of which the deployer performs:

1. Apply `agents-egress-default` from the reviewed [policies](../policies) change first. Without its `console-personal-publisher` exclusion the pods inherit the general agent egress.
2. Make sure the two target ConfigMaps, `console-overview-evidence` and `console-fleet-snapshot` in `agents`, exist, along with the Console Deployment mounts that read them. Create only those objects, not the base publishers' RBAC.
3. In a reviewed copy of `trial/personal`, replace `sha256:REPLACE_WITH_SIGNED_IMAGE_DIGEST` with the signed Console digest, then render, diff and apply it with `KUBECONFIG=~/kubeconfig-homelab`. Apply `trial/personal/nas-rbac.yaml` separately only where NAS backup is installed.
4. Check that neither `system:serviceaccount:agents:console-personal-overview` nor `console-personal-fleet` can `list` pods, nodes or secrets, then set `suspend: false` in a reviewed change.
5. Check the payload's scope and timestamp in both ConfigMaps. Each command must print `personal` and a time that advances between runs:

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get configmap console-overview-evidence -o json \
     | jq -r '.data["overview-evidence.json"] | fromjson | .coverage.scope, .provenance.generatedAt'
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get configmap console-fleet-snapshot -o json \
     | jq -r '.data["fleet-snapshot.json"] | fromjson | .coverage.scope, .generatedAt'
   ```

To roll back, suspend both CronJobs, wait for running Jobs to finish, and delete the `trial/personal` resources (and `nas-rbac.yaml` if applied). Published evidence ages to stale or unknown on its own, and Console keeps working without it.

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

Training is off unless the optional `console-training` ConfigMap supplies `CONSOLE_TRAINING_ENABLED=true` and the `console-training` Secret supplies `database-url`. Apply the model factory outcome, reconciliation, and role migrations from #971 before enabling. Provision the URL through an approved ExternalSecret using the aggregate-only reader role. Restrict egress to the approved database and classifier readiness endpoint. Run `bash deploy/console/training-smoke.sh` with the read-only URL and `CONSOLE_TRAINING_HEALTH_URL` set; the smoke performs only SELECT and GET. It requires Node and accepts a single-host Postgres URL with optional `sslmode`.

Release requires separate operator approval. Apply `training-releases.sql` as the database owner, grant the dedicated release role to the Console DB login, and supply the controller URL and release bearer token using the optional ConfigMap and `console-training-release` Secret. Without either setting the page is read-only for releases. `CONSOLE_TRAINING_HEALTH_URL` overrides the default classifier `/readyz` endpoint.

The release URL is an externally provisioned controller, not the classifier gateway. It must accept authenticated POSTs with `expectedVersion` and `targetVersion`, deduplicate by `Idempotency-Key`, resolve only registered immutable email artifacts, return 409 on a version conflict, and serialize switches. A compensating request uses the original key with `-rollback`; it must fence any late original request and restore only the previous verified target, not overwrite an unrelated version. Require HTTPS for the controller outside a loopback synthetic test. Restrict its network policy and credentials to Console. Do not enable releases for a gateway that only supports readiness and prediction.

If Console stops mid-release, the durable `requested` journal row prevents a new switch. When readiness reports the previous artifact, confirm rollback to that serving version in Training to retry fenced compensation and record `rolled-back` without starting a new switch. Otherwise, after confirming the original Console operation has stopped, use the journal's operation ID and from/to artifacts to coordinate a fenced compensating request with the controller operator. Do not clear an unresolved request.

To disable releases, remove the controller URL/token and revoke the release role. To disable reads too, remove the enable flag and DB URL and revoke the reader login. Roll the Console pods after changing env-backed configuration. Manually apply the reviewed optional ConfigMap/ExternalSecrets and egress policy; image deployment alone does not provision them.
