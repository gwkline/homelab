BEGIN;

CREATE TABLE IF NOT EXISTS model_artifacts (
    id text PRIMARY KEY,
    data jsonb NOT NULL,
    parent_id text GENERATED ALWAYS AS (data->>'parentArtifactId') STORED REFERENCES model_artifacts (id),
    task_id text GENERATED ALWAYS AS (data->>'taskId') STORED NOT NULL,
    model_version text GENERATED ALWAYS AS (data->>'modelVersion') STORED NOT NULL,
    UNIQUE (task_id, model_version),
    CHECK (data->>'artifactId' IS NOT DISTINCT FROM id),
    CHECK (parent_id IS DISTINCT FROM id)
);

CREATE INDEX IF NOT EXISTS model_artifacts_parent_idx ON model_artifacts (parent_id);

CREATE TABLE IF NOT EXISTS model_predictions (
    id text PRIMARY KEY,
    data jsonb NOT NULL,
    task_id text GENERATED ALWAYS AS (data->>'taskId') STORED NOT NULL,
    message_id text GENERATED ALWAYS AS (data->>'messageId') STORED NOT NULL,
    predicted_at bigint GENERATED ALWAYS AS ((data->>'predictedAt')::bigint) STORED NOT NULL,
    artifact_id text GENERATED ALWAYS AS (data->>'artifactId') STORED REFERENCES model_artifacts (id),
    CHECK (data->>'id' IS NOT DISTINCT FROM id)
);

CREATE INDEX IF NOT EXISTS model_predictions_task_time_idx ON model_predictions (task_id, predicted_at);
CREATE INDEX IF NOT EXISTS model_predictions_message_idx ON model_predictions (task_id, message_id, predicted_at DESC);
CREATE INDEX IF NOT EXISTS model_predictions_artifact_idx ON model_predictions (artifact_id);

CREATE TABLE IF NOT EXISTS model_draft_edits (
    id text PRIMARY KEY,
    data jsonb NOT NULL,
    prediction_id text GENERATED ALWAYS AS (data->>'predictionId') STORED NOT NULL REFERENCES model_predictions (id),
    edited_at bigint GENERATED ALWAYS AS ((data->>'editedAt')::bigint) STORED NOT NULL,
    CHECK (data->>'id' IS NOT DISTINCT FROM id)
);

CREATE INDEX IF NOT EXISTS model_draft_edits_time_idx ON model_draft_edits (edited_at);
CREATE INDEX IF NOT EXISTS model_draft_edits_prediction_idx ON model_draft_edits (prediction_id);

CREATE TABLE IF NOT EXISTS model_outcomes (
    id text PRIMARY KEY REFERENCES model_predictions (id),
    data jsonb NOT NULL,
    observed_at bigint GENERATED ALWAYS AS ((data->>'observedAt')::bigint) STORED NOT NULL,
    CHECK (data->>'predictionId' IS NOT DISTINCT FROM id)
);

CREATE INDEX IF NOT EXISTS model_outcomes_time_idx ON model_outcomes (observed_at);

CREATE TABLE IF NOT EXISTS model_worker_jobs (
    id text PRIMARY KEY,
    task_id text NOT NULL,
    backend text NOT NULL CHECK (backend IN ('mlx', 'cuda')),
    min_memory_gb double precision NOT NULL CHECK (min_memory_gb > 0 AND min_memory_gb < 'Infinity'::double precision),
    enqueued_at bigint NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'leased', 'succeeded', 'failed', 'interrupted', 'resume-failed')),
    worker_id text,
    CHECK ((status = 'queued' AND worker_id IS NULL) OR (status <> 'queued' AND worker_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS model_worker_jobs_queue_idx ON model_worker_jobs (backend, enqueued_at, id) WHERE status = 'queued';
CREATE UNIQUE INDEX IF NOT EXISTS model_worker_jobs_lease_idx ON model_worker_jobs (worker_id) WHERE status IN ('leased', 'resume-failed');

COMMIT;
