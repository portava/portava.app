-- Provisional Server-6 slot, isolated qualification only. Requires 4420.
-- Keep real deletion disabled. Drain old workers before changing the approved list.
-- The reverse restores the definition only. It cannot recover erased data.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $change$
DECLARE
  t oid := to_regprocedure('public.account_table_rulings()');
  before_rule pg_catalog.pg_proc%ROWTYPE;
  after_rule pg_catalog.pg_proc%ROWTYPE;
  needle text := $old$"buddy_booking_change_requests":{"digest":"a13ad670807b4cf0542224283a41d7a50c0904f2bc7d96bc9b584007a669635a","steps":[{"act":"delete","column":"booking_id","through":{"table":"rent_buddy_bookings","key":"id","by":"traveler_id"},"only":{"column":"change_field","in":["meeting_place"]}},{"act":"delete","column":"requested_by","only":{"column":"change_field","in":["meeting_place"]}},{"act":"clear","column":"requested_by","empty":["reason"]},{"act":"clear","column":"responded_by","empty":["response_note"]}]},$old$;
  replacement text := $new$"buddy_booking_change_requests":{"digest":"948cb1aacc619ddfcf6f619a7d268b9c59ee7d51903e3c3bd06547e4e0c1b7ed","steps":[{"act":"clear","column":"requested_by","empty":["reason"]},{"act":"clear","column":"responded_by","empty":["response_note"]}]},$new$;
  prior_hash text := 'd17f40dc7c4dc7fb72ab26243d8606838078184748ff0374b915a1a42d27290b';
  wanted text := '4d5b4aefed092a048a9bf8eb28784a2258096fd8162f68fae60cca6015683346';
  installed text;
BEGIN
  LOCK TABLE public.user_deletion_requests IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM public.user_deletion_requests WHERE status='executing' OR execution_subject_id IS NOT NULL) THEN
    RAISE EXCEPTION '4504 active deletion claim';
  END IF;
  SELECT * INTO STRICT before_rule FROM pg_catalog.pg_proc WHERE oid=t;
  IF before_rule.prosecdef OR before_rule.provolatile<>'i' OR NOT before_rule.proretset
     OR before_rule.prolang<>(SELECT oid FROM pg_catalog.pg_language WHERE lanname='sql') THEN
    RAISE EXCEPTION '4504 unexpected definition';
  END IF;
  installed := encode(sha256(convert_to(before_rule.prosrc,'UTF8')),'hex');
  IF installed=wanted THEN RETURN; END IF;
  IF installed IS DISTINCT FROM prior_hash OR cardinality(string_to_array(before_rule.prosrc,needle))<>2 THEN
    RAISE EXCEPTION '4504 unknown list';
  END IF;
  EXECUTE replace(pg_get_functiondef(t),needle,replacement);
  SELECT * INTO STRICT after_rule FROM pg_catalog.pg_proc WHERE oid=t;
  IF encode(sha256(convert_to(after_rule.prosrc,'UTF8')),'hex') IS DISTINCT FROM wanted
     OR after_rule.proowner<>before_rule.proowner OR after_rule.proacl IS DISTINCT FROM before_rule.proacl
     OR after_rule.proconfig IS DISTINCT FROM before_rule.proconfig
     OR after_rule.prosecdef<>before_rule.prosecdef OR after_rule.provolatile<>before_rule.provolatile THEN
    RAISE EXCEPTION '4504 postcondition failed';
  END IF;
END $change$;
DO $receipt$
BEGIN
  IF EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4504_account_suggested_place_ruling.sql' AND checksum IS DISTINCT FROM '2054909037afc53c625a99107c735e35043c373578509dce733f94795fb67ad3') THEN
     RAISE EXCEPTION '4504 unexpected receipt';
  END IF;
  DELETE FROM public.schema_migration_ledger WHERE filename='4504_account_suggested_place_ruling.sql' AND checksum='2054909037afc53c625a99107c735e35043c373578509dce733f94795fb67ad3';
END $receipt$;
COMMIT;
