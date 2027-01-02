# Rebuild runbook — bring the cluster back from git

From a Ready k3s server to the full platform, using only this repo and the credentials below. First-time hardware, OS, and k3s setup is [runbook-server-cluster.md](runbook-server-cluster.md).

**Target: rebuild from scratch.** One embedded-etcd server is sufficient for the drill. For three-server HA, a stable API VIP, and an agent, follow the [server cluster runbook](runbook-server-cluster.md). This drill recreates local-path PVCs empty; etcd snapshots protect cluster metadata, not PVC contents. For existing data, consult the [backup and restore inventory](backup-restore-inventory.md) for independent copies, restore procedures, and known gaps.

## 1. Inputs

Only documented sources; anything else you need is a drill finding (section 6).

| Input | Source |
| --- | --- |
| Clean Ubuntu 24.04 host (or a VM running the same scripts) | [runbook-server-cluster.md](runbook-server-cluster.md) steps 1–4 |
| `kubectl` and `helm` on the driver | same, step 4 |
| Audited Node.js 24 and prebuilt, lockfile-backed image-policy launchers on the driver laptop only | [Image admission setup](../deploy/image-policy/README.md#apply); prepare before the post-bootstrap drill |
| `OP_SERVICE_ACCOUNT_TOKEN` | 1Password; read-only on vault `homelab`. Entered via env or stdin only |
| Everything else (GitHub tokens and App, Tailscale OAuth, model key, Postgres role passwords, Console and knowledge credentials) | synced from vault `homelab` by ESO. Every item in [secrets-inventory.md](secrets-inventory.md) must exist before 3.6, or its ExternalSecret stays not Ready and 3.8 fails |

## 2. Pinned versions

| Component | Version | Pinned in |
| --- | --- | --- |
| k3s | [version policy](k3s-upgrade-runbook.md#version-policy) | `tools/host-ops/src/versions.ts` (`K3S_VERSION`, sha256-verified installer) |
| tailscaled | `1.104.7` | `tools/host-ops/src/versions.ts` (`TAILSCALE_VERSION`, sha256-verified installer) |
| External Secrets Operator | chart 2.15.0 (vendored render) | `deploy/eso/base/eso.yaml` |
| CloudNativePG | 1.30.2 | `deploy/cnpg/base` |
| cert-manager | v1.22.0 | `deploy/cert-manager/base` |
| Barman Cloud plugin | v0.16.0 | `deploy/plugin-barman-cloud/base` |
| Sigstore policy-controller chart | `0.10.8` | this runbook, `tools/host-ops/src/versions.ts` |
| Tailscale operator chart | `1.104.7` | this runbook, `tools/host-ops/src/versions.ts`, `deploy/tailscale/values.yaml` |

Upgrading k3s: [k3s-upgrade-runbook.md](k3s-upgrade-runbook.md). Upgrading Tailscale: [runbook-server-cluster.md](runbook-server-cluster.md#upgrading-pinned-tailscale).

## 3. Procedure

Run from the repo root with `KUBECONFIG` pointing at the new cluster. `node tools/host-ops/src/recovery-drill-main.ts` runs steps 3.2–3.8, plus the knowledge apply from 3.9, and times each (section 4).

Dependencies install with the Bun version in the root `package.json`; without Bun, use `npx --yes bun@1.5.0` in place of `bun` ([CONTRIBUTING.md](../CONTRIBUTING.md#before-opening-a-pr)).

For a new cluster, [the bootstrap stack](../tools/bootstrap-iac/README.md) does the operator installs in 3.2, 3.4, 3.5 and 3.7 in one command. It needs kubectl and helm:

```sh
bun install --frozen-lockfile
npm run deploy -w @homelab/bootstrap-iac
```

Then run 3.3 and 3.6 and continue from 3.8. Use one operator install path or the other: `helm upgrade` cannot take over the objects the bootstrap stack applies itself.

### 3.1 Node

```sh
date +%s                                  # DRILL_START, if timing a drill
git clone https://github.com/gwkline/homelab.git && cd homelab
./bootstrap/bootstrap.sh server
```

The work T3 volumes are local PVs on `agent-1`, and their pod stays pending without them. Mount the SSD at `/srv/work-docker` ([deploy/work-t3code/README.md](../deploy/work-t3code/README.md#storage)) with directories `work-t3code/data` and `work-t3code/t3state` owned by UID 1000. In a drill VM, name the node `agent-1` and mount a spare disk there with at least 25 GiB free.

Fetch the kubeconfig to the driver ([runbook-server-cluster.md](runbook-server-cluster.md) step 4) and confirm `kubectl get nodes` is Ready. For a standalone rebuild use the server's tailnet address. For the HA build, follow the server runbook to join the two additional servers, bring up the VIP, and enroll the agent.

Set `ip`, `server-2`, `server-3`, and `api-vip` in `clusters/home/node/node.yaml` before applying the core set. For a standalone rebuild, repeat the server's DHCP reservation if HA addresses are not allocated. The rebuild check (3.8) verifies the rendered policies cover all live API EndpointSlice addresses. After the core set, [roll out CoreDNS HA](runbook-server-cluster.md#apply-coredns-ha); for HA builds then [verify etcd quorum and VIP failover](runbook-server-cluster.md#verify-ha).

### 3.2 External Secrets Operator

Server-side apply (two CRDs exceed the client-side annotation limit). Its pods are `homelab-platform` priority, so that PriorityClass goes first:

```sh
kubectl apply -f deploy/policies/base/priorityclasses.yaml
kubectl apply --server-side -k deploy/eso/base
kubectl wait --for=condition=Established \
  crd/externalsecrets.external-secrets.io crd/clustersecretstores.external-secrets.io
kubectl -n external-secrets rollout status deploy/external-secrets-webhook
kubectl -n external-secrets rollout status deploy/external-secrets-cert-controller
kubectl -n external-secrets rollout status deploy/external-secrets
```

### 3.3 Bootstrap secrets

```sh
kubectl apply -k deploy/namespaces/base
node tools/host-ops/src/onepassword-sa-main.ts   # external-secrets only; the ClusterSecretStore reads it
```

That is the only hand-entered secret. Everything else, including the Postgres owner-role password (item `knowledge-db`), syncs from 1Password with the core set ([secrets-inventory.md](secrets-inventory.md)).

### 3.4 Image admission

Must be serving before workloads are admitted ([ADR-004](adr/adr-004-cosign-admission-verification.md), break-glass in [deploy/image-policy/README.md](../deploy/image-policy/README.md)). With Helm 4, add `--server-side=false` to preserve controller-owned webhook fields; see the image-policy README:

```sh
helm repo add sigstore https://sigstore.github.io/helm-charts
helm upgrade --install policy-controller sigstore/policy-controller \
  --version 0.10.8 -n cosign-system --create-namespace \
  --values deploy/image-policy/values.yaml
kubectl -n cosign-system patch deployment/policy-controller-webhook \
  --type=merge --patch-file deploy/image-policy/webhook-spread.yaml
node deploy/image-policy/dist/harden-main.mjs --kubeconfig "$KUBECONFIG"
kubectl -n cosign-system rollout status deploy/policy-controller-webhook
```

### 3.5 CloudNativePG

```sh
kubectl apply --server-side -k deploy/cnpg/base
kubectl wait --for=condition=Established crd/clusters.postgresql.cnpg.io --timeout=180s
kubectl -n cnpg-system rollout status deploy/cnpg-controller-manager
```

Install [cert-manager](../deploy/cert-manager/README.md) and the [Barman Cloud plugin](../deploy/plugin-barman-cloud/README.md) before the core set. On the manual rebuild path, apply the operator policies in 3.7 after all their namespaces exist. On an existing cluster, follow the [staged PITR rollout](runbook-postgres-pitr.md#enable-and-verify-wal-archiving) instead of applying the entire core set to enable archiving. When rebuilding production data from the B2 archive, use the recovery procedure and choose a new destination before enabling archive writes; do not initialize an empty primary over an existing archive.

### 3.5.1 Longhorn replicated storage

Requires `open-iscsi` (`iscsid` active) and `nfs-common` on every node (installed by `bootstrap/bootstrap.sh`; see [deploy/longhorn/README.md](../deploy/longhorn/README.md)). Keeps `local-path` as default and adds `StorageClass/longhorn-replicated` (2 replicas; no disk is used until an operator approves it) plus recurring snapshots/backups:

```sh
kubectl apply -f deploy/longhorn/base/namespace.yaml
helm repo add longhorn https://charts.longhorn.io
helm upgrade --install longhorn longhorn/longhorn \
  --version 1.13.1 -n longhorn-system \
  --values deploy/longhorn/values.yaml
kubectl wait --for=condition=Established crd/recurringjobs.longhorn.io --timeout=180s
kubectl -n longhorn-system rollout status daemonset/longhorn-manager --timeout=300s
kubectl -n longhorn-system rollout status deploy/longhorn-driver-deployer --timeout=300s
kubectl apply -k deploy/longhorn/base
```

### 3.6 Core set

From the repo root with Node 24, the new cluster's `KUBECONFIG`, and `APPS_ONLY_KINDS` unset:

```sh
bun install --frozen-lockfile   # skip if already run for the bootstrap stack
APPS_INCLUDE_DEPLOYER_TARGETS=true npm run deploy -w @homelab/apps-iac
```

The [app manifest stack](../tools/apps-iac/README.md) applies namespaces, policies, the ClusterImagePolicy, the ClusterSecretStore and ExternalSecrets, Postgres, the metrics and logging stack (VictoriaMetrics, Loki), and the core workloads in dependency order. The opt-in also adds the Knowledge base. Preview with `APPS_INCLUDE_DEPLOYER_TARGETS=true npm run plan -w @homelab/apps-iac`.

Restart the k3s-created CoreDNS Deployment so the admission policy sets it to two replicas. Confirm the rollout and replica count; if the first rollout still has one replica, wait for the binding to be observed and repeat the restart.

```sh
kubectl -n kube-system rollout restart deployment/coredns
kubectl -n kube-system rollout status deployment/coredns --timeout=120s
kubectl -n kube-system get deployment/coredns
```

Use this opt-in only on a clean rebuild, not against an active deployer: without it the stack skips deployer-owned objects, but with it the stack can overwrite their pinned images. After the rebuild, the deployer checks for updates to homelab images every minute. The automated recovery drill still uses the legacy render for its timed workloads stage.

### 3.7 Tailscale operator

After the core set, which syncs Secret `operator-oauth`. Complete the [tailnet policy and OAuth prerequisites](../deploy/tailscale/README.md#tailnet-policy-for-ha-ingress) first. OAuth values are never passed to helm:

```sh
helm repo add tailscale https://pkgs.tailscale.com/helmcharts
helm upgrade --install tailscale-operator tailscale/tailscale-operator \
  --version 1.104.7 -n tailscale --create-namespace \
  -f deploy/tailscale/values.yaml
kubectl apply -f deploy/tailscale/proxyclass.yaml
kubectl apply -f deploy/tailscale/proxygroup.yaml
kubectl wait --for=condition=ProxyGroupAvailable proxygroup/homelab-ingress --timeout=180s
kubectl get ingress -A   # every UI gets <host>.<tailnet>.ts.net
```

Every operator namespace now exists, so apply their default-deny ingress policies (webhook ports stay open to the API server):

```sh
kubectl apply -k deploy/operator-policies/base
```

### 3.8 Verify

```sh
node tools/host-ops/src/rebuild-check-main.ts --phase cluster --scope core
```

Use `--scope core` on a fresh manual rebuild before the NAS schedules are installed. This checks core readiness, not offsite recoverability. Once the NAS schedules are installed and restore evidence is available, rerun with `--scope full` (the default).

It fails on any of these:

- an unreachable API server;
- a `kubectl diff` error, or drift;
- a node under pressure or off the pinned k3s version (`--phase nodes` runs only the node checks);
- a live API endpoint not covered by a server address in the rendered NetworkPolicies;
- in full scope, NAS schedule or running Job deadline drift, or missing, stale, failed or unreadable independent restore evidence (see [NAS backup recovery](runbook-nas-backup-recovery.md));
- a Deployment or StatefulSet not ready (except the two cases below);
- policy-controller unavailable;
- a secret store or ExternalSecret not Ready (the optional `knowledge-search-token` only warns);
- pg-primary unhealthy;
- no deployer success in 9 minutes;
- a tailnet UI not answering HTTPS.

Workloads pinned to a node that has not joined (the `gkline-desktop` ones) and `email-classifier`, which waits for its model, only warn here and fail the manual phase, which also fails any pinned workload that is still not ready after its node joins.

It also lists live objects the repo doesn't define and reports exact Ingress Service backend and retired UI selector findings as warnings. See the [retired routes review plan](retired-routes-review-plan.md) before acting on any retirement finding.

After 3.10, `node tools/host-ops/src/rebuild-check-main.ts --scope core` adds the checks that need the manual steps. Omit `--scope core` once you also want to require NAS evidence.

### 3.9 Knowledge

Outside the core set; the deployer keeps its Deployments and NetworkPolicies current ([deploy/knowledge/README.md](../deploy/knowledge/README.md)). Apply it before 3.8 when running by hand: the deployer creates these Deployments on its first pass, which cannot succeed until their secrets sync:

```sh
kubectl apply -k deploy/knowledge/base    # needs 1Password knowledge-db / knowledge-api-token
```

Then prove Postgres from the repo root with Node 24 and the repo dependencies installed (`bun install --frozen-lockfile`):

```sh
./tools/postgres-ops/src/smoke.ts seed &&
  ./tools/postgres-ops/src/smoke.ts restart &&
  ./tools/postgres-ops/src/smoke.ts verify
```

Ask's chat model is also outside the core set. Set up the GPU on `gkline-desktop` first ([deploy/chat-model/README.md](../deploy/chat-model/README.md)), then:

```sh
kubectl apply -k deploy/chat-model/base
```

`deploy/executor` is optional and not deployed by the core set. Follow its [deployment prerequisites](../deploy/executor/README.md#prerequisites) before enabling it.

### 3.10 Recreated state

| Item | Action |
| --- | --- |
| t3code | pairing URL from `kubectl logs t3code-0 -n agents \| head`; pair from desktop/phone; repos re-clone |
| hermes | `kubectl exec -it hermes-0 -n agents -- hermes setup --portal`, then `kubectl rollout restart statefulset hermes -n agents`; message it and get a reply |
| CLI logins (Claude, Codex) | log in again inside hermes/t3code (PVC homes start empty) |
| Desktop workloads | join `gkline-desktop` as an agent ([runbook-server-cluster.md](runbook-server-cluster.md)) |
| email-classifier | deliver the model ([deploy/email-classifier/README.md](../deploy/email-classifier/README.md)) |
| Console | open `https://console.<tailnet>.ts.net` over HTTPS and verify the read-only Machines view. The suffix comes from its Ingress status ([deploy/tailscale/README.md](../deploy/tailscale/README.md#tailnet-dns-suffix)) |

Then `node tools/host-ops/src/rebuild-check-main.ts --phase manual` (the hermes gateway is running and nothing is still waiting on these steps).

## 4. Timed drill

```sh
node tools/host-ops/src/recovery-drill-main.ts --from "$DRILL_START"   # prompts for the 1Password token unless OP_SERVICE_ACCOUNT_TOKEN is set
```

Runs and times: ESO → namespaces + 1Password token → image policy → CNPG → cert-manager and Barman Cloud → core set and knowledge → Tailscale operator and operator-namespace policies → pods ready → tailnet HTTPS → first deployer success → the core cluster smoke checks, then prints per-stage times and total RTO. Any failed stage fails the drill. NAS offsite schedules are not installed by the core rebuild; check them separately using the [NAS backup recovery runbook](runbook-nas-backup-recovery.md) before claiming NAS recovery. It stops at the cluster phase: 3.10 needs a human, so time it separately as the manual phase.

## 5. Drill log

RTO = wall-clock from `DRILL_START` to all section-3 checks green. RPO is "n/a — recreated".

| Run | Date | Machine | RTO total | RTO cluster phase | Manual steps | Follow-ups |
| --- | --- | --- | --- | --- | --- | --- |
| template | YYYY-MM-DD | bare / VM | mm:ss | mm:ss | … | … |

No completed runs yet. After two clean runs, set **target RTO = median × 1.5, rounded up to 5 minutes** here; a drill over target means fixing the slow stage or revising the target with evidence.

## 6. Manual interventions

Every undocumented step during a drill becomes a step in this runbook or a tracked issue before the next run. Known manual steps: the 1Password token (3.3), and hermes portal setup, t3code pairing and CLI logins (3.10). CloudBeaver's read-only connection credentials are typed into its UI ([deploy/cloudbeaver/README.md](../deploy/cloudbeaver/README.md)).
