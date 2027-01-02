# Work T3 rollout maintenance

Work T3 is a single-replica StatefulSet. A pod-template change can replace the serving pod, including a change only to the pinned image digest. This gate covers the deployer and Console-queued rollback worker, not direct applies, manual restarts, node failures, or eviction. Kubernetes Ready is not evidence that users are idle.

## Activate the gate after merge

Do this as one operator cutover, **only in an approved maintenance window**. Merging the pin PR alone does not update either live CronJob, install classifier RBAC, or activate the gate: the deployer does not apply its own base.

1. **Preflight.** Gavin's read-only observations, to re-verify at cutover: both deployer CronJobs use the old `ops` image, Work T3 is Ready, the classifier is Ready, and the classifier's deployer RBAC is missing. Record each schedule's prior suspension setting and the image reference and runtime image ID of each worker's last successful Pod. Save the prior applied render for rollback. Inspect the `agents/deployer-rollback` ConfigMap for a queued rollback or an open, unused Work approval; resolve either with the operator before resuming so the first new pass cannot act on it unexpectedly. Wait for green CI and E2E on `main`. Verify the exact digest shared by both rendered CronJobs (not a tag) against the main release signer or the pre-cutover CI signer:

   ```sh
   cosign verify \
     --certificate-identity-regexp '^https://github\.com/gwkline/homelab/\.github/workflows/(ci|release)\.yaml@refs/heads/main$' \
     --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
     'ghcr.io/gwkline/homelab/ops@sha256:a1a197efc7b4e50e15be55b5c4912f4c9ba6a72904a179792082495efd8cba60'
   ```

