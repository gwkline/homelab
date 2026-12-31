BEGIN;

DO $$
BEGIN
    IF to_regclass('model_outcome_corrections') IS NOT NULL
       AND NOT EXISTS (
           SELECT 1 FROM pg_attribute
           WHERE attrelid = to_regclass('model_outcome_corrections')
             AND attname = 'source_id'
             AND attnum > 0
             AND NOT attisdropped
       )
    THEN
        RAISE EXCEPTION 'Incompatible reconciliation schema: model_outcome_corrections lacks source_id'
            USING ERRCODE = '55000',
                  HINT = 'Preserve the existing data and verify its source provenance before upgrading an earlier PR schema.';
    END IF;
END;
$$;

-- Durable reconciliation cursors: updated strictly after batch commit.
CREATE TABLE IF NOT EXISTS model_reconciliation_cursors (
    task_id text NOT NULL,
    cursor_key text NOT NULL,
    last_predicted_at bigint NOT NULL DEFAULT 0,
    last_prediction_id text NOT NULL DEFAULT '',
    gmail_history_id text,
    input_line_offset bigint NOT NULL DEFAULT 0 CHECK (input_line_offset >= 0),
    last_run_id text NOT NULL,
    updated_at bigint NOT NULL CHECK (updated_at >= 0),
    PRIMARY KEY (task_id, cursor_key)
);

ALTER TABLE model_reconciliation_cursors ADD COLUMN IF NOT EXISTS observation_rotation jsonb;
ALTER TABLE model_reconciliation_cursors ADD COLUMN IF NOT EXISTS input_prefix_digest text;

-- Overlap protection lease table (used alongside advisory locks).
CREATE TABLE IF NOT EXISTS model_reconciliation_locks (
    lock_key text PRIMARY KEY,
    owner_run_id text NOT NULL,
    acquired_at bigint NOT NULL CHECK (acquired_at >= 0),
    expires_at bigint NOT NULL CHECK (expires_at >= acquired_at)
);

