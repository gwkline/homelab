# Host operations

## Fleet inventory and onboarding

`fleet inspect` checks declared intent against observed readiness. `fleet plan` adds a manual onboarding plan; it does not execute it. From the repository root with Node 24:

```sh
node tools/host-ops/src/fleet-main.ts inspect --fixture tools/host-ops/fixtures/fleet/2-node-baseline.json --now 2026-07-01T13:00:00Z
node tools/host-ops/src/fleet-main.ts plan --fixture tools/host-ops/fixtures/fleet/4-node-ha-qualified.json --now 2026-07-01T13:00:00Z --format json
```

The fixtures are synthetic: an offline existing worker, one additional worker candidate, two opportunistic candidates (one intermittent and one still unknown), and two server candidates. They do not describe the live fleet or prove HA.

Keep real inventory and observations **outside Git**. Pass separate private files with `--inventory PATH --observed PATH`; both are versioned JSON documents (`schemaVersion: "1"`), equivalent to the corresponding sections of a fixture. The contract is `@homelab/domain/fleet`, not the Console topology. Use stable logical aliases for hosts, filesystems, NICs and volume ties. Put addresses, hardware identifiers and paths only in their explicit private fields. Never put credentials in these files. Supply only evidence from an operator's local host inputs or separately supplied cluster data. Unknown or absent evidence is not an approval; use `"unknown"` for unavailable measurements, not guessed specs.

Table is the default output. JSON provides versioned per-host evidence, eligibility and blocker codes. Optional `--now ISO` uses the same clock for all observations (set it for reproducible results); `--max-age-hours N` defaults to 24 and `--expected-k3s-version VERSION` defaults to the host-ops k3s pin. Future-dated observations are blocked. A candidate with no k3s installation reports `"none"` for role and version; an already registered candidate is held for reconciliation, not converted. An inspection with blockers still exits successfully; unreadable or invalid input exits 1, and incorrect usage exits 2.

### Before approving hardware

- Verify physical identity, wired Ethernet, one applicable NIC and default route, and stable DHCP reservations ([#895](https://github.com/gwkline/homelab/issues/895)).
- Verify time sync, supported k3s, measured CPU and memory headroom, sustained power and availability. Only explicitly approved always-on candidates can be selected for server duty. An installed GPU is not allocatable until the device plugin is ready and reports devices.
- Verify filesystem identity, approved use, correct mounts, free space and local-volume dependencies. Server candidates need a verified `etcd-data` filesystem; positive free space is an evidence check, not a capacity budget.
- Approve workload trust boundaries separately from hardware. No discovery, role recommendation or taint alone grants workload/data trust or proves isolation. Review tolerations and test isolation before admitting any work.

### Separate worker and server paths

Keep today's server, Work T3 pinned on agent-1, and desktop-only Docker, NAS and GPU dependencies in place. If both new desktops qualify for server/etcd duty, the tool can recommend a target of three voting servers (the existing server and both newcomers); it never proposes two as a resting state or four as the target. Otherwise it reports single-server risk and identifies only qualified, approved worker candidates for opportunistic capacity. That capacity is not evidence of storage redundancy or API availability.

Pick the path before registration. After explicit approval, new workers join as agents. Intended servers do **not** first join as agents; any HA transition needs separate approval and the [server runbook](../../docs/runbook-server-cluster.md), including tested recovery and quorum checks. Hold unapproved candidates out of general scheduling at first registration with `--node-taint=homelab.io/unapproved=true:NoSchedule`, not a later label. The plan also uses that taint for approved new registrations until admission is verified; never taint existing nodes through this plan.

The CLI only reads the supplied local JSON files and writes the redacted report to stdout. It does not discover the LAN, use kubeconfig, read tokens, spawn subprocesses, write files, install software, or operate disks. In particular it never runs `bootstrap.ts`, which can grow an LVM volume and initialize a datastore. No activation or rollback is needed for this CLI. If a separately approved onboarding goes wrong, stop further joins, protect pinned data and local volumes, use the manual worker removal checklist or server quorum recovery procedure as appropriate, and re-inspect.
