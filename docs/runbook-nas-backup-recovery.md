# NAS backup deadline and restore recovery

Gavin or Homelabby owns the live checks and any approved changes below. Run from the repository root. The commands name the laptop's homelab kubeconfig explicitly; verify that file targets the intended cluster before running them.

**Do not run `kubectl apply -k deploy/nas-backup/base`. It renders 21 CronJobs, 19 of whose enabled schedules were absent from live at the audit, including unrelated PVC schedules. Do not enable those schedules as part of NAS recovery.**

## Initialize only a known-empty NAS repository

The NAS backup Job intentionally does not run `restic init`. A first backup attempt against an uninitialized NAS repository exits 1 and logs `NAS backup failed (restic exit 10)`. Restic exit 10 is not proof that the repository is empty.

The NAS backup Job targets `b2:gwkline-homelab-nas:/restic-nas`. Its credential references are `backblaze-b2/key_id`, `backblaze-b2/secret_key`, and `restic-nas/password`.

Verify in B2 that the exact `restic-nas/` prefix in `gwkline-homelab-nas` contains zero objects. Stop if you find any object, the listing is incomplete, or access fails.

Separate operator approval is required for the one-time `restic init` before the first backup Job. Once the target is confirmed empty and initialization is approved, run `restic init` from a trusted operator session configured for that repository and those credential references. Verify readability with `restic snapshots` before starting the separately approved first backup Job.

Skip initialization for an existing, readable repository. If a repository expected to be initialized returns an unexpected error, or if you cannot confirm that a new target is empty, stop and investigate. Do not run `restic init` as a recovery action.

## Check the running seed and the saved snapshot separately

```sh
KUBECONFIG=~/kubeconfig-homelab node tools/host-ops/src/rebuild-check-main.ts --phase cluster

KUBECONFIG=~/kubeconfig-homelab kubectl -n backup get jobs -o json |
  jq '.items[] | select(.spec.template.metadata.labels.app == "nas-backup") | {
    name: .metadata.name,
    deadlineSeconds: .spec.activeDeadlineSeconds,
    active: (.status.active // 0),
    conditions: [.status.conditions[]? | select(.status == "True")
      | {type, reason, lastTransitionTime}]
  }'
KUBECONFIG=~/kubeconfig-homelab kubectl -n backup get pods -l app=nas-backup -o json |
  jq '.items[] | {
    job: .metadata.labels["batch.kubernetes.io/job-name"],
    phase: .status.phase,
    termination: [.status.containerStatuses[]? | .state.terminated
      | select(. != null) | {reason, exitCode}]
  }'
```

Inspect the seed Job and its Pods privately. A terminal `Failed=True` with `DeadlineExceeded` means the deadline ended the Job, not necessarily that no snapshot was saved. A failed Pod or retry count alone is not a terminal Job condition. Conversely, a green Job does not prove that you can restore the snapshot. Compare the run's time window to the NAS snapshot timestamps using `restic snapshots` from the trusted operator session configured for the existing repository. Check whether a snapshot was saved by the run, rather than merely finding an older one. No parent snapshot does not prove that the repository is empty; uploaded packs may already be reusable.

## Confirm B2 access before changing schedules

After [#1074](https://github.com/gwkline/homelab/issues/1074), inspect the `nas-backup-b2` and `nas-backup-restic` ExternalSecret Ready conditions and refresh times. The approved references are `backblaze-b2/key_id`, `backblaze-b2/secret_key`, and `restic-nas/password`; the existing consumer keys are still `keyID`, `appKey`, and `password`. Check status, not values:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n backup get externalsecret nas-backup-b2 nas-backup-restic -o json |
  jq '.items[] | {
    name: .metadata.name,
    refreshTime: .status.refreshTime,
    conditions: [.status.conditions[]? | {type, status, reason}]
  }'
