# Cutover plan

Status: **DECIDED — Gavin's answers recorded 10 Dec 2026** (below); the plan is now fact, not proposal.

## The decisions (his words, recorded)

1. **Build as `apps/console`, replace `apps/panel` at delivery: YES.**
2. **Keep the `panel` deploy name: NO.** The new app deploys under its own name, `console`:
   - New manifests in `deploy/console/base/**` (Deployment, Service, ServiceAccount, RBAC, NetworkPolicy, probes, the tailnet ingress), image name `console`, wired into the same kustomize and Flux/CI paths the other apps use, and into the image build matrix and image policy.
   - RBAC is written fresh for the `console` ServiceAccount: read-only, no Secrets, nothing privileged, no exposure beyond the tailnet. Same security model as the panel; no permission is copied that the console does not use.
   - `deploy/panel/**` and the panel image are removed in the DL-01 cutover commit, not before. Until then both exist in the repo.
   - Every task whose owns or done-when names `deploy/panel/base` is updated in the task list, and every reference to the `panel` Service by name is listed below when DL-01 rewrites it.
   - The PR description lists every manual apply and the order: what creates `console`, how to verify it, what removes `panel` afterwards. Nothing is applied to the live cluster by this rebuild.
3. **Pod logs: delegated to the reviewer.** The console reads pod logs only in `agents` and `sandbox`, through namespaced Roles, never a ClusterRole. Other namespaces get logs through Loki, which the console already queries; any page offering logs outside those two namespaces uses the Loki path and says so.

## What references `panel` by name (the DL-01 rewrite list)

Found in the repo at decision time; DL-01 rewrites each and this list is part of that commit:

- `deploy/loki/base/alloy.yaml` — the scraper's targets.
- `deploy/factory/base/orchestrator-cronjob.yaml`, `security-cronjob.yaml` — NetworkPolicy peers.
- `deploy/knowledge/base/netpol-knowledge.yaml` — NetworkPolicy peer.
- `deploy/executor/base/service.yaml`, `netpol.yaml` — the executor's OpenAPI source URL and NetworkPolicy peers.
- `deploy/grafana/base/provisioning/alerting/rules.yaml` — alert annotations.
- `deploy/policies/base/priorityclasses.yaml`, `kube-api-egress.yaml` — namespace lists.
- `deploy/namespaces/base/namespaces.yaml` — labels.
- `apps/factory/worker/prepare.ts`, `brief.ts`, `apps/factory/security/entrypoint.ts` — the factory's OpenAPI source and checks.
- `docs/panel-e2e.md`, `README.md`'s panel section — the e2e map (updated by PN-10 to describe both surfaces; DL-01 closes the old surface's story).
- `scripts/panel-e2e-smoke.sh` — the existing Panel e2e driver, extended with the Console coexistence trial and eventually retired with Panel.

## What this changes in the task list

SP-23 builds `deploy/console/base/**` fresh (owns updated: `apps/console/Dockerfile` `deploy/console/base/**`), with the console ServiceAccount's read-only RBAC and the namespaced log Roles for `agents` and `sandbox`. DL-01 removes `deploy/panel/**`, the panel image, and rewrites every reference above in one cutover commit.

## Private side-by-side trial

Until DL-01, operators can opt in to a private Console trial while Panel remains the supported surface. This trial is not a production cutover: the Console base is not registered in the home root or deployer, and no live cluster was changed by the coexistence CI job. Keep Panel in place and keep it responsible for writes, Executor integration, and operational stats. Console is a read-only Machines view for this trial.

Before applying the Console base, create the 1Password item at remote key `console-auth/users` with the allowlisted login pair format `operator-name=tailnet-login` (one pair per line). The ExternalSecret creates `console-auth` in `agents`; verify it is Ready and contains the `users` key without printing Secret data. If that item or the allowlist is absent, Console refuses all browser WebSocket reads. Use an operator-reviewed signed image digest matching the cluster image policy for any cluster trial; do not deploy the mutable `:latest` tag.

The trial overlay at `deploy/console/trial` is deliberately not registered in `clusters/home` or the deployer. Its image digest is an obvious sentinel and must be replaced with the signed digest approved for the cluster before it can be applied. Render and review the resulting resources first:

```sh
kubectl kustomize deploy/console/trial
kubectl kustomize deploy/console/trial/egress-opt-in
```

The second overlay is a paired manual change. `agents-egress-default` admits broad egress for ordinary `agents` workloads; NetworkPolicies are additive, so the Console's own DNS, API, and VictoriaMetrics rules do not narrow that baseline by themselves. The opt-in variant adds `console` to the baseline selector's `NotIn` list so the Console-specific egress rules take effect. It also adds an ingress policy in `agents`, where VictoriaMetrics runs, that admits only Console pods in `agents` on TCP 8428. Both changes are included only when this manual opt-in overlay is applied. Review both rendered outputs, then apply the shared-policy variant before the Console:

```sh
kubectl apply -k deploy/console/trial/egress-opt-in
kubectl apply -k deploy/console/trial
kubectl -n agents rollout status deployment/console
```

The standalone trial uses the `clusters/home/node` component to replace the Console API rule's node address with the authoritative value in `clusters/home/node/node.yaml`. The rule also allows Service IP `10.43.0.1/32`: kube-router evaluates the API connection after DNAT, so the node endpoint must be allowed. The Console ingress policy admits only the dedicated Tailscale proxy labeled for the `console` Ingress on port 8788; applying the base or trial overlay does not register an Ingress beyond that named resource.

Open the Console through its dedicated Tailscale Ingress and confirm the caller login is allowlisted. The Console requires the Tailscale proxy to replace client-supplied identity headers and enforce the ingress NetworkPolicy. CI injects a synthetic `tailscale-user-login` header over a local port-forward with same-origin browser requests; it verifies the application handshake gate, not Tailscale header stripping or live NetworkPolicy enforcement. CI also points metrics at an unreachable loopback endpoint. Metrics values, proxy policy, and production access policy are not proved by this smoke.

To roll the trial back, remove the Console resources first, delete the trial-only VictoriaMetrics ingress policy, then restore the canonical shared agents policy. The latter reapplies the network-policy baseline from its source file; do not delete the opt-in overlay, since that would delete the shared policy instead of restoring it.

```sh
kubectl delete -k deploy/console/trial
kubectl delete -f deploy/console/trial/egress-opt-in/victoriametrics-ingress-console.yaml --ignore-not-found
kubectl apply -f deploy/policies/base/networkpolicy.yaml
```

Then remove the corresponding 1Password item when no longer needed. Panel remains available throughout. Do not remove or replace Panel as part of this private trial; the eventual cutover is a separately reviewed DL-01 change with an explicit manual-apply order. The signed digest, secret readiness, Tailscale header replacement, NetworkPolicy enforcement, live metrics values, and production access policy require operator verification; CI proves only the app handshake and fixture boundary behavior.
