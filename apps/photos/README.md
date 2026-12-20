# Verify exported originals

Run locally with Python 3.9+ on macOS or Linux. Use a quiet, fully downloaded export of unmodified originals, including paired videos and sidecars. Keep edits separately. Never point at a live Photos library, cloud-sync folder or employer data. Do not sign out, erase devices or remove originals during recovery.

1. Record the source app's totals and inaccessible or optimized-only items privately. An export cannot report items omitted by the app. A Live Photo can produce multiple files.
2. Estimate capacity with the first command. Replace 250 with expected annual additions in decimal GB. The estimate uses all regular files, including unknown extensions, and the [three-year assumptions](../../docs/family-cloud-plan.md).
3. Make an independent copy on separate storage outside this tool. Run the second command against both static trees. Hashing reads both in full. The tool writes no manifest and prints aggregate counts only.

```sh
python3 apps/photos/inventory.py "$EXPORT" --annual-gb 250
python3 apps/photos/inventory.py "$EXPORT" --annual-gb 250 --copy "$SECOND_COPY"
```

Exit 0 means the estimate completed or both trees matched by SHA-256 including duplicate counts. Names and folder structure can differ. Exit 1 means review empty, unreadable, linked, changing, missing or extra files, library bundles or detected placeholders. Placeholder detection is best effort. Exit 2 means invalid input. Resolve discrepancies privately and rerun from a stable export. Hidden files count too. Never delete extras based on a mismatch.

A match on the same filesystem is useful for testing only. Different filesystem IDs also cannot prove independent hardware. Verify physical separation yourself. A match cannot establish source completeness, correct metadata, album membership, decodability or recoverability. Check those separately during the restore drill.

## Check storage on the Linux media host

Before staging a batch, use the dedicated filesystem's absolute mount point and the UUID recorded independently when provisioning it. The check needs util-linux findmnt and a filesystem with a standard UUID, such as ext4. Pass the batch in decimal GB rounded up. Use zero for a current headroom check.

```sh
python3 apps/photos/storage.py "$MEDIA_MOUNT" "$EXPECTED_UUID" --incoming-gb 500
```

Only exit 0 passes. The check rejects root, missing or unexpected filesystems, read-only mounts and less than 25% available space after allowing 20% overhead on the batch. It never creates a directory. This point-in-time check cannot guarantee future mount availability, distinct physical hardware or user write permissions. Require a dedicated local volume with a mount dependency and test a missing mount before enabling ingestion. Monitor the physical filesystem separately.

## Check a restored Photos snapshot without the original host

Use the [Immich backup and restore guide](https://docs.immich.app/administration/backup-and-restore/) for the deployed version. Immich stores file paths in its database. The export comparison above allows renames, so use this stricter check for a recovery drill.

1. Start with disposable accounts. Record the snapshot time and installed versions privately. Stop writes across all upload and worker processes, take a supported database dump and freeze the matching media and configuration before resuming writes. Use static, fully local snapshots on Linux for both measurements.
2. Present a private staging directory with exactly three entries. Put the entire upload location under `media/`, including hidden marker files and originals. Put recovery configuration, version pins, restore instructions and secret references under `config/`. Keep credentials separate. Place the nonempty logical database backup at `database.dump`, preserving its bytes and recording the actual format in the restore instructions. Do not use a live PostgreSQL data directory.
3. Record the reference **before copying**. Use a new filename for each point on a separately protected device. Keep the reference outside the staging tree, out of Git and inaccessible to backup writers. It holds aggregate hashes and sizes and has no signature. A party that can replace both the reference and the backup can defeat this check.

```sh
python3 apps/photos/recovery.py record "$SNAPSHOT" "$PRIVATE_REFERENCE"
```

4. Back up the set to a separate local host and encrypted offsite storage. With the primary unavailable, restore each destination separately to a fresh, isolated location. Run the following before starting the application or importing the dump. Use the original trusted reference.

```sh
python3 apps/photos/recovery.py verify "$RESTORED" "$PRIVATE_REFERENCE"
```

5. Stop on any nonzero exit. A mismatch names only the affected sections. Missing inputs, links, unreadable files and malformed references fail closed. A successful check covers relative names, file contents and directory structure. It cannot prove ownership, valid SQL, correct permissions, inclusion of every original, a consistent snapshot or working privacy controls.
6. Follow the version-specific restore procedure on an isolated instance with no production storage or network access. Verify the [two-account recovery tests](../../docs/family-cloud-plan.md#4-prove-recovery-before-bulk-import), including private downloads and revocation. Record the recovery point, elapsed time, destination, failures and next drill privately. A file verification alone must never mark a restore drill successful.
