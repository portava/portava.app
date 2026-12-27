-- Drain workers and mixed registration. Keep the private history and identity
-- guard on rollback. Never reinstate expired consent or a fenced reservation.
-- Restore 4369 before resuming workers. No payment or seat action is undone.
BEGIN;
SET LOCAL lock_timeout = '3s';
-- 4429 changed the function this file removes, and returns only with its own file. 4391 changed
-- trail_retire_unsubmitted. Installing 4369 again would put its own text back over that without a word.
DO $order$ BEGIN
 IF EXISTS(SELECT FROM pg_proc WHERE oid=to_regprocedure('public.trail_mixed_register(uuid,uuid,uuid,jsonb)')
  AND position('UPDATE public.trail_mixed_recoveries SET id=x.id,roam=x.roam' IN prosrc)>0) THEN RAISE EXCEPTION 'Roll back 4429 before 4369'; END IF;
 IF to_regprocedure('public.roam_apply_block_endings(public.roam_trip_links)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4391 before 4369'; END IF;
END $order$;

DO $patch$
DECLARE c record; installed text;
BEGIN
 FOR c IN SELECT * FROM (VALUES
   ('public.trail_mixed_claim(uuid,uuid)'::regprocedure,
    'f7a913e5fff2831190631c08351844931a3c2dc0cb1b3bc3704647f5e94d61e9',
    '871187e4b93317688a821f6ec257f18b554b2cedd357f96bb7690eccd3fd34a4',
    $old$  IF public.trail_retire_unsubmitted(x,prior) THEN RETURN '{"waiting":true}'; END IF;
  IF x.original_release_observed_at IS NULL THEN$old$,
    $new$  IF x.original_release_observed_at IS NULL THEN$new$),
   ('public.trail_mixed_status(uuid,uuid,uuid)'::regprocedure,
    'e17b160654254815be17f089da1eb9622ec5518616b52a56f47e1a68a2ac79c3',
    '6b795ce43190b618c732a4f447806f1958d8c6a2f2e24ba67616fdfed947b015',
    $old$ -- Only the authorized organizer sees the need for a new review. The
 -- superseding selection takes its place. No worker or payment detail leaks.
 SELECT entries || coalesce(jsonb_agg(jsonb_build_object('id',t.id,'stop',t.stop,'previous',t.previous,
     'state','review_required','rab_confirmed',false,'roam_admitted',false) ORDER BY t.stop,t.id),'[]'::jsonb) INTO entries
 FROM (SELECT DISTINCT ON (a.previous) a.id,a.previous,a.stop FROM public.trail_retired_replacements a
   WHERE a.request=request_id AND a.trip=target AND a.organizer=actor
   AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.previous=a.previous)
   ORDER BY a.previous,a.retired_at DESC,a.id) t;
 RETURN jsonb_build_object('items',entries);$old$,
    $new$ RETURN jsonb_build_object('items',entries);$new$)
 ) v(fn,before_hash,after_hash,old_part,new_part) LOOP
  SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') INTO installed FROM pg_proc WHERE oid=c.fn AND prosecdef;
  IF installed=c.before_hash THEN
   EXECUTE replace(pg_get_functiondef(c.fn),c.old_part,c.new_part);
  END IF;
  IF NOT EXISTS(SELECT FROM pg_proc WHERE oid=c.fn AND prosecdef AND
       encode(sha256(convert_to(prosrc,'UTF8')),'hex')=c.after_hash)
  THEN RAISE EXCEPTION '4369 unrecognized owner %',c.fn; END IF;
 END LOOP;
END $patch$;
DROP FUNCTION IF EXISTS public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb);
DELETE FROM public.schema_migration_ledger WHERE filename='4369_trail_retired_replacement.sql';
COMMIT;
