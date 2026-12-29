-- A tip that is sent twice because the reply was lost is one tip. Tested by src/test/db/buddyBookingDecisions.db.test.ts.
-- Applied nowhere.
--
-- rb_accumulate_booking_tip (2330) adds every amount to the tip of the booking. That is right for a second tip, and it
-- cannot tell a second tip from the first one sent again.
--
-- rb_accumulate_booking_tip_once takes an operation as well: a word that the app makes up for one tip and sends again with
-- the same tip. It adds the amount with the function of 2330 and keeps the operation beside the tip, in one transaction.
-- It answers in a word:
--   added        it did
--   already      this operation was added before: nothing was written. `total` is the tip of the booking as it is now
--   other_tip    the operation belongs to a tip of another amount: nothing was written
-- What is refused by 2330 (no such booking, not its traveler, no amount) is refused with the same error.
--
-- rent_buddy_tips.applied_operations holds {operation: amount}. It names nobody, and it stays or goes with its row.
--
-- Rows: every tip that is there gets an empty list. No amount changes.
-- The earlier server works on with it: it calls the function of 2330, which is left as it is. A server that knows this one
-- calls that of 2330 where this file is not installed. Safe to run again.
-- Rollback: db/rollback/2026-12-28-4483-rab-tip-once-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE installed text;
BEGIN
  IF to_regclass('public.rent_buddy_tips') IS NULL OR to_regprocedure('public.rb_accumulate_booking_tip(uuid,uuid,numeric,text)') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4483): install 2330 first';
  END IF;
  -- Nothing is replaced that is not the text of this file.
  SELECT string_agg(md5(prosrc),',') INTO installed FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='rb_accumulate_booking_tip_once';
  IF installed<>'bd2c3cceada0b0fd53b46c456f7e2ae2' THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4483): rb_accumulate_booking_tip_once is not a text this file knows (found %)',installed;
  END IF;
  SELECT format_type(atttypid,atttypmod) INTO installed FROM pg_attribute
   WHERE attrelid='public.rent_buddy_tips'::regclass AND attname='applied_operations' AND NOT attisdropped;
  IF installed<>'jsonb' THEN RAISE EXCEPTION 'PRECONDITION FAILED (4483): applied_operations is another column (found %)',installed; END IF;
END
$guard$;

ALTER TABLE public.rent_buddy_tips ADD COLUMN IF NOT EXISTS applied_operations jsonb NOT NULL DEFAULT '{}';
COMMENT ON COLUMN public.rent_buddy_tips.applied_operations IS
  'Which tips were added to this row, {operation: amount}, so that one that is sent again is not added again (4483).';

CREATE OR REPLACE FUNCTION public.rb_accumulate_booking_tip_once(
  p_booking_id uuid,p_traveler_id uuid,p_amount_usd numeric,p_note text,p_operation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE t public.rent_buddy_tips; total numeric;
BEGIN
  IF p_operation IS NULL OR p_operation !~ '^[A-Za-z0-9._:-]{8,128}$' THEN
    RAISE EXCEPTION 'rb_accumulate_booking_tip_once: an operation is required' USING ERRCODE='22023';
  END IF;
  -- The same tip twice at once: the second waits here, before there is a row that could be locked.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_booking_id::text,4483));
  SELECT * INTO t FROM public.rent_buddy_tips WHERE booking_id=p_booking_id AND traveler_id=p_traveler_id FOR UPDATE;
  IF t.applied_operations ? p_operation THEN
    RETURN jsonb_build_object('outcome',CASE WHEN (t.applied_operations->>p_operation)::numeric=round(p_amount_usd,2) THEN 'already' ELSE 'other_tip' END,'total',t.amount_usd);
  END IF;
  SELECT total_tip_usd INTO total FROM public.rb_accumulate_booking_tip(p_booking_id,p_traveler_id,p_amount_usd,p_note);
  UPDATE public.rent_buddy_tips SET applied_operations=applied_operations||jsonb_build_object(p_operation,round(p_amount_usd,2)) WHERE booking_id=p_booking_id;
  RETURN jsonb_build_object('outcome','added','total',total);
END
$$;
COMMENT ON FUNCTION public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text) IS
  'Adds a tip with rb_accumulate_booking_tip, once for each operation. A repeated operation gets the total of now and changes nothing.';
REVOKE ALL ON FUNCTION public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text) TO service_role;

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text)'::regprocedure)<>'bd2c3cceada0b0fd53b46c456f7e2ae2' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4483): the function was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.oid='public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text)'::regprocedure AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid))
     OR NOT has_function_privilege('service_role','public.rb_accumulate_booking_tip_once(uuid,uuid,numeric,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4483): the server, and only the server, may run the function';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.rent_buddy_tips'::regclass AND attname='applied_operations' AND attnotnull AND atthasdef) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4483): applied_operations is another column';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
