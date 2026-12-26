# PostgreSQL (pg-primary)

CNPG-managed PostgreSQL 18 for the knowledge base, with pgvector and `pg_textsearch` (BM25; homelab-built image from `images/pg-textsearch`). Like PlanetScale Neki's single-shard architecture, it uses real Postgres instances (one primary and two streaming replicas), a manager in each database pod, and automated failover. Two stateless PgBouncer deployments provide separate read/write and replica-only entry points, not multi-shard query routing.

Database pods prefer different nodes; each pooler has two replicas with soft hostname spread and a disruption budget of one available pod. A single eligible node with enough capacity can host new pods, but existing local-path PVCs stay on their original nodes. Commits normally wait for one healthy standby to flush WAL. If no standby is healthy, CNPG allows local-only commits to keep writes available; those writes can be lost if the primary fails before replication catches up. Pods on the same node share its failure domain. Clients must reconnect and retry interrupted work as appropriate.

## Prerequisites

- CNPG operator ([deploy/cnpg](../cnpg/README.md)) and Kubernetes ImageVolume support (k8s 1.35+, containerd 2.1+).
- 1Password item `knowledge-db` (vault `homelab`) with `username` (`knowledge_owner`) and a generated `password`. The ExternalSecret in `base/owner-secrets.yaml` syncs it into the owner-role Secret `pg-primary-knowledge-owner` (basic-auth); the operator generates everything else. `knowledge-db` is also what the knowledge services connect with, so the role and its clients share one source.

  To rotate, edit the password in 1Password. Within the hour ESO updates the Secret and the operator updates the role password. Restart the knowledge Deployments so they reconnect with the new value.

## Apply

