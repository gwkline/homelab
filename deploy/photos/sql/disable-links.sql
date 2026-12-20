-- Isolated pilot only, after migrations, with the application stopped.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;
SET LOCAL statement_timeout = '5s';
LOCK TABLE public.shared_link IN ACCESS EXCLUSIVE MODE NOWAIT;
\ir require-empty-links.sql
REVOKE INSERT ON TABLE public.shared_link FROM immich_app;
-- Inherited or column grants must not silently defeat the restriction.
DO $check$
BEGIN
  IF has_any_column_privilege(current_user, 'public.shared_link', 'INSERT') THEN
    RAISE EXCEPTION 'Public link creation is still permitted';
  END IF;
END
$check$;
COMMIT;
