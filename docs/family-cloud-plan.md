# Family cloud and Console roadmap

Proposed scope for the next homelab milestone. The first release supports family photos over Tailscale. Public links, general file hosting and automatic deletion of originals are out of scope.

The family reports less than 500 GB combined. Give each person a separate Immich login and private library. Uploads start private. People choose which photos to add to invitation-only shared albums. Start with a single Family album and test contributions in both directions. Leave whole-library sharing off. Explain that the server administrator controls the underlying storage and backups.

## What success looks like

- A relative opens Immich from their phone, signs into their own account and adds a picture to a shared album without learning anything about the cluster.
- Another relative sees that picture and cannot see the uploader's private library. Removing access stops future reads. Copies someone already downloaded are outside this boundary.
- The owner can lose a server, a phone or access to their Apple account and still recover the archived originals. No one credential stored solely on that phone is required for recovery.
- The owner can see what needs attention in one screen and reach the affected service in one click. Family members never need Console access.

## Delivery sequence

### 1. Preserve and measure

Use the [offline inventory and copy check](../apps/photos/README.md) on exported folders.

Keep any existing local originals intact. Export accessible originals to independent storage now. Record unavailable or optimized-only items as unresolved. Before buying drives, inventory total bytes, number of photos and videos, annual growth, disk health, drive bays, network speed, upload bandwidth and the location of each existing volume. Keep private paths and identities out of GitHub.

The [node policy](node-storage-policy.md) says local claims share finite physical space. Resolve [#491](https://github.com/gwkline/homelab/issues/491) with fresh measurements and an alert on available filesystem bytes. Test alert delivery outside the cluster.

Plan three years of usable primary storage with (original TB + 3 × annual growth TB) × 1.20 ÷ 0.75. These are planning assumptions. Measure derived files during the pilot. Size each independent backup for originals, database dumps, configuration and retained history. Allow additional space for filesystem overhead and temporary import work.

Use 500 GB as a conservative starting point until the originals are counted. Growth figures below are scenarios for the whole family, in decimal units.

| Annual additions | Originals after three years | Primary capacity target |
| ---------------- | --------------------------- | ----------------------- |
| 100 GB           | 800 GB                      | 1.28 TB                 |
| 250 GB           | 1.25 TB                     | 2.00 TB                 |
| 500 GB           | 2.00 TB                     | 3.20 TB                 |

For a new purchase, start with two 4 TB drives mirrored for about 4 TB before formatting, plus a separate 4 TB backup disk on another host. Check retention against actual churn before committing to the backup size. If suitable disks already exist, use them for the pilot. Revisit capacity after the first 90 days of uploads, excluding the initial import.

### 2. Give each machine one job

| Role | Placement | Failure test |
| --- | --- | --- |
| Originals | Dedicated data disk or mirrored pair on a storage host. Keep the OS and employer data separate. | A missing mount stops ingestion without writing to the root disk. |
| Metadata | Immich-compatible PostgreSQL on local SSD with its own database and restricted credentials. Verify the supported extension and version before choosing a deployment. | Restore metadata into a clean, isolated instance. |
| Processing | Use a new CPU and RAM rich node for private Immich machine learning when needed. Bound scratch space and resource use. | Stop the worker. Originals remain available and deferred jobs can resume. |
| Recovery | Independent local backup target plus encrypted offsite storage. Separate recovery credentials from application write access. | Restore with the primary storage host unavailable. |

Keep the first deployment small. Additional workers do not increase durable capacity. Track off-node recovery in [#358](https://github.com/gwkline/homelab/issues/358) and existing database recovery in [#53](https://github.com/gwkline/homelab/issues/53). The existing knowledge database dump does not cover Immich.

### 3. Establish the family boundary

The repo uses a shared operator tag for its ingresses. Review the effective tailnet policy, including existing wildcard grants and tag ownership. Resolve or assess [#492](https://github.com/gwkline/homelab/issues/492) before depending on operator changes. Give the Photos proxy a distinct destination tag and limit family access to HTTPS on that destination. Keep application logins separate from Tailscale identities. Disable public sharing for the pilot.

| Test as | Expected access |
| --- | --- |
| Family test user | Photos over HTTPS, own library and invited albums |
| Family test user | No Console, SSH, Kubernetes API, other proxies, work services, database or processing endpoint |
| Second family user | No other private assets, even with a copied direct asset URL |
| Removed user | Revoke application sessions and network access. Confirm denial from a previously signed-in device. |

Repeat over cellular with home Wi-Fi disabled. Confirm no public ingress or Funnel. Only the photo server should reach the processing endpoint, which receives private previews. Use existing 1Password and External Secrets conventions. Document new secret references before deployment. Keep uploads and private media out of logs and agent tools. Console shows private media only to the Photos owner, on `/photos`, and never takes uploads.

### 4. Prove recovery before bulk import

Use two non-admin test accounts and a disposable album with HEIC, Live Photos, edited shots, long videos, duplicates and two files with the same name. Each person keeps one private photo and contributes another to the album. Verify that both see only the two shared items in the album and that private images stay out of the other person's search, timeline and direct downloads. Repeat after restoring from backup. Test interrupted uploads, background sync, reconnect, sharing, revocation, deletion and recovery. Verify timestamps, time zones, orientation, paired video and checksums of original files. Preserve edits and album information separately where export formats require it.

Proposed targets after upload are at most 24 hours of lost changes and a usable sample library restored in one day. Time a full restore separately against measured bandwidth. Restore a consistent database and media snapshot into an isolated environment, compare the original manifest and confirm account boundaries and album membership. Record the date, duration, failures and next drill. Repeat quarterly and after storage migrations.

Follow the [owner runbook](photos-pilot.md) before inviting one relative for a two-week pilot. Expand only after the restore and access tests pass. Keep the source library until reconciliation is complete. Never infer completeness from a successful upload job alone.

### 5. Make the dashboard earn its space

**Overview.** Lead with the highest-impact exception and a specific action. Below it, show Photos availability, latest independent backup, last successful restore drill and free space on the actual media volume. Keep compute graphs under Machines. Use a single compact history of backup outcomes with a textual equivalent.

**Photos.** `/photos` lets the Photos owner browse, search and favorite the library behind the Console's Immich API key, through a server-side proxy. Everything else links directly to Immich. Show aggregate service and ingestion health only to anyone else. A recent upload proves one upload arrived. Show device coverage as unknown unless a trustworthy source reports it.

**Recovery.** For each dataset show the newest recoverable point, backup destination, age, last restore proof and next action. Distinguish stale monitoring, failed backup and untested recovery. An unavailable feed cannot produce a healthy state.

**Design acceptance.** Review healthy, storage pressure, overdue backup, worker offline and disconnected fixtures. Check both themes at 320, 390, 1280 and 1920 pixels, keyboard return focus, screen reader names, reduced motion and long names. Test the family onboarding experience with someone who has never used the homelab. Verify an outage alert still reaches the owner when Console is offline.

## Reference material

- [Immich storage and database requirements](https://docs.immich.app/install/requirements/)
- [Immich shared albums](https://docs.immich.app/features/sharing/)
- [Immich backup and restore](https://docs.immich.app/administration/backup-and-restore/)
- [Remote machine learning and preview handling](https://docs.immich.app/guides/remote-machine-learning/)
- [Tailscale operator tag customization](https://tailscale.com/docs/kubernetes-operator/reference/tags)
- [Tailscale grants](https://tailscale.com/docs/features/access-control/grants/grants-explained)
