# Metric query catalogue

Status per query: verified against the live cluster, or blocked with the exact refusal. Queries copied from a dashboard are NOT verified — see the block record at the bottom before trusting anything below it.

## Node CPU — `sum by (node) (rate(container_cpu_usage_seconds_total{id="/"}[5m]))`

- **Returns:** one series per node: cores in use across all containers on the node (the `id="/"` root cgroup slice), 5-minute rate.
- **Labels:** `node` — the kubelet/cAdvisor relabel stamps `__meta_kubernetes_node_name` onto every kubelet-scraped series.
- **Used by:** Machines list CPU column, machine detail CPU chart, Overview capacity tiles.
- **Status: BLOCKED, unverified.** See the refusal record.

## Node memory — `sum by (node) (container_memory_working_set_bytes{id="/"})`

- **Returns:** one series per node: bytes of working-set memory in use by containers (the metric the OOM killer and the eviction manager actually act on, per the node dashboards).
- **Labels:** `node`, as above.
- **Used by:** Machines list memory column, machine detail memory chart, capacity tiles.
- **Status: BLOCKED, unverified.**

## Node disk — `max by (node) (100 * (1 - kubelet_volume_stats_available_bytes / kubelet_volume_stats_capacity_bytes))`

- **Returns:** one series per node **that has a PersistentVolumeClaim**: percent of the node filesystem in use. ADR-005 records that `kubelet_volume_stats_capacity_bytes` reports the whole node filesystem for every claim — local-path does not enforce PVC sizes — so this reads "how full is the node's disk", not "how full is one volume". A node with no claim has NO series at all: the console renders an absent reading, never a zero.
- **Labels:** `node`, via the same kubelet relabel.
- **Used by:** Machines list disk column, machine detail disk chart, storage overview, the which-volume-fills-first view.
- **Caveat needing Gavin's Grafana check:** whether the `node` label is present on `kubelet_volume_stats_*` in THIS cluster's scrape config is exactly what the refusal below prevented me from confirming.
- **Status: BLOCKED, unverified.**

## The refusal record (2026-12-09, this build host)

The t3code pod runs in the `agents` namespace with a mounted service account. From inside it:

- DNS resolves the cluster Services: `victoriametrics.agents.svc.cluster.local` → `10.43.73.168`, and `KUBERNETES_SERVICE_HOST` → `10.43.0.1`.
- The data plane refuses both:
  - `curl https://10.43.0.1:443/api/v1/nodes` (with the mounted token and CA): `connect to 10.43.0.1 port 443 failed: Connection refused`.
  - `curl http://10.43.73.168:8428/health`: `connect to 10.43.73.168 port 8428 failed: Connection refused`.

Connection refused (not a timeout, not a 403) from a pod whose DNS answers is a NetworkPolicy denying this pod's egress to the API server and to VictoriaMetrics. Nothing about the queries is verified as a result.

## What Gavin can run in Grafana to close the gap

Paste each catalogue query into Grafana's Explore against the VictoriaMetrics datasource and note, per query: does it return one series per node, and does the disk query return anything at all for a node without a PersistentVolumeClaim. Answers recorded here turn the BLOCKED rows into verified ones.
