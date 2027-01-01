# Verify exported originals

For inventory, recovery and pilot, use Node.js 24 on macOS or Linux and run `bun install --frozen-lockfile` once from the repository root. Those commands run offline. Build the storage and monitor executables with Bun on Linux.

Use a quiet, fully downloaded export of unmodified originals, including paired videos and sidecars. Keep edits separately. Never point at a live Photos library, cloud-sync folder or employer data. Do not sign out, erase devices or remove originals during recovery.

1. Record the source app's totals and inaccessible or optimized-only items privately. An export cannot report items omitted by the app. A Live Photo can produce multiple files.
2. Estimate capacity with the first command. Replace 250 with expected annual additions in decimal GB. The estimate checks the first byte of each regular file for read access and reports counts and bytes by extension group. It includes unknown extensions and the [three-year assumptions](../../docs/family-cloud-plan.md).
3. Make an independent copy on separate storage outside this tool. Run the second command against both static trees. Hashing reads both in full. The tool writes no manifest and prints aggregate counts only.

```sh
node apps/photos/src/inventory.ts "$EXPORT" --annual-gb 250
node apps/photos/src/inventory.ts "$EXPORT" --annual-gb 250 --copy "$SECOND_COPY"
```

If the source app reports originals that could not be exported, add `--unexported N` to either command with the count of missing source items. Do not subtract folder file counts from library totals. A positive count requires review and withholds the capacity projection even if both folders match. An omitted count is reported as null, meaning unknown. Supply zero only after checking the source.

Exit 0 means the estimate completed or both trees matched by SHA-256 including duplicate counts. Names and folder structure can differ. Exit 1 means review empty, unreadable, linked, changing, missing or extra files, library bundles or detected placeholders. Placeholder detection is best effort. Exit 2 means invalid input. Resolve discrepancies privately and rerun from a stable export. Hidden files count too. Never delete extras based on a mismatch.

A nonzero `shared_files` count means files in the second folder refer to the same filesystem objects as originals, for example through hard links. These require review even when the content and counts match. A match on the same filesystem is useful for testing only. Different filesystem IDs also cannot prove independent hardware. Verify physical separation yourself. A match cannot establish source completeness, correct metadata, album membership, decodability or recoverability. Check those separately during the restore drill.

## Check storage on the Linux media host

Before staging a batch, use the dedicated filesystem's absolute mount point and the UUID recorded independently when provisioning it. The check needs util-linux `findmnt`, GNU `stat` and a filesystem with a standard UUID, such as ext4. Pass the batch in decimal GB rounded up. Use zero for a current headroom check.

```sh
bun install --frozen-lockfile
npm run build -w apps/photos
apps/photos/dist/storage "$MEDIA_MOUNT" "$EXPECTED_UUID" --incoming-gb 500
```

Build from the repository root on Linux for the storage host's architecture, or use the installed `/opt/photos-monitor/storage`. The executables don't require Bun, Node.js, npm or a checkout on the storage host.

Only exit 0 passes. The check rejects root, missing or unexpected filesystems, read-only mounts and less than 25% available space after allowing 20% overhead on the batch. It never creates a directory. This point-in-time check cannot guarantee future mount availability, distinct physical hardware or user write permissions. Require a dedicated local volume with a mount dependency and test a missing mount before enabling ingestion. Monitor the physical filesystem separately.

## Check a restored Photos snapshot without the original host

