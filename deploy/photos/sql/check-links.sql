-- Run with psql as the application role before admitting any proxy traffic.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;
SET LOCAL statement_timeout = '5s';
\ir require-empty-links.sql
DO $check$
BEGIN
  IF has_any_column_privilege(current_user, 'public.shared_link', 'INSERT') THEN
    RAISE EXCEPTION 'Public link creation is still permitted';
  END IF;
END
$check$;
COMMIT;
