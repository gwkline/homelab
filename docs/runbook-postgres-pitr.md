# PostgreSQL point-in-time recovery

## Before enabling

- Provision a private Backblaze bucket `gwkline-homelab-pg-pitr` at `https://s3.us-west-004.backblazeb2.com`. Add the bucket-scoped B2 application key ID and secret to the `pg-backup-b2` item in the `homelab` vault as `keyID` and `appKey`. The key needs to list, read, write and delete objects for Barman retention.
- Set the bucket lifecycle to **Keep only the last version of the file** (`daysFromHidingToDeleting: 1`, no upload-age hiding). Barman's 14-day retention issues key-only S3 deletes; B2 hides those versions, and the lifecycle rule removes them so they stop incurring storage charges. Do not set a rule that hides or expires current WAL or base backups by upload age; Barman decides when those objects are no longer needed.
- **Do not apply the updated Postgres base or `clusters/home` until the operand is compatible.** The pinned `minimal-trixie` image lacks the `barman-cloud` commands. For the in-tree manifests, check that the candidate operand supplies `barman-cloud-wal-archive`, `barman-cloud-backup` and `barman-cloud-restore`, then follow the [coordinated operand and pg_textsearch upgrade](../deploy/postgres/README.md#upgrade-the-operand-and-extensions). Do not assume `postgresql-standard-trixie` includes them: the matching `18.7-202611122305-standard-trixie` image does not. Alternatively install `plugin-barman-cloud` with cert-manager and convert the Cluster, ScheduledBackup and recovery manifests to plugin mode before applying; those changes are not included here.
- In the rollout, sync the ESO credential first and require `Ready=True` on `ExternalSecret/pg-backup-b2` before configuring the Cluster. Use the named homelab kubeconfig and the repo's Git-managed apply process.

## Verify archival and a base backup

```sh
export KUBECONFIG="$HOME/kubeconfig-homelab"
kubectl -n database get externalsecret pg-backup-b2
kubectl -n database get cluster pg-primary
kubectl -n database get scheduledbackup pg-primary-barman-daily
kubectl -n database get backup -l cnpg.io/cluster=pg-primary
kubectl -n database describe cluster pg-primary
```

Wait for the immediate backup to complete (subsequent backups run daily at 03:00 UTC). Check its completion timestamp and the Cluster's `ContinuousArchiving` condition. On the primary, check `pg_stat_archiver`: `last_archived_wal` and `last_archived_time` should advance after a WAL switch, with no new failures. Confirm recent WAL and the completed backup appear under the `pg-primary/` prefix in B2. If archiving fails, address the cause promptly: unarchived WAL can fill the PVC. Treat 14 days as a retention objective, not proof that any given target is recoverable.

## Restore and verify

1. Choose a UTC target strictly after a completed base backup and before the bad change. Confirm the archive has WAL through the target; if the source still works and the target is recent, run `SELECT pg_switch_wal();` and wait for that WAL to archive. Record known data expected just before and after the target.
2. Keep the restored Cluster isolated from application clients. In a reviewed recovery overlay, give its `cnpg.io/cluster: pg-pitr-drill` instance pods the same scoped DNS/B2 egress, instance peer traffic, CNPG operator ingress and Kubernetes API egress as `pg-primary` (see [Postgres network policies](../deploy/postgres/base/netpol.yaml) and [API egress](../deploy/policies/base/kube-api-egress.yaml)). Do not point agents at it yet. Allow room for one fresh 20 GiB local-path claim per instance; the manifest inherits the live cluster's three instances and soft hostname anti-affinity, which permits colocation on one eligible node with enough capacity.
3. From the repo root, generate a new Cluster manifest. Put the result in that recovery overlay, review it, and apply the overlay. The external source points to `pg-primary/`; the destination Cluster does not archive back to it.

   ```sh
   node tools/postgres-ops/src/pitr-drill.ts pg-pitr-drill targetTime 2026-12-23T03:10:00Z
   kubectl -n database wait --for=condition=Ready cluster/pg-pitr-drill --timeout=30m
   kubectl -n database get cluster pg-pitr-drill
   ```

4. Review recovery pod logs for the requested stop point and no missing WAL. Using the recovered primary pod's local socket and `psql`, require `SELECT pg_is_in_recovery();` to return false, check the expected pre-target data is present and post-target changes are absent, and run Knowledge BM25 and vector smoke queries. Record the target, result and elapsed time without copying credentials or row data into logs.

The CI drill validates manifest wiring and checks a same-timeline archive fixture for backup ordering, contiguous WAL names, gzip decoding, segment size and known-good checksums. It does not contact B2, replay WAL, resolve a timestamp to an LSN, or follow timeline forks; the isolated restore above verifies actual recoverability.

## Cutover or cleanup

- **Drill only:** delete the recovery Cluster and its overlay resources; verify only its PVCs are gone. Leave the source Cluster and B2 archive untouched.
- **Incident:** keep writers paused until validation and cutover are complete. In Git, provision PgBouncer poolers pointing to the recovered Cluster if retaining the pooled connection path. Point the Knowledge ExternalSecret URL template at the new read/write pooler, or at `pg-pitr-drill-rw.database.svc` for a direct-primary cutover, and update the corresponding egress and ingress policies. Use the recovered Cluster's CA and check DNS name coverage for clients configured for certificate verification. After ESO reconciles, restart `knowledge-ingest` and `knowledge-retrieval`, confirm fresh reads and writes, and retain the old Cluster fenced from writers until rollback is no longer needed. Switching back after accepting writes requires reconciling divergent data.
- Before relying on the promoted Cluster, configure its own WAL archive and daily backup under a separate Barman server prefix and verify a completed backup and new archived WAL; preserve the source prefix through the incident retention period.
