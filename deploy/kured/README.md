# kured — weekly reboots and manual maintenance

Ubuntu unattended-upgrades installs security patches; its own automatic reboot is disabled. The kured DaemonSet separately watches the host’s `/var/run/reboot-required` and can cordon, drain and reboot in its **Sunday 04:00–06:00 America/New_York** window. The cluster lock limits it to one node at a time. That lock does not prove that taking a node offline is safe: a sole control plane still loses API service, a budget only governs voluntary disruption, and backups can run past their scheduled start.

## What the pinned daemon enforces

The digest-pinned [kured 1.23.0 source](https://github.com/kubereboot/kured/blob/1.23.0/cmd/kured/main.go) matches the rendered flags: concurrency 1, drain timeout 10 minutes, reboot delay 1 minute, and node annotations enabled. The annotations mark reboot activity; there is no `kured.io/drain-block` inhibitor in this version. `--force-reboot` allows reboot **despite a failed drain**, not “reboot now”; the deployment does not enable it. Upstream supports Prometheus and `--blocking-pod-selector` inhibitors before accepting the reboot, but neither is configured here. On restart, kured can uncordon and release its lock before API/DNS/route, storage and workload recovery have been verified.

**The CLI below is manual-only. Unattended kured reboots remain ungated by it.** Do not treat this procedure as an unattended safeguard unless a supported inhibitor is separately enabled and proven end to end. This procedure does not change the pinned image, schedule, lock, reboot policy, or security updates.

## Assess one node at a time

From the repository root with Node 24 and dependencies installed:

```sh
npm --prefix tools/failover-drill run --silent maintenance -- \
  --target "$node" --phase pre-drain --evidence "$snapshot" --format human
```

Use either `--evidence` with a private version-1 JSON snapshot, or `--kubeconfig` with an explicit readable kubeconfig for the intended cluster, never an implicit context. The kubeconfig path only reads Nodes, pods on the target, and policy/v1 disruption budgets (not needed at return); it cannot establish external evidence and cannot report `safe` on its own. Collect a complete snapshot independently when making a decision. Use `--format json` for the versioned decision and finding codes. The default evidence limit is five minutes (`--max-age-seconds`); `--now` is for reproducible replays, not extending the freshness of a live decision. Codes: `0` safe, `3` unsafe, `4` approval required, `5` unknown, `1` invalid evidence, `2` invalid invocation. Unknown takes precedence over approval, and a known unsafe finding blocks regardless of unknowns.

1. **Pre-drain.** Identify the intended cluster and node, coordinate with the maintenance owner, confirm there is no concurrent or interrupted work, and schedule the manual operation outside the unattended reboot window. Collect new evidence. Stop on unsafe or unknown; for approval-required, get explicit approval of the named downtime before proceeding. Approval never overrides a safety finding.
2. **Post-drain, before reboot.** Have the authorized operator cordon and drain under the existing eviction policy and then take a fresh `post-drain` snapshot. Confirm the node is cordoned and drained, and no non-DaemonSet workloads, writers or worker leases remain. Confirm the surviving API/quorum, routes, workloads and storage remain within the approved plan. If the drain fails, the lock owner changes, or the maintenance window is interrupted, stop and reconcile with the maintenance owner. Only then may the operator separately authorize and perform the reboot. The CLI does none of these actions.
3. **Return to service.** Wait for Ready, verify the fresh API, DNS and route probes from the intended client, confirm storage rebuilds are done, and check recovered workloads and quorum. The authorized operator controls return to scheduling; never auto-uncordon based on the report. Recollect evidence and run `return-to-service` with the node Ready and uncordoned. Do not touch the next host until this gate is safe. Do not force a drain or detach, delete pods, bypass PDBs, or clear locks to get a passing report.

**Activation:** No cluster apply. Operators opt in by running the assessor with private, fresh input and following the manual checks. **Rollback:** Stop using the tool and revert this change if needed. If maintenance is already in progress, stop before the next disruptive action and hand the node state to the authorized maintenance owner for recovery; reverting the tool changes no cluster state.

### Evidence and synthetic transcript

The schema is in [maintenance-schema.ts](../../tools/failover-drill/src/maintenance-schema.ts); [maintenance-fixture.ts](../../tools/failover-drill/tests/maintenance-fixture.ts) contains complete synthetic snapshots. Use the same reviewed logical IDs across collectors and a new target/phase snapshot at each gate:

- Project enrolled hosts and observed reachability from fleet (#974), not candidate intent or the intended quorum profile. Supply #979 placement results backed by a witness: exclude the target and all already unavailable hosts before reboot, and all currently unavailable hosts at return. An offline optional machine does not by itself block another node.
- Project actual membership, started state and health from #977, excluding learners from the voter count. Do not substitute the transition gate’s overall verdict or Kubernetes Ready for etcd health.
- Carry #976’s `placeNow` and `rebuildAfterHostLoss` results with a fresh storage observation and reviewed per-volume gates. Check fencing and writer safety for this maintenance, plus local PV writers, RWO node locks, database failover, backups/restores and rebuilds. Do not infer replication from a StorageClass or a successful Longhorn placement plan.
- Supply live PDB status and matched target pods, maintenance ownership and locks, singleton and topology dependencies, and active session/lease **counts only**. Take fresh API, DNS and route probe results from the authorized client (#967 owns the probes). Use `unknown` or omit unverified sections; do not substitute zero or green. Keep snapshots and real identifiers out of Git.

The [CLI tests](../../tools/failover-drill/tests/maintenance.test.ts) replay the following with `--now 2026-01-01T00:01:00Z`; no maintenance commands are executed. First lines with process exits:

```text
pre-drain: unsafe (test-server-a at 2026-01-01T00:01:00Z)              [3: sole control plane]
pre-drain: safe (test-server-a at 2026-01-01T00:01:00Z)                [0: healthy three-voter]
pre-drain: approval-required (test-optional at 2026-01-01T00:01:00Z)   [4: pinned outage]
post-drain: safe (test-server-a at 2026-01-01T00:01:00Z)               [0: drained]
return-to-service: safe (test-server-a at 2026-01-01T00:01:00Z)        [0: recovered]
pre-drain: unknown (test-server-a at 2026-01-01T00:01:00Z)             [5: missing probes]
```
