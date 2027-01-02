-- PROPOSAL. Removes roam-unsent-notices-proposal.sql and nothing else: its notices, its trigger and its three edits to the
-- reader. Later changes of the reader stay. Run it before the rollback of 4434.
BEGIN;
SET LOCAL lock_timeout='3s';
DROP TRIGGER roam_notice_unsent_job ON public.roam_core_jobs;
DROP FUNCTION public.roam_notice_unsent_job();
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
  IF length(body)-length(replace(body,e.b,''))<>length(e.b) THEN
   RAISE EXCEPTION 'roam_activity_rows does not hold the edits of the notice proposal'; END IF;
  body:=replace(body,e.b,e.a);
 END LOOP;
 EXECUTE body;
END $patch$;
DROP FUNCTION public.roam_unsent_notice(text,uuid,uuid,uuid,uuid);
DELETE FROM public.roam_activity_deliveries WHERE topic IN ('request_expired','request_revoked','request_unfinished','group_request_stopped');
ALTER TABLE public.roam_activity_deliveries DROP CONSTRAINT roam_activity_deliveries_topic_check;
ALTER TABLE public.roam_activity_deliveries ADD CONSTRAINT roam_activity_deliveries_topic_check CHECK(topic IN ('meeting_point','join_decision','album'));
COMMIT;
