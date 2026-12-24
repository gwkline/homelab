# NAS offsite backup (restic → Backblaze B2)

Encrypted, deduplicated, compressed offsite copy of everything under `/srv/nas` on gkline-desktop (~223 GiB: the Apple rescue archive with the Windows photos, voice/TTS corpora, email-classifier local state, app support). The NAS volume is a single unencrypted disk at home, so this is the loss-of-house / loss-of-disk copy. The volume is static, so ongoing runs are near-free.

## Cost model (keep it boring)

- B2: $6.95/TB/mo, first 10 GB free -> ~213 GB billable ≈ **$1.48/mo**.
- Uploads and API transactions free; restores free up to 3x stored volume/day.
- Hard stop: the account has a **300 GB/day storage cap with 75%/100% alerts**.
- The application key is scoped to this one bucket (`gwkline-homelab-nas`).

## Secrets (docs/secrets-inventory.md has the rows)

- `backblaze-b2` → `keyID`, `appKey` (bucket-scoped key)
- `restic-nas-password` → `password` (repo encryption key — **its loss makes the offsite copy unrecoverable**; it exists only in 1Password)

## Schedules

- `nas-backup`: Mondays 03:30, incremental, upload capped at 4000 KiB/s (~32 Mbps) so seeds and remote sessions share the uplink politely. Retention: `--keep-within 90d`.
- `nas-backup-verify`: 2nd of month 04:00, `restic check --read-data-subset=2G`
  - prune (sampled read stays inside the free egress allowance).
- Seed a fresh bucket: `kubectl -n backup create job nas-backup-seed --from=cronjob/nas-backup` (~17 h at the capped rate).

## Restore drill (run one after the first seed, then quarterly)

```
kubectl -n backup create job nas-restore-drill --image=docker.io/restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a \
  --env B2_ACCOUNT_ID=... --env B2_ACCOUNT_KEY=... ... restic restore latest --target /verify
```

Prefer the CronJob template: copy the pod spec, mount the secret, run `restic restore latest --include "/nas/files/mac-apple-rescue-2026-12-19/raw-local/Windows-archive/Photos" --target /verify`, then diff sample files against the NAS and delete the job.

## Node reboots

gkline-desktop auto-reboots for Ubuntu unattended-upgrades (glibc/kernel patches land at ~06:00 UTC). A reboot mid-run kills the pod, so the jobs carry `backoffLimit: 2`: the Job retries and restic dedup resumes from the packs already in B2 — a reboot costs a re-hash, never a restart from zero.

## Second fallback (planned)

A second destination is a new bucket + key item + one more CronJob with a different `RESTIC_REPOSITORY`; nothing else changes. Independent repos, never a restic `copy` job, so a corrupted snapshot in one cannot propagate.
