# App manifest stack

An [Alchemy v2](https://v2.alchemy.run) stack for the [home core set](../../docs/rebuild-runbook.md#36-core-set), after the operator bootstrap. TypeScript owns the composition, cross-base Docker endpoint replacement, image inputs and apply order. The existing kustomize bases still supply the object bodies, so the deployer and manual rebuild path keep working.

With Node 24 and kubectl installed, after `npm ci`:

```sh
KUBECONFIG=~/kubeconfig-homelab npm run plan -w @homelab/apps-iac
KUBECONFIG=~/kubeconfig-homelab npm run deploy -w @homelab/apps-iac
```

- **The deployer keeps its objects by default.** Alchemy does not apply any of the deployer's targeted kinds from those bases. Use the existing kustomize path to seed them on a normal rebuild.
- **`APPS_INCLUDE_DEPLOYER_TARGETS=true`** applies the full core set and adds the normally separate Knowledge base. Use it for an isolated clean rebuild or a planned ownership handoff, not against a running deployer: both field managers force conflicts. Do not repeat the opt-in apply once the deployer starts running.
- **`APPS_IMAGE_DIGESTS`** optionally takes a JSON object keyed by untagged image repository, with a CI-signed `repo@sha256:...` value for the same repository. Matching container and init-container images are pinned; unlisted images keep the base reference. This validates pin format, not signatures; admission still performs verification. An environment-only pin is not recorded in git for the registry retention tool.
- **Destroy retains applied objects.** State lives in `tools/apps-iac/.alchemy/`; a subsequent deploy forces re-apply on the specified kubeconfig even if state exists.
- **The Alchemy packages are betas, pinned exactly.** Move them together.

Run the render and deployer-boundary tests with `npm test -w @homelab/apps-iac`. They need kubectl but no Kubernetes cluster.
