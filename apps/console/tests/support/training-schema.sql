-- Test-only copy of the Console-facing reconciliation contract in PR #984.
BEGIN;

CREATE SEQUENCE model_reconciliation_runs_published_seq;

CREATE TABLE model_reconciliation_runs (
    run_id text NOT NULL,
    task_id text NOT NULL,
    source_id text NOT NULL,
    source_scope text NOT NULL CHECK (source_scope = 'dedicated-personal'),
    completed_at bigint NOT NULL CHECK (completed_at >= 0),
    published_seq bigint NOT NULL DEFAULT nextval('model_reconciliation_runs_published_seq'),
    mode text NOT NULL CHECK (mode IN ('dry-run', 'live')),
    data jsonb NOT NULL,
    PRIMARY KEY (source_id, run_id),
    CHECK (data->>'runId' IS NOT DISTINCT FROM run_id),
    CHECK (data->>'taskId' IS NOT DISTINCT FROM task_id),
    CHECK (data->>'sourceId' IS NOT DISTINCT FROM source_id),
    CHECK (data->>'sourceScope' IS NOT DISTINCT FROM source_scope),
    CHECK ((data->>'completedAt')::bigint IS NOT DISTINCT FROM completed_at)
);

CREATE INDEX model_reconciliation_runs_task_source_time_idx
    ON model_reconciliation_runs (task_id, source_id, published_seq DESC NULLS LAST, completed_at DESC);

CREATE TABLE model_reconciliation_audit (
    id text PRIMARY KEY,
    run_id text NOT NULL,
    task_id text NOT NULL,
    source_id text NOT NULL,
    source_scope text NOT NULL CHECK (source_scope = 'dedicated-personal'),
    at bigint NOT NULL CHECK (at >= 0),
    published_seq bigint NOT NULL DEFAULT nextval('model_reconciliation_runs_published_seq'),
    mode text NOT NULL CHECK (mode IN ('dry-run', 'live')),
    status text NOT NULL CHECK (status IN ('succeeded', 'failed', 'skipped-overlap')),
    summary text NOT NULL,
    actor text NOT NULL
);

CREATE INDEX model_reconciliation_audit_task_source_publish_order_idx
    ON model_reconciliation_audit (task_id, source_id, published_seq DESC NULLS LAST, at DESC, id DESC);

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
    (data->>'createdAt')::bigint AS created_at,
    (data->>'stageStartedAt')::bigint AS stage_started_at,
    data->'metrics' AS metrics
FROM model_artifacts;

COMMIT;
