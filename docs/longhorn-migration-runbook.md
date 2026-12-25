# Longhorn stateful storage migration and failover runbook

Safely migrate stateful workloads (`hermes`, `t3code`) from node-bound `local-path` PVCs to replicated `longhorn-replicated` volumes so pods fail over across nodes without data loss.

`local-path` remains the cluster default StorageClass and existing PVCs are untouched until you run this migration per workload.

> **CloudBeaver note:** CloudBeaver was removed from the cluster in PR #886 (`3c74cd6e`); its `cloudbeaver-admin` secret and any leftover PVC are orphaned. If CloudBeaver is reintroduced later, provision its PVC with `storageClassName: longhorn-replicated` from day one instead of migrating from `local-path`.

## 0. Pre-flight checks

Run on every cluster node (server and agents):

```sh
systemctl is-active iscsid        # must print "active"
dpkg -s open-iscsi nfs-common >/dev/null && echo ok
```

Run from your laptop (`export KUBECONFIG=~/kubeconfig-homelab`):

```sh
kubectl -n longhorn-system get pods
kubectl get storageclass local-path longhorn-replicated
kubectl -n longhorn-system get recurringjob
```

Confirm:

- `longhorn-manager` is Running on every node, CSI pods are Ready, and `longhorn-replicated` has `RECLAIMPOLICY=Retain` and `VOLUMEBINDINGMODE=WaitForFirstConsumer`.
- `local-path` is still `(default)`.
- At least 2 nodes are Ready if you want immediate 2-way replication. (A single online node also works in `Degraded` mode and rebuilds the second replica automatically once a second node joins.)

## 1. Migrate `hermes` (`agents/data-hermes-0`, 20Gi)

`StatefulSet.spec.volumeClaimTemplates` is immutable, so switching `storageClassName` requires deleting the StatefulSet with `--cascade=orphan` (or scaled to 0) and recreating it. `persistentVolumeClaimRetentionPolicy` is set to `Retain` for both `whenDeleted` and `whenScaled`, so deleting the StatefulSet never deletes existing PVCs.

### 1.1 Quiesce and copy

