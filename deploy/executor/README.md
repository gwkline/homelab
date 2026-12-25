# Executor

Self-hosted [Executor v2](https://github.com/UsefulSoftwareCo/executor) (pinned `2.0.0-beta.107`): the MCP/tool gateway that holds the Gmail, Google Calendar and Linear OAuth connections for hermes, t3code and Mac-side consumers. One container serves the API, MCP endpoint, app runtime, dashboard and an embedded PGlite database on the `/app/data` volume.

The v1 component was never deployed. v2 uses the shared [Tailscale HA Ingress](../tailscale/README.md#how-exposure-works) in front of a ClusterIP backend.

## Prerequisites

- The shared ingress ProxyGroup is available and the tailnet policy includes the optional `svc:executor` entries ([tailnet policy](../tailscale/README.md#tailnet-policy-for-ha-ingress)).
- Secret `executor-auth` (keys `api-key`, `encryption-key`) — one-time, from a machine with kubectl access to the cluster:
  ```sh
  npm exec -- executor-auth-secret
  ```
  The command defaults to `agents`; pass `--namespace <namespace>` to override it. `EXECUTOR_API_KEY` is the MCP/dashboard Bearer; `EXECUTOR_ENCRYPTION_KEY` encrypts stored credentials on the volume. Never rotate in place — a new encryption key makes every stored token undecryptable.
- ConfigMap `agents/tailnet-env` key `tailnet-name` must be set ([tailnet DNS suffix](../tailscale/README.md#tailnet-dns-suffix)). `BETTER_AUTH_URL` is derived from it, so no ts.net hostname lands in this public repo.

## Apply

```sh
kubectl apply -k deploy/executor/base
kubectl -n agents rollout status statefulset executor
```

First boot initializes the PGlite database and can take a minute; `/health` serves 503 until the product answers.

## Endpoints

- Web UI (first-run setup, app installs, account connections): `https://executor.<tailnet>`
- MCP for tailnet/Mac clients: `https://executor.<tailnet>/mcp` — after first-run setup, clients authenticate either by browser OAuth (sign in on first connect) or with a **personal access token** minted in the dashboard (Account settings → Tokens) as `Authorization: Bearer`. An org-scoped token works on the bare `/mcp` URL; a Full-account token must also send `X-Executor-Organization`. The `executor-auth` api-key env is the instance's headless key material (never saved by the app), not the consumer bearer.
- In-cluster MCP: `http://executor.agents.svc:8080/mcp` — the `hermes-executor` and `t3code-executor` ConfigMaps already carry this URL, and their netpols' executor egress ports are wired to the v2 container port.

## First-run and cutover

A v2 instance starts empty (it does not migrate v1 connections): complete first-run setup in a browser (creates the organization and owner), install apps from the catalog, and re-connect accounts per instance. OAuth callbacks work through the tailnet URL — the connecting browser handles the `/api/oauth/callback` redirect. Keep the instance tailnet-only; it is never publicly exposed.

## Storage and upgrades

Persistent data and generated keys live on the `/app/data` PVC (PGlite, `installation.json`, `keys.json`); bundled telemetry writes to an emptyDir at `/app/motel-data`. One server per data dir (`.server.lock` in the volume). Deleting the PVC loses every integration and makes stored credentials undecryptable; the volume is backed up nightly offsite — see [Backup](#backup-nightly-offsite).

Upgrades are deliberate, never automatic: the image is pinned by digest, `EXECUTOR_NO_UPDATE_CHECK=1` is set, and the beta cadence is roughly hourly. To upgrade: take a fresh snapshot (`kubectl -n agents create job executor-backup-pre-upgrade --from=cronjob/executor-backup`) or rely on last night's, then bump tag AND digest in `statefulset.yaml` together.

## Backup (nightly, offsite)

The `executor-backup` CronJob (`backup-cronjob.yaml`) snapshots the whole data PVC nightly at **03:17** — offset from pg-backup (02:30) and nas-backup (Mondays 03:30) — with the same digest-pinned restic image nas-backup uses, into the same Backblaze B2 bucket under a distinct repo path: `b2:gwkline-homelab-nas:/restic-executor` (nas-backup's is `/restic-nas`; independent repos, never shared snapshots). It mounts the live PVC **read-only** — local-path is a plain node directory, so a concurrent read-only mount is safe, and the PV's node affinity lands the pod on the volume's node, no nodeSelector needed — then forgets with `--prune --keep-within 90d`, so no unreferenced data is ever stored. Upload is capped at 4000 KiB/s like nas-backup: a full 5 GiB seed takes ~22 min and the Job deadline is 1 h.

**Crash-consistent, not transactional:** PGlite is an embedded database, so a snapshot may catch it mid-write — the same tradeoff nas-backup makes. RPO is at most 24 h, and executor's own startup (`/health` gates traffic until the product answers) is the repair path.

Credentials reuse the nas-backup 1Password items via agents-ns ExternalSecrets (`executor-backup-b2` ← `backblaze-b2`, `executor-backup-restic` ← `restic-nas-password`); no new credentials are minted. Rows in [docs/secrets-inventory.md](../../docs/secrets-inventory.md). The netpol `executor-backup-egress-public` limits the pods to DNS and public HTTPS (B2).

**Seed / on-demand run:**

```sh
kubectl -n agents create job executor-backup-seed --from=cronjob/executor-backup
```

**Restore runbook** (`kubectl create job` cannot combine `--from` with a command override, so render, edit, apply):

```sh
kubectl -n agents scale statefulset executor --replicas=0

kubectl -n agents create job executor-restore --from=cronjob/executor-backup \
  --dry-run=client -o yaml > executor-restore-job.yaml
# In executor-restore-job.yaml:
#   1. replace the args script with:
#        find /data -mindepth 1 -delete
#        restic restore latest --target /data --verbose=1
#   2. remove `readOnly: true` from the data volumeMount and from the data
#      persistentVolumeClaim volume, so restic can write into the volume.
kubectl apply -f executor-restore-job.yaml
kubectl -n agents wait --for=condition=complete job/executor-restore --timeout=30m
kubectl -n agents delete job executor-restore

kubectl -n agents scale statefulset executor --replicas=1
```

**If the volume itself is lost** (node death — the local-path PV is pinned to its node and its reclaim policy is Delete): restore into a directory on the surviving node (the restore Job above, pointed at a temporary claim), then re-bind explicitly instead of accepting a fresh empty volume. Declare a `PersistentVolume` for the restored directory (`local.path`, node affinity to that hostname, reclaim `Retain`) and recreate the claim with `volumeName` bound to it, so `data-executor-0` adopts exactly that PV:

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data-executor-0
  namespace: agents
spec:
  accessModes: [ReadWriteOnce]
  resources: { requests: { storage: 5Gi } }
  storageClassName: local-path
  volumeName: data-executor-0-restored
```

The StatefulSet adopts the existing claim by name and remounts the restored data; until the claim exists the pod stays Pending — fail-closed, never silently empty.

## Network access

Ingress: only the Tailscale Ingress proxy (web UI + `/mcp`). In-cluster: `agents` pods on the container port (hermes, t3code). Egress: DNS and public HTTPS (OAuth providers, app installs, telemetry). No FQDN filtering. The in-image stall watchdog logs stalls by default (`EXECUTOR_HOST_STALL_RESTART=true` would restart on a hung workerd thread); Kubernetes liveness restarts only after `/health` stops answering for ~3 minutes.
