# Loki

Cluster logs, kept for 30 days: well past the 24-hour TTL on sandbox Jobs, so finished runs stay debuggable after `kubectl logs` stops working. Loki runs single-binary on a 10Gi PVC. Two Grafana Alloy peers exclude the `photos` namespace and read the remaining pods' logs through the API (`pods/log`; no hostPath, no privilege). [Console](../../docs/console/log-search.md) queries Loki over its ClusterIP.

Alloy clusters the pod-log source so a healthy peer ring assigns each target to one collector. The pods prefer separate nodes but can share one. Each ordinal's PVC holds its log positions and write-ahead log across pod restarts. A surviving peer takes over targets, but the ring does not share offsets: ownership changes or partitions can replay lines, and a permanently lost PVC can lose unshipped logs. The WAL only buffers a bounded time window; it is not a Loki backup.

## Apply

```sh
kubectl apply -k deploy/policies/base
kubectl apply -k deploy/loki/base
```

Apply both bases by hand after merge; the workload deployer does not sync Loki or its backup resources. Apply the shared policies first so the backup pod is excluded from broad agents egress.

When replacing the old single Alloy Deployment, first scale `deployment/alloy` to zero and wait for its pod to terminate, then apply the base and delete the old Deployment. The controllers can coexist under Kubernetes, but running both would double-tail the same targets. Check that both StatefulSet peers are joined before testing a peer restart.

## Labels

| Label              | Source                                                 |
| ------------------ | ------------------------------------------------------ |
| `namespace`        | pod namespace                                          |
| `workload`         | pod label `app` / `app.kubernetes.io/name` / `k8s-app` |
| `job_name`         | pod label `batch.kubernetes.io/job-name` (the run id)  |
| `pod`, `container` | names                                                  |

Pod env is never read, so commands, issue text, and secrets can't become labels. Cardinality and volume are capped in Loki (`max_global_streams_per_user: 50000`, `ingestion_rate_mb: 1` with a burst of 4).

## Redaction

Before storage, Alloy's `loki.process "redact"` stage rewrites Authorization/API-key headers, GitHub tokens (ghp_, gho_, github_pat_ and similar), and `sk-…` model keys. This is best-effort pattern matching: it narrows exposure, it doesn't guarantee it.

## Verify

```sh
node tools/new-job/src/main.ts loki-smoke 'echo hello-from-run-$RANDOM'
kubectl -n sandbox wait --for=condition=complete job/loki-smoke --timeout=180s
kubectl -n sandbox delete job loki-smoke
kubectl -n agents port-forward svc/loki 3100:3100 &
curl -s 'http://localhost:3100/loki/api/v1/query_range' --get \
  --data-urlencode 'query={namespace="sandbox", job_name="loki-smoke"}'
```

## Notes

- The 10Gi PVC is not a limit: local-path doesn't enforce sizes, so Loki's chunks share the node disk with everything else. The budget is retention times ingest rate. `ingestion_rate_mb: 1` caps a log flood at about 7 GB/day of compressed chunks ([ADR-005 D3](../../docs/adr/adr-005-metrics-logging-stack.md#d3-retention-and-disk-budget)). If a flood persists, find the noisy workload (`sum by (workload) (bytes_over_time({namespace=~".+"}[1h]))`) or lower `retention_period`.
- Delivery is at least once: an Alloy restart may re-read lines the kubelet still holds. Logs from pods deleted during a collector outage are lost.
- Node and journald logs that don't run as pods are out of scope; collecting them would need a privileged DaemonSet.

## Durability and failover

Loki and Alloy tolerate not-ready/unreachable taints for 30 seconds and get 30 seconds for graceful termination. Each budget allows one unavailable pod, including eviction of unhealthy pods; draining a one-replica workload therefore causes downtime rather than blocking the drain. A disconnected StatefulSet pod may still hold its identity, and the local-path PVC cannot follow it to another node. Do not force-delete the old pod or reattach storage until the old node is fenced (confirmed unable to write).

## Backup and restore

`agents/loki-backup` runs nightly at 03:37 (CronJob controller time) and keeps 90 days in the independent restic repo `b2:gwkline-homelab-nas:/restic-loki`. It mounts `data-loki-0` read-only and archives the filesystem, including the WAL and TSDB metadata. This is a best-effort live copy, not a point-in-time Loki snapshot: WAL writes or compaction can race the read. For a consistent migration copy, pause Alloy, gracefully stop Loki and run a one-off backup with Loki stopped. Data newer than the last usable backup can be lost. Credentials come from [existing 1Password items](../../docs/secrets-inventory.md).

```sh
kubectl -n agents create job loki-backup-seed --from=cronjob/loki-backup
kubectl -n agents wait --for=condition=complete job/loki-backup-seed --timeout=3h
kubectl -n agents logs job/loki-backup-seed
```

For a restore drill, use an **empty spare PVC** and an isolated Loki instance with the same version and schema. For a cutover, suspend the CronJob, let active Jobs finish, and stop Alloy and Loki before switching claims. Keep the original claim and underlying PV for rollback whenever possible.

1. Render a new Job with `kubectl -n agents create job loki-restore --from=cronjob/loki-backup --dry-run=client -o yaml`. Keep its labels and restic settings. Use `restic snapshots --host loki` in a Job from the same template to list snapshots if needed; choose an explicit snapshot ID from a successful backup. Set `SNAPSHOT_ID` to that ID in the restore Job's env.
2. Point the data volume at the empty destination PVC and remove `readOnly: true` from both the data mount and the PVC source. Replace the restic container's script with:

```sh
set -eu
set -o pipefail
entries=$(ls -A "/data")
[ -z "$entries" ] || [ "$entries" = "lost+found" ]
restic dump "$SNAPSHOT_ID" /data.tar | tar -xf - -C "/data"
```

3. Apply the edited Job and wait for completion. If it fails, discard the partial restore and retry on a clean destination. Start the isolated Loki, wait for `/ready`, and query a known log line from before the snapshot via `/loki/api/v1/query_range` with the original time range. Only then cut over. After restarting Loki and Alloy, verify fresh ingestion too, then resume scheduled backups.

## Storage migration

To move to Longhorn, first verify healthy replica placement across nodes and enough capacity for the actual data (local-path does not enforce the 10Gi request). Provision an explicitly Longhorn-backed staging claim and rehearse the restore. At cutover take the stopped-writer backup above and keep the old PV with a `Retain` reclaim policy before deleting or replacing any claim. While Loki is stopped, either prebind a claim named `data-loki-0` to the replacement PV or migrate to a new StatefulSet identity with its own explicitly provisioned claim; do not change the existing StatefulSet's immutable claim template in place. Restore and verify before serving traffic. Update the backup Job's claim reference if the identity changes. Roll back by stopping the new writer and rebinding or switching back to the retained old volume.

For object storage, first test a separate bucket and a new TSDB schema period starting at a future UTC date. Keep the existing filesystem period and its PVC readable for historical queries until that period's data ages out; changing the old period's backend does not migrate its chunks or indexes. Keep backing up local state such as the WAL; protect the object store separately. Before scaling Loki, configure a shared object store and an appropriate multi-instance ring and replication factor, and test reads, writes and node loss. A replicated PVC or a PDB alone does not make the current single-binary setup HA.
