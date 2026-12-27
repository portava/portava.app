-- PROPOSAL, NOT A MIGRATION. No number is claimed.
--
-- The booker is told when a queued handover ends unsent, also long after the rollout: 4430 told only the people of the
-- requests that were open then, and 4434 ends a handover after 15 minutes without a word. This is the part of
-- roam-notices-draft.sql that needs nothing but 4434. The audience is the owner's of 2026-12-23: the booker is told why,
-- the other members only that it stopped. The texts are in the app already (app/roam/activity.tsx).
--
--   request_expired        booker: not sent within its 15 minutes
--   request_revoked        booker: the hosts or the coordinator changed before it was sent
--   request_unfinished     booker: it ended unsent and no reason is on record, or the approvals changed since
--   group_request_stopped  the other members, for each of these
--
-- Left out, for the draft: paired Trail stops, whose own limit is not decided (4434 leaves them out as well), and the
-- notice to an admitted group whose hosts changed. A handover that ends as 'fenced' tells nobody, as in the draft.
--
-- Install after 4434. While roam_activity_enabled is off nothing is stored. Remove it with
-- roam-unsent-notices-rollback.sql, before the rollback of 4434 (which refuses while this is there) and before the draft.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.roam_core_jobs'::regclass AND attname='unsent_reason' AND NOT attisdropped) THEN
  RAISE EXCEPTION 'Install 4434 before the notices of unsent requests'; END IF;
 IF to_regprocedure('public.roam_notice_unsent_job()') IS NOT NULL THEN
  RAISE EXCEPTION 'A Roam notice layer is installed already'; END IF;
END $pre$;

ALTER TABLE public.roam_activity_deliveries DROP CONSTRAINT roam_activity_deliveries_topic_check;
ALTER TABLE public.roam_activity_deliveries ADD CONSTRAINT roam_activity_deliveries_topic_check
 CHECK(topic IN ('meeting_point','join_decision','album','request_expired','request_revoked','request_unfinished','group_request_stopped'));

-- What one of these notices says to this person now, NULL for nothing. It goes when the outing is over, the review was
-- retired, the group has a place, or the booker handed over again. "Send it again" is advice for a group whose
-- approvals all stand for the outing as it is.
CREATE FUNCTION public.roam_unsent_notice(topic text,request uuid,outing uuid,source uuid,actor uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN topic='request_expired' AND NOT (l.checkpoint=o.checkpoint AND l.people <@ l.consented) THEN 'request_unfinished' ELSE topic END
 FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
 WHERE topic IN ('request_expired','request_revoked','request_unfinished','group_request_stopped')
  AND l.id=request AND l.outing_id=outing AND actor=ANY(l.people) AND (topic='group_request_stopped')=(actor<>l.booker)
  AND o.active AND o.ends_at>statement_timestamp() AND l.retired_by_request IS NULL
  AND NOT EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=l.outing_id AND p.request_id=l.id)
  AND NOT EXISTS(SELECT FROM public.roam_core_jobs c WHERE c.link=l.id AND c.operation<>source AND c.state IN ('queued','submitted'))
$$;
REVOKE ALL ON FUNCTION public.roam_unsent_notice(text,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- The reader asks that at every read. Each text must occur once, or nothing is installed.
DO $patch$
DECLARE body text:=pg_get_functiondef('public.roam_activity_rows(uuid,text,integer,uuid[])'::regprocedure); e record;
BEGIN
 FOR e IN SELECT * FROM (VALUES
  ('SELECT d.id,d.topic,d.outing object',
   'SELECT d.id,coalesce(public.roam_unsent_notice(d.topic,d.request_id,d.outing,d.source,actor),d.topic) AS topic,d.outing object'),
  ('AND (d.request_id IS NULL AND (actor=o.host_id',
   'AND (public.roam_unsent_notice(d.topic,d.request_id,d.outing,d.source,actor) IS NOT NULL OR d.request_id IS NULL AND (actor=o.host_id'),
  ('FROM addressed d WHERE CASE d.topic',
   $b$FROM addressed d WHERE CASE CASE WHEN d.source_kind='roam_core_jobs' THEN 'unsent' ELSE d.topic END
     WHEN 'unsent' THEN public.roam_unsent_notice(d.topic,d.request_id,d.outing,d.source,actor) IS NOT NULL$b$)) v(a,b) LOOP
  IF length(body)-length(replace(body,e.a,''))<>length(e.a) THEN
   RAISE EXCEPTION 'roam_activity_rows is not the text this proposal was written against'; END IF;
  body:=replace(body,e.a,e.b);
 END LOOP;
 EXECUTE body;
END $patch$;

-- The reason is the one that the operation which ended the handover stored. It is never read off the clock.
CREATE FUNCTION public.roam_notice_unsent_job() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $unsent$
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='roam_activity_enabled' AND enabled)
  OR EXISTS(SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=NEW.operation) THEN RETURN NULL; END IF;
 INSERT INTO public.roam_activity_deliveries(recipient,outing,topic,sender,source,source_kind,request_id,revision,sent)
 SELECT person,o.id,CASE WHEN person<>l.booker THEN 'group_request_stopped' WHEN NEW.unsent_reason='expired' THEN 'request_expired'
   WHEN NEW.unsent_reason='revoked' THEN 'request_revoked' ELSE 'request_unfinished' END,
  l.booker,NEW.operation,'roam_core_jobs',l.id,o.checkpoint,clock_timestamp()
 FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id CROSS JOIN LATERAL unnest(l.people) person
 WHERE l.id=NEW.link ON CONFLICT DO NOTHING;
 RETURN NULL;
END $unsent$;
REVOKE ALL ON FUNCTION public.roam_notice_unsent_job() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_notice_unsent_job AFTER UPDATE OF state ON public.roam_core_jobs
 FOR EACH ROW WHEN (OLD.state='queued' AND NEW.state='needs_review' AND NEW.receipt IS NULL)
 EXECUTE FUNCTION public.roam_notice_unsent_job();
COMMIT;
