# PostgreSQL (pg-primary)

CNPG-managed PostgreSQL 18 for the knowledge base, with pgvector and `pg_textsearch` (BM25; homelab-built image from `images/pg-textsearch`). One instance with a local-path PVC on the server node. This is not HA.

## Prerequisites

- CNPG operator ([deploy/cnpg](../cnpg/README.md)) and Kubernetes ImageVolume support (k8s 1.35+, containerd 2.1+).
- 1Password item `knowledge-db` (vault `homelab`) with `username` (`knowledge_owner`) and a generated `password`. The ExternalSecret in `base/owner-secrets.yaml` syncs it into the owner-role Secret `pg-primary-knowledge-owner` (basic-auth); the operator generates everything else. `knowledge-db` is also what the knowledge services connect with, so the role and its clients share one source.

  To rotate, edit the password in 1Password. Within the hour ESO updates the Secret and the operator updates the role password. Restart the knowledge Deployments so they reconnect with the new value.

## Apply

**Do not apply the PITR-enabled Postgres base (including via `clusters/home`) on the current operand.** Complete the [PITR activation prerequisites](../../docs/runbook-postgres-pitr.md#before-enabling) first.

Part of `clusters/home`. Standalone: `kubectl apply -k deploy/postgres/base`, then `kubectl -n database get cluster pg-primary -w` until it reports a healthy state.

## Upgrade the operand and extensions

The PostgreSQL catalog and `images/pg-textsearch/Dockerfile` use the same PG 18 operand. A catalog change is **not ready to apply** until the extension image built for that operand has been published by successful `main` CI and its immutable digest is recorded in `base/cluster.yaml`. PR builds validate the image but do not publish the signed main build; never guess its digest or reuse the old extension pin for a new operand.

After merging an operand/extension upgrade:

1. Wait for successful main CI publication of `ghcr.io/gwkline/homelab/pg-textsearch`.
2. Resolve that main build's immutable digest, update `spec.postgresql.extensions[name=pg-textsearch].image.reference` in `base/cluster.yaml` through a separately verified PR, and wait for its required CI. Keep the catalog unapplied until this pin is merged.
3. Take and verify a database backup before the single-instance restart: run the backup verifier below and require its PASS. A dump is the data rollback plan for an operand or extension change the old image cannot safely re-read; do not treat re-pinning the old image as one.
4. Apply only fresh merged manifests in the maintenance window. Check PostgreSQL and extension versions, preload, BM25/vector query results and stored indexes. Extension binaries and SQL definitions can differ: review upstream upgrade scripts before any `ALTER EXTENSION UPDATE`; do not run it blindly.

There is one database instance, so operand changes interrupt the knowledge services. An extension major or PostgreSQL major needs a separate migration, not a tag edit.

## Verify

From the repo root with Node 24 and the repo dependencies installed (`npm ci`), run:

```sh
./tools/postgres-ops/src/smoke.ts seed
./tools/postgres-ops/src/smoke.ts restart
./tools/postgres-ops/src/smoke.ts verify
```

`seed` checks the extensions, builds HNSW and BM25 indexes, and checks query results. `restart` deletes the primary pod gracefully. `verify` checks that data and indexes survived.

## Backups

The in-tree CNPG Barman Cloud configuration continuously archives WAL to Backblaze B2, takes a base backup immediately and then daily at 03:00 UTC, and keeps a 14-day recovery window. `prefer-standby` uses the primary when it is the only instance.

**Live PITR is not enabled on the pinned `minimal-trixie` operand.** It lacks the `barman-cloud-wal-archive`, `barman-cloud-backup` and `barman-cloud-restore` commands. An in-tree rollout needs an operand proven to include them, using the coordinated operand/extension upgrade above. A `postgresql-standard-trixie` candidate must be checked explicitly: the matching `18.7-202611122305-standard-trixie` tag also lacks them. Alternatively install `plugin-barman-cloud` with cert-manager and migrate these manifests to its `ObjectStore` and plugin backup method; installing the plugin alone does not activate this in-tree configuration. See the [PITR runbook](../../docs/runbook-postgres-pitr.md) to activate, verify and recover.

`base/backup.yaml`: `CronJob/pg-backup` (02:30 UTC daily) dumps the `knowledge` database in custom format to the dedicated `pg-backup` PVC (5Gi budget). The job prunes dumps older than 14 days while keeping at least the newest 14, and prints `backup ok <file> sha256:<digest> <size>` on success. Credentials are the owner-role Secret; TLS is `verify-full` against `pg-primary-ca`. The dump image is the operand pin from `cluster-image-catalog.yaml` — bump the two together.

From the repo root with Node 24, `kubectl`, `diff`, and dependencies installed (`npm ci`), run:

```sh
KUBECONFIG=~/kubeconfig-homelab node tools/postgres-ops/src/backup-verify.ts
```

This runs one backup now, restores the newest dump into a new scratch database, compares every table's row count (plus the smoke indexes, when seeded), then drops the scratch database. The optional environment overrides are `PG_NS` (default `database`), `PG_CLUSTER` (`pg-primary`), `PG_DATABASE` (`knowledge`, the comparison source), and `RESTORE_DB` (`knowledge_restore_test`). The verifier refuses to overwrite an existing database. If a previous run left one behind, check that it is an abandoned scratch database before removing it, or choose a different `RESTORE_DB`.

Run it after first deploy, after each operand bump, and whenever the backup path is touched. For deterministic row-count parity, quiet the ingest writer first with `KUBECONFIG=~/kubeconfig-homelab kubectl -n agents scale deploy knowledge-ingest --replicas=0`. Restore it afterward with `KUBECONFIG=~/kubeconfig-homelab kubectl -n agents scale deploy knowledge-ingest --replicas=1`. A live ingest that lands rows between the dump and the count can produce a churn false-fail (seen live once; the paused run passed clean twice).

The logical dumps remain on the same disk. They provide an independent format for logical recovery; they do not cover disk or node loss. Do not count the B2 copy as usable until both archival and a restore have been verified.

## Isolation

- Database `knowledge`, owned by the non-superuser login role `knowledge_owner`. A new app gets its own database and `<app>_owner` role, with no cross-grants. Superuser access is disabled; extensions are installed declaratively via the `Database` resources.
- The `database` namespace is default-deny. Allowed in: the CNPG operator (8000/9187) and the SQL clients named in `allow-sql-clients` (5432): cloudbeaver, knowledge-ingest and knowledge-retrieval in `agents`.
- Connect at `pg-primary-rw.database.svc:5432` over TLS. For `verify-full`, the CA is in Secret `pg-primary-ca`.

## Node drains

The operator's PodDisruptionBudget `pg-primary-primary` (minAvailable 1) blocks evicting the only instance, so a drain of the server node waits on it. Run `kubectl cnpg maintenance set pg-primary -n database --reusePVC` first, which lifts it, and `kubectl cnpg maintenance unset pg-primary -n database` after.

## Scaling

Extra instances add availability only on distinct hardware, and local-path data does not follow a reschedule. PITR does not require a standby or a second node. `allow-instance-egress` allows public HTTPS for B2 without allowing the private, LAN or tailnet ranges; offsite recovery still needs a node with enough space for a fresh PVC.
