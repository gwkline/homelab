-- Refuse a different database, hidden rows, or a release with a different layout.
DO $check$
BEGIN
  IF current_database() <> 'immich' OR current_user <> 'immich_app'
     OR EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RAISE EXCEPTION 'Expected the non-superuser Immich application role and database';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_class
    WHERE oid = 'public.shared_link'::regclass AND relkind = 'r'
      AND NOT relrowsecurity AND relowner = current_user::regrole
  ) THEN
    RAISE EXCEPTION 'Unexpected public link table or ownership';
  END IF;
  IF EXISTS (SELECT FROM public.shared_link) THEN
    RAISE EXCEPTION 'Revoke existing public links in Immich before continuing';
  END IF;
  IF NOT has_table_privilege(current_user, 'public.album_user', 'INSERT') THEN
    RAISE EXCEPTION 'Album invitations require separate access';
  END IF;
END
$check$;
