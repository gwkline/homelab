# Console

## When a feed reads "Not confirmed live"

Each watched feed lists first and shows those rows at once. It reads live only once a watch vouches for them: the API server's WatchList end marker where it sends one, otherwise the first bookmark or change from an ordinary watch opened at the list's version. Waiting never counts, because a watch that opened can still answer with an error.

On a server without WatchList, a quiet feed therefore stays unconfirmed until its first bookmark, which k3s sends about once a minute. Kubernetes does not promise bookmarks. A server that sends neither a marker, a bookmark nor a change keeps the feed unconfirmed: rows and changes still show, but never as live, and Console lists again about every ten minutes. Meanwhile pages say "Not confirmed live", Issues never reads all clear for credential sync, and pod logs and actions that need a live feed stay unavailable.

## Machines fleet publisher

Machines keeps its live Kubernetes watch for registered-node readiness. A separate, read-only-to-the-cluster publisher runs the Console image in `CONSOLE_FLEET_PUBLISHER_ONLY` mode every five minutes. It reads registered nodes and contact times, assigned work and its CPU and memory requests, service backends, routes, and bound volumes. It validates a version `"1"` [Machines snapshot](../../packages/domain/src/machine-fleet.ts) before replacing the single data key in `agents/console-fleet-snapshot`. The Console server reads that file from a read-only volume via `CONSOLE_FLEET_SNAPSHOT_PATH`; it gains no API permissions.

For activation, follow the [scoped deployment runbook](../../deploy/console/README.md#machines-fleet-publisher): pin `KUBECONFIG=~/kubeconfig-homelab` on every command that invokes `kubectl`, read back existing objects and review the diff, then apply only a reviewed copy of `deploy/console/base/fleet-publisher.yaml` and the individual `agents/console-kube-api` NetworkPolicy from the home render. Never apply the whole base or home overlay for this change. Let the deployer roll the Console Deployment and verify that Machines reads the published snapshot.

If declared hosts are needed, supply the optional `inventory.json` key in `agents/console-fleet-inventory` using the [FleetInventory contract](../../packages/domain/src/fleet.ts). Use public logical host IDs (for enrolled hosts, match their registered node names). Declare on-demand workers as `intermittent` only if they exist in approved inventory; omitting inventory does not synthesize workers. Intent does not report power state, join a machine to the cluster, or provide usable capacity by itself. The publisher never copies inventory addresses, hardware identifiers, or mount paths and does not read Secrets. Do not include private details in logical names.

Requests are scheduling reservations, not utilization. Device counts, if reported, do not establish a GPU model, free video memory, or eligibility to run a model. Capacity for a bound volume assigned to one host is not disk free space. A ready copy on another machine is evidence of separate placement, not a failover test; replacement scheduling, voting membership, actual power and disk usage are not inferred. Failed collection leaves the last good snapshot unchanged. After 15 minutes the reader reports it as stale without stopping the live feed. It also distinguishes malformed, unreadable, and unconfigured files.

For local tests against a synthetic Kubernetes API, set `CONSOLE_FLEET_OUTPUT_PATH` to write a file atomically instead of patching the ConfigMap. The development/Playwright server defaults to the checked-in [`fleet-snapshot.json`](fixtures/fleet-snapshot.json) through the same reader. Its long expiry is only for reproducible synthetic fixtures.
