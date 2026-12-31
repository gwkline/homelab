# deployer

Continuous delivery for this repo's workloads. A CronJob in `agents` runs [the Effect deployer](src/deploy.ts) every minute. The checked-in CronJobs run standalone Bun executables from the pinned [ops image](../../images/ops/Dockerfile): `/usr/local/lib/deployer/deploy` and `/usr/local/lib/deployer/rollback`.

## Each pass

A tick starts with `git ls-remote`, which does not count against the GitHub API limit, and compares HEAD with the last check, recorded in the `deployer.homelab/pass` annotation on `agents/deployer-rollback`. A full pass runs when HEAD or a rollback outcome changed, and otherwise:

| Last check of this HEAD | Next full pass |
| --- | --- |
| Deployed HEAD successfully | after 10 minutes, to revert live drift and catch the desktop window |
| Failed, or HEAD was not yet deployable | every minute for HEAD's first 10 minutes, then every 3 |

Each full pass makes two anonymous API calls, out of 60 per hour per source IP. Once GitHub reports 30 or fewer left, full passes are at least 3 minutes apart. A tick that is not due exits without writing anything, and its Job fails if the last full pass did. To force a full pass, remove the record: `kubectl -n agents annotate configmap deployer-rollback deployer.homelab/pass-`.

1. **Pick a commit.** Clone `main`. Two anonymous GitHub API calls list the last 100 `ci` runs and last 100 `e2e` runs on `main`. The deployer picks the newest of the last 100 first-parent commits with a successful `ci` run and a successful newest `e2e` push or manual run. A push to `main` can report an `e2e` result even if no Kind job needs to run; a manual run runs all three jobs. A pending, failed, cancelled or missing `e2e` run does not qualify. The log shows both run states for HEAD and the selected commit. If no commit qualifies, or either API request or response fails, the deployer applies nothing and the Job fails.
2. **Render.** Sparsely check out the target bases and their shared components at that commit. [`@homelab/apps-iac`](../../tools/apps-iac) reads typed objects from `kubectl kustomize` and keeps only the kinds in its [deployer boundary](../../tools/apps-iac/src/deployer-boundary.ts).
3. **Pin images.** Homelab `:latest` references in workload containers, init containers, and factory profiles become validated `repo@sha256:…` references. The digest comes from the `sha-<short>` tag of the newest commit with green `ci`, at or before the deployed one, that rebuilt the image. This lookup includes commits that E2E blocked from deployment: CI rebuilds an image only when its inputs changed since the last green CI run. `:latest` is never read, because a red run or a re-run can move it.
4. **Dry run.** `kubectl diff --server-side --field-manager=alchemy --force-conflicts` checks the pinned, decorated batch with server-side dry run before Alchemy changes anything. In particular, policy-controller rejects an unsigned digest. Any error prevents that batch from being applied. A Deployment or StatefulSet whose pinned manifest hashes the same as its live `deployer.homelab/hash` keeps its live `deployer.homelab/revision`, so a commit that does not change it writes nothing to it. If nothing differs, only objects with legacy deployer ownership need reconciliation.
5. **Reconcile.** Alchemy sends server-side apply patches directly to the Kubernetes API with `fieldManager=alchemy` and `force=true`. After a successful apply, any remaining `deployer` ownership is relinquished with an identity-only apply as that manager. Git-declared fields stay owned by `alchemy`; undeclared fields owned only by the old manager are pruned. Alchemy state is local to the pass under `/tmp/deployer/.alchemy/state`, with separate regular and desktop stages; removed declarations do not delete resources. The pod uses a temporary kubeconfig that references the mounted ServiceAccount token and CA without copying the token.
6. **Health.** A workload whose current revision and manifest hash were already confirmed (`deployer.homelab/synced-revision` and `synced-hash`) and whose replicas are all updated and ready is not waited on or patched. `kubectl rollout status --timeout=150s` runs in parallel on the other target Deployments and StatefulSets. One that isn't rolled out and ready fails the Job — except a Deployment the cluster has already marked `ProgressDeadlineExceeded` whose matching pods are still Pending and `Unschedulable` on a dead node (a local-path PersistentVolume with `volume node affinity conflict`, or only NotReady nodes matching): or a StatefulSet with a pod that the taint manager evicted and that is past its deletion time, because no kubelet is left to confirm the deletion: the pass logs one `skip <namespace>/<workload>: <reason>` line and continues, leaving the last known-good history untouched. Such a rollout cannot finish until the node returns, so the wait would only time out. Pods that are merely slow — image pulls, crash loops, Pending pods short on CPU — still get the full 150s wait and still fail the Job.

