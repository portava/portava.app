-- Narrow only the stamp decoration table. The award owns deletion via its foreign key.
-- Default grants may have given the service role more access than 4463 requested.
BEGIN;

REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.passport_stamp_styles FROM service_role;

DO $stamp_permissions$
DECLARE
  capability text;
  blocked text[] := ARRAY['DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
BEGIN
  IF current_setting('server_version_num')::integer >= 170000 THEN
    EXECUTE 'REVOKE MAINTAIN ON TABLE public.passport_stamp_styles FROM service_role';
    blocked := array_append(blocked, 'MAINTAIN');
  END IF;

  -- Stop on inherited privileges. Do not change other roles or global defaults.
  FOREACH capability IN ARRAY blocked LOOP
    IF has_table_privilege('service_role', 'public.passport_stamp_styles', capability) THEN
      RAISE EXCEPTION 'Unexpected service privilege on passport_stamp_styles: %', capability;
    END IF;
  END LOOP;
  IF has_any_column_privilege('service_role', 'public.passport_stamp_styles', 'REFERENCES') THEN
    RAISE EXCEPTION 'Unexpected service REFERENCES on a stamp style column';
  END IF;
  FOREACH capability IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE'] LOOP
    IF NOT has_table_privilege('service_role', 'public.passport_stamp_styles', capability) THEN
      RAISE EXCEPTION 'Missing service privilege on passport_stamp_styles: %', capability;
    END IF;
  END LOOP;
END
$stamp_permissions$;

COMMIT;
