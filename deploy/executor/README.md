# Executor

Self-hosted [Executor](https://github.com/UsefulSoftwareCo/executor) 1.6.7: the MCP/tool gateway shared by t3code, hermes, and laptop clients. One catalog, one credential store, one set of approval policies. It runs as a single process over a SQLite file on the `/data` PVC, which also holds the generated session and credential-encryption keys. Deleting the PVC loses every integration and makes stored credentials undecryptable. It is not backed up.

Not deployed, and not in `clusters/home`. Before it is, move `executor-tailnet` from a Tailscale LoadBalancer Service to an Ingress: the LoadBalancer proxy needs privileged containers, which the `tailscale` namespace rejects ([deploy/tailscale/README.md](../tailscale/README.md#how-exposure-works)).

## Prerequisites

- Optional Secret for a headless admin (otherwise use browser first-run setup):
  ```sh
  kubectl -n agents create secret generic executor-admin \
    --from-literal=email=you@example.com --from-literal=password="$(openssl rand -base64 24)"
  ```
- ConfigMap `agents/tailnet-env` key `tailnet-name` must be set ([tailnet DNS suffix](../tailscale/README.md#tailnet-dns-suffix)). Browser logins are rejected until `EXECUTOR_WEB_BASE_URL` matches the real browser URL; in-cluster MCP works without it.

## Apply

```sh
kubectl apply -k deploy/executor/base
kubectl -n agents rollout status statefulset executor
```

## Endpoints

- Web UI and `/mcp` for laptops: `https://executor.<tailnet>`
- In-cluster MCP: `http://executor.agents.svc:8080/mcp`

Clients authenticate with an API key minted in the web console. Register t3code with `kubectl -n agents exec t3code-0 -- npx add-mcp http://executor.agents.svc:8080/mcp --transport http --name executor`. hermes and t3code read their client token from Secret `executor-client`.

## Network access

The Executor can still serve independent MCP integrations. Its egress policy permits DNS and public HTTPS; the retired Panel Factory API is no longer configured or reachable.

## Notes

- Egress allows public 443 and DNS. No FQDN filtering.
- Audit identity is per API key, not per MCP session.
