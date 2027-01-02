# App manifest stack

An [Alchemy v2](https://v2.alchemy.run) stack for the [home core set](../../docs/rebuild-runbook.md#36-core-set), after the operator bootstrap. TypeScript owns the composition, cross-base Docker endpoint replacement, image inputs and apply order. The existing kustomize bases still support the deployer and manual rebuild path.

## N−1 scheduling analysis

`src/scheduling.ts` exports a read-only `analyzeClusterCapacity` function and `buildOptInSchedulingProfile`. The versioned JSON-compatible report is defined by `@homelab/domain/scheduling`. Neither function reads kubeconfig, calls Kubernetes or changes the base manifests.

Supply declared fleet intent and observed allocatable/reachability per logical host ID, plus explicit Kubernetes node Ready/cordon status, labels, taints and additional allocatable resources. The fleet values and Kubernetes data should be from the same snapshot. Supply a matching binding and PV node affinity for each local claim; an absent binding is not evidence that its data is portable.

- Use millicores for CPU, bytes for memory and ephemeral storage, and whole units for extended resources. Reserve only system/API/etcd overhead **not already deducted** from Kubernetes allocatable, plus explicit interactive spare capacity.
- Count each workload once: pass desired controllers, not also their managed Pods or old ReplicaSets. Supply DaemonSets as such; the analyzer charges them once per eligible machine. Put existing requests outside that modeled set in `otherPodRequests` on the host where they are already charged. Use explicit empty reservations when measured overhead is zero, and null when unknown.
- CronJobs do not consume continuous capacity; supply active or representative Jobs with their own catalog entries. Give each workload a policy entry, even if it has no host preference. Direct binding, required inter-pod constraints, unresolved claims and missing evidence can make a fit indeterminate.
- A witness fits all modeled demand together without preemption. It is not scheduler parity, actual replica spread, storage/API availability or ingress/backend readiness. The latter signals remain independent. A recovery witness may assume already-down hosts return, but never the excluded host or a cordoned/pending host. PDBs concern voluntary disruption only.

Manual activation: none for the report. For a separately approved rollout, use the profile builder to review hostname `ScheduleAnyway` spread and preferred anti-affinity for Console/actions, Knowledge and CoreDNS with the intended inputs. The profile does not change replicas or upgrade order; do not apply generated objects as part of this PR. To roll back an independently adopted profile, restore the prior pod-template scheduling fields through the deployment source; reverting this PR alone changes no live objects.

## Planning and deploying the app stack

The [typed Postgres manifests](../../deploy/postgres/manifests.ts) define the Cluster, backup PVC and the backup file's CronJobs and NetworkPolicy. The apps stack uses those bodies with Kustomize labels; `render-manifests` checks their committed YAML for drift. The CNPG operator remains in [bootstrap-iac](../bootstrap-iac).

With Node 24 and kubectl installed, after `bun install --frozen-lockfile`:

```sh
KUBECONFIG=~/kubeconfig-homelab npm run plan -w @homelab/apps-iac
KUBECONFIG=~/kubeconfig-homelab npm run deploy -w @homelab/apps-iac
```

- **The deployer keeps its objects by default.** This apps stack excludes the [deployer's targeted kinds](src/deployer-boundary.ts). Opt in to seed them during a clean rebuild.
- **`APPS_INCLUDE_DEPLOYER_TARGETS=true`** applies the full core set and adds the normally separate Knowledge base. Use it for an isolated clean rebuild, not against a running deployer: both paths use `fieldManager=alchemy` and force conflicts, so an opt-in apply could overwrite the CI-pinned deployer intent.
- **`APPS_INCLUDE_EXTRAS=true`** adds Photos, Executor, Email Triage, Chat Model, Kured and NAS Backup. It is off by default and independent of deployer ownership. Photos stays at its [zero-replica pilot boundary](../../deploy/photos/README.md); the stack does not add pilot credentials or access overlays. The `executor-auth` Secret is [created manually](../../deploy/executor/README.md#prerequisites), not declared by the stack.
- **`APPS_ONLY_KINDS`** limits plan and deploy to a comma-separated list of case-sensitive Kubernetes kinds, for example `Role,RoleBinding`. It narrows the selected modules and does not override deployer ownership. An unset or empty value leaves the kind filter off. Use it on an existing cluster where dependencies such as namespaces are already present.
- **`APPS_IMAGE_DIGESTS`** optionally takes a JSON object keyed by untagged image repository, with a CI-signed `repo@sha256:...` value for the same repository. Matching container and init-container images are pinned; unlisted images keep the base reference. This validates pin format, not signatures; admission still performs verification. An environment-only pin is not recorded in git for the registry retention tool.
- **Destroy retains applied objects.** State lives in `tools/apps-iac/.alchemy/`; a subsequent deploy forces re-apply on the specified kubeconfig even if state exists.
- **The Alchemy packages are betas, pinned exactly.** Move them together.

The [deployer](../../deploy/deployer) uses this workspace's typed rendering and digest pinning, then reconciles through its own `homelab-deployer` stack after a server-side diff. It keeps separate, ephemeral regular and desktop stage state below `/tmp/deployer/.alchemy/state`, retains objects, and uses the same `fieldManager=alchemy` as the kubectl-based rollback worker. It does not share this workspace's CLI stack state.

`npm run verify -w @homelab/apps-iac` needs Docker, kind, kubectl and Helm. It bootstraps a disposable Kind cluster, deploys this stack with `APPS_INCLUDE_DEPLOYER_TARGETS=true`, checks that every object exists and passes a server-side dry-run, deploys again with fresh state and deletes the cluster. Kind has no GPU, NAS or node host paths, so no rollout is checked. `BOOTSTRAP_KEEP=1` keeps the cluster.

Run the render and deployer-boundary tests with `npm test -w @homelab/apps-iac`. They need kubectl but no Kubernetes cluster.

## Deployer PostgresState spike

With Node 24, Docker, Kind and kubectl, after `bun install --frozen-lockfile`:

```sh
npm run verify:deployer-pg -w @homelab/apps-iac
```

The script creates a uniquely named Kind cluster with a scratch kubeconfig and starts an ephemeral PostgreSQL 17 Pod and Service. The host runs the deployer's real `reconcileManifests` against Kind, using a loopback-only port-forward on a random port. The fixture database uses trust authentication, has no persistent volume and is not configured from the environment. The script removes the forward and cluster when it exits.

- **Persistence and ownership:** A Deployment seeded via SSA as `deployer` keeps its UID, moves to `alchemy` ownership and loses its legacy managedFields entry. The resource is recorded in Postgres. Repeating the same reconcile with a fresh local state directory leaves the workload generation and saved resource unchanged.
- **Lock contention:** A separate SQL session takes the advisory lock for `homelab-deployer/regular`. A competing reconcile fails with the state-lock error without changing the Deployment or its state row. The next pass succeeds after the lock is released.
- **Rollback:** The spike dry-runs and applies a prior template as `alchemy` with force-conflicts, matching the rollback worker's SSA semantics. This changes live intent without changing the Postgres row. With the same desired inputs, the normal Alchemy plan treats the saved inputs as up to date and leaves the rollback in place; changing desired inputs triggers SSA again and updates the row. A Kubernetes diff alone is therefore not enough to make a persistent-state plan reapply unchanged inputs.

This does not change the running deployer's local-state default. The probe uses a zero-replica Deployment and does not run the CronJobs, validate ServiceAccount permissions or check rollout history, request handling or pod health. Before adopting persistent state, decide how resuming sync should reconcile live rollback drift and how the legacy-only subset should interact with full-stage state. The state lock serializes store users for a stack/stage; it does not protect out-of-band SSA such as the rollback worker. A CNPG rollout still needs a dedicated database and scoped role with the required state-table DDL/DML rights, TLS and secret delivery, a session-capable connection pool, and a migration and recovery plan. The spike exercises first-use schema creation and contention, not a lost database session or failover.
