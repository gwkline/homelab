BEGIN;

DO $migration$
DECLARE
    schema_name text := current_schema();
    marker_prefix constant text := 'model-factory-002-final-v1:';
    reset_hint constant text := 'See the explicit operator reset procedure in models/factory/README.md.';
    sequence_name constant text := 'model_reconciliation_runs_published_seq';
    round integer;
    manifest jsonb;
    expected jsonb;
    marker text;
    mismatches text;
BEGIN
    PERFORM pg_advisory_xact_lock(1824786491, 2);

    -- Record the installed definitions, not row contents or the sequence's current value.
    FOR round IN 1..2 LOOP
        SELECT COALESCE(jsonb_object_agg(c.relname, jsonb_build_object(
            'kind', c.relkind,
            'columns', (SELECT jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod),
                a.attnotnull, a.attidentity, a.attgenerated, a.attcollation::regcollation::text,
                pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum)
                FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped),
            'constraints', (SELECT jsonb_object_agg(k.conname, jsonb_build_array(pg_get_constraintdef(k.oid), k.convalidated))
                FROM pg_constraint k WHERE k.conrelid = c.oid),
            'indexes', (SELECT jsonb_object_agg(i.indexrelid::regclass::text,
                jsonb_build_array(pg_get_indexdef(i.indexrelid), i.indisvalid, i.indisready))
                FROM pg_index i WHERE i.indrelid = c.oid),
            'index', CASE WHEN c.relkind IN ('i', 'I') THEN pg_get_indexdef(c.oid) END,
            'view', CASE WHEN c.relkind = 'v' THEN pg_get_viewdef(c.oid) END,
            'sequence', (SELECT to_jsonb(s) - 'seqrelid' FROM pg_sequence s WHERE s.seqrelid = c.oid),
            'sequence_owner', (SELECT jsonb_build_array(d.refobjid::regclass::text, a.attname)
                FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
                WHERE c.relkind = 'S' AND d.classid = 'pg_class'::regclass AND d.objid = c.oid
                  AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i'))
        ) || COALESCE((
            SELECT jsonb_build_object('triggers', jsonb_object_agg(t.tgname,
                jsonb_build_array(pg_get_triggerdef(t.oid), t.tgenabled)))
            FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal
            HAVING count(*) > 0
        ), '{}'::jsonb)), '{}'::jsonb),
        max(obj_description(c.oid, 'pg_class')) FILTER (WHERE c.relname = sequence_name)
        INTO manifest, marker
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = schema_name AND (c.relname = 'model_artifacts_public'
            OR c.relname ~ '^model_(reconciliation_|outcome_corrections($|_))');

        IF round = 2 THEN
            EXECUTE format('COMMENT ON SEQUENCE %I.%I IS %L', schema_name, sequence_name, marker_prefix || manifest::text);
            RETURN;
        END IF;

        IF manifest <> '{}'::jsonb THEN
            IF marker IS NULL OR NOT starts_with(marker, marker_prefix) THEN
                SELECT string_agg(key, ', ' ORDER BY key) INTO mismatches
                FROM jsonb_object_keys(manifest) AS key;

                RAISE EXCEPTION 'Incompatible reconciliation schema: unmarked earlier or partial schema (found %)', mismatches
                    USING ERRCODE = '55000', HINT = reset_hint;
            END IF;

            BEGIN
                expected := substr(marker, length(marker_prefix) + 1)::jsonb;
            EXCEPTION WHEN invalid_text_representation THEN
                RAISE EXCEPTION 'Incompatible reconciliation schema: invalid marker on %', sequence_name
                    USING ERRCODE = '55000', HINT = reset_hint;
            END;

            IF manifest IS DISTINCT FROM expected THEN
                SELECT string_agg(COALESCE(a.key, b.key), ', ' ORDER BY COALESCE(a.key, b.key)) INTO mismatches
                FROM jsonb_each(manifest) a FULL JOIN jsonb_each(expected) b ON a.key = b.key
                WHERE a.value IS DISTINCT FROM b.value;

                RAISE EXCEPTION 'Incompatible reconciliation schema: definitions differ for %', mismatches
                    USING ERRCODE = '55000', HINT = reset_hint;
            END IF;

            RETURN;
        END IF;

        -- Durable reconciliation cursors: updated strictly after batch commit.
        CREATE TABLE model_reconciliation_cursors (
            task_id text NOT NULL,
            cursor_key text NOT NULL,
            last_predicted_at bigint NOT NULL DEFAULT 0,
            last_prediction_id text NOT NULL DEFAULT '',
            gmail_history_id text,
            input_line_offset bigint NOT NULL DEFAULT 0 CHECK (input_line_offset >= 0),
            last_run_id text NOT NULL,
            updated_at bigint NOT NULL CHECK (updated_at >= 0),
            observation_rotation jsonb,
            input_prefix_digest text,
            PRIMARY KEY (task_id, cursor_key)
        );

        -- Overlap protection lease table (used alongside advisory locks).
        CREATE TABLE model_reconciliation_locks (
            lock_key text PRIMARY KEY,
            owner_run_id text NOT NULL,
            acquired_at bigint NOT NULL CHECK (acquired_at >= 0),
            expires_at bigint NOT NULL CHECK (expires_at >= acquired_at)
        );

        -- Private explicit operator corrections with provenance and idempotency.
        -- Takes precedence over automated history reconstruction during reconciliation.
        CREATE TABLE model_outcome_corrections (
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

        CREATE INDEX model_outcome_corrections_task_msg_idx
            ON model_outcome_corrections (task_id, source_id, message_id, corrected_at DESC);
        CREATE INDEX model_outcome_corrections_unconsumed_idx
            ON model_outcome_corrections (task_id, source_id, corrected_at)
            WHERE consumed_at IS NULL;

        CREATE SEQUENCE model_reconciliation_runs_published_seq;

        -- Sanitized aggregate run snapshots published for Console (#972).
        -- Isolated by dedicated-personal source_id (#993); never stores raw mail,
        -- subjects, snippets, message IDs, sender domains or tokens.
        CREATE TABLE model_reconciliation_runs (
            run_id text NOT NULL,
            task_id text NOT NULL,
            source_id text NOT NULL,
            source_scope text NOT NULL CHECK (source_scope = 'dedicated-personal'),
            completed_at bigint NOT NULL CHECK (completed_at >= 0),
            mode text NOT NULL CHECK (mode IN ('dry-run', 'live')),
            data jsonb NOT NULL,
            published_seq bigint NOT NULL DEFAULT nextval('model_reconciliation_runs_published_seq'),
            PRIMARY KEY (source_id, run_id),
            CHECK (data->>'runId' IS NOT DISTINCT FROM run_id),
            CHECK (data->>'taskId' IS NOT DISTINCT FROM task_id),
            CHECK (data->>'sourceId' IS NOT DISTINCT FROM source_id),
            CHECK (data->>'sourceScope' IS NOT DISTINCT FROM source_scope),
            CHECK ((data->>'completedAt')::bigint IS NOT DISTINCT FROM completed_at)
        );

        ALTER SEQUENCE model_reconciliation_runs_published_seq OWNED BY model_reconciliation_runs.published_seq;

        CREATE INDEX model_reconciliation_runs_task_source_publish_order_idx
            ON model_reconciliation_runs (task_id, source_id, published_seq DESC, completed_at DESC);

        -- Sanitized operational audit log for reconciliation and shadow evaluation runs.
        CREATE TABLE model_reconciliation_audit (
            id text PRIMARY KEY,
            run_id text NOT NULL,
            task_id text NOT NULL,
            source_id text NOT NULL,
            source_scope text NOT NULL CHECK (source_scope = 'dedicated-personal'),
            at bigint NOT NULL CHECK (at >= 0),
            mode text NOT NULL CHECK (mode IN ('dry-run', 'live')),
            status text NOT NULL CHECK (status IN ('succeeded', 'failed', 'skipped-overlap')),
            summary text NOT NULL,
            actor text NOT NULL,
            published_seq bigint NOT NULL DEFAULT nextval('model_reconciliation_runs_published_seq')
        );

        CREATE INDEX model_reconciliation_audit_task_source_publish_order_idx
            ON model_reconciliation_audit (task_id, source_id, published_seq DESC, at DESC, id DESC);

        -- Sanitized view of artifact lineage and stage metadata for Console read-only role.
        CREATE VIEW model_artifacts_public AS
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
    END LOOP;
END;
$migration$;

COMMIT;
