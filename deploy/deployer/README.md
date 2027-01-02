# deployer

Continuous delivery for this repo's workloads. A CronJob in `agents` runs [the Effect deployer](src/deploy.ts) every minute. The checked-in CronJobs run standalone Bun executables from the pinned [ops image](../../images/ops/Dockerfile): `/usr/local/lib/deployer/deploy` and `/usr/local/lib/deployer/rollback`.

## Each pass

A tick starts with `git ls-remote`, which does not count against the GitHub API limit, and compares HEAD with the last check, recorded in the `deployer.homelab/pass` annotation on `agents/deployer-rollback`. A full pass runs when HEAD or a rollback outcome changed, when the Work maintenance approval annotation changes or its window opens, and otherwise:

| Last check of this HEAD | Next full pass |
| --- | --- |
| Deployed HEAD successfully | after 10 minutes, to revert live drift and catch the desktop window |
| Failed, or HEAD was not yet deployable | every minute for HEAD's first 10 minutes, then every 3 |

Each full pass makes three anonymous API calls, out of 60 per hour per source IP. Once GitHub reports 30 or fewer left, full passes are at least 4 minutes apart. A tick that is not due exits without writing anything, and its Job fails if the last full pass did. To force a full pass, remove the record: `kubectl -n agents annotate configmap deployer-rollback deployer.homelab/pass-`.

1. **Pick a commit.** Clone `main`. List the last 100 runs of each of `ci`, `e2e`, and `release`. Pick the newest of the last 100 first-parent commits with green CI and a green newest E2E push or manual run, ordered by run ID and attempt number. Before checkout, verify that the candidate is the same as or descends from every recorded live workload revision. A lost check never moves a workload backward; use explicit rollback or a forward revert. For commits before the split, green CI proves publication. After the split, a pending, failed or cancelled attempt does not erase a listed success. If no success is visible, no commit qualifies, or a required read fails, apply nothing.
2. **Render.** Sparsely check out the target bases and their shared components at that commit. [`@homelab/apps-iac`](../../tools/apps-iac) reads typed objects from `kubectl kustomize` and keeps only the kinds in its [deployer boundary](../../tools/apps-iac/src/deployer-boundary.ts).
3. **Pin images.** Homelab `:latest` references become validated `repo@sha256:…` references from the SHA-specific digest map in the `ops` package. The release binds each built digest and copies unchanged digests from the release base. A later release on an ancestor cannot change that map. A missing or invalid map holds after the map cutover; only older commits use the historical `sha-<short>` tag lookup. The deployer does not verify signatures on resolved images; it relies on ClusterImagePolicy at admission. `:latest` is never read.
4. **Dry run.** `kubectl diff --server-side --field-manager=alchemy --force-conflicts` checks the pinned, decorated batch with server-side dry run before Alchemy changes anything. In particular, policy-controller rejects an unsigned digest. Any error prevents that batch from being applied. A Deployment or StatefulSet whose pinned manifest hashes the same as its live `deployer.homelab/hash` keeps its live `deployer.homelab/revision`, so a commit that does not change it writes nothing to it. If nothing differs, only objects with legacy deployer ownership need reconciliation.
5. **Reconcile.** Alchemy sends server-side apply patches directly to the Kubernetes API with `fieldManager=alchemy` and `force=true`. After a successful apply, any remaining `deployer` ownership is relinquished with an identity-only apply as that manager. Git-declared fields stay owned by `alchemy`; undeclared fields owned only by the old manager are pruned. Alchemy state is local to the pass under `/tmp/deployer/.alchemy/state`, with separate regular, desktop and Work T3 stages; removed declarations do not delete resources. The pod uses a temporary kubeconfig that references the mounted ServiceAccount token and CA without copying the token.
6. **Health.** A workload whose current revision and manifest hash were already confirmed (`deployer.homelab/synced-revision` and `synced-hash`) and whose replicas are all updated and ready is not waited on or patched. `kubectl rollout status --timeout=150s` runs in parallel on the other target Deployments and StatefulSets. One that isn't rolled out and ready fails the Job — except a Deployment the cluster has already marked `ProgressDeadlineExceeded` whose matching pods are still Pending and `Unschedulable` on a dead node (a local-path PersistentVolume with `volume node affinity conflict`, or only NotReady nodes matching): or a StatefulSet with a pod that the taint manager evicted and that is past its deletion time, because no kubelet is left to confirm the deletion, or one pinned by `kubernetes.io/hostname` whose Pending pod matches no node at all, because that node has not joined: the pass logs one `skip <namespace>/<workload>: <reason>` line and continues, leaving the last known-good history untouched. Such a rollout cannot finish until the node returns, so the wait would only time out. Pods that are merely slow — image pulls, crash loops, Pending pods short on CPU — still get the full 150s wait and still fail the Job.

