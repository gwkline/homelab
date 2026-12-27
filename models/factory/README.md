# Personal Model Factory

This workspace contains the private training and evaluation contract for `gavin-voice`, `email-classifier`, and `gavin-review`. Its defaults do not contact any mail service, registry, database, or worker.

- **Specs and rollout:** `taskSpecs` declares data sources, labeling, hardware, frozen holdouts and rolling thresholds. Supply scored holdouts and reconciled samples to `advanceRollout`; the first artifact has no incumbent, while subsequent candidates compare against their promoted parent on matching recent subjects. Gate thresholds apply to confidence lower bounds, not point estimates. The Postgres artifact store records private namespace, immutable lineage and stage; persist each approved transition with `saveTransition` and retry evaluation if the compare-and-set reports a conflict. Holdout locations identify private inputs; they do not provision datasets or upload weights.
- **Outcome flywheel:** Apply `migrations/001_model_factory_outcomes.sql` and `migrations/002_model_factory_email_reconciliation.sql` to an authorized Postgres database, then provide `PostgresOutcomeStore` and `PostgresReconciliationStateStore` with `@homelab/pg`. `ingestTriageLog` accepts the scored JSONL from `apps/email-triage`; `GmailInboxHistoryLive` (`src/gmail-history.ts`) provides a strictly read-only `InboxHistory` adapter over `OAuthReadOnlyMailTransport` (GET-only). Reconstructs events within each prediction horizon from paginated history; stale history, coverage gaps, incomplete pagination, or unprovable archive actors resolve to unknown rather than guessing from current labels. Automated/unknown archives never become training labels or user approvals. Explicit manual corrections (`model_outcome_corrections`) take precedence with provenance and idempotency. `exportDpo` reads edited drafts and returns private JSONL; never log or publish those pairs.
- **Shadow evaluation and Console contract:** `evaluateEmailShadow` (`src/shadow-eval.ts`) compares the current promoted artifact and a registered shadow/canary candidate on identical private eligible rows using local-only inference (`assertLocalInferenceUrl` rejects non-local hosts). It enforces frozen holdouts, paired baseline bounds, leakage rejection, and sample minimums. `AggregateReadStore` (`src/aggregate-contract.ts`, `PostgresAggregateReadStore`) exposes the sanitized `EmailAggregateSnapshot` for Console (`#972`) with last completed run, versions, gates, lineage, freshness, and audit — no raw mail, message IDs, sender domains, OAuth tokens, or invented loss curves (`lossAvailable: false`).
- **Workers:** Compose `WorkerCoordinatorLive` with `PostgresWorkerQueue` (or the in-memory queue for tests) and your host's `ServingController`. Run jobs via `runNext`; the callback receives the leased MacBook M3 36 GB (MLX) or 3060 Ti 8 GB (CUDA) worker. Serving adapters must wait until serving has released memory before acknowledging pause, and make resume idempotent. Resume is attempted even if the job fails, is interrupted, or pause fails. A failed resume or coordinator crash holds the durable lease; an operator must confirm the job stopped and serving is healthy before clearing it.

Rollout counts only reconciled outcomes linked to the candidate artifact and exposed during the current stage. Imported historical triage logs without artifact IDs remain usable for drift reporting, not rollout.

## Email Reconciliation Operations

### 1. Migrations and Restricted DB Roles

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

### 4. Rollback

1. Disable/stop invoking `reconcile:email` (set `MODEL_FACTORY_OPT_IN=false` or remove the scheduled trigger).
2. Revoke role grants if retiring access:
   ```sql
   REVOKE model_factory_reconciler FROM <reconciler_user>;
   REVOKE model_factory_console_reader FROM <console_reader_user>;
   ```
3. To drop the reconciliation tables added in migration 002 without touching migration 001 tables:
   ```sql
   BEGIN;
   DROP VIEW IF EXISTS model_artifacts_public;
   DROP TABLE IF EXISTS model_reconciliation_audit, model_reconciliation_runs,
     model_outcome_corrections, model_reconciliation_locks, model_reconciliation_cursors;
   COMMIT;
   ```

Offline tests: `npx vitest run --project @homelab/model-factory`.
