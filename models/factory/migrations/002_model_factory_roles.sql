-- Restricted least-privilege DB roles for Model Factory email reconciliation
-- and Console aggregate readback.
--
-- Apply as a database owner/admin after migrations 001 and 002.
-- Grant these NOLOGIN roles to dedicated per-workload login users managed
-- via External Secrets / 1Password (never embed passwords in git).
--
-- Example (set login credentials interactively or via External Secrets):
--   CREATE USER email_reconciler_app WITH LOGIN;
--   GRANT model_factory_reconciler TO email_reconciler_app;
--
--   CREATE USER console_training_reader WITH LOGIN;
--   GRANT model_factory_console_reader TO console_training_reader;

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'model_factory_reconciler') THEN
        CREATE ROLE model_factory_reconciler NOLOGIN NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'model_factory_console_reader') THEN
        CREATE ROLE model_factory_console_reader NOLOGIN NOINHERIT;
    END IF;
END
$$;

-- Reconciler role: read/write on model factory operational tables only.
-- No DDL, no superuser, no access to unrelated schemas.
-- The reset below names this migration's own relations, so a replay restores
-- these grants without removing one another component gave the role.
REVOKE ALL ON TABLE
    model_artifacts,
    model_predictions,
    model_outcomes,
    model_draft_edits,
    model_outcome_corrections,
    model_reconciliation_cursors,
    model_reconciliation_locks,
    model_reconciliation_runs,
    model_reconciliation_audit,
    model_artifacts_public
FROM model_factory_reconciler;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    model_artifacts,
    model_predictions,
    model_outcomes,
    model_outcome_corrections,
    model_reconciliation_cursors,
    model_reconciliation_locks,
    model_reconciliation_runs,
    model_reconciliation_audit
TO model_factory_reconciler;

GRANT SELECT (prediction_id), DELETE ON TABLE model_draft_edits TO model_factory_reconciler;
GRANT USAGE ON SEQUENCE model_reconciliation_runs_published_seq TO model_factory_reconciler;

-- Console reader role: strictly read-only on sanitized aggregate tables/views.
-- Explicitly denied access to private prediction, outcome, draft-edit and
-- manual-correction tables.
-- Console's release journal grant (deploy/console/training-releases.sql) is
-- on a table this migration does not own and is left in place.
REVOKE ALL ON TABLE
    model_artifacts,
    model_predictions,
    model_outcomes,
    model_draft_edits,
    model_outcome_corrections,
    model_reconciliation_cursors,
    model_reconciliation_locks,
    model_reconciliation_runs,
    model_reconciliation_audit,
    model_artifacts_public
FROM model_factory_console_reader;

GRANT SELECT ON TABLE
    model_reconciliation_runs,
    model_reconciliation_audit,
    model_artifacts_public
TO model_factory_console_reader;

COMMIT;
