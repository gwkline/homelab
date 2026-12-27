BEGIN;

CREATE TABLE IF NOT EXISTS console_training_releases (
    operation_id uuid PRIMARY KEY,
    actor text NOT NULL,
    at bigint NOT NULL,
    action text NOT NULL CHECK (action IN ('promote', 'rollback')),
    from_id text NOT NULL,
    to_id text NOT NULL,
    result text NOT NULL CHECK (result IN ('requested', 'applied', 'conflict', 'rolled-back', 'health-failed'))
);

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'console_training_release') THEN
        CREATE ROLE console_training_release NOLOGIN;
    END IF;
END
$$;

GRANT SELECT ON console_training_releases TO model_factory_console_reader;
GRANT SELECT, INSERT, UPDATE ON console_training_releases TO console_training_release;
GRANT SELECT, UPDATE (data) ON model_artifacts TO console_training_release;

COMMIT;
