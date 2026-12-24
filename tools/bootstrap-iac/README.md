# Operator bootstrap stack

An [Alchemy v2](https://v2.alchemy.run) stack for the operators a new cluster needs before [the core set](../../docs/rebuild-runbook.md): PriorityClasses, External Secrets Operator, policy-controller with its webhook hardening, CloudNativePG, the Tailscale operator with its ProxyClasses, and the operator NetworkPolicies. It applies the same kustomize bases, values files and chart versions as the runbook's commands, and waits where they wait.

With Node 24, kubectl and helm installed, after `npm ci`:

```sh
KUBECONFIG=~/kubeconfig-homelab npm run plan -w @homelab/bootstrap-iac
KUBECONFIG=~/kubeconfig-homelab npm run deploy -w @homelab/bootstrap-iac
```

`deploy` always forces: state lives in `tools/bootstrap-iac/.alchemy/` on the machine that ran it, and a rebuilt cluster must be applied in full whatever that file remembers.

- **Use it or helm on a cluster, not both.** Charts are rendered and server-side applied, so there is no Helm release for `helm upgrade` to find. Upgrade a cluster built this way by changing the pinned version and deploying again.
- **It has been exercised on empty clusters and on clusters it built,** not on one installed with the runbook's helm commands.
- **Nothing overlaps [the deployer](../../deploy/deployer/README.md).** A test fails if the stack and a deployer target ever share an object.
- **`alchemy destroy` leaves the operators in place.** Deleting a CRD would delete every object of its kind, databases included. An object dropped from a kustomize base also stays until removed by hand; an upgraded chart prunes its own.
- `alchemy` and `@alchemy.run/kubernetes` are betas, pinned exactly. Move them together.

## Verify

With Docker, kind, kubectl and helm, this builds a disposable Kind cluster from the stack, checks the operators, deploys again with a kubeconfig and fresh state, and deletes the cluster. CI runs it in the `e2e` workflow.

```sh
npm run verify -w @homelab/bootstrap-iac
```

`BOOTSTRAP_KEEP=1` keeps the cluster; `BOOTSTRAP_LOCAL_CLUSTER` names it.
