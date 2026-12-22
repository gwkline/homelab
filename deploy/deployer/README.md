# deployer

Continuous delivery for this repo's workloads. A CronJob in `agents` runs [deploy.sh](base/deploy.sh) every 3 minutes on the `ops` image ([images/ops](../../images/ops/Dockerfile)). The script is mounted from the `deployer-script` ConfigMap, which kustomize generates from `base/`.

## Each pass

1. **Pick a commit.** Clone `main`. Two anonymous GitHub API calls list the last 100 `ci` runs and last 100 `e2e` runs on `main`: 40 scheduled calls per hour, leaving 20 of the 60-per-hour source IP limit for other traffic. The deployer picks the newest of the last 100 first-parent commits with a successful `ci` run and a successful newest `e2e` push or manual run. A push to `main` can report an `e2e` result even if no Kind job needs to run; a manual run runs all three jobs. A pending, failed, cancelled or missing `e2e` run does not qualify. The log shows both run states for HEAD and the selected commit. If no commit qualifies, or either API request or response fails, the deployer applies nothing and the Job fails.
2. **Render.** Sparsely check out the target bases and their shared components at that commit, then run `kubectl kustomize` on each target and keep only the kinds the deployer owns (the `targets` list in `deploy.sh`).
3. **Pin images.** Every `ghcr.io/gwkline/homelab/<image>:latest` becomes a digest. The digest comes from the `sha-<short>` tag of the newest commit with green `ci`, at or before the deployed one, that rebuilt the image. This lookup includes commits that E2E blocked from deployment: CI rebuilds an image only when its inputs changed since the last green CI run. `:latest` is never read, because a red run or a re-run can move it.
4. **Dry run.** `kubectl diff --server-side` is the apply run as a server-side dry run, so admission checks every object first. In particular, policy-controller rejects an unsigned digest. Any error stops the pass before anything changes. If nothing differs, nothing is applied.
5. **Apply.** `kubectl apply --server-side --field-manager=deployer --force-conflicts`. Fields the manifests set follow git. Fields they leave out keep their live values. That is why no manifest sets `suspend`: an operator's suspend survives.
6. **Health.** `kubectl rollout status --timeout=150s` runs in parallel on the target Deployments and StatefulSets. One that isn't rolled out and ready fails the Job.

Normal passes take 30–50s. The 210s Job deadline leaves room for a slow rollout without shortening its 150s wait. `Forbid` prevents overlap: if a pass is still running at the next tick, the controller can start that tick up to 20s late once the pass finishes; after that it skips the tick.

The Console's Apps detail shows each workload's applied Git revision and its last successful sync. The deployer records the two most recent distinct healthy pod templates on the workload itself; a failed rollout does not replace the last known-good template. History starts after an updated deployer runs, and a workload recreated with a new identity starts with no history.

## Alerts

A failed pass fails its Job. The Grafana rule `CronJob has not succeeded in two intervals` (`deploy/grafana/base/provisioning/alerting/rules.yaml`) warns about 16 minutes after the deployer's last success: two 3-minute intervals plus 10 minutes pending. Missed ticks do not extend the threshold, and suspension suppresses the warning. The Job log says which step failed.

CI pushes each image by digest and tags it `sha-<short>` only after signing it, so a run that fails midway leaves no tag on an unsigned image.

## Applied by hand

The deployer writes no RBAC. Writing Roles needs `escalate`/`bind`, which would make it admin of `sandbox`. After merging a change to any of these, a cluster admin applies it:

- **The deployer itself** (the CronJob, the script, its own RBAC): `kubectl apply -k deploy/deployer/base`.
- **Grafana alert provisioning**: `kubectl apply -k deploy/grafana/base`.
- **Roles and RoleBindings in a target base**, such as the factory's:

  ```sh
  sh -c '. deploy/deployer/base/lib.sh && kubectl kustomize "$1" | select_kinds Role RoleBinding' - deploy/factory/base |
    kubectl apply -f -
  ```

- **Anything else in a target base the deployer doesn't own** (Services, PVCs, ClusterRoles): the base, or `kubectl apply -k clusters/home`. That apply resets homelab images to `:latest` until the next pass pins them again.

When adopting the separate E2E gate, suspend the deployer and let any active sync finish before merging the workflow split. After the merge's `ci` and `e2e` pass on `main`, apply `deploy/deployer/base` from that revision before resuming. The old mounted script only checks `ci`; the new script leaves existing workloads in place until it sees a commit with both gates green.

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

Console action operators can pause new runs from **Apps**, wait for any running sync to finish, then choose **Roll back app** on an eligible app's detail. This queues one request at a time in `agents/deployer-rollback`. A separate deployer CronJob checks the queue every minute, including while regular syncs are paused. It verifies the paused schedule, workload identity and previous good revision, then restores the recorded pod template and checks the rollout. It does not restore related objects or replica counts. Apps detail shows the latest request's pending, applied or failed outcome, and **Activity** records the audited request and revision. The Console and its executor are protected from Console actions. Resuming reapplies the latest green revision from `main`.

For StatefulSets, the worker replaces unready pods from the old revision when the controller would otherwise wait for them. It records the restored revision as good only after the rollout is healthy. Rollback uses the same server-side apply manager as regular sync, so resuming also removes settings that the latest Git version no longer declares.

To enable the controls after deployment, manually apply `deploy/deployer/base`, then the Console's `action-admission.yaml` and `action-rbac.yaml` with `kubectl apply -f` before enabling the controls. Apply admission before RBAC so the queue grant cannot be used to change outcomes.
