# Longhorn replicated storage

Distributed block storage for stateful workloads (`hermes`, `t3code`): 2-way synchronous replication onto operator-approved disks only. The files here stage it; they do not show that it is installed or that anything is highly available.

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

## Safe defaults

`values.yaml` keeps a new install, and any newly joined node, from taking replicas by itself:

- `createDefaultDiskLabeledNodes: true`: no node enrolls a disk until an operator does.
- `replicaSoftAntiAffinity` and `replicaDiskSoftAntiAffinity: false`, `allowVolumeCreationWithDegradedAvailability: false`: a new volume gets two copies on distinct nodes and disks, or is not created.
- `storageOverProvisioningPercentage: 100`: thin provisioning is not counted as capacity.
- `nodeDownPodDeletionPolicy: do-nothing`: a partitioned node looks dead while its writer keeps running, so no pod is force-deleted or volume detached automatically. The cost is that a lost node's pod stays `Terminating` until an operator fences the node (below).

If Longhorn was already installed from earlier values, `helm upgrade` changes these settings, so review them first. It does **not** remove disks already enrolled; audit `KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-system get nodes.longhorn.io -o yaml` and disable scheduling on any that were not approved.

## Eligibility report

Read-only: it evaluates a JSON snapshot you supply and contacts nothing.

```sh
node tools/host-ops/src/longhorn-report-main.ts deploy/longhorn/fixtures/three-hosts.json
```

It answers two questions separately, "two distinct copies now" and "rebuild after losing one host" (which needs spare room on a third host), each `yes`, `no` or `blocked`. It also lists current against intended placement, and why cutover or forced detach is refused. It exits 0 only when the first answer is `yes`.

The snapshot schema is `Snapshot` in `tools/host-ops/src/longhorn-report.ts`; there is no shared fleet inventory to read yet, so write one by hand from the [fixtures](fixtures), and keep real ones out of git. Rules:

- A host and its disk both need `approved: true`. `work` and `nas` storage is never eligible, and boot, root and other mounted disks only with that approval.
- Space is budgeted once per physical host and filesystem: capacity minus actual use, the reserve (at least 15%, 30% for root and boot), Longhorn commitments to unlisted volumes (`otherCommittedBytes`, not already in `usedBytes`) and the unwritten part of existing replicas. Each copy costs size + snapshots + expansion.
- Any unknown, or a measurement over 15 minutes old, is `blocked`.
- Work, Photos and database volumes are refused: the first two stay local, and Postgres gets HA from its own replication.
- Cutover and forced detach need an off-node backup, a restore verified within 30 days, a single known writer, fencing (`powered-off`) verified within 15 minutes, and operator approval.

Placement is greedy, so it can answer `no` where a cleverer packing exists.

**The report and the manifests cannot verify** that the snapshot is true: that two node names are different physical machines, which device backs a path, that approval was given, that a backup restores, that a node is really fenced, or that disks and network survive the load. Check those on the hosts.

## Approving disks (opt-in)

After the report says `yes` for your snapshot, for each approved disk add it in the Longhorn UI (Node → Edit node and disks) with the tag `homelab-approved`, on a dedicated filesystem where the host has one. Tag disks on only one Kubernetes node per physical machine: Longhorn separates replicas by node and cannot see that two nodes share hardware. Then opt in to the StorageClass that uses only tagged disks:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/longhorn/profile/storageclass.yaml
```

The `longhorn` and `longhorn-replicated` classes have no disk tag and can use any enrolled disk; do not migrate onto them.

To roll back, delete `StorageClass/longhorn-approved`, which stops new volumes from using it and leaves existing ones in place. Keep the `homelab-approved` tags while any volume created from it remains: each keeps the disk selector and cannot rebuild a replica without matching disks.

## Disposable-volume rehearsal

Needs the profile and two approved nodes. It uses only the `longhorn-rehearsal` namespace; `local-path` stays the default and no real claim is read.

1. Write a checksummed sentinel to a `local-path` original and copy it to a replicated volume:

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/longhorn/rehearsal/namespace.yaml
   KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/longhorn/rehearsal/pvcs.yaml -f deploy/longhorn/rehearsal/writer.yaml
   KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-rehearsal wait --for=jsonpath='{.status.phase}'=Succeeded pod/writer --timeout=300s
   KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-rehearsal logs writer   # sentinel: OK
   ```

2. Verify two replicas on distinct nodes and disks, each with a `HEALTHY` time and no `FAILED` time. Stop otherwise.

   ```sh
   VOL=$(KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-rehearsal get pvc replica -o jsonpath='{.spec.volumeName}')
   KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume=$VOL \
     -o custom-columns=NAME:.metadata.name,NODE:.spec.nodeID,DISK:.spec.diskID,HEALTHY:.spec.healthyAt,FAILED:.spec.failedAt
   ```

3. Simulate loss. Note the writer's node (`KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-rehearsal get pod writer -o wide`), delete `pod/writer`, and wait for the detach: `KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-system wait --for=jsonpath='{.status.state}'=detached volumes.longhorn.io/$VOL --timeout=300s`. Then delete one `replicas.longhorn.io` object listed in step 2: the one on the writer's node if there is one, otherwise either.
4. Rebind and read back from the survivor: set `ORIGIN` to the writer's node in a temporary copy of `rehearsal/reader.yaml` and apply that copy. `KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-rehearsal logs reader` must say `sentinel: OK`.
5. Rejoin, with `reader` still running: `KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-system wait --for=jsonpath='{.status.robustness}'=healthy volumes.longhorn.io/$VOL --timeout=600s`, then repeat step 2.
6. Show rollback: `KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/longhorn/rehearsal/rollback.yaml`; `KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-rehearsal logs rollback` must say `sentinel: OK` from the untouched original.

Nothing here deletes the original. Removing the namespace and the retained `replica` PV afterwards is a separate, manual decision. This does not rehearse a real node outage or partition.

## Forced detach after node loss

Only with the gate above satisfied: power the node off and verify it, then `KUBECONFIG=~/kubeconfig-homelab kubectl -n <namespace> delete pod <pod> --grace-period=0 --force`. Neither `NotReady` nor cutting the storage network is fencing: an isolated writer can keep writing to a replica on its own node.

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
