# Loki

Cluster logs, kept for 30 days: well past the 24-hour TTL on sandbox Jobs, so finished runs stay debuggable after `kubectl logs` stops working. Loki runs single-binary on a 10Gi PVC. Two Grafana Alloy peers exclude the `photos` namespace and read the remaining pods' logs through the API (`pods/log`; no hostPath, no privilege). [Console](../../docs/console/log-search.md) queries Loki over its ClusterIP.

Alloy clusters the pod-log source so a healthy peer ring assigns each target to one collector. The pods prefer separate nodes but can share one. Each ordinal's PVC holds its log positions and write-ahead log across pod restarts. A surviving peer takes over targets, but the ring does not share offsets: ownership changes or partitions can replay lines, and a permanently lost PVC can lose unshipped logs. The WAL only buffers a bounded time window; it is not a Loki backup.

## Apply

```sh
kubectl apply -k deploy/loki/base
```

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
- Logs are not backed up.
