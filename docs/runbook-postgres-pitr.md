# PostgreSQL point-in-time recovery

## Before enabling

- Provision a private Backblaze bucket `gwkline-homelab-pg-pitr` at `https://s3.us-west-004.backblazeb2.com`. Add the bucket-scoped B2 application key ID and secret to the `pg-backup-b2` item in the `homelab` vault as `keyID` and `appKey`. The key needs to list, read, write and delete objects for Barman retention.
- Set the bucket lifecycle to **Keep only the last version of the file** (`daysFromHidingToDeleting: 1`, no upload-age hiding). Barman's 14-day retention issues key-only S3 deletes; B2 hides those versions, and the lifecycle rule removes them so they stop incurring storage charges. Do not set a rule that hides or expires current WAL or base backups by upload age; Barman decides when those objects are no longer needed.
- Install [cert-manager](../deploy/cert-manager/README.md), then the [operator policies and Barman Cloud plugin](../deploy/plugin-barman-cloud/README.md). Wait for the webhook, certificates, plugin Deployment and `ObjectStore` CRD as shown in those instructions. The plugin injects a sidecar that supplies the Barman tools; keep the pinned `minimal-trixie` operand. Plan a maintenance window for the instance rollout.

## Enable and verify WAL archiving

Do not apply the whole Postgres base or `clusters/home` for initial activation: the schedule requests a backup as soon as it exists. From the repository root with Node 24 and the repo dependencies installed, select objects from the reviewed render and apply the credential, egress policy and Store before the Cluster:

```sh
export KUBECONFIG="$HOME/kubeconfig-homelab"

apply_pg_object() {
  kubectl kustomize deploy/postgres/base |
    node --input-type=module -e '
      import { readFileSync } from "node:fs";
      import { parseAllDocuments } from "yaml";
      const [kind, name] = process.argv.slice(1);
      const matches = parseAllDocuments(readFileSync(0, "utf8"))
        .map((doc) => doc.toJS())
        .filter((obj) => obj?.kind === kind && obj.metadata?.name === name);
      if (matches.length !== 1) process.exit(1);
      console.log(JSON.stringify(matches[0]));
    ' "$1" "$2" | kubectl apply -f -
}

apply_pg_object ExternalSecret pg-backup-b2
kubectl -n database wait --for=condition=Ready externalsecret/pg-backup-b2 --timeout=180s
apply_pg_object NetworkPolicy allow-instance-egress
apply_pg_object ObjectStore pg-primary-backup
apply_pg_object Cluster pg-primary
kubectl -n database wait --for=condition=Ready cluster/pg-primary --timeout=10m
kubectl -n database wait --for=condition=ContinuousArchiving cluster/pg-primary --timeout=10m
```

Confirm that `pg_stat_archiver.last_archived_wal` and `last_archived_time` advance after a WAL switch on the primary, with no new failures, and that the WAL appears below `pg-primary/` in B2. The ObjectStore requests AES256 server-side encryption (SSE-B2) for WAL and data, with gzip and the S3 checksum settings for B2 compatibility. If archiving fails, address it promptly: unarchived WAL can fill the PVC.

## Verify base backups and retention

After verifying WAL, install the schedule. Its immediate backup should complete; subsequent backups run daily at 03:00 UTC.

```sh
apply_pg_object ScheduledBackup pg-primary-barman-daily
kubectl -n database get scheduledbackup pg-primary-barman-daily
kubectl -n database get backup -l cnpg.io/cluster=pg-primary
```

For the separate live drill, also create a CNPG `Backup` pointing to `pg-primary` with `spec.method: plugin` and `spec.pluginConfiguration.name: barman-cloud.cloudnative-pg.io`. Wait for both backups to report `status.phase: completed` and check their objects in B2. Check Barman retention logs for DeleteObjects failures and confirm expired objects are hidden and then removed by the B2 lifecycle policy. Do not manually delete live archive objects to test retention. Treat 14 days as a retention objective, not proof that every target is recoverable. The normal RPO target is roughly the five-minute WAL switch interval plus upload lag; measure it against the newest WAL actually present in B2.

## Restore and verify

1. For a latest-backup drill, omit `recoveryTarget` from the generated manifest so CNPG recovers the latest available state. For PITR, choose a UTC target strictly after a completed base backup and before the bad change. Confirm the archive has WAL through the target; if the source still works and the target is recent, run `SELECT pg_switch_wal();` and wait for that WAL to archive. Record known data expected just before and after the target.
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
