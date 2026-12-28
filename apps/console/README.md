# Console

## Optional Machines fleet publisher

Machines always keeps its existing live Kubernetes watch. To add published inventory, compute, and offline-impact evidence, set `CONSOLE_FLEET_SNAPSHOT_PATH` on the **server** to an absolute path to a read-only, operator-managed JSON file. Without it, Machines has only the live feed. The Console does not collect this evidence, run the publisher, or need new Kubernetes permissions.

Publish the version `"1"` Machines projection documented in [`@homelab/domain/machine-fleet`](../../packages/domain/src/machine-fleet.ts). Use the logical host IDs defined by the fleet inventory contract and, for enrolled hosts, the same IDs as the live Machines watch. Project declared intent and observed role separately. Record availability, enrollment, actual allocatable and requested compute, separately measured GPU VRAM, and distinct system, scratch, physical-volume, and PVC readings. Use `"unknown"` for missing readings and `null` for missing last-seen timestamps or GPU models. Offline-impact sections describe the publisher's read-only, single-host scenario, not proof of live failover.

Set `generatedAt` to the ISO 8601 publication time and `maxAgeSeconds` to the evidence's permitted age. Keep publishing before expiry and replace the file atomically; the server re-reads a regular file of at most 1 MiB on the Machines RPC. The response distinguishes stale, malformed, unreadable, and unconfigured configurations. Never publish the private inventory directly: remove IP and MAC addresses, private hardware identifiers, filesystem paths, external URLs, and credentials. Impact links must be Console-local paths. Invalid payloads are rejected, and diagnostics do not echo file paths, payload contents, or parse errors.

The development/Playwright server defaults to the checked-in [`fleet-snapshot.json`](fixtures/fleet-snapshot.json) through the same adapter. Its long expiry is only for reproducible synthetic fixtures; do not use it as the production freshness policy.

To disable the feature in production, unset the variable and restart the Console; the original live Machines watch continues to work.
