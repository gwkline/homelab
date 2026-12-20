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
