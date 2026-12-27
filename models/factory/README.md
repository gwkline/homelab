# Personal Model Factory

This workspace contains the private training and evaluation contract for `gavin-voice`, `email-classifier`, and `gavin-review`. Its defaults do not contact any mail service, registry, database, or worker.

- **Specs and rollout:** `taskSpecs` declares data sources, labeling, hardware, frozen holdouts and rolling thresholds. Supply scored holdouts and reconciled samples to `advanceRollout`; the first artifact has no incumbent, while subsequent candidates compare against their promoted parent on matching recent subjects. Gate thresholds apply to confidence lower bounds, not point estimates. The Postgres artifact store records private namespace, immutable lineage and stage; persist each approved transition with `saveTransition` and retry evaluation if the compare-and-set reports a conflict. Holdout locations identify private inputs; they do not provision datasets or upload weights.
- **Outcome flywheel:** Apply `migrations/001_model_factory_outcomes.sql` to an authorized Postgres database, then provide `PostgresOutcomeStore` with the repo's `@homelab/pg` layer. `ingestTriageLog` accepts the scored JSONL from email-triage; provide an `InboxHistory` adapter and call `reconcileTriage` periodically over the desired prediction lookback. The adapter must reconstruct history as of each prediction's deadline and return no observation when history is incomplete. Automated/unknown archives do not become training labels. Older scored logs lack many respond probabilities; threshold reports count missing scores rather than treating them as zero. Start a new data backfill if changing the outcome horizon for already persisted outcomes. `exportDpo` reads edited drafts and returns private JSONL; never log or publish those pairs.

Rollout counts only reconciled outcomes linked to the candidate artifact and exposed during the current stage. Imported historical triage logs without artifact IDs remain usable for drift reporting, not rollout.

Offline tests: `npx vitest run --project @homelab/model-factory`.

## Local model workers

Nothing here enrolls hosts, deploys a worker service, discovers hardware, or enables remote execution. The old MLX/CUDA profiles are fixtures, not enrollment. To try the isolated fixture on an independent host, sign in to that host using your normal approved OS or SSH access and obtain a checkout through your normal repository access. With Node 24 and the repo dependencies installed, run:

```sh
npm --prefix models/factory run smoke:worker -- --opt-in
```

The smoke uses a fresh in-memory queue and inventory, a no-op fixture serving adapter, and an allowlisted CPU calculation. It needs no cluster, database, model provider, mail, or GPU credentials and accepts no payload, command or URL. Expect a checksum over 256 synthetic samples, `leaseReleased: true`, an `UNAPPROVED` diagnostic for the rejected fixture, and `acceleratorCheck.status: "skipped"`. This verifies dispatch, not accelerator hardware or remote connectivity.

For a separately approved integration, compose `WorkerCoordinatorLive` with `WorkerInventory`, `WorkerQueue` and the host's `ServingController`. In your trusted local integration, explicitly enroll with `yield* inventory.upsertWorker(approvedRecord)` or validate fleet intent and locally verified GPU/memory evidence with `adaptFleetHostToWorkerCandidate` first. Keep real inventory outside git. Use pseudonymous worker and host IDs, the same stable physical device ID for every alias, a measured spare budget after reserve, and a verified memory type (not system RAM for CUDA). Start with synthetic data and explicitly permit only the intended tasks. Use `recordHeartbeat` for fresh local measurements, including reachability, occupancy, and handoff availability. Fleet approval alone never enrolls a worker. A result such as `{"eligible":false,"reasons":["STALE_HEARTBEAT","INSUFFICIENT_FREE_MEMORY"]}` means the job stays queued until an eligible worker can lease it.

Use `PostgresWorkerQueue` only with an authorized database and the same queue for every dispatcher managing a device; the in-memory layer cannot fence across processes. A DB owner must apply `001_model_factory_outcomes.sql` and `003_model_worker_data_class.sql` before starting the new dispatcher. Grant its authenticated role only the needed queue-table access (`SELECT`, `INSERT`, `UPDATE`); use your approved secret distribution and TLS policy. No Kubernetes RBAC or privileged agent is needed. Stop old dispatchers and resolve existing leases before switching legacy worker IDs to canonical physical device IDs. Make serving pause cooperative and wait for it to release memory; resume must be idempotent. Both are keyed by physical device. Treat the runner return as provisional: publish only after `runNext` succeeds; do not write artifacts from inside its callback.

To roll back, stop running the smoke (there is no persistent state). For an enrolled worker, run `yield* inventory.setWorkerState(workerId, "draining")` in the integration, stop dispatchers before reverting the code, and confirm any running work has finished and serving is healthy. Use `yield* inventory.setWorkerState(workerId, "active")` to re-enable on the new code. A crash, lost heartbeat during a run or failed resume leaves the device fenced. Stop dispatch for that device and verify the previous job and coordinator have stopped and serving is healthy before running:

```ts
yield *
  queue.recoverDeviceLease(physicalDeviceId, {
    confirmedJobStopped: true,
    confirmedServingHealthy: true,
    reason: "Operator verified the previous run stopped and serving recovered",
  });
```

Recovery interrupts the abandoned queue entry, never replays it. Keep the additive database column on code rollback; do not run old dispatchers against queued non-synthetic jobs, since they cannot enforce data class admission.