Normal passes take 30–50s. The 210s Job deadline leaves room for a slow rollout without shortening its 150s wait. `Forbid` prevents overlap: if a pass is still running at the next tick, the controller can start that tick up to 20s late once the pass finishes; after that it skips the tick.

The personal `agents/t3code-desktop` StatefulSet is a separate batch. The deployer processes everything else first and submits desktop updates only from 03:00 inclusive to 06:00 exclusive in `America/New_York`, including daylight saving time. Outside that window the live desktop revision and sync history are left alone. The next in-window pass uses the newest eligible revision, not a queue of skipped releases. The window does not check for active T3 sessions or cover direct applies, manual rollbacks, or Kubernetes rescheduling.

The Console's Apps detail shows the Git revision that last changed each workload and when that rollout was confirmed. The deployer records the two most recent distinct healthy pod templates on the workload itself; a failed rollout does not replace the last known-good template. History starts after an updated deployer runs, and a workload recreated with a new identity starts with no history.

The live `agents/statefulset/hermes` opts in to a hold via the `deployer.homelab/hermes-legacy-hold` annotation. Its value is JSON with nonblank `id` and `reason` strings. Any nonempty value, even malformed JSON, excludes Hermes from regular deploys and blocks its rollback requests. An absent or empty annotation leaves normal behavior unchanged, even at zero replicas. If the deployer cannot read the StatefulSet to verify the hold, it applies nothing. Unlike #1183, this backport also rejects a returned object unless its kind, namespace, and name match and it has a nonblank UID. The pass record reports `legacyHermes: "held"` when Hermes is excluded; the rollback ConfigMap does not control the hold.

The hold does not scale Hermes or protect it from direct applies. While held, do not delete or replace the StatefulSet or apply manifests that include it: this includes `clusters/home`, `deploy/hermes/base`, and the app stack with deployer targets enabled. Both workers must use the hold-aware image before an operator relies on the hold.

### Operator build for the pinned backport

**Activation is blocked.** An operator-key signature on this `ops` image will be rejected by the cluster's current admission policy. It trusts only the allowlisted `main` workflow identities. How this backport gets admitted is an open owner decision; do not install it or change or bypass admission.

This branch is based on `944bc1dd049cc79933b5fe01e771b97438b1be4d`, not for merge into `main`. The old `ops` digest, `sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7`, identifies that SHA in its Cosign workflow certificate and OCI BuildKit provenance. Gavin verified it with Cosign. A PR validation build does not publish or sign an image.

To produce a review artifact, the operator verifies the exact reviewed commit and diffs it against the pin, checking that the seven deployer targets, Dockerfile, RBAC, and workflows are unchanged. From a clean checkout of the reviewed commit, use Buildx with the BuildKit image pinned in the baseline CI, `--platform linux/amd64 --file images/ops/Dockerfile --provenance=mode=max`, and the repository root as context. Record the reviewed SHA, resolved inputs and result digest; `apk add` uses a moving package repository, so the unchanged Dockerfile alone does not guarantee byte-for-byte reproducibility. Verify the build provenance names the reviewed SHA, not the old baseline SHA. The operator can publish a review artifact to an approved location, sign its immutable digest with their own Cosign key, and verify it with the corresponding trusted public key. This is not admission verification or permission to activate the image.

Compared with newer workers, this baseline has no rollout exception for an absent pinned node: that rollout can time out and fail the pass. It also has no Work T3 maintenance gate: deploy or rollback can change Work T3 without an approved window.

### Hold and release procedure (only after activation is approved)

The deployer reads the hold once before diff and reconcile; the rollback worker checks it before preparing the rollback. Setting or clearing it after a worker's check does not stop or change that in-flight operation. Suspend and drain **both** workers before setting or clearing the hold, and keep them suspended until readback is complete.

1. Record the existing suspension settings for `agents/deployer` and `agents/deployer-rollback`. Suspend both and wait for all their active Jobs to finish.
2. If updating the workers, stage only the two CronJobs from the `deploy/deployer/base` render. Replace each inline container image pin with the same verified, admission-approved `ops@sha256:…` digest and set `spec.suspend: true` explicitly on each. Review and apply the staged CronJobs, not the raw base: the raw render retains the older digest and omits suspension.
3. Before resuming either worker, read back both CronJobs. Verify explicit `spec.suspend: true`, the approved digest on both, and commands `/usr/local/lib/deployer/deploy` and `/usr/local/lib/deployer/rollback` respectively. Stop on any mismatch or pending Hermes rollback.
4. While both are suspended and drained, set the hold on the live StatefulSet and read back its exact value before scaling down. To release, restore the intended replica count first, remove the hold, and read back the replica count and annotation absence. Restore the prior suspension settings only after these checks. On the next due full pass, confirm the held StatefulSet was excluded, or that a released StatefulSet reconciles normally.

