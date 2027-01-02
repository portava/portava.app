BEGIN;
-- Pause issuance and both delivery channels. Keep queued jobs and receipts.
DROP FUNCTION public.roam_issue_last_call(uuid);
DROP INDEX public.roam_last_call_open;
DROP INDEX public.roam_capacity_denials;
DO $guard$
DECLARE f record; def text;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('public.roam_inbox_delivery(text,uuid,uuid)'::regprocedure,'96f272a79788393af9536151c250adaf',
   $a$IF NOT(peek?'error') AND NOT EXISTS$a$,
   $a$IF NOT(peek?'error') AND EXISTS(SELECT FROM public.roam_assistance_grants g WHERE g.id=x.grant_id AND clock_timestamp()<g.closes) AND NOT EXISTS$a$),
  ('public.roam_unscoped_delivery_step(text,uuid,uuid,text)'::regprocedure,'eeb33f8c22309e24e3f6cc6d56bab4f2',
   $a$'allowed',NOT(peek?'error')$a$,
   $a$'allowed',NOT(peek?'error') AND EXISTS(SELECT FROM public.roam_assisted_offers a JOIN public.roam_assistance_grants g ON g.id=a.grant_id WHERE a.token=offer AND clock_timestamp()<g.closes)$a$)
 ) AS changes(fn,prior,anchor,replacement)
 LOOP
   def:=pg_get_functiondef(f.fn);
   def:=replace(def,f.replacement,f.anchor);
   IF md5(def)<>f.prior THEN RAISE EXCEPTION 'Unexpected delivery owner %',f.fn; END IF;
   EXECUTE def;
 END LOOP;
END $guard$;
DELETE FROM public.schema_migration_ledger WHERE filename='4390_roam_last_call.sql';
COMMIT;