```sh
kubectl -n agents scale statefulset/hermes --replicas=0
kubectl -n agents wait --for=delete pod/hermes-0 --timeout=120s

# Create the new Longhorn PVC alongside the existing local-path PVC
kubectl -n agents apply -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data-hermes-0-longhorn
  namespace: agents
spec:
  accessModes: ["ReadWriteOnce"]
  storageClassName: longhorn-replicated
  resources:
    requests:
      storage: 20Gi
EOF

# Copy data with permissions/timestamps preserved
kubectl -n agents run hermes-migrate --rm -i --restart=Never \
  --image=busybox:1.37 --overrides='{
    "spec": {
      "securityContext": {"fsGroup": 1000},
      "containers": [{
        "name": "migrate",
        "image": "busybox:1.37",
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

1. Keep the old `local-path` PV as a rollback copy by setting its reclaim policy to `Retain`:
   ```sh
   OLD_PV=$(kubectl -n agents get pvc data-hermes-0 -o jsonpath='{.spec.volumeName}')
   kubectl patch pv "$OLD_PV" -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
   ```
2. Record the new Longhorn PV name (`NEW_PV=$(kubectl -n agents get pvc data-hermes-0-longhorn -o jsonpath='{.spec.volumeName}')`) — `longhorn-replicated` already uses `Retain`.
3. Delete both PVC objects (`data-hermes-0` and `data-hermes-0-longhorn`), clear `spec.claimRef` on `$NEW_PV`, and recreate `data-hermes-0` bound to `$NEW_PV` with `storageClassName: longhorn-replicated`:
   ```sh
   kubectl -n agents delete pvc data-hermes-0 data-hermes-0-longhorn
   kubectl patch pv "$NEW_PV" --type=json -p '[{"op":"remove","path":"/spec/claimRef"}]'
   kubectl -n agents apply -f - <<EOF
   apiVersion: v1
   kind: PersistentVolumeClaim
   metadata:
     name: data-hermes-0
     namespace: agents
   spec:
     accessModes: ["ReadWriteOnce"]
     storageClassName: longhorn-replicated
     volumeName: ${NEW_PV}
     resources:
       requests:
         storage: 20Gi
   EOF
   ```
4. In git, set `storageClassName: "longhorn-replicated"` on `volumeClaimTemplates[0].spec` in `deploy/hermes/manifests.ts`, run `node scripts/ci/render-manifests.ts --write`, and merge.
5. Delete and recreate the StatefulSet (immutability of `volumeClaimTemplates`):
   ```sh
   kubectl -n agents delete statefulset/hermes --cascade=orphan
   kubectl apply -k deploy/hermes/base
   kubectl -n agents rollout status statefulset/hermes --timeout=180s
   ```
6. Confirm `hermes-0` is Ready, its workspace data is intact, and the Longhorn volume shows 2 healthy replicas (or 1 in single-node degraded mode).

## 2. Migrate `t3code` (`agents/data-t3code-0` 20Gi + `agents/t3state-t3code-0` 5Gi)

`t3code` mounts two PVCs:

- `data-t3code-0` (20Gi, from `volumeClaimTemplates`)
- `t3state-t3code-0` (5Gi, standalone manifest `deploy/t3code/base/t3state-pvc.yaml`)

Follow the exact same quiesce → copy → verify → rebind flow for **both** PVCs:

1. `kubectl -n agents scale statefulset/t3code --replicas=0` and wait for `pod/t3code-0` to terminate.
2. Patch both old `local-path` PVs (`data-t3code-0` and `t3state-t3code-0`) to `persistentVolumeReclaimPolicy: Retain`.
3. Create temporary `longhorn-replicated` PVCs (`data-t3code-0-longhorn` 20Gi, `t3state-t3code-0-longhorn` 5Gi), copy each with `cp -a` via a temporary pod (`fsGroup: 1000`), and verify file counts match.
4. Rebind the two new Longhorn PVs to `data-t3code-0` and `t3state-t3code-0` with `storageClassName: longhorn-replicated`.
5. In git, add `storageClassName: "longhorn-replicated"` to both `t3state-pvc.yaml` and `volumeClaimTemplates[0].spec` in `deploy/t3code/manifests.ts`, run `node scripts/ci/render-manifests.ts --write`, and merge.
6. Recreate `StatefulSet/t3code` (`kubectl -n agents delete statefulset/t3code --cascade=orphan && kubectl apply -k deploy/t3code/base`) and wait for `pod/t3code-0` Ready.

## 3. Failover verification drill

With 2+ nodes Ready and volumes showing `Healthy` (2 replicas):

1. Check which node runs `hermes-0` (or `t3code-0`):
   ```sh
   kubectl -n agents get pod hermes-0 -o wide
   ```
2. Simulate a planned drain (`kubectl drain <node> --ignore-daemonsets --delete-emptydir-data`) or an abrupt node loss (power off / disconnect the node).
3. Expected timeline on abrupt node loss:
   - Kubernetes marks the node `NotReady` (~40s).
   - The pod's 30s `NoExecute` tolerations for `node.kubernetes.io/not-ready` and `node.kubernetes.io/unreachable` expire.
   - Longhorn's `nodeDownPodDeletionPolicy: delete-both-statefulset-and-deployment-pod` force-deletes the stuck `Terminating` pod, detaches the volume from the dead node, and reattaches it on a surviving node.
   - `hermes-0` / `t3code-0` reaches `Ready` on the surviving node with its state intact.
4. Bring the failed node back online and confirm Longhorn rebuilds the degraded volume back to 2 healthy replicas (`kubectl -n longhorn-system get volumes.longhorn.io`).

## 4. Rollback and cleanup

- **Rollback:** Scale the StatefulSet to 0, delete the Longhorn PVC, clear `spec.claimRef` on the retained `$OLD_PV`, recreate the PVC pointing at `$OLD_PV` with `storageClassName: local-path`, and scale back to 1.
- **Cleanup:** After verifying failover and a few days of normal operation, delete the retained old `local-path` PVs (`kubectl delete pv "$OLD_PV"`) and remove their leftover host directories under `/var/lib/rancher/k3s/storage/`.