**Do not apply the PITR-enabled Postgres base (including via `clusters/home`) on the current operand.** Complete the [PITR activation prerequisites](../../docs/runbook-postgres-pitr.md#before-enabling) first.

Part of `clusters/home`. The deployer does not apply the Postgres base or Knowledge's ExternalSecret. From the merged revision, apply Postgres first and wait for the instances and poolers before switching Knowledge:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/postgres/base
KUBECONFIG=~/kubeconfig-homelab kubectl -n database get cluster,pooler,pods -w
KUBECONFIG=~/kubeconfig-homelab kubectl -n database rollout status deploy/pg-primary-pooler-rw
KUBECONFIG=~/kubeconfig-homelab kubectl -n database rollout status deploy/pg-primary-pooler-ro
KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/knowledge/base
```

If the deployer already owns the Knowledge Deployments and NetworkPolicies, let it reconcile those and manually apply just `deploy/knowledge/base/externalsecret.yaml` instead of the full Knowledge base. Wait for External Secrets to reconcile the updated `knowledge-db` template and for the Knowledge NetworkPolicies to allow the pooler, then run `KUBECONFIG=~/kubeconfig-homelab kubectl -n agents rollout restart deploy/knowledge-ingest deploy/knowledge-retrieval` so both reload the URL from their environment. Check both rollouts and run the [Knowledge search check](../knowledge/README.md#verify). For cutover rollback, reapply the prior Knowledge ExternalSecret and repeat the sync and restart; the direct primary endpoint remains allowed.

## Upgrade the operand and extensions

The PostgreSQL catalog and `images/pg-textsearch/Dockerfile` use the same PG 18 operand. A catalog change is **not ready to apply** until the extension image built for that operand has been published by successful `main` CI and its immutable digest is recorded in `base/cluster.yaml`. PR builds validate the image but do not publish the signed main build; never guess its digest or reuse the old extension pin for a new operand.

After merging an operand/extension upgrade:

1. Wait for successful main CI publication of `ghcr.io/gwkline/homelab/pg-textsearch`.
2. Resolve that main build's immutable digest, update `spec.postgresql.extensions[name=pg-textsearch].image.reference` in `base/cluster.yaml` through a separately verified PR, and wait for its required CI. Keep the catalog unapplied until this pin is merged.
3. Take and verify a database backup before the rolling update: run the backup verifier below and require its PASS. A dump is the data rollback plan for an operand or extension change the old image cannot safely re-read; do not treat re-pinning the old image as one.
4. Apply only fresh merged manifests in the maintenance window. Check PostgreSQL and extension versions, preload, BM25/vector query results and stored indexes. Extension binaries and SQL definitions can differ: review upstream upgrade scripts before any `ALTER EXTENSION UPDATE`; do not run it blindly.

A primary switchover can still briefly interrupt Knowledge during a rolling update. An extension major or PostgreSQL major needs a separate migration, not a tag edit.

## Verify

From the repo root with Node 24 and the repo dependencies installed (`bun install --frozen-lockfile`), run:

```sh
./tools/postgres-ops/src/smoke.ts seed
./tools/postgres-ops/src/smoke.ts restart
./tools/postgres-ops/src/smoke.ts verify
```

`seed` checks the extensions, builds HNSW and BM25 indexes, and checks query results. `restart` deletes the primary pod gracefully. `verify` checks that data and indexes survived.

## Backups

When enabled, the in-tree CNPG Barman Cloud configuration continuously archives WAL to Backblaze B2, takes a base backup immediately and then daily at 03:00 UTC, and keeps a 14-day recovery window. `prefer-standby` uses the primary when no standby is available.

**Live PITR is not enabled on the pinned `minimal-trixie` operand.** It lacks the `barman-cloud-wal-archive`, `barman-cloud-backup` and `barman-cloud-restore` commands. An in-tree rollout needs an operand proven to include them, using the coordinated operand/extension upgrade above. A `postgresql-standard-trixie` candidate must be checked explicitly: the matching `18.7-202611122305-standard-trixie` tag also lacks them. Alternatively install `plugin-barman-cloud` with cert-manager and migrate these manifests to its `ObjectStore` and plugin backup method; installing the plugin alone does not activate this in-tree configuration. See the [PITR runbook](../../docs/runbook-postgres-pitr.md) to activate, verify and recover.

`base/backup.yaml`: `CronJob/pg-backup` (02:30 UTC daily) dumps the `knowledge` database in custom format to the dedicated `pg-backup` PVC (5Gi budget). The job prunes dumps older than 14 days while keeping at least the newest 14, and prints `backup ok <file> sha256:<digest> <size>` on success. Credentials are the owner-role Secret; TLS is `verify-full` against `pg-primary-ca`. The dump image is the operand pin from `cluster-image-catalog.yaml` — bump the two together.

`CronJob/pg-backup` also uploads each completed logical dump to the independent restic repository `b2:gwkline-homelab-nas:/restic-postgres` before reporting success. It initializes that repository on first use and retains 30 daily and eight weekly recovery points. The ExternalSecrets reuse the existing `backblaze-b2` and `restic-nas-password` 1Password items.

`CronJob/pg-restore-drill` (05:00 UTC daily, also available in Console) downloads and verifies the latest B2 snapshot, rejects missing or stale dumps, restores the dump into an isolated Postgres server over a Unix socket, and queries the restored documents and ingest queue. The drill has no local backup PVC or production SQL credentials; scratch data is deleted with the pod. Keep its pgvector and pg_textsearch pins aligned with the ClusterImageCatalog and Cluster. The backup and drill are monitored by [VictoriaMetrics](../victoriametrics/README.md#backup-health). Logical dumps do not provide WAL/PITR or capture global roles.

From the repo root with Node 24, `kubectl`, `diff`, and dependencies installed (`bun install --frozen-lockfile`), run:

```sh
KUBECONFIG=~/kubeconfig-homelab node tools/postgres-ops/src/backup-verify.ts
```

This runs one backup now, restores the newest dump into a new scratch database, compares every table's row count (plus the smoke indexes, when seeded), then drops the scratch database. The optional environment overrides are `PG_NS` (default `database`), `PG_CLUSTER` (`pg-primary`), `PG_DATABASE` (`knowledge`, the comparison source), and `RESTORE_DB` (`knowledge_restore_test`). The verifier refuses to overwrite an existing database. If a previous run left one behind, check that it is an abandoned scratch database before removing it, or choose a different `RESTORE_DB`.

The verifier looks up the current CNPG primary before each direct SQL command, including cleanup. If a switchover interrupts a command, wait for the new primary to become ready before retrying.

Run it after first deploy, after each operand bump, and whenever the backup path is touched. For deterministic row-count parity, quiet the ingest writer first with `KUBECONFIG=~/kubeconfig-homelab kubectl -n agents scale deploy knowledge-ingest --replicas=0`. Restore it afterward with `KUBECONFIG=~/kubeconfig-homelab kubectl -n agents scale deploy knowledge-ingest --replicas=1`. A live ingest that lands rows between the dump and the count can produce a churn false-fail (seen live once; the paused run passed clean twice).

The manual parity test uses the node-local copy; the scheduled drill tests recovery from the separate restic repository without it. Verify both backup creation and a restore before relying on either offsite path. Keep the logical dumps for convenient restores alongside physical backups and point-in-time recovery.

### Plugin migration alternative

On CNPG 1.30.2, the [Barman Cloud plugin](https://cloudnative-pg.io/plugin-barman-cloud/docs/usage/) is the supported migration path from the deprecated in-tree `barmanObjectStore`. Enable it through a follow-up Git change:

1. Install cert-manager, a compatible Barman Cloud plugin, and its `ObjectStore` CRD. Provision B2 and sync the `pg-backup-b2` credential described in the runbook.
2. Add an `ObjectStore` in `database` named `pg-primary-backup`. Move the existing `barmanObjectStore` configuration to `spec.configuration`, and set the object's `spec.retentionPolicy: 14d`.
3. Remove the in-tree backup block, add the following to the Cluster spec, and switch the daily `ScheduledBackup` to `spec.method: plugin` with `spec.pluginConfiguration.name: barman-cloud.cloudnative-pg.io`. Update the recovery manifest to use the plugin as well:

   ```yaml
   plugins:
     - name: barman-cloud.cloudnative-pg.io
       isWALArchiver: true
       parameters:
         barmanObjectName: pg-primary-backup
   ```

4. Verify the Barman sidecar can reach the object store via `allow-instance-egress`. If narrowing the rule, use published destination CIDRs; Kubernetes NetworkPolicy does not match DNS names. After enabling, check WAL uploads and a completed base backup, then restore to a separate Cluster before relying on it.

## Isolation

- Database `knowledge`, owned by the non-superuser login role `knowledge_owner`. A new app gets its own database and `<app>_owner` role, with no cross-grants. Superuser access is disabled; extensions are installed declaratively via the `Database` resources.
- The `database` namespace is default-deny. Instances admit manager traffic from CNPG and database peers, and SQL from the poolers, database peers and backup job. Knowledge can still reach the direct primary for rollback. Poolers admit SQL from Knowledge and metrics from the operator; they need Kubernetes API access to watch their configuration.
- Knowledge connects to `pg-primary-pooler-rw.database.svc:5432`. The `pg-primary-pooler-ro.database.svc:5432` endpoint needs a healthy replica and may return stale reads; it is not used by Knowledge. Both poolers use transaction mode and support protocol prepared statements. They ignore the client's `statement_timeout` startup parameter; Postgres enforces a five-second default per statement instead. The ingest migration transaction can override it with `SET LOCAL statement_timeout = 0`.
- The logical backup still connects directly to `pg-primary-rw.database.svc:5432` with TLS `verify-full` and Secret `pg-primary-ca`. Poolers use the cluster certificate by default; don't assume that certificate covers the pooler DNS names.

## Node drains

Check placement, replication health and disruption budgets before draining a node. If it hosts the primary, switch over to a healthy replica on a different node first. If every replica or every pod in a pooler deployment is on the node being drained, the disruption budgets can block the drain; do not bypass them as a routine step. When only one node is available, plan for downtime rather than treating the colocated replicas as HA.

## Scaling

PITR does not require a standby or a second node. `allow-instance-egress` allows public HTTPS from database instance pods for B2 without allowing the private, LAN or tailnet ranges. Offsite recovery still needs enough storage for fresh local-path PVCs.
