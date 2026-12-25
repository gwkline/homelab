# App manifest stack

An [Alchemy v2](https://v2.alchemy.run) stack for the [home core set](../../docs/rebuild-runbook.md#36-core-set), after the operator bootstrap. TypeScript owns the composition, cross-base Docker endpoint replacement, image inputs and apply order. The existing kustomize bases still support the deployer and manual rebuild path.

The [typed Postgres manifests](../../deploy/postgres/manifests.ts) define the Cluster, backup PVC and the backup file's CronJobs and NetworkPolicy. The apps stack uses those bodies with Kustomize labels; `render-manifests` checks their committed YAML for drift. The CNPG operator remains in [bootstrap-iac](../bootstrap-iac).

With Node 24 and kubectl installed, after `npm ci`:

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
