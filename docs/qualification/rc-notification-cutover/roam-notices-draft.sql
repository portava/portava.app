-- DRAFT, NOT A MIGRATION. No number is claimed; Codex numbers and places it.
--
-- Two Roam activity notices the owner added to this assignment on 2026-12-22
-- ("Timeout and co-host notices: Yes, add both to your assignment, including
-- regression tests"), with the owner's audience decision of 2026-12-23: the
-- person who sent the request is told why it stopped; the other members of the
-- group are told that it stopped.
--
-- It installs ON TOP of Codex's rehearsal fixtures, which it does not change:
--   src/test/db/fixtures/bookingRoamExpiryRehearsal.sql    (roam_core_jobs.enqueued_at, roam_end_unsubmitted)
--   src/test/db/fixtures/bookingPairedExpiryRehearsal.sql  (trail_mixed_recoveries.stopped_for), where present
-- Migrations 4253, 4257 and 4391 are not edited: the reader is patched in place,
-- the way 4391 patches its functions, and the patch refuses to install when the
-- text it expects is not there.
--
-- Topics (the text shown for each is in the app, app/roam/activity.tsx):
--   hosts_changed          the hosts of an outing changed and an admitted group must confirm again
--   request_expired        to the sender: the request to join was not sent within its 15 minutes
--   request_revoked        to the sender: the hosts or the trip's coordinator changed before it was sent
--   request_review         to the sender: a paired request stopped after something had already happened
--   group_request_stopped  to the other members of the group, for all three reasons
--
-- Why not public.roam_activity_party(): it lists a linked group only while every
-- member has approved (people <@ consented). Both notices are about the moment
-- the approvals are gone, so that function would address nobody and the reader
-- would hide the notice from everybody. Members are read from the trip link.

-- No BEGIN/COMMIT here, like the fixtures it follows: the caller owns the transaction.

ALTER TABLE public.roam_activity_deliveries DROP CONSTRAINT roam_activity_deliveries_topic_check;
ALTER TABLE public.roam_activity_deliveries ADD CONSTRAINT roam_activity_deliveries_topic_check
 CHECK(topic IN ('meeting_point','join_decision','album',
   'hosts_changed','request_expired','request_revoked','request_review','group_request_stopped'));

-- Who may still see one of the new notices, asked at every read.
--  * A stopped request: the members of its link, until the same link has another
--    request waiting or sent (then the notice is about something already repaired).
--  * Changed hosts: the members of a group that still has to confirm, until it has
--    confirmed or its time ran out.
CREATE FUNCTION public.roam_notice_addressed(topic text,request uuid,outing uuid,source uuid,actor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE
  WHEN topic IN ('request_expired','request_revoked','request_review','group_request_stopped') THEN
    EXISTS(SELECT FROM public.roam_trip_links l WHERE l.id=request AND l.outing_id=outing AND actor=ANY(l.people)
      AND (topic<>'group_request_stopped' OR actor<>l.booker) AND (topic='group_request_stopped' OR actor=l.booker)
      AND NOT EXISTS(SELECT FROM public.roam_core_jobs c WHERE c.link=l.id AND c.operation<>source AND c.state IN ('queued','submitted')))
  WHEN topic='hosts_changed' THEN
    EXISTS(SELECT FROM public.roam_parties p
      LEFT JOIN public.roam_trip_links l ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
      WHERE p.outing_id=outing AND p.request_id=request AND p.state='reconfirm' AND p.deadline>statement_timestamp()
        AND actor=ANY(CASE WHEN l.id IS NULL THEN ARRAY[p.booker_id] ELSE l.people END))
  ELSE false END
$$;
REVOKE ALL ON FUNCTION public.roam_notice_addressed(text,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- The reader. Two places: who is addressed, and which topics an outing notice may carry.
DO $patch$
DECLARE body text; changed text;
 addressed constant text := 'AND (d.request_id IS NULL AND (actor=o.host_id OR actor=ANY(o.cohosts)) OR EXISTS (';
 shown constant text := $s$WHEN 'join_decision' THEN true$s$;
BEGIN
 body:=pg_get_functiondef('public.roam_activity_rows(uuid,text,integer,uuid[])'::regprocedure);
 IF (length(body)-length(replace(body,addressed,'')))/length(addressed)<>1
    OR (length(body)-length(replace(body,shown,'')))/length(shown)<>1 THEN
   RAISE EXCEPTION 'roam_activity_rows is not the text this draft was written against';
 END IF;
 changed:=replace(body,addressed,
   'AND (public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,actor) OR d.request_id IS NULL AND (actor=o.host_id OR actor=ANY(o.cohosts)) OR EXISTS (');
 changed:=replace(changed,shown,shown||
   $s$ WHEN 'hosts_changed' THEN true WHEN 'request_expired' THEN true WHEN 'request_revoked' THEN true WHEN 'request_review' THEN true WHEN 'group_request_stopped' THEN true$s$);
 EXECUTE changed;
END $patch$;

-- One writer for a stopped request. The sender of the notice is the person who
-- sent the request (the link's booker); the booker gets the reason, the other
-- members get the plain "stopped".
CREATE FUNCTION public.roam_notify_stopped(target uuid,reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $stopped$
DECLARE j public.roam_core_jobs; l public.roam_trip_links; o public.roam_occurrences; written integer;
BEGIN
 IF reason IS NULL OR reason NOT IN ('expired','revoked','reconciliation') THEN RAISE EXCEPTION 'unknown_stop_reason'; END IF;
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_activity_enabled' AND enabled) THEN RETURN 0; END IF;
 SELECT * INTO j FROM public.roam_core_jobs WHERE operation=target;
 IF NOT FOUND THEN RETURN 0; END IF;
 SELECT * INTO STRICT l FROM public.roam_trip_links WHERE id=j.link;
 SELECT * INTO STRICT o FROM public.roam_occurrences WHERE id=l.outing_id;
 INSERT INTO public.roam_activity_deliveries(recipient,outing,topic,sender,source,source_kind,request_id,revision,sent)
 SELECT person,o.id,
   CASE WHEN person<>l.booker THEN 'group_request_stopped'
        WHEN reason='expired' THEN 'request_expired' WHEN reason='revoked' THEN 'request_revoked' ELSE 'request_review' END,
   l.booker,target,'roam_core_jobs',l.id,o.checkpoint,clock_timestamp()
 FROM unnest(l.people) person
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS written = ROW_COUNT;
 RETURN written;
END $stopped$;
REVOKE ALL ON FUNCTION public.roam_notify_stopped(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

-- A request that is not paired with a payment. roam_end_unsubmitted (Codex's
-- fixture) is what ends it, and it leaves no receipt; a worker that reports
-- needs_review itself hands in its proof. KNOWN LIMIT, reported to Codex: a
-- worker that reports needs_review with an empty proof inside the 15 minutes is
-- read here as "revoked". The exact repair is one line in roam_end_unsubmitted's
-- callers (PERFORM public.roam_notify_stopped(operation, reason)), which is
-- Codex's file; then this trigger goes.
CREATE FUNCTION public.roam_notice_unsent_job() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $unsent$
DECLARE enqueued timestamptz := (to_jsonb(NEW)->>'enqueued_at')::timestamptz;
BEGIN
 IF EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=NEW.operation) THEN RETURN NULL; END IF; -- the pair says why itself
 PERFORM public.roam_notify_stopped(NEW.operation,
   CASE WHEN enqueued IS NULL OR enqueued+interval '15 minutes'<=clock_timestamp() THEN 'expired' ELSE 'revoked' END);
 RETURN NULL;
END $unsent$;
REVOKE ALL ON FUNCTION public.roam_notice_unsent_job() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_notice_unsent_job AFTER UPDATE OF state ON public.roam_core_jobs
 FOR EACH ROW WHEN (OLD.state='queued' AND NEW.state='needs_review' AND NEW.receipt IS NULL)
 EXECUTE FUNCTION public.roam_notice_unsent_job();

-- A paired request: trail_stop_pair stores the reason, exactly one of three.
CREATE FUNCTION public.roam_notice_stopped_pair() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $pair$
BEGIN
 PERFORM public.roam_notify_stopped((to_jsonb(NEW)->>'roam')::uuid,to_jsonb(NEW)->>'stopped_for');
 RETURN NULL;
END $pair$;
REVOKE ALL ON FUNCTION public.roam_notice_stopped_pair() FROM PUBLIC,anon,authenticated,service_role;
DO $pair_trigger$
BEGIN
 IF EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='trail_mixed_recoveries' AND column_name='stopped_for') THEN
   EXECUTE $t$CREATE TRIGGER roam_notice_stopped_pair AFTER UPDATE OF stopped_for ON public.trail_mixed_recoveries
     FOR EACH ROW WHEN (OLD.stopped_for IS NULL AND NEW.stopped_for IS NOT NULL)
     EXECUTE FUNCTION public.roam_notice_stopped_pair()$t$;
 END IF;
END $pair_trigger$;

-- The hosts changed. Codex's BEFORE trigger (roam_review_changed_hosts) has by
-- now put every admitted group into 'reconfirm' with its time limit; this AFTER
-- trigger tells the members of each group that still has to confirm. A second
-- change before they confirmed renews the same notice, it does not add one.
CREATE FUNCTION public.roam_notice_changed_hosts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $hosts$
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_activity_enabled' AND enabled) THEN RETURN NULL; END IF;
 INSERT INTO public.roam_activity_deliveries(recipient,outing,topic,sender,source,source_kind,request_id,revision,sent)
 SELECT DISTINCT person,NEW.id,'hosts_changed',NEW.host_id,NEW.id,'roam_occurrences',p.request_id,NEW.checkpoint,clock_timestamp()
 FROM public.roam_parties p
 LEFT JOIN public.roam_trip_links l ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
 CROSS JOIN LATERAL unnest(CASE WHEN l.id IS NULL THEN ARRAY[p.booker_id] ELSE l.people END) person
 WHERE p.outing_id=NEW.id AND p.state='reconfirm' AND p.deadline>clock_timestamp() AND person<>NEW.host_id
 ON CONFLICT (recipient,outing,topic,source_kind,sender,source)
 DO UPDATE SET revision=EXCLUDED.revision,sent=EXCLUDED.sent,request_id=EXCLUDED.request_id;
 RETURN NULL;
END $hosts$;
REVOKE ALL ON FUNCTION public.roam_notice_changed_hosts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_notice_changed_hosts AFTER UPDATE OF cohosts ON public.roam_occurrences
 FOR EACH ROW WHEN (NOT (OLD.cohosts @> NEW.cohosts AND NEW.cohosts @> OLD.cohosts))
 EXECUTE FUNCTION public.roam_notice_changed_hosts();
