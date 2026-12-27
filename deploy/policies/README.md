# Cluster policies

## Sandbox Job admission

The native `sandbox-job-admission` policy checks the Pod template when a `batch/v1` Job is created in `sandbox` or an update changes its Pod template. Other namespaces and the Job status subresource are unaffected. The sandbox's restricted Pod Security and Sigstore image admission still apply independently.

- No host PID, IPC, networking, ports or hostPath. No privileged containers or privilege escalation, including init containers; there is no DinD exception.
- Only the default ServiceAccount may be used. Set `automountServiceAccountToken: false`; explicit token projections are forbidden.
- Use only emptyDir, configMap, downwardAPI, projected or secret volumes. Projected sources may only be configMap, downwardAPI or secret. Mount any volume containing a Secret read-only.
- All containers, including init containers, must use a SHA-256 digest-pinned image from `ghcr.io/gwkline/homelab/` and set positive CPU and memory limits at or below 4 CPUs and 8 GiB per container.

For break-glass, an operator can submit a Job using the existing `system:masters` admin credential. An ordinary `cluster-admin` RBAC binding does not grant this exemption. Do not grant this group or permission to impersonate it to agent ServiceAccounts. This only bypasses the Job policy; it does not bypass Pod Security, image admission or other controls.

After merging, an operator must apply the policy from up-to-date `main`; the deployer does not reconcile these admission resources:

```sh
kubectl --kubeconfig ~/kubeconfig-homelab apply -k deploy/policies/base
```

The full `clusters/home` apply includes the same policy. Existing Jobs are not retroactively validated; updates that leave the template unchanged, such as removing finalizers during cleanup, are not checked.