```

In the B2 console, confirm the account and intended bucket are available, the scoped application key is authorized, and account caps or billing are not blocking writes. In the trusted session, confirm repository authentication and readability with `restic snapshots`. Treat an authentication, throttling or repository error as a blocker, not a reason to reinitialize the repository, rotate credentials or force an ExternalSecret refresh.

## Assess a retention lock without changing the repository

The backup logs `NAS snapshot saved` before running retention. If `restic forget` fails, the Job fails with `PodFailurePolicy` and container exit code `42`. This keeps the existing failed-Job health signal without starting another backup Pod for that failure. A backup command failure instead uses the existing retry budget. Neither outcome initializes the repository or removes locks.

Privately compare the backup's log timestamps and the saved snapshot, then use `restic list locks` and `restic cat lock <lock-id>` in the trusted repository session to inspect lock metadata. Compare its timestamp, hostname, and process ID with the backup, verify/prune, drill, and any off-cluster clients. Do not infer staleness from age alone. If a holder is active, wait; if ownership is uncertain, the repository is unreadable, or the lock outlives all known holders, stop and escalate to Gavin. Do not bypass or clear a lock or run prune as part of assessment.

If the saved snapshot is acceptable, do not reseed or retry the combined backup just to clear the Job failure. Any manual retention action needs separate approval after the holder is accounted for, all other repository clients have stopped, and the existing retention policy has been confirmed. Keep the failure visible until the operator records the outcome; verify recoverability separately with the sample drill.

## Upgrade or roll back only the NAS backup Job template

In an approved quiet window, wait for all existing backup Jobs and Pods to finish. From the rendered base, take only the `backup/nas-backup` CronJob's restic container script and `spec.jobTemplate.spec.podFailurePolicy`. Capture the live script and the presence and value of the policy before changing them. Use a server-side dry run of a patch targeting only that CronJob and review that the API retains the `FailJob` rule for exit code `42` on the `restic` container. Stop if the dry run rejects or drops the policy, or if the diff includes schedules, deadlines, upload cap, retention settings, credentials, or any other CronJob. Apply the two changes together with approval; they affect only future Jobs.

Read back both fields and observe the next approved backup. If the template is rejected or a Job behaves unexpectedly, stop and review the snapshot and Job evidence first. In a quiet window, use the same scoped dry-run and approval process to restore the previous script (omitting any automatic `restic init`) and policy together; explicitly remove the policy if it was previously absent. The older retry behavior can repeat the backup on retention failure, so do not resume that template while a lock is unresolved. Do not delete Jobs or change unrelated schedules as part of rollback.

## Reconcile only approved drift

Patch only the backup Job template deadline; it does not change the deadline on the already-running Job. Do not stop that Job to make the report green. `21600s` is correct for the verify Job and for the backup's separate `startingDeadlineSeconds` (how late a schedule may start). Leave the verify CronJob, upload limit, and credentials untouched.

```sh
deadline_patch='{"spec":{"jobTemplate":{"spec":{"activeDeadlineSeconds":86400}}}}'
KUBECONFIG=~/kubeconfig-homelab kubectl -n backup patch cronjob nas-backup --type=merge \
  -p "$deadline_patch" --dry-run=server -o json |
  jq '{name: .metadata.name, deadlineSeconds: .spec.jobTemplate.spec.activeDeadlineSeconds}'
# After reviewing the dry run and obtaining approval:
KUBECONFIG=~/kubeconfig-homelab kubectl -n backup patch cronjob nas-backup --type=merge -p "$deadline_patch"
```

For the drill, extract exactly one rendered object using the repo's Node dependencies. Inspect the saved manifest privately and confirm the existing B2 and repository credentials and backup egress policy are in place before enabling it. A diff exit status of 1 means differences were found; a render, selection or diff error is a blocker.

```sh
drill_manifest="$(mktemp)" &&
  KUBECONFIG=~/kubeconfig-homelab kubectl kustomize deploy/nas-backup/base |
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { parseAllDocuments } from "yaml";
    const docs = parseAllDocuments(readFileSync(0, "utf8"));
    const matches = docs.filter((doc) =>
      doc.get("kind") === "CronJob" &&
      doc.getIn(["metadata", "namespace"]) === "backup" &&
      doc.getIn(["metadata", "name"]) === "nas-restore-drill");
    if (docs.some((doc) => doc.errors.length) || matches.length !== 1) {
      throw new Error("Expected exactly one backup/nas-restore-drill CronJob");
    }
    process.stdout.write(String(matches[0]));
  ' > "$drill_manifest" &&
  KUBECONFIG=~/kubeconfig-homelab kubectl -n backup diff -f "$drill_manifest"
