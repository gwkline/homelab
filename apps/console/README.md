# Console

## Machines fleet snapshot

The only publisher activation path is the opt-in [personal scope](../../deploy/console/README.md#personal-publishers-opt-in). With `CONSOLE_PUBLISH_SCOPE=personal`, `CONSOLE_FLEET_PUBLISHER_ONLY` mode publishes workload readiness for the reviewed allowlist in a version `"1"` [Machines snapshot](../../packages/domain/src/machine-fleet.ts) with `coverage` set and no hosts. Without that exact scope it reads and writes nothing. Console shows the coverage as partial and assesses no machine from it; the live Machines watch is unaffected. After 15 minutes the reader reports the snapshot as stale and its readiness as unknown.

The same contract describes full host snapshots, but no publisher mode collects one, and Console rejects them, along with any other snapshot not marked personal, unless `CONSOLE_PERSONAL_EVIDENCE_ONLY=false`; the development server sets that for its synthetic fixtures. The development/Playwright server reads the checked-in [`fleet-snapshot.json`](fixtures/fleet-snapshot.json); its long expiry is only for reproducible synthetic fixtures.
