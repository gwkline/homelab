# Egress policy

The normative network posture enforced by `deploy/policies/base/networkpolicy.yaml` and checked by `tools/egress-smoke`.

## Posture

Ingress is default-deny in `agents`, `sandbox`, `work`, `database`, the operator namespaces (`external-secrets`, `cnpg-system`, `cosign-system`) and `default`. `tailscale` stays open so its proxies accept direct WireGuard from tailnet peers. Each workload declares its own ingress rule beside its manifests (e.g. `deploy/t3code/base/netpol.yaml`); the operator namespaces open only their admission webhook ports (`deploy/operator-policies/base`). VictoriaMetrics admits only Grafana; Loki admits only Alloy, Grafana and Console; Postgres admits only the CNPG operator, its own instances, and cloudbeaver, knowledge-ingest and knowledge-retrieval on 5432.

| Namespace | Egress |
| --- | --- |
| `agents` | `agents-egress-default`: kube-dns, the pod and service CIDRs, and the public internet; no LAN, tailnet or link-local. `agents-egress-kube-api` adds the API server for alloy, console, deployer, kube-state-metrics and victoriametrics, and `victoriametrics-egress-kubelet` adds TCP 10250 on the LAN for kubelet scrapes (`deploy/victoriametrics/base/netpol.yaml`). Workloads with a narrower policy are listed out of the default by `app` label |
| `sandbox` | Default-deny plus `sandbox-egress-public-only`: kube-dns, then the public internet minus every private/special range (k8s API, pod/service CIDRs, RFC1918 LAN, link-local metadata, tailnet CGNAT). Factory profile pods are selected out and use their own stricter netpols. A new workload with no allowance fails closed |
| `work` | Same public-minus-private baseline (`work-egress-public-only`); only work-t3code gets the exact node's authenticated Docker API/service relay on TCP 2376/2377. No Kubernetes API, other LAN/tailnet or personal services |
| `database` | Default-deny both ways with named allowances (`deploy/postgres/base/netpol.yaml`) |

## Exceptions narrower than the namespace baseline

| Workload | Allowed egress | Where |
| --- | --- | --- |
| Headlamp | DNS + Kubernetes API | `deploy/headlamp/base/netpol.yaml`, `headlamp-kube-api` in `deploy/policies/base/kube-api-egress.yaml` |
| work-t3code | Exact node TCP 2376 (guest Docker mTLS API) and 2377 (mTLS fixed guest-service relay), plus its unchanged public baseline | `deploy/policies/base/work-docker-egress.yaml`; independently enforced by the expiring pod-identity/VM-UID host filter in `deploy/work-docker-vm` |
| hermes, t3code | DNS, Kubernetes API, Executor, knowledge retrieval, public internet (any port) | `deploy/hermes/base/netpol.yaml`, `deploy/t3code/base/netpol.yaml`, `hermes-kube-api`/`t3code-kube-api` in `deploy/policies/base/kube-api-egress.yaml` |
| Grafana, CloudBeaver, knowledge, Executor | Their own allowlists | beside each workload |
| CNPG instances | DNS, Kubernetes API, peers on 5432 | `allow-instance-egress` in `deploy/postgres/base/netpol.yaml`, `pg-primary-kube-api` in `deploy/policies/base/kube-api-egress.yaml` |
| Factory loops and workers | kube-dns, then TCP 443 to the public internet minus private ranges, one policy per `factory.gwkline.io/profile` label | `allow-factory-*` beside each component in `deploy/factory/base/` |
| Factory orchestrators | `allow-factory-orchestrator` (by `factory.gwkline.io/component=orchestrator`) adds knowledge retrieval, and `factory-orchestrator-kube-api` the API server. They carry no profile label, so `sandbox-egress-public-only` also applies and they reach the public internet on any port | `deploy/factory/base/orchestrator-cronjob.yaml`; the API allowance in `deploy/policies/base/kube-api-egress.yaml` |

## Enforcement and the start-up window

k3s's embedded kube-router installs a pod's firewall chain after the CNI has wired the pod. So a new pod's first ~0.5 s of traffic is not filtered: a probe in `sandbox` connected everywhere at t=0 and was blocked from t=0.5 s on (#324). After that every policy holds. A malicious image could open one connection at PID 1 start, before its policy applies. Factory workers clone and only then start the agent, seconds later, so prompt injection can't reach the window.