Use the [Immich backup and restore guide](https://docs.immich.app/administration/backup-and-restore/) for the deployed version. Immich stores file paths in its database. The export comparison above allows renames, so use this stricter check for a recovery drill.

1. Start with disposable accounts. Record the snapshot time and installed versions privately. Stop writes across all upload and worker processes, take a supported database dump and freeze the matching media and configuration before resuming writes. Use static, fully local snapshots on Linux for both measurements.
2. Present a private staging directory with exactly three entries. Put the entire upload location under `media/`, including hidden marker files and originals. Put recovery configuration, version pins, restore instructions and secret references under `config/`. Keep credentials separate. Place the nonempty logical database backup at `database.dump`, preserving its bytes and recording the actual format in the restore instructions. Do not use a live PostgreSQL data directory.
3. Record the reference **before copying**. Use a new filename for each point on a separately protected device. Keep the reference outside the staging tree, out of Git and inaccessible to backup writers. It holds aggregate hashes and sizes and has no signature. A party that can replace both the reference and the backup can defeat this check.

```sh
node apps/photos/src/recovery.ts record "$SNAPSHOT" "$PRIVATE_REFERENCE"
```

4. Back up the set to a separate local host and encrypted offsite storage. With the primary unavailable, restore each destination separately to a fresh, isolated location. Run the following before starting the application or importing the dump. Use the original trusted reference.

```sh
node apps/photos/src/recovery.ts verify "$RESTORED" "$PRIVATE_REFERENCE"
```

5. Stop on any nonzero exit. A mismatch names only the affected sections. Missing inputs, links, unreadable files and malformed references fail closed. A successful check covers relative names, file contents and directory structure. It cannot prove ownership, valid SQL, correct permissions, inclusion of every original, a consistent snapshot or working privacy controls.
6. Follow the version-specific restore procedure on an isolated instance with no production storage or network access. Verify the [two-account recovery tests](../../docs/family-cloud-plan.md#4-prove-recovery-before-bulk-import), including private downloads and revocation. Record the recovery point, elapsed time, destination, failures and next drill privately. A file verification alone must never mark a restore drill successful.

### Record backup attempts and restore drills

Keep a private log on an independent Linux recovery host. Use Node 24 (24.22 or newer) and install dependencies from the repository root with `bun install --frozen-lockfile` before running these commands. Use a directory accessible only to the operator. Initialize once with a path outside Git and outside the snapshots. Existing SQLite ledgers work without conversion; do not reinitialize them. Keep a separate copy of the log. Never mount the database in Console.

```sh
node apps/photos/src/history.ts "$HISTORY" init
```

Record **each destination separately**. Use Unix seconds throughout. The recovery point is the time of the consistent source snapshot. A slow copy does not make old data newer. Record a pass only after checking completion on the independent local target or encrypted offsite target. Record failures even when no snapshot was produced.

```sh
node apps/photos/src/history.ts "$HISTORY" backup local --point "$POINT" --finished "$FINISHED" --passed
node apps/photos/src/history.ts "$HISTORY" backup offsite --finished "$FAILED_AT" --failed
```

For a drill, record the start before retrieving data. Record the finish after the last check or at failure. The four flags attest to a successful file comparison, an isolated restore without the primary host or phone, a working library with correct metadata and albums, and the two-account privacy and revocation checks above. Use `--failed` without the confirmation flags if any step fails.

```sh
node apps/photos/src/history.ts "$HISTORY" drill local --point "$POINT" --started "$STARTED" --finished "$FINISHED" --passed --files --isolated --library --privacy
node apps/photos/src/history.ts "$HISTORY" summary
```

The summary contains seven recent attempts per operation and destination, newest first, plus the last reported success. A newer failure stays visible alongside an older success. Empty history means no recorded attempts. An unavailable log exits 1. Never substitute empty history for a read error. The summary timestamp records when the log was read. Judge the 24-hour recovery target against the snapshot point and the one-day sample restore target against the drill duration. Repeat drills quarterly and after moves.

These are operator reports. The recorder does not run a backup, independently verify attestations, or send data to Console. Keep detailed evidence privately alongside the log.

## Stage independent disk alerts

The optional [service](systemd/photos-disk.service) and [timer](systemd/photos-disk.timer) run on the Linux storage host. They do not require Console, Grafana, Kubernetes API access or access to media contents. This is a local monitor. A powered-off server, lost network, absent credential or stopped timer can prevent delivery. Arrange independent missed-check monitoring before relying on it.

The monitor checks the system filesystem for less than 10% available to ordinary users and the dedicated media filesystem for less than 25%. The latter keeps the import reserve intact. A missing, replaced or read-only mount triggers an unverified alert. The monitor sends the first result, changes, six-hour problem reminders and recovery via [ntfy](https://docs.ntfy.sh/publish/). It retries failed deliveries on the next run. Inspect the local journal for delivery failures. No uploads are stopped automatically.

### Local capacity evidence

Each scheduled check replaces `/var/lib/photos-monitor/disk.json` atomically with a private file (mode 0600). The five-minute timer refreshes this observation even when no notification is due. The separate `last.json` records notification delivery. Its timestamp cannot establish disk freshness.

The snapshot contains format version 1, `observed_at` in Unix seconds, a list of `findings` and a `media` object with `capacity_bytes` and `available_bytes`. A failed media check replaces the measurement with null. The system disk can independently trigger `root` or `unverified`. Missing or invalid evidence means unknown. Treat future timestamps as invalid and readings older than 15 minutes as stale. A write failure can leave an older snapshot in place.

This file stays on the host. No endpoint or Console mount is enabled. Export only the aggregate snapshot through an owner-only channel when one is available. Disk readings say nothing about backup success, restore tests or phone uploads.

### Activation checklist

1. Keep the units inactive until the host, mount UUID and protected credential delivery are available. Use a dedicated unprivileged account and group named `photos-monitor`. Allow it to traverse the mount point and read its filesystem identity without granting permission to read originals. Verify that findmnt returns the expected UUID under that account.
2. Install util-linux `findmnt` and GNU `stat`. Build from the chosen revision with the commands above. Install `dist/monitor` and `dist/storage` under `/opt/photos-monitor`, owned by root and executable but not writable by the service account. Place both units in `/etc/systemd/system`. Set `MEDIA_MOUNT` and `MEDIA_UUID` in a root-owned `/etc/photos-monitor/volume.conf` using the dedicated mount and its independently recorded UUID.
3. The [inventory](../../docs/secrets-inventory.md) identifies the existing topic. A protected bridge from External Secrets to the host is not provisioned here. Use a root-only credential file at `/etc/photos-monitor/notify-url` with [systemd LoadCredential](https://man7.org/linux/man-pages/man5/systemd.exec.5.html). Never put the URL in unit arguments, environment variables, logs or Git. Only HTTPS on ntfy.sh with a single 22–64 character topic is supported.
4. Validate the units with `systemd-analyze verify` on the target. After daemon reload, start the service once and confirm receipt on a subscribed phone over cellular. On a disposable host, exercise a missing mount and recovery while Console is unavailable. Confirm the system disk reading agrees with available blocks on the host. Enable the timer only after the checks pass. Record receipt times privately.
5. Exit 0 means the checks passed. Exit 1 means a disk needs attention. Exit 2 means reporting failed. A successful HTTP response does not prove the phone received an alert. If the disk is low, pause new imports and investigate growth without deleting originals.

### Upgrade and rollback

Before replacing an existing installation, stop `photos-disk.timer` and let any active check finish. Save the installed units and any executable files you will overwrite in a root-owned rollback directory outside systemd's unit search path. Keep the previous runtime: for the Python installation, leave `/opt/photos-monitor/monitor.py`, `/opt/photos-monitor/storage.py` and `/usr/bin/python3` in place. Keep the same service account, mount configuration, credential and state directory; the new monitor reads the existing `last.json` and writes the same `disk.json` format.

To roll back, stop the timer, let any active check finish, restore the saved units and their matching executable files, then run `systemctl daemon-reload`. Verify one check with `systemctl start photos-disk.service` before restarting `photos-disk.timer`. Do not delete the state directory or copy the credential into the rollback directory.

### Console capacity reader

The Console server reserves `GET /api/photos/capacity` for the owner. Access defaults to denied. Set `CONSOLE_PHOTOS_OWNER` to one unique, case-sensitive caller name on the left of a Console users entry. The request must come from the Console origin through the trusted Tailscale ingress with that user's login. Keep the backend isolated from direct callers.

The reader expects a regular file at `/run/photos-evidence/disk/disk.json` in a dedicated, read-only directory. No transfer or mount is provisioned. Use the publisher below to export only the aggregate file. Do not expose the monitor state directory, notification credentials or media to Console.

The response reports available and total bytes for a current media reading. Below 25% free it reports pressure. Stale responses omit capacity and retain the observation time. Unknown responses omit all measurements. This endpoint covers only the media volume. System disk alerts remain independent.

### Recovery history in Overview

The same owner check protects recovery data. The recovery publisher should refresh `/run/photos-evidence/recovery/recovery.json` every five minutes with the same validated summary as `node apps/photos/src/history.ts "$HISTORY" summary`. Replace the file atomically, keep its original observation time and never copy the SQLite database. The reader accepts at most 8 KiB. No transfer is provisioned here.

Overview treats reports over 15 minutes old as stale. It flags recovery points older than 24 hours and recommends another drill after 90 days. A failed attempt remains visible alongside the previous successful point. A missing or inconsistent summary leaves recovery unknown even when the disk is healthy.

### Operations in Console Photos

`GET /api/photos/operations` uses the same owner check and recovery report. Queue and import observations are optional; until an operator supplies an aggregate report, the page shows Unknown. No publisher, permissions, or transfer is installed by Console.

Provide an atomic, read-only export at `/run/photos-evidence/operations/operations.json` (at most 8 KiB). The versioned JSON object has `format: 1` and two independently optional or nullable sections:

- `preview_backlog`: nonnegative integer `active`, `waiting`, and `failed` counts from the preview queue.
- `import_progress`: nonnegative integer `completed`, `total`, and `failed`, plus `status` (`idle`, `running`, `completed`, or `failed`) from an authoritative import run. Do not derive it from library size or queue drain.

Each section includes its own original observation time as Unix seconds in `observed_at`. Do not refresh timestamps without a new observation or include asset, account, path, or job identifiers. Reports older than 15 minutes are stale.

### Service status and Immich access

Overview uses the live app inventory for the Photos server, database and cache. All three must have current observations and meet their readiness targets before Console reports the services ready. The staged probes check listening ports. They cannot verify sign-in, external access, uploads or whether a device has synced. A paused pilot has all three targets set to zero.

Keep `CONSOLE_PHOTOS_LINK` unset until the dedicated Photos proxy has passed the [access checks](../../docs/family-cloud-plan.md). Then set it to `true` on Console through the reviewed deployment. Only the configured owner sees the link. Console uses the tailnet label of its own HTTPS host and the reserved name `photos`. Direct IPs, unrelated domains and alternate ports do not produce a link. Opening Immich uses its own login. No Console token is passed.

### Publish reports from separate hosts

The [publisher](src/publish.ts) and [Console trial](../../deploy/console/trial/photos/kustomization.yaml) are inactive. No storage backend, network share, credentials or schedule is created. The trial uses separate report directories so a disk publisher needs no recovery account and a recovery publisher needs no access to originals.

1. Provision a small dedicated export on each host, separate from the source directory. Use a filesystem that supports atomic replacement and Unix permissions. Use absolute paths. Each empty directory must be owned by its publisher, with a dedicated reader group, mode `2750` and no extra ACLs. Give Console read and traverse access through the storage backend. Keep the export private from other workloads. The publisher refuses unrelated files. After a crash inspect any abandoned temporary file privately before removing it.
2. Install the repository and its lockfile dependencies with Node 24 (24.22 or newer) on each host. Run the disk command as the monitor account on the storage host and the recovery command as the history owner on the independent host. Use a separate five-minute job per host. Require the intended filesystem before each job and monitor nonzero exits. Keep these jobs separate from alert delivery.

```sh
node apps/photos/src/publish.ts disk /var/lib/photos-monitor/disk.json "$DISK_EXPORT"
node apps/photos/src/publish.ts recovery "$HISTORY" "$RECOVERY_EXPORT"
```

3. Present only these directories as separate read-only claims in `agents` named `photos-disk-report` and `photos-recovery-report`. Verify Console can read files with mode `0640` and cannot write or traverse into source data. The trial mounts directories so new files appear after atomic replacement. Never expose the original database, state directory, credentials or media. Verify the backend stays responsive during a host outage before considering it for Console.
4. Render with `kubectl kustomize deploy/console/trial/photos`. The image digest is a sentinel. Do not apply the trial to production. Activation requires a reviewed change to the Console base with the verified mounts and owner setting. The deployer renders that base directly. With disposable data, stop one publisher for over 15 minutes and check that only its report expires. Check a failed backup after a pass, an unverified media mount and a denied non-owner request. Removing the mounts and owner setting disables reporting.
