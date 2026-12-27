BEGIN;

ALTER TABLE model_worker_jobs ADD COLUMN IF NOT EXISTS data_class text
    CHECK (data_class IN ('synthetic', 'work', 'family', 'private-eval'));

ALTER TABLE model_worker_jobs ADD COLUMN IF NOT EXISTS lease_generation bigint NOT NULL DEFAULT 0;

COMMIT;
