# Operator bootstrap stack

An [Alchemy v2](https://v2.alchemy.run) stack for the operators a new cluster needs before [the core set](../../docs/rebuild-runbook.md): PriorityClasses, External Secrets Operator, policy-controller with its webhook hardening, CloudNativePG, cert-manager and the Barman Cloud plugin, the Tailscale operator with its ProxyClasses and ingress ProxyGroup, and the operator NetworkPolicies. The ProxyGroup can start serving once the core set syncs the OAuth secret and the [tailnet policy is configured](../../deploy/tailscale/README.md#tailnet-policy-for-ha-ingress).

With Node 24, kubectl and helm installed, after `bun install --frozen-lockfile`:

```sh
KUBECONFIG=~/kubeconfig-homelab npm run plan -w @homelab/bootstrap-iac
KUBECONFIG=~/kubeconfig-homelab npm run deploy -w @homelab/bootstrap-iac
```

`deploy` always forces: state lives in `tools/bootstrap-iac/.alchemy/` on the machine that ran it, and a rebuilt cluster must be applied in full whatever that file remembers.

- **policy-controller is a Helm release,** installed with the runbook's `helm upgrade --install` and followed by the same Deployment spread patch and webhook hardening. Its webhook controller owns live fields that a forced server-side apply would take.
- **Everything else is server-side applied by Alchemy,** the Tailscale chart included, so `helm upgrade` finds no release for it. Upgrade a cluster built this way by changing the pinned version and deploying again.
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
