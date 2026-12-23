-- DRAFT, NOT A MIGRATION. No number is claimed; Codex numbers and places it.
--
-- Two Roam activity notices the owner added to this assignment on 2026-12-22
-- ("Timeout and co-host notices: Yes, add both to your assignment, including
-- regression tests"), with the owner's audience decision of 2026-12-23: the
-- person who sent the request is told why it stopped; the other members of the
-- group are told that it stopped.
--
-- Remove these notices before rolling back the recovery fixtures.
-- It installs ON TOP of Codex's rehearsal fixtures, which it does not change:
--   src/test/db/fixtures/bookingRoamExpiryRehearsal.sql    (roam_core_jobs.enqueued_at, unsent_reason, roam_end_unsubmitted)
--   src/test/db/fixtures/bookingPairedExpiryRehearsal.sql  (trail_mixed_recoveries.stopped_for) (required)
-- Migrations 4253, 4257 and 4391 are not edited: the reader is patched in place,
-- the way 4391 patches its functions, and the patch refuses to install when the
-- text it expects is not there.
--
-- Topics (the text shown for each is in the app, app/roam/activity.tsx):
--   hosts_changed          the hosts of an outing changed and an admitted group must confirm again
--   request_expired        to the sender: the request to join was not sent within its 15 minutes
--   request_revoked        to the sender: the hosts or the trip's coordinator changed before it was sent
--                          (written only where the reason is stored)
--   request_unfinished     to the sender: the request ended unsent and the reason is not stored (review N71)
--   request_review         to the sender: a paired request stopped after something had already happened
--   group_request_stopped  to the other members of the group, for all three reasons
--
-- Why not public.roam_activity_party(): it lists a linked group only while every
-- member has approved (people <@ consented). A request that stopped for changed
-- hosts or a changed coordinator has lost its approvals, and an admitted group
-- loses them as soon as the first member approves the new hosts (until then the
-- old ones stay: the fixture empties them only where the link has no receipt;
-- review N70). In both moments that function addresses nobody, so the members
-- are read from the trip link.
--
-- LIMITS, named (review N76, N77):
--  * A job that ends as 'fenced' tells nobody (a reserved request refused while
--    it was being sent, 4309).
--  * The inverse in roam-notices-rollback-fixture.sql is only for the disposable
--    clone. It preserves later membership restrictions in the reader.

-- No BEGIN/COMMIT here, like the fixtures it follows: the caller owns the transaction.

-- N79. Reject a partial install before changing the reader or its topics.
DO $prerequisite$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_attribute
   WHERE attrelid='public.trail_mixed_recoveries'::regclass
     AND attname='stopped_for' AND NOT attisdropped AND atttypid='text'::regtype) THEN
   RAISE EXCEPTION 'roam_notices_require_paired_expiry';
 END IF;
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_attribute
   WHERE attrelid='public.roam_core_jobs'::regclass
     AND attname='unsent_reason' AND NOT attisdropped AND atttypid='text'::regtype) THEN
   RAISE EXCEPTION 'roam_notices_require_unsent_reason';
 END IF;
 IF NOT EXISTS (SELECT FROM pg_catalog.pg_attribute
   WHERE attrelid='public.trail_mixed_recoveries'::regclass
     AND attname='roam_approval_reset' AND NOT attisdropped AND atttypid='boolean'::regtype) THEN
   RAISE EXCEPTION 'roam_notices_require_approval_reset_evidence';
 END IF;
END $prerequisite$;

ALTER TABLE public.roam_activity_deliveries DROP CONSTRAINT roam_activity_deliveries_topic_check;
ALTER TABLE public.roam_activity_deliveries ADD CONSTRAINT roam_activity_deliveries_topic_check
 CHECK(topic IN ('meeting_point','join_decision','album',
   'hosts_changed','request_expired','request_revoked','request_unfinished','request_review','group_request_stopped'));

