# homelab

A k3s cluster on old servers that could die at any second. State lives on PersistentVolumes and in 1Password; nodes are rebuilt from `bootstrap/bootstrap.sh`, and the cluster converges back to this repo.

## What runs here

Agents:

- **t3code**: T3 Code (`t3 serve`) for interactive coding sessions. Repos are auto-cloned onto its PVC.
- **work-t3code**: the same image in the isolated `work` namespace. It has a work-scoped token and public-internet-only egress.
- **hermes**: Nous Research's persistent agent, reached through its messaging gateway. It has read-only cluster access.

Knowledge (`deploy/knowledge`): one image, two Deployments over Postgres. `knowledge-ingest` runs a queue and an extract → chunk → embed → upsert worker. `knowledge-retrieval` serves cited search: BM25 only until an embedding model is configured, then hybrid BM25 + vector. See [ADR-002](docs/adr/adr-002-knowledge-retrieval-architecture.md).

Platform:

- **console**: the read-only homelab console at `https://console.<tailnet>.ts.net`. Panel retirement and the manual live cutover are documented in [docs/console/panel-retirement.md](docs/console/panel-retirement.md).
- **postgres**: a CloudNativePG cluster holding the knowledge base.
- **loki** and **victoriametrics**: 30 days of logs and metrics, read by Console.
- **deployer**: continuous delivery for this repo's images (see below).

`deploy/executor`, an MCP tool gateway, is not deployed.

`kubectl apply -k clusters/home` applies the core set. The operators (ESO, CNPG, policy-controller, tailscale), the operator namespaces' NetworkPolicies and knowledge are applied separately, as described in [docs/rebuild-runbook.md](docs/rebuild-runbook.md).

## Images and deploys

Pull requests build affected images without registry credentials. On `main`, after green CI, the release workflow builds images whose inputs changed since the last successful release. A weekly run rebuilds everything. Release stages each image in `ghcr.io/gwkline/homelab/<image>` by digest, signs it with cosign, and then tags it `sha-<short commit>` and, while that commit is still main's head, `latest`.

Manifests reference `:latest`. Every minute `deploy/deployer` checks for the newest `main` commit with successful CI, E2E, and release evidence, then pins each `:latest` in its targets to the newest eligible `sha-` build of that image. It then dry-runs those workloads through admission, applies them server-side, and waits for them to roll out ([deploy/deployer/README.md](deploy/deployer/README.md)). RBAC, Services and the deployer itself are applied by hand. To roll back, revert the commit. `kubectl rollout undo` holds only while the deployer is suspended.

Every third-party image this repo deploys, and every Dockerfile base, is pinned by digest, and `scripts/verify.sh` rejects an unpinned image in a manifest. k3s's own add-ons in `kube-system` come with the pinned k3s version. Downloaded tools are pinned to a version and checksum-verified.

## Secrets

Long-lived credentials live in 1Password, and External Secrets syncs them into the cluster through one ClusterSecretStore (`deploy/github-tokens/base/secretstore.yaml`), which only `agents`, `database`, `sandbox`, `tailscale` and `work` may use. The one hand-entered secret is that store's 1Password service-account token, which lives only in the `external-secrets` namespace (`node tools/host-ops/src/onepassword-sa-main.ts`). A credential rotated in 1Password propagates within about an hour. [docs/secrets-inventory.md](docs/secrets-inventory.md) lists every credential and who owns it.

## Security model

Source security model reviewed on 2026-12-25. Last read-only live-cluster verification: 2026-11-13; the HA ingress change was reviewed offline.

- **Pod Security:** every namespace has an enforce level. `agents`, `sandbox`, `work`, `database` and `default` enforce `restricted`. The operator namespaces `external-secrets`, `cnpg-system` and `cosign-system` enforce `baseline`. Only `kube-system` and `tailscale` use the `privileged` profile; the latter is reserved for the Tailscale operator and its proxies.
- **Exposure:** Console and apps use [Tailscale HA Ingress](deploy/tailscale/README.md); the shared ProxyGroup requires kernel-mode proxies. The standalone Photos trial keeps its own proxy and tag. The two CLIProxyAPI hubs each use a standalone proxy with the operator tag. App backends are ClusterIP Services, not LoadBalancers or NodePorts.
- **Network policy:**
  - Ingress is default-deny in every namespace that runs pods except `kube-system` and `tailscale`, whose proxies take direct WireGuard from tailnet peers. Each workload admits only its named callers.
  - Egress from `sandbox` and `work` is public-internet only: no Kubernetes API, LAN, tailnet or cloud metadata. `agents` allows DNS, in-cluster services and the public internet, and workloads holding credentials for internal targets get a narrower allowlist ([docs/egress-policy.md](docs/egress-policy.md)).
- **Kubernetes API access is the exception and is narrowly scoped:**
  - Console is read-only.
  - deployer applies the kinds its targets need in `agents`, `sandbox` and `work`, and writes no RBAC.
  - hermes, t3code, alloy, victoriametrics and kube-state-metrics only read, and none of them can read Secrets.
  - The operators hold the rights their upstream manifests grant.

  Each grant lives beside its workload in `deploy/<component>/base`. The `default` ServiceAccounts in `agents`, `sandbox`, `work` and `database` mount no token, so only pods that call the API carry one.

- **Image admission:** in `agents`, `sandbox` and `work`, the sigstore policy-controller admits a `ghcr.io/gwkline/homelab/**` image only if its digest is signed by this repo's `main` CI. Other namespaces are not checked, and third-party images rely on their digest pins ([ADR-004](docs/adr/adr-004-cosign-admission-verification.md)).
- **Tailscale SSH:** `bootstrap/bootstrap.sh` enables it on every node, and tailnet ACLs decide who may use it.

## Common tasks

```sh
kubectl apply -k clusters/home                  # converge the core set
node tools/host-ops/src/rebuild-check-main.ts   # drift + health sweep
node tools/new-job/src/main.ts my-task 'npx --yes bun@1.5.0 install --frozen-lockfile && npm test' # one-off sandbox Job, run in a clone of this repo
./scripts/verify.sh                             # local checks before a PR
```

Rebuilding a dead node:

```sh
bootstrap/bootstrap.sh server                   # fresh Ubuntu 24.04, control plane
bootstrap/bootstrap.sh agent <server-ip>        # worker
```

Then follow [docs/rebuild-runbook.md](docs/rebuild-runbook.md). First-time hardware setup is in [docs/runbook-server-cluster.md](docs/runbook-server-cluster.md).

## Layout

```
apps/        source for every image this repo builds
bootstrap/   node setup (k3s, tailscale)
clusters/    clusters/home: the root kustomization
deploy/      one kustomize base per component, plus shared Components
docs/        runbooks and ADRs
images/      images not tied to one app: ops (deployer, one-off Jobs), pg-textsearch
scripts/     operator helpers and checks
```