Normal passes take 30–50s. The 210s Job deadline leaves room for a slow rollout without shortening its 150s wait. `Forbid` prevents overlap: if a pass is still running at the next tick, the controller can start that tick up to 20s late once the pass finishes; after that it skips the tick.

The personal `agents/t3code-desktop` StatefulSet is a separate batch. The deployer processes everything else first and submits desktop updates only from 03:00 inclusive to 06:00 exclusive in `America/New_York`, including daylight saving time. Outside that window the live desktop revision and sync history are left alone. The next in-window pass uses the newest eligible revision, not a queue of skipped releases. The window does not check for active T3 sessions or cover direct applies, manual rollbacks, or Kubernetes rescheduling.

The single-replica `work/statefulset/work-t3code` runs in its own batch after the regular and desktop batches. It compares the normalized live pod template to a server-side dry run of the pinned, selected manifest. An unchanged template skips apply and field-ownership retirement; a changed or unreadable live template needs an open, operator-approved window. The deployer and rollback worker share the same one-shot approval and explicit break-glass procedure. The pass record distinguishes `deferred`, `reconciled` and `healthy`; a failed startup never promotes rollout history. This does not infer session activity or gate direct Kubernetes mutations. See the [Work maintenance runbook](../../docs/runbook-work-t3code-maintenance.md).

For the [Hermes desktop cutover](../../docs/runbook-hermes-desktop-cutover.md), an operator can set `deployer.homelab/hermes-legacy-hold` on the live `agents/statefulset/hermes` to JSON with a nonblank `id` and `reason`. Any non-empty value excludes Hermes from regular deploys and blocks its Console rollback requests; malformed values also hold and log a warning. An absent or empty annotation leaves normal behavior unchanged, even at zero replicas. If the live StatefulSet cannot be read to check the hold, the deployer applies nothing. The same applies when the returned object is not the steady `apps/v1` StatefulSet `agents/hermes`: it needs a nonblank UID, no deletion timestamp, and annotations that are absent or a string map with valid Kubernetes keys. A key differing from the hold key only by case, or a Unicode replacement character anywhere in the metadata, also stops both workers. The deploy log and the failed rollback outcome name the failed rule and key, never annotation values. Deleting or recreating the rollback ConfigMap cannot release the hold; the ConfigMap only records `legacyHermes: "held"` after a full pass skips Hermes. To release, scale back to one replica and remove the StatefulSet annotation. Setting or clearing it does not bypass the normal pass interval; use the force-pass command above if needed.

The hold gates only the deployer and rollback CronJobs. It does not scale Hermes or protect it from direct or indirect applies. While held, do not delete or replace the StatefulSet or remove its hold annotation. **Do not run** `kubectl apply -k clusters/home`, `kubectl apply -k deploy/hermes/base`, `apps-iac` with deployer targets included, or any other apply that includes `agents/StatefulSet/hermes`. The rendered StatefulSet still declares `replicas: 1`.

The Console's Apps detail shows the Git revision that last changed each workload and when that rollout was confirmed. The deployer records the two most recent distinct healthy pod templates on the workload itself; a failed rollout does not replace the last known-good template. History starts after an updated deployer runs, and a workload recreated with a new identity starts with no history.

## Alerts

A failed pass fails its Job. The Job log says which step failed.

Release runs after successful main CI and uses that CI run's commit, not the current default-branch HEAD. It stages by digest and tags each image `sha-<short>` only after signing it. Every attempt writes a separate map at `ops:release-<full-sha>-<run-id>-<attempt>`. Deployment and inheritance read the map of the selected successful attempt, not one written by a later failed refresh. A push release reuses the same commit's map if a prior success is visible; otherwise it scopes against the latest successful release ancestor. The first map can inherit from green pre-cutover ancestor tags. A full rebuild, such as a weekly or manual release, records its newly published digests in its own attempt's map. If the Actions run list no longer shows a success, the deployer holds. The registry maps are not signed; a package writer can still repoint an attempt tag.

