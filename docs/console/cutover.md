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
- `scripts/panel-e2e-smoke.sh` — the old smoke, retired with the panel.

## What this changes in the task list

SP-23 builds `deploy/console/base/**` fresh (owns updated: `apps/console/Dockerfile` `deploy/console/base/**`), with the console ServiceAccount's read-only RBAC and the namespaced log Roles for `agents` and `sandbox`. DL-01 removes `deploy/panel/**`, the panel image, and rewrites every reference above in one cutover commit.