## Alerts

A failed pass fails its Job. The Job log says which step failed.

CI pushes each image by digest and tags it `sha-<short>` only after signing it, so a run that fails midway leaves no tag on an unsigned image.

The deployer does not query a release workflow. When publishing moves out of CI, the split must preserve the same-commit `sha-<short>` tags and ensure successful publication (including provenance) before a commit with changed images becomes eligible for deployment. Today the `ci` workflow supplies that guarantee by waiting on `publish`. If the split makes it possible for CI and E2E to both go green before publishing completes, the deployer can select the new manifests with older image tags; the split must preserve the publication gate before removing it from CI.

## Applied by hand

The deployer writes no RBAC. Writing Roles needs `escalate`/`bind`, which would make it admin of `sandbox`. After merging a change to any of these, a cluster admin applies it:

- **The deployer itself** (both CronJobs and their RBAC): `kubectl apply -k deploy/deployer/base`.
- **Backup alert provisioning**: `kubectl apply -k deploy/victoriametrics/base`.
- **Roles and RoleBindings in the app stack**, including the factory's: run from the repo root with Node 24 after `npm ci`. This selects those kinds across the stack, not just one base.

  ```sh
  KUBECONFIG=~/kubeconfig-homelab APPS_ONLY_KINDS=Role,RoleBinding npm run deploy -w @homelab/apps-iac
  ```

- **Anything else in a target base the deployer doesn't own** (Services, PVCs, ClusterRoles): apply the base, or use the same [app stack command](../../tools/apps-iac/README.md) with the relevant kinds. Leave `APPS_INCLUDE_DEPLOYER_TARGETS` unset to avoid overwriting deployer-owned objects.

Before applying the Bun cutover, wait for `ci` and `e2e` to be green on `main`, save the currently applied render, and record the actual ops image digest used by each CronJob's last successful pod. Apply the new image digest and commands together: the old image lacks the Bun executables, and the new image lacks the Node.js bundles. Suspend both CronJobs and let existing Jobs finish before applying the updated base; restore their prior suspension settings afterward.

## Kill switch

Stop the deployer first, so nothing re-applies mid-incident, then the loops:

```sh
kubectl -n agents patch cronjob deployer -p '{"spec":{"suspend":true}}'
kubectl -n agents delete pod -l app=deployer   # stops a pass already running
for cj in $(kubectl -n sandbox get cronjobs -o name); do
  kubectl -n sandbox patch "$cj" -p '{"spec":{"suspend":true}}'
done
```

Undo with `"suspend":false`. Resume the deployer first, so a fix merged during the incident lands before the loops restart. The deployer never touches `suspend`, so the loops stay suspended across its passes.

## Rollback

Revert the commit on `main`. The deployer rolls back once the revert's `ci` and `e2e` are green. `kubectl rollout undo` lasts only until the next pass, unless the deployer is suspended.

To roll back the deployer itself, revert the cutover and merge the revert. A revert alone does not update the CronJobs. Suspend both and wait for running Jobs to finish; manually apply the saved prior render with the old CronJob image references set to the recorded prior ops digest, not `:latest`. Restore the prior suspension settings after verifying both CronJobs point at the restored render and image.

Console action operators can pause new runs from **Apps**, wait for any running sync to finish, then choose **Roll back app** on an eligible app's detail. This queues one request at a time in `agents/deployer-rollback`. A separate deployer CronJob checks the queue every minute, including while regular syncs are paused. It verifies the paused schedule, workload identity and previous good revision, then restores the recorded pod template and checks the rollout. It does not restore related objects or replica counts. Apps detail shows the latest request's pending, applied or failed outcome, and **Activity** records the audited request and revision. The Console and its executor are protected from Console actions. Resuming reapplies the latest green revision from `main`.

For StatefulSets, the worker replaces unready pods from the old revision when the controller would otherwise wait for them. It records the restored revision as good only after the rollout is healthy. Both rollback dry run and apply use `kubectl` with the same `fieldManager=alchemy` as regular sync, so resuming gives up fields owned by that manager that the latest Git version no longer declares. Kubernetes retains such a field if another manager still owns it.

To enable the controls after deployment, manually apply `deploy/deployer/base`, then the Console's `action-admission.yaml` and `action-rbac.yaml` with `kubectl apply -f` before enabling the controls. Apply admission before RBAC so the queue grant cannot be used to change outcomes.
