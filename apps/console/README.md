# Console

## Machines fleet snapshot

The only publisher activation path is the opt-in [personal scope](../../deploy/console/README.md#personal-publishers-opt-in). With `CONSOLE_PUBLISH_SCOPE=personal`, `CONSOLE_FLEET_PUBLISHER_ONLY` mode publishes workload readiness for the reviewed allowlist in a version `"1"` [Machines snapshot](../../packages/domain/src/machine-fleet.ts) with `coverage` set and no hosts. Without that exact scope it reads and writes nothing. Console shows the coverage as partial and assesses no machine from it; the live Machines watch is unaffected. After 15 minutes, or while its observation time is still ahead of Console's clock, the reader reports the snapshot as stale and its readiness as unknown.

The same contract describes full host snapshots, but no publisher mode collects one, and Console rejects them, along with any other snapshot not marked personal, unless `CONSOLE_PERSONAL_EVIDENCE_ONLY=false`. No file can declare itself current for longer than 15 minutes, in either mode. The development/Playwright server reads the checked-in [`fleet-snapshot.json`](fixtures/fleet-snapshot.json); and allows its long expiry so that synthetic data stays reproducible. It sets the flag to `false` only when the flag is unset and neither `CONSOLE_FLEET_SNAPSHOT_PATH` nor `CONSOLE_OVERVIEW_EVIDENCE_PATH` is supplied; set it yourself to read your own full snapshot.
