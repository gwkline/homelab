# Personal Model Factory

This workspace contains the private training and evaluation contract for `gavin-voice`, `email-classifier`, and `gavin-review`. Its defaults do not contact any mail service, registry, database, or worker.

- **Specs and rollout:** `taskSpecs` declares data sources, labeling, hardware, frozen holdouts and rolling thresholds. Supply scored holdouts and reconciled samples to `advanceRollout`; the first artifact has no incumbent, while subsequent candidates compare against their promoted parent on matching recent subjects. Gate thresholds apply to confidence lower bounds, not point estimates. The Postgres artifact store records private namespace, immutable lineage and stage; persist each approved transition with `saveTransition` and retry evaluation if the compare-and-set reports a conflict. Holdout locations identify private inputs; they do not provision datasets or upload weights.
- **Outcome flywheel:** Apply `migrations/001_model_factory_outcomes.sql` and `migrations/002_model_factory_email_reconciliation.sql` to an authorized Postgres database, then provide `PostgresOutcomeStore` and `PostgresReconciliationStateStore` with `@homelab/pg`. `ingestTriageLog` accepts the scored JSONL from `apps/email-triage`; `GmailInboxHistoryLive` (`src/gmail-history.ts`) provides a strictly read-only `InboxHistory` adapter over `OAuthReadOnlyMailTransport` (GET-only). Reconstructs events within each prediction horizon from paginated history; stale history, coverage gaps, incomplete pagination, or unprovable archive actors resolve to unknown rather than guessing from current labels. Automated/unknown archives never become training labels or user approvals. Explicit manual corrections (`model_outcome_corrections`) take precedence with provenance and idempotency. `exportDpo` reads edited drafts and returns private JSONL; never log or publish those pairs.
- **Shadow evaluation and Console contract:** `evaluateEmailShadow` (`src/shadow-eval.ts`) compares the current promoted artifact and a registered shadow/canary candidate on identical private eligible rows using local-only inference (`assertLocalInferenceUrl` rejects non-local hosts). It enforces frozen holdouts, paired baseline bounds, leakage rejection, and sample minimums. `AggregateReadStore` (`src/aggregate-contract.ts`, `PostgresAggregateReadStore`) exposes the sanitized `EmailAggregateSnapshot` for Console (`#972`) with last completed run, versions, gates, lineage, freshness, and audit — no raw mail, message IDs, sender domains, OAuth tokens, or invented loss curves (`lossAvailable: false`).

Operator-supplied run IDs and registry-supplied artifact IDs (including parent IDs) and model versions are syntax-constrained free identifiers. Operators and registry writers must not derive these identifiers from mail content.

Rollout counts only reconciled outcomes linked to the candidate artifact and exposed during the current stage. Imported historical triage logs without artifact IDs remain usable for drift reporting, not rollout.

## Email Reconciliation Operations

### 1. Migrations and Restricted DB Roles

Migration 002 supports the main-branch schema without reconciliation objects and replay on the final schema installed by this migration. It refuses earlier PR schemas and partial installations before changing objects or consuming sequence values. Do not edit the schema marker on the publication sequence to bypass this check.

Apply migrations in order as the database owner (no live changes are run during development):

```sh
psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f models/factory/migrations/001_model_factory_outcomes.sql
psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f models/factory/migrations/002_model_factory_email_reconciliation.sql
psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f models/factory/migrations/002_model_factory_roles.sql
```

Provision two separate login roles from 1Password / External Secrets (never commit credentials):

- `model_factory_reconciler`: granted to the reconciliation job user (`SELECT/INSERT/UPDATE/DELETE` on model factory operational tables only; no DDL or superuser).
- `model_factory_console_reader`: granted to Console's read-only user (`SELECT` only on `model_reconciliation_runs`, `model_reconciliation_audit`, and `model_artifacts_public`; explicitly denied private `model_predictions`, `model_outcomes`, `model_draft_edits`, and `model_outcome_corrections`).

### 2. Source-Provenance Admission (#993 Integration Hold) & Deterministic Opt-In Invocation

