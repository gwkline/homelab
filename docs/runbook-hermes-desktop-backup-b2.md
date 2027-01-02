# Hermes desktop B2-only backup and restore drill

This opt-in trial backs up the desktop state SSD to the dedicated Backblaze B2 restic repository when separate NAS storage is unavailable. Keep the Mac rollback copy intact and follow the [cutover rollback procedure](runbook-hermes-desktop-cutover.md#5-close-the-window-or-roll-back); a passing B2 drill does not retire the Mac. The trial is not wired into `clusters/home` or the deployer. Both CronJobs ship suspended, and the drill must stay suspended.

## Review the backup inventory first

The only built-in paths are `config.yaml` and `state.db` (required), and `jobs.json` and `cron/jobs.json` (optional), under each profile. **An unlisted non-excluded file blocks the entire backup.** Separate session, memory, skill and script files and extra SQLite databases are not included until explicitly reviewed. SQLite data held in the two built-in `state.db` files is included.

1. On the operator's machine, against a quiescent local copy, run the metadata-only inventory tool. Point it at the directory containing the default profile's `config.yaml` and `profiles/homelab/`, not at its parent volume. Use a new output file in a private, non-synced directory outside the profile and Git checkout.

```sh
python3 -B deploy/hermes/trial/desktop-backup-b2/inventory-b2.py \
  --state-dir "/path/to/local/state" --output "$HOME/hermes-b2-inventory.private"
```

2. Keep the report local. It lists paths and a count, never file contents, and puts every candidate in a comment so it cannot authorize an upload. A nonzero exit means the scan is incomplete or a path needs manual resolution; do not proceed. Empty directory trees and the Hermes 1.0.6 runtime files `cron/ticker_heartbeat`, `gateway_state.json` and `.skills_prompt_snapshot.json` are omitted automatically in both profiles.
3. Privately review the purpose and actual contents of each file you intend to back up, including SQLite data, and what its writers can add after review. File names and this tool do not establish that a file is safe to upload. For example, `SOUL.md` is free-form; `cron/executions.db`, `kanban.db` and `projects.db` are durable stores whose contents are not cleared by discovery. If a path's purpose, contents or future writes are uncertain, leave it unlisted and keep the trial suspended. Do not paste the raw report, contents or private paths into GitHub. Only promote individually approved, non-sensitive path lines into the reviewed inventory.

Edit [`extra-paths.txt`](../deploy/hermes/trial/desktop-backup-b2/extra-paths.txt) through a reviewed Git change. It ships empty. Put one exact regular file per line: `default path/to/file` is relative to the state root; `homelab path/to/file` is relative to `profiles/homelab`. Blank lines and comments are ignored. No wildcards, recursive directory grants, symlink targets, or paths outside the selected profile. Unlisted content stops the entire backup: the Job reports the relative names of unlisted files or directories without printing their contents, and uploads nothing. A reported directory is not permission to copy it wholesale; review and list its intended files individually.

Known auth stores, credential artifacts, logs, disk reserve, and transient files (including recognized renamed variants) are skipped and do not trigger the unlisted-path abort. The backup never descends into excluded directories, even if they are unreadable. An unreadable allowed or inventoried file still aborts the backup. The exclusions take precedence: an inventory line that names an excluded path fails the Job. An allowed file with multiple hard links is rejected even if another link is inside an excluded directory; duplicate inodes among scanned files are also rejected. Names alone cannot identify secrets hidden in otherwise approved files; review configs, jobs, scripts and other content privately before approving any path. If that review cannot establish that the data is suitable for B2, keep the trial suspended. Every inventory entry is required, and extra SQLite databases are snapshotted and integrity-checked just like the built-in databases.

## Opt in and seed a snapshot

1. Confirm the `hermes-desktop` namespace, dedicated state claim, SSD marker and existing `hermes-backup-offsite` ExternalSecret are in place. Reuse the restricted key and repository passphrase from the [credential checklist](hermes-desktop-secrets.md); do not introduce another key, broaden access or print secret values. Confirm the repository is the approved B2 path. If it has never been initialized, use the protected operator procedure in [section 4 of the cutover runbook](runbook-hermes-desktop-cutover.md#4-seed-both-backups-and-rehearse-a-restore) for the B2 repository only. Never initialize it to recover from an unexplained connection failure.
2. Check for enough ephemeral storage for the 8 GiB staging or restore volume plus up to 1 GiB of restic cache. Review the rendered trial and keep both CronJobs suspended. A separately approved operator applies only this directory from a reviewed Git revision, not the desktop trial or any NAS objects.

```sh
kubectl kustomize deploy/hermes/trial/desktop-backup-b2
```

3. While no other writer is backing up the same dataset or maintaining the repository, seed one backup from the suspended CronJob. Staging validates both profiles' job files and preserves their state, including enabled jobs. Use new Job names for retries. If a coherent point across both profiles and non-database files is needed, take the seed during a quiet window: SQLite consistency, including committed WAL data, is per database. The backup checks SQLite source metadata around connection and aborts if it detects a change; this is not an atomic pin of the live pathname.

```sh
KUBECONFIG="$HOME/kubeconfig-homelab" kubectl -n hermes-desktop create job "hermes-b2-seed-$(date +%s)" --from=cronjob/hermes-desktop-backup-b2
```

Record the Job name from the command output and wait for it to complete successfully before starting the restore. Do not enable the schedule on failure. Review any failure privately without printing credentials, state or file contents.

## Run a one-shot restore drill

Start the drill after the seed succeeds and before any other B2-only snapshot can land. It selects `latest` for host `hermes-desktop` with both `hermes-state` and `b2-only` tags, so an older dual-destination snapshot cannot satisfy the drill. Restic uses `--no-lock` and makes no writes to B2; do not run it concurrently with repository maintenance. It verifies the restored bytes in an ephemeral volume.

Run the drill with the same reviewed inventory as the backup. The offline verifier requires the staged `.snapshot-manifest.json` and checks that the restored tree matches its exact file list. Older snapshots without a manifest cannot pass the drill; seed a new snapshot instead. The verifier rejects unlisted or excluded entries, checks integrity for every restored SQLite database, and validates config policy, session schema, and job file structure in both profiles. It reports only the total job count and how many jobs are not paused or disabled. The drill has no live state claim or gateway and never reads or restores auth stores.

**A passing drill does not authorize starting consumers.** For a real recovery, pause or disable all restored jobs and [provision fresh auth separately](runbook-hermes-desktop-ssd.md). Bring the recovered profiles up only through the [fail-closed desktop rehearsal gate](runbook-hermes-desktop-cutover.md#2-verify-the-desktop-and-repoint-clients) (`check-rehearsal.py` without an activation manifest) before starting any gateway. Never start recovered consumers directly from the snapshot or reuse a prior activation manifest.

```sh
KUBECONFIG="$HOME/kubeconfig-homelab" kubectl -n hermes-desktop create job "hermes-b2-drill-$(date +%s)" --from=cronjob/hermes-desktop-restore-drill-b2
```

Record the Job name and wait for `Complete`. Check the `verify-restore` container reports `Hermes restore drill passed` and record the snapshot ID, elapsed time and result privately, not the restored contents. If either container fails or the selected snapshot is not the intended seed, leave both schedules suspended. The scratch data is discarded when the Job's Pod is removed; clean up the drill Job after capturing the result under the approved operator process.

## Nightly operation and transition back to two destinations

- Only after the drill passes and the owner separately approves scheduling, set `spec.suspend: false` on **`hermes-desktop-backup-b2` only** in the reviewed Git configuration used by the operator. Check the recent missed window before unsuspending: Kubernetes may start a previously missed run within the one-hour deadline. Watch the first run at 02:15 UTC, monitor B2 snapshot freshness, and use the approved retention and maintenance procedure. Leave the restore drill suspended and create a fresh one-shot Job when needed.
- Suspend and drain B2-only Jobs before imports, rollback or switching backup modes. Once separate NAS storage is available, follow the [dual-destination procedure](runbook-hermes-desktop-cutover.md#4-seed-both-backups-and-rehearse-a-restore). Reuse the existing dedicated B2 repository, initialize only the separate NAS repository if needed, then seed and verify a restore from each destination before unsuspending the dual-destination job. Do not run both nightly CronJobs. Keep the Mac rollback copy until the owner explicitly retires it.
