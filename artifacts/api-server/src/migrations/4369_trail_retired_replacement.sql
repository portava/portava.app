-- The original Roam withdrawal can permanently retire an overlapping draft
-- (4330). A Trips reapproval can never reactivate that Roam consent.
-- Keep the registration and its two native identities. Only the owner worker
-- can move a proven never-dispatched pair out of the active recovery queue.
-- Rollback: scripts/rollback/4369_trail_retired_replacement.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.trail_retired_replacements (
 id uuid PRIMARY KEY,
 rab uuid NOT NULL CONSTRAINT trail_retired_replacements_rab_key UNIQUE,
 roam uuid NOT NULL CONSTRAINT trail_retired_replacements_roam_key UNIQUE,
 previous uuid NOT NULL, request uuid NOT NULL, trip uuid NOT NULL, organizer uuid NOT NULL,
 stop uuid NOT NULL, registration jsonb NOT NULL, retired_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.trail_retired_replacements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trail_retired_replacements FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX IF NOT EXISTS trail_retired_replacements_request
 ON public.trail_retired_replacements(request,trip,organizer,previous,retired_at DESC);

-- A retry racing retirement must not be able to claim the same identity.
-- Suppressing an insert uses the register owner's existing conflict response.
CREATE OR REPLACE FUNCTION public.trail_guard_retired_replacement() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $guard$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(k::text,4369))
   FROM unnest(ARRAY[NEW.id,NEW.rab,NEW.roam]) k ORDER BY k;
 IF EXISTS (SELECT FROM public.trail_retired_replacements t
            WHERE t.id=NEW.id OR t.rab=NEW.rab OR t.roam=NEW.roam) THEN RETURN NULL; END IF;
 RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION public.trail_guard_retired_replacement() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER trail_guard_retired_replacement BEFORE INSERT ON public.trail_mixed_recoveries
 FOR EACH ROW EXECUTE FUNCTION public.trail_guard_retired_replacement();

-- The claim already holds the recovery row. Do not wait on an in-flight
-- owner, infer release from a missing receipt or fence an uncertain effect.
CREATE OR REPLACE FUNCTION public.trail_retire_unsubmitted(x public.trail_mixed_recoveries, original jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $retire$
DECLARE link_id uuid; booking uuid; result jsonb;
BEGIN
 IF x.previous IS NULL OR (original @> '{"rabReleased":true,"roamReleased":true}') IS NOT TRUE
   OR x.status NOT IN ('pending','awaiting_original_release','awaiting_reapproval','review_required')
   OR x.roam_dispatch_digest IS NOT NULL OR x.roam_dispatch_claim IS NOT NULL
   OR NOT EXISTS(SELECT FROM public.trail_mixed_recoveries parent WHERE parent.id=x.previous
        AND parent.trip=x.trip AND parent.organizer=x.organizer AND parent.principal=x.principal)
   OR EXISTS(SELECT FROM public.trail_mixed_recoveries child WHERE child.previous=x.id)
 THEN RETURN false; END IF;

 SELECT l.id INTO link_id FROM public.roam_core_jobs j
 JOIN public.roam_trip_links l ON l.id=j.link AND l.booker=x.organizer
 WHERE j.operation=x.roam AND j.principal=x.principal AND j.state='queued'
 AND j.lease IS NULL AND j.receipt IS NULL AND l.receipt IS NULL
 AND l.retired_by_request=(original->>'link')::uuid FOR UPDATE OF l,j NOWAIT;
 IF NOT FOUND OR EXISTS(SELECT FROM public.roam_coord_operations c WHERE c.operation=x.roam OR c.link=link_id)
   OR EXISTS(SELECT FROM public.roam_parties p WHERE p.request_id=link_id)
   OR EXISTS(SELECT FROM public.roam_core_jobs j WHERE j.link=link_id AND j.operation<>x.roam)
 THEN RETURN false; END IF;

 SELECT b.id INTO booking FROM public.rab_owner_operations a
 JOIN public.rent_buddy_bookings b ON b.id=a.booking_id AND b.trip_id=x.trip AND b.traveler_id=x.organizer
 WHERE a.id=x.rab AND a.issuer=x.principal AND a.payer=x.organizer AND a.state IN ('held','no_effect')
 AND a.receipt IS NULL AND b.id<>(original->>'booking')::uuid AND b.status='requested'
 AND b.payment_status::text='not_required' AND a.buddy=b.buddy_id
 AND a.quote=b.rab_quote_version AND a.generation=b.rab_generation AND a.amount_minor=b.reviewed_total_minor
 FOR UPDATE OF b,a NOWAIT;
 IF NOT FOUND OR EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=booking)
   OR EXISTS(SELECT FROM public.rab_owner_operations a WHERE a.booking_id=booking AND a.id<>x.rab AND a.state<>'no_effect')
 THEN RETURN false; END IF;

 -- Keep the original payment evidence, including any still-unconfirmed refund.
 -- Only the RAB owner can make this reservation permanently non-executable.
 IF EXISTS(SELECT FROM unnest(ARRAY[x.id,x.rab,x.roam]) k
           WHERE NOT pg_try_advisory_xact_lock(hashtextextended(k::text,4369)))
 THEN RETURN false; END IF;
 result:=public.rab_owner_action(x.principal,booking,x.rab,'fence',NULL);
 IF (result @> jsonb_build_object('operation',x.rab,'state','no_effect','receipt',NULL)) IS NOT TRUE
 THEN RAISE EXCEPTION 'Missing RAB no-effect confirmation'; END IF;
 PERFORM public.roam_fence_delegation(link_id);
 UPDATE public.roam_core_jobs SET state='fenced' WHERE operation=x.roam;

 -- Move the entire registration in the same transaction. Leave every booking,
 -- operation, consent, payment, seat and native receipt with its existing owner.
 INSERT INTO public.trail_retired_replacements(id,rab,roam,previous,request,trip,organizer,stop,registration)
 VALUES (x.id,x.rab,x.roam,x.previous,x.request,x.trip,x.organizer,x.stop,to_jsonb(x));
 DELETE FROM public.trail_mixed_recoveries WHERE id=x.id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing mixed replacement'; END IF;
 RETURN true;