```

After reviewing the diff and obtaining approval:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n backup apply -f "$drill_manifest"
```

## Retry and verify

Wait for the old Job to reach a terminal condition and for its Pods to exit. Check the Jobs above and coordinate with anyone using the repository outside the cluster. `concurrencyPolicy: Forbid` prevents scheduled overlap within one CronJob only; it will not serialize different CronJobs, manual Jobs, or other restic clients. Choose a quiet window away from the next backup, the verify/prune schedule, and the drill. If restic reports a lock, identify the holder and wait or escalate; never blindly run `unlock` or `prune`.

Only if there is no acceptable saved snapshot and the operator has approved a retry, create one Job from the corrected template. Do not create another while it is running. Wait for and confirm the terminal status and saved snapshot before proceeding.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n backup create job "nas-backup-retry-$(date -u +%Y%m%d%H%M%S)" \
  --from=cronjob/nas-backup
```

After confirming a saved snapshot, use the independent [#906](https://github.com/gwkline/homelab/pull/906) sample drill. In a quiet window either observe the next scheduled run or, with approval, create one Job from the drill template:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n backup create job "nas-restore-after-seed-$(date -u +%Y%m%d%H%M%S)" \
  --from=cronjob/nas-restore-drill
```

The drill uses B2, not the local NAS mount. It restores one nonempty sample up to 8 MiB to isolated ephemeral scratch space with `restic restore --verify`; it verifies the file and rejects an empty or missing sample. Check `Complete=True` and the verification outcome privately. Do not paste raw logs or `restic snapshots` output: they can disclose paths, contents, or snapshot IDs. Report only the workload, UTC time, duration and sanitized outcome; never include paths, contents, IDs or credentials. An isolated sample shows sample recoverability, not a complete restore or full recovery time.

## Read back after the change

- Check the three named CronJobs: unsuspended, backup deadline `86400s`, verify `21600s`, drill `3600s`. Verify the upload cap was unchanged and no unrelated schedules were created or enabled.
- Check running children separately. An old `21600s` backup child remains a drift finding until it exits; the next backup Job must inherit `86400s`.
- Confirm actual successful completions and the saved snapshot separately. If not observed, record unknown. A manual run is evidence only when verified; check whether the CronJob controller also recorded its success.
- Confirm `nas-restore-drill` reports a successful completion within 14 days (the schedule runs weekly on Thursdays) and has no later failed child Job. Record the sanitized verification result and rerun the drift check. Don't report restored until there is independent evidence.

Example drift output (synthetic, NAS section excerpt):

```text
== NAS backup deadlines and restore evidence ==
  FAIL: backup/nas-backup template: suspend=false, activeDeadlineSeconds=21600s (rendered suspend=false, 86400s)
  WARN: backup/nas-backup seed budget risk (template, no observed success): 4000 KiB/s × 21600s = ~82.4 GiB; rendered template: 4000 KiB/s × 86400s = ~329.6 GiB. Raw upload cap ceiling without deduplication or compression; previously uploaded packs may be reusable. Directory size is not upload bytes. Risk, not proof of failure.
  FAIL: backup/nas-backup active child Job activeDeadlineSeconds=21600s (rendered 86400s); editing the CronJob template does not change a running child
  WARN: backup/nas-backup last completion: unknown (no observed successful Job)
  ok: backup/nas-backup-verify template: suspend=false, activeDeadlineSeconds=21600s (rendered suspend=false, 21600s)
  FAIL: backup/nas-restore-drill: live CronJob missing; independent restore evidence missing
```
