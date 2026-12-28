# VictoriaMetrics

Single-node VictoriaMetrics plus kube-state-metrics in `agents`: the metrics backend for Console ([ADR-005](../../docs/adr/adr-005-metrics-logging-stack.md)). Scrape interval 30s, retention 30 days. The 15Gi PVC is not a limit: local-path doesn't enforce sizes, so the data shares the node filesystem that `NodeRootFilesystemNearlyFull` watches. `-storage.minFreeDiskSpaceBytes=15GB` makes VictoriaMetrics refuse writes before the node reaches its disk eviction threshold ([ADR-005 D3](../../docs/adr/adr-005-metrics-logging-stack.md#d3-retention-and-disk-budget)). It uses built-in promscrape: no vmagent, operators, or CRDs.

Scrape targets (ConfigMap `victoriametrics-scrape`):

- kubelet `/metrics` and `/metrics/cadvisor` for every node, scraped directly at the node's InternalIP on port 10250 and verified against the cluster CA.
- kube-state-metrics, limited by its `--resources` allowlist to nodes, pods, jobs/cronjobs, deployments/statefulsets/daemonsets, and PVCs.
- One node-exporter pod per Linux node, discovered in `node-metrics`. It collects only root filesystem statistics; VictoriaMetrics keeps available and total bytes. The namespace permits a recursively read-only host mount, with Baseline audit/warn; the pod itself runs without root, privileges, or a ServiceAccount token. The exporter admits only VictoriaMetrics on TCP 9100, has no egress, and has no Service.
- The ESO controller, through Service `external-secrets/external-secrets-metrics` (`deploy/eso/base/metrics.yaml`), for ExternalSecret readiness.
- Knowledge ingest, through its internal Service on port 3100, for aggregate personal backlog gauges.
- VictoriaMetrics itself.

k3s metrics-server is not scraped; nothing consumes its series.

The vmalert deployment records backup and operations alert state in VictoriaMetrics (`ALERTS`); it does not send notifications. The operations rules flag a full or unobservable node root filesystem, a personal backlog over 100 actionable jobs, outstanding work older than 24 hours with no completion in that time, an unavailable Knowledge metrics scrape, and an unavailable or missing image admission webhook while kube-state-metrics is reachable. See the [node storage policy](../../docs/node-storage-policy.md#capacity-and-retention) for disk response.

## Apply

```sh
kubectl apply -k deploy/policies/base
kubectl apply -k deploy/victoriametrics/base
```

Apply both bases by hand after merge; the workload deployer does not sync VictoriaMetrics or its backup resources. Apply the shared policies first so the backup pod is excluded from broad agents egress.

Scraping uses the read-only `victoriametrics` ServiceAccount, which can read `nodes/metrics`, discover nodes, and list/watch pods in `node-metrics`. It has no `nodes/proxy`, so it cannot exec, attach, or read host logs through the kubelet. Only the backup Job uses B2 credentials.

## Verify

```sh
kubectl -n agents port-forward svc/victoriametrics 8428:8428 &
curl -s 'http://localhost:8428/api/v1/query?query=up'
```

After changing the scrape ConfigMap, have the operator restart the VictoriaMetrics StatefulSet if the running scraper has not loaded the new jobs. Check that `up{job="node-exporter"}` and `node_filesystem_size_bytes{job="node-exporter",mountpoint="/"}` have one healthy series per Linux node.

## Notes

Both services are ClusterIP-only. Ingress is limited to Console and the backup Job → VictoriaMetrics (8428) and VictoriaMetrics → kube-state-metrics (8080).

## Durability and failover

VictoriaMetrics and kube-state-metrics tolerate not-ready/unreachable taints for 30 seconds and get 30 seconds for graceful termination. Each budget allows one unavailable pod and eviction of unhealthy pods, so a drain can proceed at one replica, with downtime. The StatefulSet can still wait for its old pod identity, and local-path cannot move the data to a different node. Fence the old node before forcing replacement or reattaching storage.

## Backup and restore

`agents/victoriametrics-backup` runs nightly at 03:57 (CronJob controller time), mounts `data-victoriametrics-0` read-only, and asks VictoriaMetrics for a native point-in-time snapshot. It archives the snapshot with its links dereferenced, uploads it to `b2:gwkline-homelab-nas:/restic-victoriametrics` with 90 days of retention, and deletes the native snapshot. VictoriaMetrics expires abandoned snapshots after 48 hours. Protect the B2 credentials through the [existing 1Password items](../../docs/secrets-inventory.md). Samples newer than the last successful snapshot can be lost.

```sh
kubectl -n agents create job victoriametrics-backup-seed --from=cronjob/victoriametrics-backup
kubectl -n agents wait --for=condition=complete job/victoriametrics-backup-seed --timeout=3h
kubectl -n agents logs job/victoriametrics-backup-seed
```

For a restore drill, use an **empty spare PVC** and an isolated instance running the same VictoriaMetrics version. For a cutover, suspend the schedule and wait for active backup Jobs before taking a final one-off snapshot with VictoriaMetrics **still running**. Stop it before switching claims. Keep the original claim and PV for rollback whenever possible.

1. Render a Job with `kubectl -n agents create job victoriametrics-restore --from=cronjob/victoriametrics-backup --dry-run=client -o yaml`. Keep its labels and restic settings. Use `restic snapshots --host victoriametrics` in a Job from the same template to list snapshots if needed; set `SNAPSHOT_ID` in the restore Job's env to an explicit ID from a successful backup.
2. Point the data volume at the empty destination PVC, remove `readOnly: true` from both the data mount and the PVC source, and replace the restic container's script with:

```sh
set -eu
set -o pipefail
entries=$(ls -A "/data")
[ -z "$entries" ] || [ "$entries" = "lost+found" ]
restic dump "$SNAPSHOT_ID" /data.tar | tar -xf - -C "/data"
```

3. Apply the edited Job and wait for completion. Discard partial data on failure and retry on a clean destination. Start the isolated instance, check `/health`, then query a known pre-snapshot series over its original time range with `/api/v1/query_range`. After cutover, verify new samples via `up` before resuming scheduled backups.

## Storage migration

Verify Longhorn replica placement across healthy nodes and size the destination for the actual data plus VictoriaMetrics' 15 GB free-space guard. Restore and verify on an explicitly Longhorn-backed staging claim first. Before replacing an existing claim, retain its underlying PV for rollback. With VictoriaMetrics stopped, restore to a prebound replacement claim named `data-victoriametrics-0`, or cut over to a new StatefulSet identity with its own explicitly provisioned claim. Do not edit the existing StatefulSet's immutable claim template in place. If the claim name changes, update the backup Job with it. Roll back by stopping the new writer and rebinding or switching back to the retained old volume.

Longhorn improves volume availability and supports storage-level snapshots, but does not make single-node VictoriaMetrics an HA service. Keep the offsite backup and restore drill. For service-level HA, plan and test a VictoriaMetrics cluster with replicated storage and redundant ingestion/query components rather than scaling this StatefulSet.