EXCEPTION
 WHEN lock_not_available THEN RETURN false;
 WHEN raise_exception THEN
   IF SQLERRM='source_not_authorized' THEN RETURN false; END IF;
   RAISE;
END $retire$;
REVOKE ALL ON FUNCTION public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE c record; installed text;
BEGIN
 FOR c IN SELECT * FROM (VALUES
   ('public.trail_mixed_claim(uuid,uuid)'::regprocedure,
    '871187e4b93317688a821f6ec257f18b554b2cedd357f96bb7690eccd3fd34a4',
    'f7a913e5fff2831190631c08351844931a3c2dc0cb1b3bc3704647f5e94d61e9',
    $old$  IF x.original_release_observed_at IS NULL THEN$old$,
    $new$  IF public.trail_retire_unsubmitted(x,prior) THEN RETURN '{"waiting":true}'; END IF;
  IF x.original_release_observed_at IS NULL THEN$new$),
   ('public.trail_mixed_status(uuid,uuid,uuid)'::regprocedure,
    '6b795ce43190b618c732a4f447806f1958d8c6a2f2e24ba67616fdfed947b015',
    'e17b160654254815be17f089da1eb9622ec5518616b52a56f47e1a68a2ac79c3',
    $old$ RETURN jsonb_build_object('items',entries);$old$,
    $new$ -- Only the authorized organizer sees the need for a new review. The
 -- superseding selection takes its place. No worker or payment detail leaks.
 SELECT entries || coalesce(jsonb_agg(jsonb_build_object('id',t.id,'stop',t.stop,'previous',t.previous,
     'state','review_required','rab_confirmed',false,'roam_admitted',false) ORDER BY t.stop,t.id),'[]'::jsonb) INTO entries
 FROM (SELECT DISTINCT ON (a.previous) a.id,a.previous,a.stop FROM public.trail_retired_replacements a
   WHERE a.request=request_id AND a.trip=target AND a.organizer=actor
   AND NOT EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.previous=a.previous)
   ORDER BY a.previous,a.retired_at DESC,a.id) t;
 RETURN jsonb_build_object('items',entries);$new$)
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
COMMIT;