**Integration hold (#993):** Do not connect a shared account or historical mixed-scope corpus, and do not activate reconciliation based on post-retrieval filtering. Every invocation (dry-run, live, or direct `makeGmailInboxHistory` call) enforces `admitDedicatedPersonalSource` (`src/source-provenance.ts`) **before** any file read, enumeration, Gmail fetch, or log import:

- Requires an explicit opaque non-identifying `sourceId` (`--source-id` / `MODEL_FACTORY_SOURCE_ID`), `scope="dedicated-personal"` (`--source-scope`), `corpusKind="dedicated-personal-log"` (`--source-corpus`), `isolationStatus="verified-isolated"` (`--source-isolation`), and operator attestation (`--source-established-by`, `--source-established-at`).
- Missing, ambiguous (`unknown`), `shared-account`, `mixed-corpus` / `historical-mixed-corpus`, `post-retrieval-only`, or `unverified` provenance fails immediately with `SourceProvenanceError` and zero fetches or imports.
- Aggregate runs and audit entries are isolated by `(task_id, source_id)` with `source_scope = 'dedicated-personal'` enforced at both schema and SQL `CHECK` constraint level.

Default invocation is local no-network dry-run:

```sh
npm --prefix models/factory run reconcile:email -- \
  --dry-run --print-json \
  --source-id personal-mail-v1 \
  --source-scope dedicated-personal \
  --source-corpus dedicated-personal-log \
  --source-isolation verified-isolated \
  --source-established-by operator \
  --source-established-at 1700000000000
```

Live execution requires explicit opt-in (`--live` and `MODEL_FACTORY_OPT_IN=true`), `DATABASE_URL` using the `model_factory_reconciler` login, and read-only Gmail OAuth credentials (`GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_START_HISTORY_ID`) for a dedicated personal-only mailbox injected via environment/1Password. Existing triage (`apps/email-triage`) and suspended cluster triage remain unchanged.

### 3. Bounded Owner-Run Read-Only Smoke Test

To verify against a bounded private slice after applying migrations:

1. Run a dry-run first against a small local JSONL slice:
   ```sh
   npm --prefix models/factory run reconcile:email -- --dry-run --input /path/to/private/predictions.jsonl --batch-size 10 --print-json
   ```
   Confirm `lossAvailable: false`, zero raw mail/message IDs/sender domains in JSON output, and zero DB writes.
2. Run one bounded live pass with explicit opt-in (`--batch-size 10 --horizon-days 7 --run-id smoke-1`), then immediately rerun with the exact same input (`--batch-size 10 --horizon-days 7 --run-id smoke-2`).
3. Verify the immediate rerun reports `imported=0`, adds zero duplicate rows in `model_predictions` / `model_outcomes`, and publishes a fresh sanitized row in `model_reconciliation_runs` readable by `model_factory_console_reader`.

Release evidence must pass both the timestamp-ordered and publication-ordered checks. Publication order can keep release blocked even when the timestamp-ordered check passes:

- A failure published after a successful run still blocks if the clock moved backward.
- A failure at the successful run's exact cutoff still blocks even if the timestamp check's audit ID tie-break picks the success.
- A newly published historical rerun whose cutoff is older than 36 hours supersedes fresh evidence.
- A future-dated skipped or failed audit blocks until a successful live run has a cutoff strictly later than the audit, which means waiting for the clock to pass that timestamp.

Clear these blocks by publishing a new successful live reconciliation with a fresh, non-future cutoff strictly later than the blocking evidence.

The live writer refuses run cutoffs and audit timestamps more than **5 minutes** ahead of the database clock. A refusal publishes neither a run nor an audit and does not advance the publication sequence. The tolerance is not a release grace period: the readers still reject future cutoffs.

An existing far-future record written before this bound can still block release. A timestamp-ranked live run can keep blocking even after a normal run supersedes it in publication order. A live failed or skipped-overlap audit can keep blocking as long as its timestamp is at or after the successful cutoff. To find those records, inspect the future live runs and blocking audits (timestamps are epoch milliseconds):

```sql
SELECT run_id, source_id, completed_at, published_seq
FROM model_reconciliation_runs
WHERE task_id = 'email-classifier' AND mode = 'live'
  AND completed_at > floor(extract(epoch FROM clock_timestamp()) * 1000)
ORDER BY completed_at DESC, run_id DESC;

SELECT run_id, source_id, at, status, published_seq
FROM model_reconciliation_audit
WHERE task_id = 'email-classifier' AND mode = 'live' AND status <> 'succeeded'
  AND at > floor(extract(epoch FROM clock_timestamp()) * 1000)
ORDER BY at DESC, id DESC;
```

If the clock cannot reasonably pass the blocking timestamp (or no later cutoff is representable), the recovery is the [destructive reset below](#4-reset-reconciliation-or-retire-it), followed by a fresh live reconciliation. The writer bound does not repair previously published evidence.

### 4. Reset reconciliation or retire it

1. Disable/stop invoking `reconcile:email` (set `MODEL_FACTORY_OPT_IN=false` or remove the scheduled trigger).
2. Revoke role grants if retiring access:
   ```sql
   REVOKE model_factory_reconciler FROM <reconciler_user>;
   REVOKE model_factory_console_reader FROM <console_reader_user>;
   ```
3. For a reset, take the experimental writers offline, resolve any pending Console release recovery, confirm the target database and schema, and back up anything that must be kept. With explicit operator approval, run the following as the database owner. It destroys the experimental reconciliation evidence, cursors, leases, and operator corrections, but does not touch migration 001 tables:
   ```sql
   BEGIN;
   DROP VIEW IF EXISTS model_artifacts_public;
   DROP TABLE IF EXISTS model_reconciliation_audit, model_reconciliation_runs,
     model_outcome_corrections, model_reconciliation_locks, model_reconciliation_cursors;
   DROP SEQUENCE IF EXISTS model_reconciliation_runs_published_seq;
   COMMIT;
   ```
4. To resume reconciliation, reapply migration 002 and its role grants using the commands above. Before restarting writers, verify that Console shows no reconciliation evidence and a new release request returns `stale-evidence` without checking serving health. Reset never creates fresh evidence; only a new live publication can do that.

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