## Applied by hand

The deployer applies its own CronJobs and RBAC after that RBAC is already live. It does not receive `escalate` or `bind`, so it can only write Roles whose permissions it already holds. The first install of a new grant, and the first rollout onto an ops image that knows the new targets, cannot be done by the previously running deployer. After CI publishes that ops image, apply `deploy/deployer/base` once with the new digest. Later merges apply Namespaces, Knowledge ExternalSecrets, deployer RBAC and the [CLIProxyAPI hubs](../cliproxyapi/README.md#bootstrap). The agents Role limits hub Service, Ingress and claim writes to the two hub names. Desktop ConfigMaps and NetworkPolicies follow the personal desktop window.

A cluster admin still applies these by hand when they change:

- **The deployer itself**, only for that first image and RBAC install: `kubectl apply -k deploy/deployer/base`.
- **Backup alert provisioning**: `kubectl apply -k deploy/victoriametrics/base`.
- **Roles and RoleBindings in the app stack**, including the factory's: run from the repo root with Node 24 after `npm ci`. This selects those kinds across the stack, not just one base.

  ```sh
  KUBECONFIG=~/kubeconfig-homelab APPS_ONLY_KINDS=Role,RoleBinding npm run deploy -w @homelab/apps-iac
  ```

- **Anything else in a target base the deployer doesn't own** (Services, PVCs, ClusterRoles): apply the base, or use the same [app stack command](../../tools/apps-iac/README.md) with the relevant kinds. Leave `APPS_INCLUDE_DEPLOYER_TARGETS` unset to avoid overwriting deployer-owned objects.

Before applying the Bun cutover, wait for `ci` and `e2e` to be green on `main`, save the currently applied render, and record the actual ops image digest used by each CronJob's last successful pod. Apply the new image digest and commands together: the old image lacks the Bun executables, and the new image lacks the Node.js bundles. Suspend both CronJobs and let existing Jobs finish before applying the updated base; restore their prior suspension settings afterward.

To activate the Work gate, pin **both** CronJobs to the signed ops image built from green `main` with the gate (the existing pins do not pick up code changes), then follow the same suspend, drain and `kubectl apply -k deploy/deployer/base` procedure. An old binary on either CronJob would bypass the gate.

For the release split, run `KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/image-policy/base` from main before merging, and suspend both deployer CronJobs and let existing Jobs finish. The old deployer must not run while CI no longer waits on publishing. Once the split commit's release is green, pin both CronJobs to its signed ops digest, then run `KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/deployer/base` and restore their prior suspension settings. Applying the existing base without updating its ops pins does not install the new gate.

Before using the legacy Hermes hold, record the prior suspension settings of `agents/deployer` and `agents/deployer-rollback`, suspend both, and wait for their Jobs to finish. Stage both CronJobs from the `deploy/deployer/base` render with the verified signed ops image digest containing the hold and `spec.suspend: true` explicitly set on both. Review and apply the staged CronJobs, not the raw base: the raw apply can remove a previously declared suspension. Before restoring either schedule's prior setting, verify both live CronJobs still have `spec.suspend: true`, both point to the verified digest, and that `deployer` runs `/usr/local/lib/deployer/deploy` and `deployer-rollback` runs `/usr/local/lib/deployer/rollback`. Stop on any mismatch. Do not revert either CronJob to an older image while relying on the hold.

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

Revert the commit on `main`. The deployer rolls back once the revert's `ci`, `e2e`, and `release` are green. `kubectl rollout undo` lasts only until the next pass, unless the deployer is suspended.

To roll back the deployer itself, revert the cutover and merge the revert. A revert alone does not update the CronJobs. Suspend both and wait for running Jobs to finish; manually apply the saved prior render with the old CronJob image references set to the recorded prior ops digest, not `:latest`. Restore the prior suspension settings after verifying both CronJobs point at the restored render and image.

Console action operators can pause new runs from **Apps**, wait for any running sync to finish, then choose **Roll back app** on an eligible app's detail. This queues one request at a time in `agents/deployer-rollback`. A separate deployer CronJob checks the queue every minute, including while regular syncs are paused. It verifies the paused schedule, workload identity and previous good revision, then restores the recorded pod template and checks the rollout. Every answer that steers a later step must be the requested workload: `apps/v1` with the request's kind, namespace and name. The dry-run and write answers must also carry the UID read before the write. What a mismatch leaves behind depends on the stage:

| Stage that answers with another object | What has already happened | What the worker does |
| --- | --- | --- |
| Queue or deployer CronJob read | Nothing | Exits, or fails the request as not paused; the workload is not changed |
| Workload read, rendered manifest or dry-run answer | At most the dry run | Fails the request; the workload is not changed |
| Work approval claim | The approval is claimed in the queue | Stops before the Work write |
| Answer to the write itself | The restored template was sent | Fails the request as unverified; no wait, pod delete or history update |
| Workload read or pod list during StatefulSet pod recovery | The write, and any pods deleted earlier in the same recovery | Fails the request as unverified; no further pod delete, no history update |
| Last workload read, after the rollout check | The write, any recovery pod deletes and the rollout check | Fails the request as unverified; no history update |

"Unverified" means the outcome says the write was sent but its result could not be verified, so the workload, and for a StatefulSet its pods, may already have changed; check it before retrying. A rollback is recorded as applied only when every answer matched. Outcomes and logs for these stops name no object fields or annotation values.

The regular worker applies only manifests rendered from git, but it holds the answers it reads to the same rule. In both workers one rule decides: an answer in which `apiVersion`, kind, namespace or name is present with anything but the exact requested value is another object and stops, whichever other fields are missing. A `null`, a value that is not a string and a kind in another casing (`statefulset` for `StatefulSet`) all count as another value; only a field that is left out does not. An answer that leaves a field out is also refused wherever the object must be identified. The two exceptions keep their earlier meaning when every field that is present matches the request: a Work T3 read or dry-run answer that cannot be read still only makes Work need its approval, and a queue answer that cannot be read still only means there is no pass record.

A regular pass that gets past its first queue read writes its pass record to the queue ConfigMap as failed before it clones, and writes it again when the pass ends, so both writes appear in every row below but the first. A stop always fails the pass, but what still runs depends on where it happens:

| Answer that is another object | What has already happened | What still runs |
| --- | --- | --- |
| Queue read for the pass record | Nothing | Nothing; no pass record, clone, reconcile or patch |
| Workload read for the kept revision, regular batch | The first pass record, the clone and the live revision reads of the forward-only check | No diff or reconcile of any batch and no rollout check; only the closing pass record |
| Workload read for the kept revision, desktop batch | The above, and the regular batch was reconciled | The desktop batch is not reconciled. Work T3 is still tried, with its approval if it needs one. Workloads already reconciled get their rollout check and history patch |
| Work T3 read or dry-run answer | The regular and any desktop batch were reconciled | Work is not reconciled and the approval queue is not read. Workloads already reconciled get their rollout check and history patch |
| Approval queue read | As above, and Work was read and dry-run | Work is not reconciled and no approval is claimed. Workloads already reconciled get their rollout check and history patch |
| Work approval claim answer | As above, and the approval is claimed in the queue | Work is not reconciled. Workloads already reconciled get their rollout check and history patch |
| First workload read for the rollout history | Every batch was reconciled | That workload's rollout is not waited for and its history is not patched; other workloads' checks and patches still run |
| Workload read after the rollout wait | Every batch was reconciled and that workload's `rollout status` ran | That workload's history is not patched; other workloads' checks and patches still run |

It does not restore related objects or replica counts. Apps detail shows the latest request's pending, applied or failed outcome, and **Activity** records the audited request and revision. The Console and its executor are protected from Console actions. Resuming reapplies the latest green revision from `main`.

For StatefulSets, the worker replaces unready pods from the old revision when the controller would otherwise wait for them. It records the restored revision as good only after the rollout is healthy. Both rollback dry run and apply use `kubectl` with the same `fieldManager=alchemy` as regular sync, so resuming gives up fields owned by that manager that the latest Git version no longer declares. Kubernetes retains such a field if another manager still owns it.

To enable the controls after deployment, manually apply `deploy/deployer/base`, then the Console's `action-admission.yaml` and `action-rbac.yaml` with `kubectl apply -f` before enabling the controls. Apply admission before RBAC so the queue grant cannot be used to change outcomes.
