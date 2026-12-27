BEGIN;

ALTER TABLE model_worker_jobs ADD COLUMN IF NOT EXISTS data_class text
    CHECK (data_class IN ('synthetic', 'work', 'family', 'private-eval'));

COMMIT;