-- Private explicit operator corrections with provenance and idempotency.
-- Takes precedence over automated history reconstruction during reconciliation.
CREATE TABLE IF NOT EXISTS model_outcome_corrections (
    id text PRIMARY KEY,
    idempotency_key text NOT NULL,
    task_id text NOT NULL,
    source_id text NOT NULL,
    message_id text NOT NULL,
    prediction_id text REFERENCES model_predictions (id) ON DELETE CASCADE,
    correct_label text NOT NULL CHECK (correct_label IN ('respond', 'archive', 'mark-read')),
    actor text NOT NULL,
    source text NOT NULL,
    reason text NOT NULL DEFAULT '',
    corrected_at bigint NOT NULL CHECK (corrected_at >= 0),
    consumed_at bigint CHECK (consumed_at IS NULL OR consumed_at >= corrected_at),
    consumed_run_id text,
    UNIQUE (task_id, source_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS model_outcome_corrections_task_msg_idx
    ON model_outcome_corrections (task_id, source_id, message_id, corrected_at DESC);
CREATE INDEX IF NOT EXISTS model_outcome_corrections_unconsumed_idx
    ON model_outcome_corrections (task_id, source_id, corrected_at)
    WHERE consumed_at IS NULL;

-- Sanitized aggregate run snapshots published for Console (#972).
-- Isolated by dedicated-personal source_id (#993); never stores raw mail,
-- subjects, snippets, message IDs, sender domains or tokens.
CREATE TABLE IF NOT EXISTS model_reconciliation_runs (
    run_id text NOT NULL,
    task_id text NOT NULL,
    source_id text NOT NULL,
    source_scope text NOT NULL CHECK (source_scope = 'dedicated-personal'),
    completed_at bigint NOT NULL CHECK (completed_at >= 0),
    mode text NOT NULL CHECK (mode IN ('dry-run', 'live')),
    data jsonb NOT NULL,
    PRIMARY KEY (source_id, run_id),
    CHECK (data->>'runId' IS NOT DISTINCT FROM run_id),
    CHECK (data->>'taskId' IS NOT DISTINCT FROM task_id),
    CHECK (data->>'sourceId' IS NOT DISTINCT FROM source_id),
    CHECK (data->>'sourceScope' IS NOT DISTINCT FROM source_scope),
    CHECK ((data->>'completedAt')::bigint IS NOT DISTINCT FROM completed_at)
);

CREATE SEQUENCE IF NOT EXISTS model_reconciliation_runs_published_seq;
ALTER TABLE model_reconciliation_runs ADD COLUMN IF NOT EXISTS published_seq bigint;
ALTER TABLE model_reconciliation_runs ALTER COLUMN published_seq
    SET DEFAULT nextval('model_reconciliation_runs_published_seq');
ALTER SEQUENCE model_reconciliation_runs_published_seq OWNED BY model_reconciliation_runs.published_seq;

DROP INDEX IF EXISTS model_reconciliation_runs_task_source_publish_idx;
CREATE INDEX IF NOT EXISTS model_reconciliation_runs_task_source_publish_order_idx
    ON model_reconciliation_runs (task_id, source_id, published_seq DESC NULLS LAST, completed_at DESC);

-- Sanitized operational audit log for reconciliation and shadow evaluation runs.
CREATE TABLE IF NOT EXISTS model_reconciliation_audit (
    id text PRIMARY KEY,
    run_id text NOT NULL,
    task_id text NOT NULL,
    source_id text NOT NULL,
    source_scope text NOT NULL CHECK (source_scope = 'dedicated-personal'),
    at bigint NOT NULL CHECK (at >= 0),
    mode text NOT NULL CHECK (mode IN ('dry-run', 'live')),
    status text NOT NULL CHECK (status IN ('succeeded', 'failed', 'skipped-overlap')),
    summary text NOT NULL,
    actor text NOT NULL
);

ALTER TABLE model_reconciliation_audit ADD COLUMN IF NOT EXISTS published_seq bigint;
ALTER TABLE model_reconciliation_audit ALTER COLUMN published_seq
    SET DEFAULT nextval('model_reconciliation_runs_published_seq');

-- Preserve known publication order; legacy timestamps only supply missing order.
DO $$
DECLARE
    event record;
    next_publication bigint;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM model_reconciliation_runs WHERE published_seq IS NULL)
       AND NOT EXISTS (SELECT 1 FROM model_reconciliation_audit WHERE published_seq IS NULL)
    THEN
        RETURN;
    END IF;

    IF (SELECT max(completed_at) FROM model_reconciliation_runs WHERE published_seq IS NULL)
        >= (SELECT min(completed_at) FROM model_reconciliation_runs WHERE published_seq IS NOT NULL)
    THEN
        RAISE EXCEPTION 'Incompatible reconciliation history: legacy run cutoffs overlap sequenced run cutoffs'
            USING ERRCODE = '55000',
                  HINT = 'Preserve existing rows and reconcile their publication order before upgrading.';
    END IF;

    -- A non-success audit at the run cutoff blocks under the timestamp gate.
    -- Within each kind use the same tie-breaks as the timestamp readers.
    FOR event IN
        WITH history AS (
            SELECT completed_at AS event_at, 0 AS kind, source_id, run_id AS id, published_seq
                FROM model_reconciliation_runs
            UNION ALL
            SELECT at, 1, '', id, published_seq
                FROM model_reconciliation_audit
        ), validated AS (
            SELECT *,
                published_seq <= max(published_seq) OVER prior_history
                OR (published_seq IS NULL AND max(published_seq) OVER prior_kind IS NOT NULL) AS conflict
            FROM history
            WINDOW prior_history AS (
                ORDER BY event_at, published_seq NULLS FIRST, kind, id COLLATE "C", source_id COLLATE "C"
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            ), prior_kind AS (
                PARTITION BY kind ORDER BY event_at, published_seq NULLS FIRST, id COLLATE "C", source_id COLLATE "C"
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            )
        )
        SELECT *, bool_or(conflict) OVER () AS has_conflict
        FROM validated
        ORDER BY event_at, published_seq NULLS FIRST, kind, id COLLATE "C", source_id COLLATE "C"
    LOOP
        IF event.has_conflict THEN
            RAISE EXCEPTION 'Incompatible reconciliation history: legacy timestamps conflict with known publication order'
                USING ERRCODE = '55000',
                      HINT = 'Preserve existing rows and reconcile their publication order before upgrading.';
        END IF;

        next_publication := nextval('model_reconciliation_runs_published_seq');
        IF event.kind = 0 THEN
            UPDATE model_reconciliation_runs SET published_seq = next_publication
            WHERE source_id = event.source_id AND run_id = event.id;
        ELSE
            UPDATE model_reconciliation_audit SET published_seq = next_publication
            WHERE id = event.id;
        END IF;
    END LOOP;
END;
$$;

ALTER TABLE model_reconciliation_runs ALTER COLUMN published_seq SET NOT NULL;
ALTER TABLE model_reconciliation_audit ALTER COLUMN published_seq SET NOT NULL;

DROP INDEX IF EXISTS model_reconciliation_audit_task_source_time_idx;
DROP INDEX IF EXISTS model_reconciliation_audit_task_source_publish_order_idx;
CREATE INDEX model_reconciliation_audit_task_source_publish_order_idx
    ON model_reconciliation_audit (task_id, source_id, published_seq DESC NULLS LAST, at DESC, id DESC);

-- Sanitized view of artifact lineage and stage metadata for Console read-only role.
CREATE OR REPLACE VIEW model_artifacts_public AS
SELECT
    id AS artifact_id,
    task_id,
    model_version,
    parent_id AS parent_artifact_id,
    data->>'datasetDigest' AS dataset_digest,
    data->>'specDigest' AS spec_digest,
    data->>'gitSha' AS git_sha,
    data->>'registryNamespace' AS registry_namespace,
    data->>'stage' AS stage,
    typed.created_at,
    typed.stage_started_at,
    COALESCE((
        SELECT jsonb_object_agg(key, value)
        FROM jsonb_each(CASE WHEN jsonb_typeof(data->'metrics') = 'object'
            THEN data->'metrics' ELSE '{}'::jsonb END)
        WHERE key IN ('respond-recall', 'rubric-score', 'draft-accepted')
          AND jsonb_typeof(value) = 'number'
          AND value BETWEEN '0'::jsonb AND '1'::jsonb
    ), '{}'::jsonb) AS metrics
FROM model_artifacts
CROSS JOIN LATERAL (
    SELECT
        CASE WHEN jsonb_typeof(data->'createdAt') = 'number'
             AND data->>'createdAt' ~ '^[0-9]{1,16}$'
            THEN (data->>'createdAt')::bigint END AS created_at,
        CASE WHEN jsonb_typeof(data->'stageStartedAt') = 'number'
             AND data->>'stageStartedAt' ~ '^[0-9]{1,16}$'
            THEN (data->>'stageStartedAt')::bigint END AS stage_started_at
) typed
WHERE id COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
  AND model_version COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$'
  AND (parent_id IS NULL OR parent_id COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$')
  AND task_id IN ('email-classifier', 'gavin-review', 'gavin-voice')
  AND data->>'registryNamespace' = 'personal-models/' || task_id
  AND data->>'stage' IN ('shadow', 'canary', 'promote', 'rollback')
  AND data->>'datasetDigest' ~ '^sha256:[a-f0-9]{64}$'
  AND data->>'specDigest' ~ '^sha256:[a-f0-9]{64}$'
  AND data->>'gitSha' ~ '^([a-f0-9]{40}|[a-f0-9]{64})$'
  AND typed.created_at BETWEEN 0 AND 8640000000000000
  AND typed.stage_started_at BETWEEN typed.created_at AND 8640000000000000;

COMMIT;
