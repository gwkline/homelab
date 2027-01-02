# NAS offsite backup (restic → Backblaze B2)

The `backup` namespace is declared in [deploy/namespaces](../namespaces/base/namespaces.yaml), with privileged Pod Security so these jobs can mount `hostPath`. Encrypted, deduplicated, compressed offsite copy of everything under `/srv/nas` on gkline-desktop (~223 GiB: the Apple rescue archive with the Windows photos, voice/TTS corpora, email-classifier local state, app support). The NAS volume is a single unencrypted disk at home, so this is the loss-of-house / loss-of-disk copy. The volume is static, so ongoing runs are near-free.

## Cost model (keep it boring)

- B2: $6.95/TB/mo, first 10 GB free -> ~213 GB billable ≈ **$1.48/mo**.
- Uploads and API transactions free; restores free up to 3x stored volume/day.
- Hard stop: the account has a **300 GB/day storage cap with 75%/100% alerts**.
- The application key is scoped to this one bucket (`gwkline-homelab-nas`).

## Secrets (docs/secrets-inventory.md has the rows)

- `backblaze-b2` → `key_id`, `secret_key` (bucket-scoped key; Secret keys remain `keyID`, `appKey`)
- `restic-nas` → `password` (repo encryption key — **its loss makes the offsite copy unrecoverable**; it exists only in 1Password)

## Schedules

- `nas-backup`: Mondays 03:30, incremental, upload capped at 4000 KiB/s (~32 Mbps) so seeds and remote sessions share the uplink politely. Retention: `--keep-within 90d`.
- `nas-backup-verify`: 2nd of month 04:00, `restic check --read-data-subset=2G`
  - prune (sampled read stays inside the free egress allowance).
- `nas-restore-drill`: Thursdays 03:30, restores one nonempty archive file up to 8 MiB from the latest snapshot and verifies its contents against the repository. Unlike the backup, it can run with the NAS or desktop offline.
- To seed or retry an offsite backup, follow the [NAS backup recovery runbook](../../docs/runbook-nas-backup-recovery.md). It covers the read-only drift check, narrow schedule reconciliation and isolated restore evidence.

## First-time NAS repository seed

The NAS backup Job intentionally does not run `restic init`. If the NAS repository is uninitialized, the first backup attempt exits 1 and logs `NAS backup failed (restic exit 10)`. Restic exit 10 is not proof that the repository is empty.

The NAS backup Job targets `b2:gwkline-homelab-nas:/restic-nas`. Its credential references are `backblaze-b2/key_id`, `backblaze-b2/secret_key`, and `restic-nas/password`.

Verify in B2 that the exact `restic-nas/` prefix in `gwkline-homelab-nas` contains zero objects. Stop if you find any object, the listing is incomplete, or access fails.

Separate operator approval is required for the one-time `restic init` before the first backup Job. Follow the [first-seed prerequisite](../../docs/runbook-nas-backup-recovery.md#initialize-only-a-known-empty-nas-repository) from a trusted operator session. Stop on unexpected repository errors against an existing repository; do not run `restic init` to recover it.

## Restore drills

After the first seed, run the [isolated sample drill](../../docs/runbook-nas-backup-recovery.md#retry-and-verify) before recording restore success. For full recovery, run `restic restore latest --verify --target <scratch-disk>` on an isolated recovery host with space for the archive. A successful automatic sample is not a test of the full archive or recovery time. See [backup health](../victoriametrics/README.md#backup-health) for stale schedules and failed Jobs.

## Node reboots

gkline-desktop auto-reboots for Ubuntu unattended-upgrades (glibc/kernel patches land at ~06:00 UTC). A reboot mid-run kills the pod, so the jobs carry `backoffLimit: 2`: the Job retries and restic dedup resumes from the packs already in B2 — a reboot costs a re-hash, never a restart from zero.

## PVC backups

The base also declares daily per-claim backups and weekly repository verification in `agents`, `email-agent` and `work`. Initialize each repository once before its first backup using `restic init` from a trusted operator session with the same repository URL and credentials as its CronJob. Personal repositories are `b2:gwkline-homelab-nas:/restic-pvc-agents` and `b2:gwkline-homelab-nas:/restic-pvc-email-agent`. The shared External Secrets store does not serve `email-agent`; securely provision the two classifier Secrets listed in the [inventory](../../docs/secrets-inventory.md) there, rather than widening vault access. Work needs an approved, separate B2 bucket/key and encryption password; provision the work vault items only after approval.

Each claim is mounted read-only and backed up as UID 1000. Snapshots retain 14 daily and eight weekly points. Each weekly check verifies repository structure and a rotating quarter of stored packs and then prunes, with at most 2 GB of repacking per run. This verifies backup bytes, not application consistency: close live editors and databases for an application-consistent recovery point. If a claim is unreadable or a backup reports changed/unreadable files, investigate rather than weakening permissions. A first seed may need operator scheduling if many large claims share the link.

To rehearse recovery, select the snapshot with `restic snapshots --host <claim>` and run `restic restore <snapshot> --verify --target <scratch-directory>`. Restore to an isolated filesystem, confirm owner/mode and application opens the data, then copy into a new claim with the original offline. Do not restore over a running workload.

## Second fallback (planned)

A second destination is a new bucket + key item + one more CronJob with a different `RESTIC_REPOSITORY`; nothing else changes. Independent repos, never a restic `copy` job, so a corrupted snapshot in one cannot propagate.
