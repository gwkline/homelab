# VictoriaMetrics

Single-node VictoriaMetrics plus kube-state-metrics in `agents`: the metrics backend for Console ([ADR-005](../../docs/adr/adr-005-metrics-logging-stack.md)). Scrape interval 30s, retention 30 days. The 15Gi PVC is not a limit: local-path doesn't enforce sizes, so the data shares the node filesystem the `homelab-node-filesystem` alert watches. `-storage.minFreeDiskSpaceBytes=15GB` makes VictoriaMetrics refuse writes before the node reaches its disk eviction threshold ([ADR-005 D3](../../docs/adr/adr-005-metrics-logging-stack.md#d3-retention-and-disk-budget)). It uses built-in promscrape: no vmagent, operators, or CRDs.

Scrape targets (ConfigMap `victoriametrics-scrape`):

- kubelet `/metrics` and `/metrics/cadvisor` for every node, scraped directly at the node's InternalIP on port 10250 and verified against the cluster CA.
- kube-state-metrics, limited by its `--resources` allowlist to nodes, pods, jobs/cronjobs, deployments/statefulsets/daemonsets, and PVCs.
- The ESO controller, through Service `external-secrets/external-secrets-metrics` (`deploy/eso/base/metrics.yaml`), for ExternalSecret readiness.
- VictoriaMetrics itself.

k3s metrics-server is not scraped; nothing consumes its series.

## Apply

```sh
kubectl apply -k deploy/victoriametrics/base
```

There are no secrets: scraping uses the read-only `victoriametrics` ServiceAccount, which can read `nodes/metrics` and discover nodes. It has no `nodes/proxy`, so it cannot exec, attach, or read host logs through the kubelet.

## Verify

```sh
kubectl -n agents port-forward svc/victoriametrics 8428:8428 &
curl -s 'http://localhost:8428/api/v1/query?query=up'
```

## Notes

Both services are ClusterIP-only. Ingress is limited to Console and the backup rule evaluator → VictoriaMetrics (8428), and VictoriaMetrics → kube-state-metrics (8080). Metrics are disposable telemetry and not backed up.

## Backup health

The `backup-alerts` Deployment evaluates Kubernetes Job and CronJob metrics once a minute. It flags missing schedules, PostgreSQL or PVC daily jobs and the Work VM restore drill overdue by 36 hours, NAS backup/restore or PVC repository checks overdue by eight days, and NAS check/prune overdue by 35 days. Photos is opt-in: only present, unsuspended CronJobs alert (backup overdue by 36 hours, restore drill by eight days). Failed Jobs remain flagged until a newer successful run while their schedule is monitored. A new schedule without a success is measured from its creation.

Query `ALERTS{alertname=~"BackupScheduleStale|LatestBackupJobFailed",alertstate="firing"}` in VictoriaMetrics, or port-forward `deployment/backup-alerts 8880:8880` in `agents` to view its rules. These are in-cluster alerts, not notifications; there is no configured external receiver to warn if the entire cluster is offline.
