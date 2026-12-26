# Longhorn replicated storage

Distributed block storage for stateful workloads (`hermes`, `t3code`), configured for 2-way synchronous replication across cluster nodes while tolerating temporary single-node operation.

`local-path` stays the cluster default StorageClass (`is-default-class: "false"` on both `longhorn` and `longhorn-replicated`) so existing node-bound PVCs continue working until migrated per [docs/longhorn-migration-runbook.md](../../docs/longhorn-migration-runbook.md).

## Host prerequisites

Every node (server and agents) needs `open-iscsi` (with `iscsid` active) and `nfs-common`. `bootstrap/bootstrap.sh` (`tools/host-ops/src/bootstrap.ts`) installs and enables them on new nodes. On existing nodes, run once per machine:

```sh
sudo apt-get update && sudo apt-get install -y open-iscsi nfs-common
sudo systemctl enable --now iscsid
systemctl is-active iscsid
```

## Install

Longhorn is an operator outside `clusters/home` (not managed by the deployer). Ensure `PriorityClass/homelab-platform` exists (`deploy/policies/base/priorityclasses.yaml`), then install the pinned chart (`LONGHORN_CHART_VERSION` in `tools/host-ops/src/versions.ts`) and apply `deploy/longhorn/base`:

```sh
kubectl apply -f deploy/policies/base/priorityclasses.yaml
kubectl apply -f deploy/longhorn/base/namespace.yaml

helm repo add longhorn https://charts.longhorn.io
helm repo update
helm upgrade --install longhorn longhorn/longhorn \
  --version 1.13.1 \
  --namespace longhorn-system \
  --values deploy/longhorn/values.yaml

kubectl wait --for=condition=Established crd/recurringjobs.longhorn.io --timeout=180s
kubectl -n longhorn-system rollout status daemonset/longhorn-manager --timeout=300s
kubectl -n longhorn-system rollout status deploy/longhorn-driver-deployer --timeout=300s
kubectl apply -k deploy/longhorn/base
```

## Single-node degradation tolerance

The cluster scales toward ~4 machines but must still operate cleanly when temporarily down to one online node:

- `defaultReplicaCount: 2` and `StorageClass/longhorn-replicated` (`numberOfReplicas: "2"`) replicate across two nodes whenever 2+ nodes are online.
- `replicaSoftAntiAffinity: true` and `allowVolumeCreationWithDegradedAvailability: true` allow volumes to be created, attached, and served on a single online node (reporting `Degraded` with 1 healthy replica).
- `replicaAutoBalance: best-effort` automatically rebuilds and rebalances the second replica once another node rejoins.
- `nodeDownPodDeletionPolicy: delete-both-statefulset-and-deployment-pod` lets Longhorn detach volumes and force-delete StatefulSet pods stuck in `Terminating` on a dead node so they reschedule automatically onto a surviving node.

## Recurring snapshots and offsite backups

`deploy/longhorn/base/recurring-jobs.yaml` defines three `RecurringJob` CRs in group `homelab-stateful` (selected automatically by `StorageClass/longhorn-replicated`):

| Job | Schedule (UTC) | Retention | Purpose |
| --- | --- | --- | --- |
| `homelab-hourly-snapshot` | `15 * * * *` | 24 | Local hourly snapshots for fast rollback |
| `homelab-daily-backup` | `45 2 * * *` | 14 | Daily offsite backup to the default BackupTarget |
| `homelab-weekly-trim` | `0 5 * * 6` | 0 | Weekly `fstrim` to reclaim deleted blocks |

Schedules are staggered away from nightly `pg-backup` (`02:17 UTC`), weekly `nas-backup` (Mon `03:30`), and `kured` (Sun `04:00 America/New_York`).

### Enabling Backblaze B2 offsite backups

`defaultBackupStore.backupTarget` starts empty so Longhorn installs cleanly before offsite credentials exist. When ready:

1. Create a bucket-scoped Backblaze B2 application key (`gwkline-homelab-longhorn`) and store it in 1Password vault `homelab` as item `longhorn-backup-b2` (fields `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINTS`; row in [docs/secrets-inventory.md](../../docs/secrets-inventory.md)).
2. Add `longhorn-system` to `ClusterSecretStore/onepassword`'s `spec.conditions` namespace list (`deploy/github-tokens/manifests.ts`) and add an `ExternalSecret` in `deploy/longhorn/manifests.ts` syncing `longhorn-backup-b2` into `longhorn-system`.
3. Set `defaultBackupStore.backupTarget: "s3://gwkline-homelab-longhorn@<region>/"` and `defaultBackupStore.backupTargetCredentialSecret: "longhorn-backup-b2"` in `deploy/longhorn/values.yaml` and re-run `helm upgrade`.

## Verify

```sh
kubectl -n longhorn-system get pods
kubectl get storageclass local-path longhorn-replicated
kubectl -n longhorn-system get recurringjob
```

Expect `local-path` as `(default)`, `longhorn-replicated` non-default with `Retain` and `WaitForFirstConsumer`, all `longhorn-manager` / CSI pods Ready, and the three `homelab-*` RecurringJobs present.

## UI access

`longhorn-frontend` stays ClusterIP-only (no public or tailnet exposure by default):

```sh
kubectl -n longhorn-system port-forward svc/longhorn-frontend 8080:80
```
