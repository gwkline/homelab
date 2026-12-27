# Longhorn stateful storage migration and failover runbook

Safely migrate stateful workloads (`hermes`, `t3code`) from node-bound `local-path` PVCs to replicated `longhorn-approved` volumes so a copy of the data survives losing a node.

Do not start a cutover until the [eligibility report](../deploy/longhorn/README.md#eligibility-report) says `yes` and lists no refusal for the volume: off-node backup, verified restore, single writer, fencing and operator approval. Work, Photos and database volumes are never migrated this way.

`local-path` remains the cluster default StorageClass and existing PVCs are untouched until you run this migration per workload. Every laptop command below names `KUBECONFIG=~/kubeconfig-homelab` explicitly per [AGENTS.md](../AGENTS.md).

> **CloudBeaver note:** CloudBeaver was removed from the cluster in PR #886 (`3c74cd6e`); its `cloudbeaver-admin` secret and any leftover PVC are orphaned. If CloudBeaver is reintroduced later, provision its PVC with `storageClassName: longhorn-approved` from day one instead of migrating from `local-path`.

## 0. Pre-flight checks

Run on every cluster node (server and agents):

```sh
systemctl is-active iscsid        # must print "active"
dpkg -s open-iscsi nfs-common >/dev/null && echo ok
df -h /var/lib/longhorn           # verify enough free disk for thin-provisioned data
```

Run from your laptop:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-system get pods
KUBECONFIG=~/kubeconfig-homelab kubectl get storageclass local-path longhorn-approved
KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-system get recurringjob
```

Confirm:

- `longhorn-manager` is Running on every node, CSI pods are Ready, and `longhorn-approved` has `RECLAIMPOLICY=Retain` and `VOLUMEBINDINGMODE=WaitForFirstConsumer`.
- `local-path` is still `(default)`.
- At least 2 approved nodes are Ready with tagged disks ([approving disks](../deploy/longhorn/README.md#approving-disks-opt-in)), and the [rehearsal](../deploy/longhorn/README.md#disposable-volume-rehearsal) has passed. Apply `deploy/longhorn/profile/storageclass.yaml` first.

## 1. Migrate `hermes` (`agents/data-hermes-0`, 20Gi)

`StatefulSet.spec.volumeClaimTemplates` is immutable, so switching `storageClassName` requires deleting the StatefulSet with `--cascade=orphan` (while scaled to 0) and recreating it. `persistentVolumeClaimRetentionPolicy` is set to `Retain` for both `whenDeleted` and `whenScaled`, so deleting the StatefulSet never deletes existing PVCs.

### 1.1 Suspend deployer, quiesce, and copy

Suspend `cronjob/deployer` before scaling down so its reconciliation pass does not scale `hermes` back to 1 mid-copy:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents patch cronjob/deployer -p '{"spec":{"suspend":true}}'
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get jobs -l app=deployer   # wait for any active pass to finish

KUBECONFIG=~/kubeconfig-homelab kubectl -n agents scale statefulset/hermes --replicas=0
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents wait --for=delete pod/hermes-0 --timeout=120s

# Create the new Longhorn PVC alongside the existing local-path PVC
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents apply -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data-hermes-0-longhorn
  namespace: agents
spec:
  accessModes: ["ReadWriteOnce"]
  storageClassName: longhorn-approved
  resources:
    requests:
      storage: 20Gi
EOF

# Copy data with restricted Pod Security fields required by namespace `agents`
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents run hermes-migrate --rm -i --restart=Never \
  --image=busybox:1.37 --overrides='{
    "spec": {
      "securityContext": {
        "runAsNonRoot": true,
        "runAsUser": 1000,
        "fsGroup": 1000,
        "seccompProfile": {"type": "RuntimeDefault"}
      },
      "containers": [{
        "name": "migrate",
        "image": "busybox:1.37",
        "securityContext": {
          "allowPrivilegeEscalation": false,
          "capabilities": {"drop": ["ALL"]}
        },
        "command": ["sh", "-c", "cp -a /src/. /dst/ && sync && echo src=$(find /src | wc -l) dst=$(find /dst | wc -l)"],
        "volumeMounts": [
          {"name": "src", "mountPath": "/src", "readOnly": true},
          {"name": "dst", "mountPath": "/dst"}
        ]
      }],
      "volumes": [
        {"name": "src", "persistentVolumeClaim": {"claimName": "data-hermes-0"}},
        {"name": "dst", "persistentVolumeClaim": {"claimName": "data-hermes-0-longhorn"}}
      ]
    }
  }'
```

Verify `src=` and `dst=` file counts match before proceeding.

### 1.2 Cut over the StatefulSet

Because `StatefulSet/hermes` binds to `data-hermes-0`, swap the PVC names by retaining the Longhorn PV and rebinding it to `data-hermes-0`:

1. Keep the old `local-path` PV as a pre-migration snapshot by setting its reclaim policy to `Retain`:
   ```sh
   OLD_PV=$(KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get pvc data-hermes-0 -o jsonpath='{.spec.volumeName}')
   KUBECONFIG=~/kubeconfig-homelab kubectl patch pv "$OLD_PV" -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
   ```
2. Record the new Longhorn PV name (`NEW_PV=$(KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get pvc data-hermes-0-longhorn -o jsonpath='{.spec.volumeName}')`) — `longhorn-approved` already uses `Retain`.
3. Delete both PVC objects (`data-hermes-0` and `data-hermes-0-longhorn`), clear `spec.claimRef` on `$NEW_PV`, and recreate `data-hermes-0` bound to `$NEW_PV` with `storageClassName: longhorn-approved`:
   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents delete pvc data-hermes-0 data-hermes-0-longhorn
   KUBECONFIG=~/kubeconfig-homelab kubectl patch pv "$NEW_PV" --type=json -p '[{"op":"remove","path":"/spec/claimRef"}]'
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents apply -f - <<EOF
   apiVersion: v1
   kind: PersistentVolumeClaim
   metadata:
     name: data-hermes-0
     namespace: agents
   spec:
     accessModes: ["ReadWriteOnce"]
     storageClassName: longhorn-approved
     volumeName: ${NEW_PV}
     resources:
       requests:
         storage: 20Gi
   EOF
   ```
4. In git, set `storageClassName: "longhorn-approved"` on `volumeClaimTemplates[0].spec` in `deploy/hermes/manifests.ts`, run `node scripts/ci/render-manifests.ts --write`, and merge.
5. Delete and recreate the StatefulSet (immutability of `volumeClaimTemplates`), then resume `cronjob/deployer`:
   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents delete statefulset/hermes --cascade=orphan
   KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/hermes/base
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents rollout status statefulset/hermes --timeout=180s
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents patch cronjob/deployer -p '{"spec":{"suspend":false}}'
   ```
6. Confirm `hermes-0` is Ready, its workspace data is intact, and the Longhorn volume shows 2 healthy replicas on distinct nodes.

## 2. Migrate `t3code` (`agents/data-t3code-0` 20Gi + `agents/t3state-t3code-0` 5Gi)

`t3code` mounts two PVCs:

- `data-t3code-0` (20Gi, from `volumeClaimTemplates`)
- `t3state-t3code-0` (5Gi, standalone manifest `deploy/t3code/base/t3state-pvc.yaml`)

Follow the exact same suspend-deployer → quiesce → copy → verify → rebind → resume-deployer flow for **both** PVCs:

1. Suspend `cronjob/deployer` (`KUBECONFIG=~/kubeconfig-homelab kubectl -n agents patch cronjob/deployer -p '{"spec":{"suspend":true}}'`), wait for any active deployer Job to finish, then run `KUBECONFIG=~/kubeconfig-homelab kubectl -n agents scale statefulset/t3code --replicas=0` and wait for `pod/t3code-0` to terminate.
2. Patch both old `local-path` PVs (`data-t3code-0` and `t3state-t3code-0`) to `persistentVolumeReclaimPolicy: Retain`.
3. Create temporary `longhorn-approved` PVCs (`data-t3code-0-longhorn` 20Gi, `t3state-t3code-0-longhorn` 5Gi), copy each with `cp -a` using the same restricted-PSS pod spec (`runAsNonRoot: true`, `runAsUser: 1000`, `fsGroup: 1000`, `seccompProfile: RuntimeDefault`, `allowPrivilegeEscalation: false`, `capabilities: { drop: ["ALL"] }`), and verify file counts match.
4. Rebind the two new Longhorn PVs to `data-t3code-0` and `t3state-t3code-0` with `storageClassName: longhorn-approved`.
5. In git, add `storageClassName: "longhorn-approved"` to both `t3state-pvc.yaml` and `volumeClaimTemplates[0].spec` in `deploy/t3code/manifests.ts`, run `node scripts/ci/render-manifests.ts --write`, and merge.
6. Recreate `StatefulSet/t3code` (`KUBECONFIG=~/kubeconfig-homelab kubectl -n agents delete statefulset/t3code --cascade=orphan && KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/t3code/base`), wait for `pod/t3code-0` Ready, and unsuspend `cronjob/deployer` (`"suspend":false`).

## 3. Failover verification drill

With 2+ nodes Ready and volumes showing `Healthy` (2 replicas):

1. Check which node runs `hermes-0` (or `t3code-0`):
   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get pod hermes-0 -o wide
   ```
2. Simulate a planned drain (`KUBECONFIG=~/kubeconfig-homelab kubectl drain <node> --ignore-daemonsets --delete-emptydir-data`) or an abrupt node loss (power off / disconnect the node).
3. On abrupt node loss nothing fails over by itself: the node goes `NotReady` and the pod stays `Terminating`. Fence the node, then [force the detach](../deploy/longhorn/README.md#forced-detach-after-node-loss); `hermes-0` / `t3code-0` then starts on a node holding a replica.
4. Bring the failed node back online and confirm Longhorn rebuilds the degraded volume back to 2 healthy replicas (`KUBECONFIG=~/kubeconfig-homelab kubectl -n longhorn-system get volumes.longhorn.io`).

## 4. Rollback and cleanup

- **Immediate cutover rollback (before new writes):** `$OLD_PV` holds the pre-migration state. Suspend `cronjob/deployer`, scale the StatefulSet to 0, delete the Longhorn PVC, clear `spec.claimRef` on `$OLD_PV`, recreate the PVC pointing at `$OLD_PV` with `storageClassName: local-path`, revert the `storageClassName` commit, recreate the StatefulSet, and unsuspend `cronjob/deployer`.
- **Rollback after post-cutover writes:** Rebinding directly to `$OLD_PV` discards any writes made after cutover. To preserve post-cutover writes without stale deleted files, suspend `cronjob/deployer`, scale the StatefulSet to 0, provision a fresh `local-path` PVC, run the restricted-PSS copy pod from the Longhorn PVC into the fresh `local-path` PVC (leaving `$OLD_PV` intact as a pre-migration backup), verify file counts match, and rebind that new `local-path` PV to the workload's PVC name.
- **Cleanup:** After verifying failover and a few days of normal operation, delete the retained old `local-path` PVs (`KUBECONFIG=~/kubeconfig-homelab kubectl delete pv "$OLD_PV"`) and remove their leftover host directories under `/var/lib/rancher/k3s/storage/`.