-- Who may still see one of the new notices, asked at every read. For these
-- topics nothing else decides (review N69).
--  * A stopped request: the members of its link, while the outing is on, the
--    link was not retired, the request has no party, and the link has no other
--    request waiting or sent (review N73). After that the notice is about
--    something over or repaired.
--  * Changed hosts: the members of a group that still has to confirm THAT
--    change: its party is older than the notice (confirming brings the party to
--    the current checkpoint, so a later meeting move or withdrawal hold does not
--    bring the notice back; review N72).
CREATE FUNCTION public.roam_notice_addressed(topic text,request uuid,outing uuid,source uuid,revision integer,actor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE
  WHEN topic IN ('request_expired','request_revoked','request_unfinished','request_review','group_request_stopped') THEN
    EXISTS(SELECT FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
      WHERE l.id=request AND l.outing_id=outing AND actor=ANY(l.people)
      AND (topic='group_request_stopped')=(actor<>l.booker)
      AND o.active AND o.ends_at>statement_timestamp() AND l.retired_by_request IS NULL
      AND NOT EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=l.outing_id AND p.request_id=l.id)
      AND NOT EXISTS(SELECT FROM public.roam_core_jobs c WHERE c.link=l.id AND c.operation<>source AND c.state IN ('queued','submitted')))
  WHEN topic='hosts_changed' THEN
    EXISTS(SELECT FROM public.roam_parties p
      LEFT JOIN public.roam_trip_links l ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
      WHERE p.outing_id=outing AND p.request_id=request AND p.state='reconfirm' AND p.deadline>statement_timestamp()
        AND p.checkpoint<revision
        AND actor=ANY(CASE WHEN l.id IS NULL THEN ARRAY[p.booker_id] ELSE l.people END))
  ELSE false END
