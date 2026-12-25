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

Persistent data and generated keys live on the `/app/data` PVC (PGlite, `installation.json`, `keys.json`); bundled telemetry writes to an emptyDir at `/app/motel-data`. One server per data dir (`.server.lock` in the volume). Deleting the PVC loses every integration and makes stored credentials undecryptable; the volume is not backed up — back it up manually before any upgrade.

Upgrades are deliberate, never automatic: the image is pinned by digest, `EXECUTOR_NO_UPDATE_CHECK=1` is set, and the beta cadence is roughly hourly. To upgrade: back up `/app/data`, then bump tag AND digest in `statefulset.yaml` together.

## Network access

Ingress: only the Tailscale Ingress proxy (web UI + `/mcp`). In-cluster: `agents` pods on the container port (hermes, t3code). Egress: DNS and public HTTPS (OAuth providers, app installs, telemetry). No FQDN filtering. The in-image stall watchdog logs stalls by default (`EXECUTOR_HOST_STALL_RESTART=true` would restart on a hung workerd thread); Kubernetes liveness restarts only after `/health` stops answering for ~3 minutes.
