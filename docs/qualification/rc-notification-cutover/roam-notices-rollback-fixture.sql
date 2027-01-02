-- Disposable CI clone only. The caller owns the transaction.
DO $guard$
BEGIN
 IF current_database() !~ '^booking_owner_roam_notices_[0-9]+_[a-f0-9]{8}$' THEN
   RAISE EXCEPTION 'Roam notice rollback requires the isolated test clone';
 END IF;
END $guard$;

LOCK TABLE public.roam_activity_deliveries IN ACCESS EXCLUSIVE MODE;
DELETE FROM public.roam_activity_deliveries WHERE topic IN
 ('hosts_changed','request_expired','request_revoked','request_unfinished','request_review','group_request_stopped');
DROP TRIGGER roam_notice_unsent_job ON public.roam_core_jobs;
DROP TRIGGER IF EXISTS roam_notice_stopped_pair ON public.trail_mixed_recoveries;
DROP TRIGGER roam_notice_changed_hosts ON public.roam_occurrences;
DROP FUNCTION public.roam_notice_unsent_job();
DROP FUNCTION public.roam_notice_stopped_pair();
DROP FUNCTION public.roam_notice_changed_hosts();
DROP FUNCTION public.roam_notify_stopped(uuid,text);

-- Undo just the two additions. Replaying 4257 wholesale would also undo
-- the 4343 membership restriction and any unrelated changes to the reader.
DO $undo$
DECLARE
 body text := pg_get_functiondef('public.roam_activity_rows(uuid,text,integer,uuid[])'::regprocedure);
 projection constant text := 'SELECT d.id,public.roam_notice_current_topic(d.topic,d.request_id) AS topic,d.outing object';
 audience constant text := 'AND (public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor) OR d.request_id IS NULL';
 topics constant text := $s$ WHEN 'hosts_changed' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'request_expired' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'request_revoked' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'request_unfinished' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'request_review' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)
     WHEN 'group_request_stopped' THEN public.roam_notice_addressed(d.topic,d.request_id,d.outing,d.source,d.revision,actor)$s$;
BEGIN
 IF length(body)-length(replace(body,projection,'')) <> length(projection)
    OR length(body)-length(replace(body,audience,'')) <> length(audience)
    OR length(body)-length(replace(body,topics,'')) <> length(topics) THEN
   RAISE EXCEPTION 'Unexpected Roam activity reader, cannot reverse the draft';
 END IF;
 body := replace(body,projection,'SELECT d.id,d.topic,d.outing object');
 body := replace(replace(body,audience,'AND (d.request_id IS NULL'),topics,'');
 IF position('roam_notice_addressed' in body) > 0 THEN
   RAISE EXCEPTION 'The reader still uses the notice helper';
 END IF;
 EXECUTE body;
END $undo$;
DROP FUNCTION public.roam_notice_current_topic(text,uuid);
DROP FUNCTION public.roam_notice_addressed(text,uuid,uuid,uuid,integer,uuid);
ALTER TABLE public.roam_activity_deliveries DROP CONSTRAINT roam_activity_deliveries_topic_check;
ALTER TABLE public.roam_activity_deliveries ADD CONSTRAINT roam_activity_deliveries_topic_check
 CHECK(topic IN ('meeting_point','join_decision','album'));