$$;
REVOKE ALL ON FUNCTION public.roam_notice_addressed(text,uuid,uuid,uuid,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- A meeting move or withdrawn approval after expiry also invalidates a retry.
-- Keep the recorded reason intact. Only advise a retry while everyone agrees.
CREATE FUNCTION public.roam_notice_current_topic(stored text,link_id uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN stored='request_expired' AND NOT EXISTS(
   SELECT FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
   WHERE l.id=link_id AND l.checkpoint=o.checkpoint AND l.people <@ l.consented
 ) THEN 'request_unfinished' ELSE stored END
$$;
REVOKE ALL ON FUNCTION public.roam_notice_current_topic(text,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- The reader also rechecks the expiry advice at display time. The new topics get past the membership check (their
-- people may have no party and no approvals), and for them the outing notice is
-- shown only while roam_notice_addressed says so. The old branch of the
-- membership check cannot keep one alive (review N69).
DO $patch$
DECLARE body text; changed text;
 projection constant text := 'SELECT d.id,d.topic,d.outing object';
 addressed constant text := 'AND (d.request_id IS NULL AND (actor=o.host_id OR actor=ANY(o.cohosts)) OR EXISTS (';
 shown constant text := $s$WHEN 'join_decision' THEN true$s$;
BEGIN
 body:=pg_get_functiondef('public.roam_activity_rows(uuid,text,integer,uuid[])'::regprocedure);
 IF length(body)-length(replace(body,projection,''))<>length(projection)
    OR (length(body)-length(replace(body,addressed,'')))/length(addressed)<>1
    OR (length(body)-length(replace(body,shown,'')))/length(shown)<>1 THEN
   RAISE EXCEPTION 'roam_activity_rows is not the text this draft was written against';
 END IF;
 changed:=replace(body,addressed,
   'AND (public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor) OR d.request_id IS NULL AND (actor=o.host_id OR actor=ANY(o.cohosts)) OR EXISTS (');
 changed:=replace(changed,shown,shown||
   $s$ WHEN 'hosts_changed' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'request_expired' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'request_revoked' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'request_unfinished' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'request_review' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'group_request_stopped' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)$s$);
 changed:=replace(changed,projection,'SELECT d.id,public.roam_notice_current_topic(d.topic,d.request_id) AS topic,d.outing object');
 EXECUTE changed;
END $patch$;

-- One writer for a stopped request. The sender of the notice is the person who
-- sent the request (the link's booker); the booker gets the reason, the other
-- members get the plain "stopped".
CREATE FUNCTION public.roam_notify_stopped(target uuid,reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $stopped$
DECLARE j public.roam_core_jobs; l public.roam_trip_links; o public.roam_occurrences; written integer;
BEGIN
 IF reason IS NULL OR reason NOT IN ('expired','revoked','reconciliation','unknown') THEN RAISE EXCEPTION 'unknown_stop_reason'; END IF;
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_activity_enabled' AND enabled) THEN RETURN 0; END IF;
 SELECT * INTO j FROM public.roam_core_jobs WHERE operation=target;
 IF NOT FOUND THEN RETURN 0; END IF;
 SELECT * INTO STRICT l FROM public.roam_trip_links WHERE id=j.link;
 SELECT * INTO STRICT o FROM public.roam_occurrences WHERE id=l.outing_id;
 INSERT INTO public.roam_activity_deliveries(recipient,outing,topic,sender,source,source_kind,request_id,revision,sent)
 SELECT person,o.id,
   CASE WHEN person<>l.booker THEN 'group_request_stopped'
        WHEN reason='expired' THEN 'request_expired' WHEN reason='revoked' THEN 'request_revoked'
        WHEN reason='unknown' THEN 'request_unfinished' ELSE 'request_review' END,
   l.booker,target,'roam_core_jobs',l.id,o.checkpoint,clock_timestamp()
 FROM unnest(l.people) person
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS written = ROW_COUNT;
 RETURN written;
END $stopped$;
REVOKE ALL ON FUNCTION public.roam_notify_stopped(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

-- N71. Use the decision recorded by the operation that actually stopped the job.
-- Refused workers do not establish why. Never infer a reason from the clock.
CREATE FUNCTION public.roam_notice_unsent_job() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $unsent$
BEGIN
 IF EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=NEW.operation) THEN RETURN NULL; END IF; -- the pair says why itself
 PERFORM public.roam_notify_stopped(NEW.operation,coalesce(to_jsonb(NEW)->>'unsent_reason','unknown'));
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
 -- A Buddy contract change or renewal after lapse can leave Roam consent intact.
 PERFORM public.roam_notify_stopped(NEW.roam,
   CASE WHEN NEW.stopped_for='revoked' AND NEW.roam_approval_reset IS NOT TRUE
        THEN 'unknown' ELSE NEW.stopped_for END);
 RETURN NULL;
END $pair$;
REVOKE ALL ON FUNCTION public.roam_notice_stopped_pair() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_notice_stopped_pair AFTER UPDATE OF stopped_for ON public.trail_mixed_recoveries
 FOR EACH ROW WHEN (OLD.stopped_for IS NULL AND NEW.stopped_for IS NOT NULL)
 EXECUTE FUNCTION public.roam_notice_stopped_pair();

-- The hosts changed. Codex's BEFORE trigger (roam_review_changed_hosts) has by
-- now put every admitted group into 'reconfirm' with its time limit; this AFTER
-- trigger tells the members of each group that still has to confirm. A second
-- change before they confirmed renews the same notice, it does not add one.
CREATE FUNCTION public.roam_notice_changed_hosts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $hosts$
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_activity_enabled' AND enabled) THEN RETURN NULL; END IF;
 INSERT INTO public.roam_activity_deliveries(recipient,outing,topic,sender,source,source_kind,request_id,revision,sent)
 SELECT DISTINCT ON (person) person,NEW.id,'hosts_changed',NEW.host_id,NEW.id,'roam_occurrences',p.request_id,NEW.checkpoint,clock_timestamp()
 FROM public.roam_parties p
 LEFT JOIN public.roam_trip_links l ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
 CROSS JOIN LATERAL unnest(CASE WHEN l.id IS NULL THEN ARRAY[p.booker_id] ELSE l.people END) person
 WHERE p.outing_id=NEW.id AND p.state='reconfirm' AND p.deadline>clock_timestamp() AND person<>NEW.host_id
 ORDER BY person,p.request_id -- one row a person (review N75): a notice must never be able to refuse the host change itself
 ON CONFLICT (recipient,outing,topic,source_kind,sender,source)
 DO UPDATE SET revision=EXCLUDED.revision,sent=EXCLUDED.sent,request_id=EXCLUDED.request_id;
 RETURN NULL;
END $hosts$;
REVOKE ALL ON FUNCTION public.roam_notice_changed_hosts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_notice_changed_hosts AFTER UPDATE OF cohosts ON public.roam_occurrences
 FOR EACH ROW WHEN (NOT (OLD.cohosts @> NEW.cohosts AND NEW.cohosts @> OLD.cohosts))
 EXECUTE FUNCTION public.roam_notice_changed_hosts();

DO $verify_notices$
BEGIN
 IF EXISTS (
   SELECT FROM (VALUES
     ('public.roam_core_jobs'::regclass,'roam_notice_unsent_job'),
     ('public.trail_mixed_recoveries'::regclass,'roam_notice_stopped_pair'),
     ('public.roam_occurrences'::regclass,'roam_notice_changed_hosts')
   ) AS required(rel,fn)
   WHERE NOT EXISTS (
     SELECT FROM pg_catalog.pg_trigger t
     WHERE t.tgrelid=required.rel AND t.tgname=required.fn
       AND t.tgfoid=to_regprocedure('public.' || required.fn || '()')
       AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
   )
 ) THEN RAISE EXCEPTION 'roam_notice_trigger_missing_or_disabled'; END IF;
END $verify_notices$;