2. **Suspend and drain both workers.** Set `spec.suspend: true` on `agents/deployer` and `agents/deployer-rollback` and wait for their existing Jobs to finish. Confirm both schedules are suspended and neither owns an active Job before changing the pins.
3. **Install and verify classifier RBAC first.** Select and apply only `Role/deployer` and `RoleBinding/deployer` in `email-agent` from [`deploy/deployer/base/rbac.yaml`](../deploy/deployer/base/rbac.yaml). Check that the binding names the `agents/deployer` ServiceAccount. Proceed only if all 12 checks return `yes`; on any denial or error, stop and leave both schedules suspended. [#1027](https://github.com/gwkline/homelab/pull/1027) puts the classifier Deployment, NetworkPolicies, and hashed ConfigMap in the regular batch; missing access makes the batch fail its dry run before applying anything. The classifier Service, Ingress, and PVCs stay manually managed.

   ```sh
   (
     while IFS=' ' read -r resource verb; do
       KUBECONFIG=~/kubeconfig-homelab kubectl auth can-i "$verb" "$resource" \
         --as=system:serviceaccount:agents:deployer -n email-agent || exit 1
     done <<'EOF'
   deployments.apps get
   deployments.apps list
   deployments.apps watch
   deployments.apps create
   deployments.apps patch
   pods list
   configmaps get
   configmaps create
   configmaps patch
   networkpolicies.networking.k8s.io get
   networkpolicies.networking.k8s.io create
   networkpolicies.networking.k8s.io patch
   EOF
   )
   ```

4. **Apply both pins without resuming either schedule.** Stage the two CronJobs from the merged `deploy/deployer/base` Kustomize render with `spec.suspend: true` explicitly set on both in the staged manifests. Review and apply the staged CronJobs. Verify both live definitions still have `spec.suspend: true`, that both point to the verified digest, and that `deployer` runs `/usr/local/lib/deployer/deploy` and `deployer-rollback` runs `/usr/local/lib/deployer/rollback`. Only then restore each schedule's prior suspension setting.
5. **Verify the cutover.** Check the images used by the first new Jobs from both CronJobs and their outcomes when they run. Confirm regular-batch success and that the classifier rollout is Ready and `/readyz` succeeds (gateway `/healthz` is not enough). [#1028](https://github.com/gwkline/homelab/pull/1028) skips the rollout wait for an unschedulable StatefulSet pinned to a hostname absent from the cluster, not for a registered node that is `NotReady` or `Unknown`. This is not proof of a recovery drill. For the [#1031](https://github.com/gwkline/homelab/pull/1031) Work gate, inspect the pass without forcing a rollout: an unchanged template does not consume approval and a changed template outside an approved window defers. Do not manufacture a change to test deferral. For a separately authorized Work rollout, use a fresh one-shot approval ID and complete [the validation below](#validate-and-recover): Kubernetes Ready, HTTP 200 on `/` and `/.well-known/t3/environment`, and an existing paired-client reconnect.
6. **If the deployer cutover fails, roll back both workers.** Re-suspend and drain both schedules. Apply the saved prior render with the recorded prior image digests and both schedules explicitly suspended. Verify the restored images and commands before restoring prior suspension settings. A Git revert alone does not update the live CronJobs. Restoring the old workers removes the Work gate; coordinate with Work T3 users before resuming them.

## Schedule a rollout

1. Confirm the interruption is acceptable with the people using Work T3. Check which commit is eligible for deployment and which signed, pinned image it will use. The next pass picks the latest eligible manifests and images at the time it runs, not a release queued when the window was opened.
2. With the intended homelab kubeconfig, annotate the rollback queue using a new approval ID and planned UTC timestamps (these example values are placeholders). Use a start-inclusive, end-exclusive interval of at most four hours. Choose enough time for boot, validation and a separate rollback approval if needed.

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents annotate configmap deployer-rollback --overwrite \
     'deployer.homelab/work-t3code-maintenance-window={"id":"replace-with-a-new-unique-id","startsAt":"2030-01-15T09:00:00Z","expiresAt":"2030-01-15T09:30:00Z"}'
   ```

3. The pass rechecks when the annotation changes or the window opens. An unchanged template does not consume approval. A changed or unreadable live template needs an open window and a successful server dry run. The deployer records the ID in `deployer.homelab/work-t3code-maintenance-consumed` **before** attempting the apply; a failure still spends it. Do not edit this ledger or reuse a prior ID. A pass marked `deferred` has not applied the Work change; `reconciled` is not proof of readiness; `healthy` means the Kubernetes rollout was confirmed.
4. Revoke any unused approval at the end of the planned work. Revocation does not cancel a rollout whose apply already started.

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents annotate configmap deployer-rollback deployer.homelab/work-t3code-maintenance-window-
   ```

## Explicit break-glass

For an urgent outage, an authorized operator can use the same annotation with a new ID, `"breakGlass":true`, a brief non-sensitive `"reason"`, and a UTC interval no longer than one hour. It still requires an explicit open window and spends the ID once. It does not bypass dry-run admission or record an unready rollout as healthy.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents annotate configmap deployer-rollback --overwrite \
  'deployer.homelab/work-t3code-maintenance-window={"id":"replace-with-a-new-unique-id","startsAt":"2030-01-15T09:00:00Z","expiresAt":"2030-01-15T09:30:00Z","breakGlass":true,"reason":"Urgent service recovery"}'
```

## Validate and recover

Allow roughly one minute for a cold image pull, then time for startup probe retries. The deployer waits up to 150 seconds for rollout status. Where supported, use the node's usual runtime tooling to pre-pull the exact signed digest without changing the running pod, after verifying node disk headroom. Do not loosen probes, hardening, or storage guards to shorten a window.

In a future approved validation window, confirm all of the following:

- `KUBECONFIG=~/kubeconfig-homelab kubectl -n work rollout status statefulset/work-t3code --timeout=150s` succeeds and the replacement pod reports Kubernetes Ready.
- From an authorized tailnet client, HTTPS `/` and `/.well-known/t3/environment` on the Work T3 endpoint each return HTTP 200.
- An existing paired client reconnects without re-pairing. Keep endpoint names and any evidence with private data out of public artifacts.

If the check fails, do not mark the rollout as restored. For a Console rollback, pause the regular deployer and wait for it to become idle as described in [the deployer rollback procedure](../deploy/deployer/README.md#rollback). Open a **new** approved window or break-glass approval before requesting rollback to the previous recorded healthy template. An unapproved request fails without applying the rollback. If a resumed rollback needs to delete an old unready pod, open a new approval for that mutation as well. Re-run the validation checklist against the restored version. A Git revert also needs approval to change the template; plan separately for what the deployer will converge to before resuming its schedule.