`egress-canary` (`deploy/policies/base/egress-canary.yaml`) checks enforcement every 30 minutes in `sandbox` and `work`. Its pod is selected only by `default-deny-egress`, since the public-only policies exclude `app.kubernetes.io/name=egress-canary`. After 5 s it tries `1.1.1.1:80`, the API VIP `10.43.0.1:443` and the LAN gateway `192.168.1.1:80`, and the Job fails if any of them connects. Check the logs of a failed `egress-canary-*` Job to distinguish unexpected connectivity from a broken canary.

The canary runs the bundled Effect TCP check from a ConfigMap in each namespace. Regenerate the bundle with `npm --prefix tools/egress-smoke run build:canary` after changing its source. After merging, a cluster admin applies `deploy/policies/base` to update the CronJobs and their ConfigMaps; the deployer does not manage this base.

## Required destinations

A sandbox pod must reach DNS, GitHub (git, codeload, API), a package registry, and a model API.

From the repository root, use Node.js 24, run `npm ci`, and have `kubectl` on your PATH. Select the cluster explicitly:

```sh
KUBECONFIG="$HOME/kubeconfig-homelab" npm --prefix tools/egress-smoke run launch
```

The launcher bundles the working tree's Effect probe and mounts it in real Jobs in `sandbox` and `work`; the pods do not install dependencies. It verifies the repository clone, required destinations and private network denials, including the API server on the node's LAN address. Override the default node InternalIP and port 6443 with `EGRESS_SMOKE_LAN_TARGET` and `EGRESS_SMOKE_LAN_PORT`.

The command prints both Jobs' logs, exits nonzero on failure, and removes the temporary ConfigMaps. Jobs are retained for up to an hour after finishing for diagnosis and replaced on the next run; do not run two smoke tests concurrently in the same cluster.

## Adding an exception

1. Put the allowance beside the workload's manifests, not in `deploy/policies/base`, so one `kubectl apply -k` brings up everything the workload needs.
2. Scope it with `podSelector` + `namespaceSelector` + ports. Never `ipBlock: 0.0.0.0/0`.
3. Run the egress smoke test above; add new required-destination classes to `tools/egress-smoke/src/targets.ts`.

## Decisions

- **Public-internet-minus-private-ranges, not SaaS IP lists:** SaaS IPs change without notice and a stale allowlist is an outage. If a destination can't be expressed this way, add an egress proxy rather than widening the netpol. `scripts/verify.sh` rejects any `ipBlock` CIDR under `deploy/` other than `0.0.0.0/0` and private/special ranges.
- **Factory workers reach any public HTTPS host** until a domain-allowlisting egress proxy (GitHub, the model provider, npm, PyPI, crates.io) replaces the CIDR rule.
- **Kubernetes API by node endpoint:** policy matches after DNAT, so an allowance for the Service VIP (`10.43.0.1`) never matches; allow the node's `:6443` instead. The node IP lives only in `clusters/home/node/node.yaml`. API allowances go in `deploy/policies/base/kube-api-egress.yaml` with the label `homelab.gwkline.io/kube-api-egress: "true"`, and kustomize writes the IP in.
- **Work Docker by the node's pod-CIDR endpoint:** the guest's authenticated 2376/2377 endpoints bind the node's stable cni0 address (`cni-ip` in `clusters/home/node/node.yaml`), never the DHCP LAN address: the path is same-node only, so LAN identity flux (#561) cannot break the work runner's only daemon route, and nothing is exposed off-node. Its netpol allowance and the `work-docker-endpoint` ConfigMap take that value from the same replacement family; the ConfigMap is replaced after root composition and must be manually applied from that render. Same-node traffic can evade a pod NetworkPolicy, so the authenticated isolated guest also requires the dedicated host filter; namespace policy alone is not its boundary.
- **`agents` has a baseline, not default-deny:** most of its workloads need only in-cluster services and the internet, which the baseline covers. Interactive agents (hermes, t3code) and anything holding credentials for an internal target get a per-workload allowlist and are listed out of `agents-egress-default`.
