-- Retention upgrade R2 (docs/qualification/retention-upgrade-implementation.md): who came back on day 7 and day 28 AND
-- completed a task in the real world, next to who was merely active. Read by GET /admin/ranking/retention.
--
-- READ ONLY. One STABLE function that returns counts and no person, place or record. It records nothing, replays nothing and
-- teaches nothing: it reads the tables below and never the outcome engine. Metric contract retention-tasks/v1; a change
-- to any definition here is a new version in a new migration.
--
-- COHORT   'trial:<key>'  the people assigned in that trial, each from their own assignment (4508). Nobody is left out for
--                         not having been sent, shown or having opened anything. Somebody assigned after p_as_of counts as not mature.
--          'snapshot'     everybody who could be assigned, from one chosen moment (p_anchor). For measuring a baseline
--                         before a trial. Observational: accounts deleted since are missing, and eligibility is today's.
-- WINDOWS  elapsed hours from the anchor: D7 = [+168 h, +192 h), D28 = [+672 h, +696 h). No calendar day, no time zone.
-- MATURE   48 hours after the window's end. A task, or a host's mark at an event, recorded after that does not change the
--          result; a late task is counted as late. Some corrections change a closed result whenever they are made, up or
--          down: a trip check-in to which the host gave another status, a gem visit marked suspicious, a booking that is no
--          longer completed, a no-show mark taken off on appeal, an event that was called off, moved or deleted, a deleted
--          trip, and an RSVP that was withdrawn or changed (it decides whether missing attendance is an open result).
--
-- COMPLETED TASKS, and nothing else. Each from the table that owns it, with the server's time:
--   event        event_attendee_states. The participant's own check-in (self-reported), or the host's confirmation. With only
--                the confirmation the time is the event's start and the participant did nothing in the app. Not when marked as
--                a no-show (unless the host confirmed afterwards), nor when the event is cancelled or back to a draft (postponed), nor when the record is from
--                more than 24 hours before the event's present start. Whether an archived event took place is told by its activity log.
--   trip_meetup  plan_checkins: arrived or late by the participant's own check-in within the radius of the meeting point. The
--                trip's first arrival counts, also from plan_attendance_events, because checking in again overwrites the row.
--                Leaving afterwards takes nothing back. One trip is one task, also when its meeting point was moved.
--   hidden_gem   hidden_gem_visits verified by GPS within 200 m and not suspicious.
--   buddy        a Rent-a-Buddy booking that its traveler confirmed (4072's view and its two transitions), at the time of
--                that act. Not a timeout, a settlement, an administrator's or an ended-early completion. No test bookings.
--   A location check says a phone was near. It is never called attendance. Saves, joins, RSVPs, plan items marked done,
--   navigation and map views are no completion.
-- A VISIT  something that only happens while the person uses the app, in the same window: an action on a recommendation
--   (rank_event_outcome_receipts), a card that was on the screen (first_visible_at), a page of recommendations served to them
--   (rank_events, without the 'analytics' rows that nobody was shown), or a press for a task (a check-in, a visit, the
--   traveler's confirmation), whatever became of the task later. A host's confirmation, a push or a job of the server is none.
-- QUALIFIED RETURN  a completed task and a visit in the same window. Once per person and horizon.
--
-- EVERYBODY who is mature is in exactly one group, so nobody disappears from the denominator:
--   qualified | task_without_visit | unmeasured (the visit record was silent for everybody on a day of this window) |
--   attendance_unreported (said they were going, the event took place in the window, nobody recorded anything) |
--   active_without_task | no_activity
-- Applied nowhere. Rollback: db/rollback/2027-01-02-4509-retention-task-report-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF to_regclass('public.notification_allowance_assignments') IS NULL THEN RAISE EXCEPTION 'install 4508 first'; END IF;
  IF to_regclass('public.traveler_confirmed_booking_services') IS NULL OR to_regclass('public.rank_event_outcome_receipts') IS NULL
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.rank_events'::regclass AND attname = 'first_visible_at' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'install 3420, 4072 and 4297 first';
  END IF;
  IF to_regprocedure('public.retention_task_report(text,timestamptz,timestamptz)') IS NOT NULL THEN RAISE EXCEPTION 'the retention report is there already'; END IF;
END
$pre$;

CREATE FUNCTION public.retention_task_report(p_cohort text, p_anchor timestamptz DEFAULT NULL, p_as_of timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog SET statement_timeout = '60s' AS $$ -- PostgREST applies it to the call
#variable_conflict use_column
DECLARE
  c_late  constant interval := make_interval(hours => 48);
  v_as_of timestamptz := coalesce(p_as_of, now());
  v_trial public.notification_allowance_trials;
  v_out   jsonb;
BEGIN
  IF v_as_of > now() THEN RAISE EXCEPTION 'p_as_of lies in the future' USING ERRCODE = '22023'; END IF;
  IF p_cohort LIKE 'trial:_%' THEN
    IF p_anchor IS NOT NULL THEN RAISE EXCEPTION 'a trial is measured from each assignment, not from p_anchor' USING ERRCODE = '22023'; END IF;
    SELECT * INTO v_trial FROM public.notification_allowance_trials WHERE trial_key = substr(p_cohort, 7);
    IF NOT FOUND THEN RAISE EXCEPTION 'no such trial' USING ERRCODE = '22023'; END IF;
  ELSIF p_cohort IS DISTINCT FROM 'snapshot' THEN RAISE EXCEPTION 'p_cohort is snapshot or trial:<key>' USING ERRCODE = '22023';
  ELSIF p_anchor IS NULL OR p_anchor > v_as_of THEN RAISE EXCEPTION 'a snapshot needs p_anchor, a moment in the past' USING ERRCODE = '22023';
  END IF;

  WITH members AS MATERIALIZED (
    SELECT a.recipient_id AS who, a.arm, a.assigned_at AS anchor FROM public.notification_allowance_assignments a
     WHERE v_trial.trial_key IS NOT NULL AND a.trial_key = v_trial.trial_key
    UNION ALL
    SELECT e.recipient_id, 'all', p_anchor FROM public.notification_allowance_eligible(p_anchor) e WHERE v_trial.trial_key IS NULL
  ), horizons AS (
    SELECT * FROM (VALUES ('d7', make_interval(hours => 168)), ('d28', make_interval(hours => 672))) h(horizon, after)
  ), spans AS MATERIALIZED (
    SELECT m.who, m.arm, h.horizon, m.anchor + h.after AS w0, m.anchor + h.after + make_interval(hours => 24) AS w1,
           m.anchor + h.after + make_interval(hours => 24) + c_late AS closes
      FROM members m CROSS JOIN horizons h
  ), mature AS MATERIALIZED (
    SELECT * FROM spans WHERE closes <= v_as_of
  ), people AS MATERIALIZED (
    SELECT DISTINCT who FROM mature
  ), archived_unheld AS MATERIALIZED (
    -- Archived events that did not take place. 'archived' alone does not say it. The newest entry decides: what the event was when
    -- it was archived, or that it was called off; a moderator's removal only while no moderator has taken it back. An event that
    -- was archived before its start did not take place either, whatever it was then. Looked up once for each event.
    SELECT v.id FROM public.events v
     WHERE v.state = 'archived'
       AND v.id IN (SELECT s.event_id FROM public.event_attendee_states s WHERE s.user_id IN (SELECT who FROM people)
                    UNION SELECT r.event_id FROM public.event_rsvps r WHERE r.user_id IN (SELECT who FROM people) AND r.status = 'going')
       AND (coalesce((SELECT l.action <> 'archived' OR l.metadata ->> 'from_state' IN ('cancelled','draft') FROM public.event_activity_log l WHERE l.event_id = v.id
              AND (l.action = 'cancelled' OR (l.action = 'archived' AND l.metadata ? 'from_state') OR (l.action IN ('admin_cancel','admin_remove')
                AND NOT EXISTS (SELECT FROM public.event_activity_log r WHERE r.event_id = v.id AND r.action = 'admin_restore' AND r.created_at > l.created_at)))
              ORDER BY l.created_at DESC LIMIT 1), false)
         OR EXISTS (SELECT FROM public.event_activity_log l WHERE l.event_id = v.id AND l.action = 'archived' AND l.created_at < v.starts_at))
  ), held AS NOT MATERIALIZED (
    -- Events that were not called off.
    SELECT v.id, v.starts_at FROM public.events v
     WHERE v.state NOT IN ('cancelled','draft') AND NOT (v.state = 'archived' AND v.id IN (SELECT u.id FROM archived_unheld u))
  ), attended AS NOT MATERIALIZED (
    -- what is recorded about somebody at an event, without what belongs to a date the event no longer has
    SELECT s.user_id, s.event_id, v.starts_at,
           CASE WHEN v.starts_at IS NULL OR s.no_show_at >= v.starts_at - interval '24 hours' THEN s.no_show_at END AS no_show_at,
           CASE WHEN v.starts_at IS NULL OR s.checked_in_at >= v.starts_at - interval '24 hours' THEN s.checked_in_at END AS checked_in_at,
           CASE WHEN v.starts_at IS NULL OR s.confirmed_at >= v.starts_at - interval '24 hours' THEN s.confirmed_at END AS confirmed_at
      FROM public.event_attendee_states s JOIN held v ON v.id = s.event_id
  ), done AS MATERIALIZED (
    -- who did which task, when it was done, when that was recorded, and what supports it.
    -- task: one person's own. shared: the same for everybody who did it together.
    SELECT s.user_id AS who, 'event' AS source, s.event_id::text AS task, s.event_id::text AS shared,
           coalesce(s.checked_in_at, s.starts_at) AS done_at, coalesce(s.checked_in_at, s.confirmed_at) AS recorded_at,
           CASE WHEN s.checked_in_at IS NOT NULL THEN 'self_reported' ELSE 'confirmed_by_host' END AS evidence, s.confirmed_at, s.no_show_at AS taken_back_at
      FROM attended s
     WHERE s.user_id IN (SELECT who FROM people)
       AND (s.checked_in_at IS NOT NULL OR (s.confirmed_at IS NOT NULL AND s.starts_at IS NOT NULL))
    UNION ALL
    SELECT c.user_id, 'trip_meetup', coalesce(c.trip_id, c.id)::text, coalesce(c.trip_id, c.id)::text, f.at, f.at, 'location_checked', NULL, NULL
      FROM public.plan_checkins c
      -- The trip's first arrival that stands, so that no later press can move it. One that the host took back does not stand,
      -- unless the host put it right again.
      CROSS JOIN LATERAL (SELECT least(c.checked_in_at, (SELECT min(o.checked_in_at) FROM public.plan_checkins o WHERE o.trip_id = c.trip_id AND o.user_id = c.user_id AND o.status IN ('arrived','late','left')),
          (SELECT min(e.created_at) FROM public.plan_attendance_events e WHERE e.trip_id = c.trip_id AND e.user_id = c.user_id AND e.event_type IN ('checked_in_successfully','late_check_in')
            AND NOT EXISTS (SELECT FROM public.plan_attendance_events x WHERE x.trip_id = e.trip_id AND x.user_id = e.user_id AND x.geofence_id IS NOT DISTINCT FROM e.geofence_id AND x.created_at > e.created_at
              AND x.event_type = 'host_manual_override' AND x.metadata ->> 'newStatus' NOT IN ('arrived','late','left')
              AND NOT EXISTS (SELECT FROM public.plan_attendance_events y WHERE y.trip_id = x.trip_id AND y.user_id = x.user_id AND y.geofence_id IS NOT DISTINCT FROM x.geofence_id AND y.created_at > x.created_at
                AND y.event_type = 'host_manual_override' AND y.metadata ->> 'newStatus' IN ('arrived','late','left'))))) AS at) f
     WHERE c.user_id IN (SELECT who FROM people) AND c.status IN ('arrived','late','left') AND c.checked_in_at IS NOT NULL
    UNION ALL
    SELECT g.user_id, 'hidden_gem', g.gem_id::text, g.id::text, g.visited_at, g.visited_at, 'location_checked', NULL, NULL
      FROM public.hidden_gem_visits g
     WHERE g.user_id IN (SELECT who FROM people) AND g.trust_level = 'gps_verified' AND NOT g.is_suspicious AND g.distance_m <= 200
    UNION ALL
    SELECT b.traveler_id, 'buddy', b.id::text, b.id::text, t.at, t.at, 'confirmed_by_traveler', NULL, NULL
      FROM public.traveler_confirmed_booking_services c JOIN public.rent_buddy_bookings b ON b.id = c.booking_id
      CROSS JOIN LATERAL (SELECT min(e.created_at) AS at FROM public.buddy_booking_events e
        WHERE e.booking_id = b.id AND e.actor_user_id = b.traveler_id AND e.to_status = 'completed'
          AND ((e.event = 'traveler_confirmed' AND e.from_status = 'completed_pending_traveler_confirmation') OR (e.event = 'completed' AND e.from_status = 'in_progress'))) t
     WHERE b.traveler_id IN (SELECT who FROM people) AND NOT b.is_test_booking
  ), hits AS MATERIALIZED (
    -- One line per person, horizon and task, however often or wherever it was recorded.
    SELECT DISTINCT ON (m.horizon, m.who, d.source, d.task) m.horizon, m.who, m.arm, d.source, d.task, d.shared,
           CASE WHEN d.confirmed_at < m.closes THEN 'confirmed_by_host' ELSE d.evidence END AS evidence, d.recorded_at < m.closes AS in_time
      FROM mature m JOIN done d ON d.who = m.who AND d.done_at >= m.w0 AND d.done_at < m.w1
     WHERE d.recorded_at <= v_as_of AND (d.taken_back_at IS NULL OR d.taken_back_at >= m.closes
           OR (d.confirmed_at >= d.taken_back_at AND d.confirmed_at < m.closes)) -- of the host's two marks the later one holds, as in the app
     ORDER BY m.horizon, m.who, d.source, d.task, d.recorded_at
  ), presses AS MATERIALIZED (
    -- the person pressed for a task, whatever became of it
    SELECT DISTINCT m.horizon, m.who FROM mature m JOIN (
      SELECT s.user_id AS who, s.checked_in_at AS at FROM public.event_attendee_states s WHERE s.user_id IN (SELECT who FROM people)
      UNION ALL SELECT e.user_id, e.created_at FROM public.plan_attendance_events e WHERE e.user_id IN (SELECT who FROM people) AND e.event_type IN ('checked_in_successfully','late_check_in')
      UNION ALL SELECT c.user_id, c.checked_in_at FROM public.plan_checkins c WHERE c.user_id IN (SELECT who FROM people)
      UNION ALL SELECT g.user_id, g.visited_at FROM public.hidden_gem_visits g WHERE g.user_id IN (SELECT who FROM people)
      UNION ALL SELECT e.actor_user_id, e.created_at FROM public.buddy_booking_events e JOIN public.rent_buddy_bookings b ON b.id = e.booking_id AND b.traveler_id = e.actor_user_id
                 WHERE e.actor_user_id IN (SELECT who FROM people) AND e.event IN ('traveler_confirmed','completed')
    ) p ON p.who = m.who AND p.at >= m.w0 AND p.at < m.w1
  ), asked AS MATERIALIZED (
    -- The UTC days the windows touch. Without ::timestamp a date goes through the session's time zone.
    SELECT d.day, d.day::timestamp AT TIME ZONE 'UTC' AS a, (d.day + 1)::timestamp AT TIME ZONE 'UTC' AS b,
           EXISTS (SELECT FROM public.rank_events r WHERE r.surface = 'discovery' AND r.outcome <> 'analytics' AND r.served_at >= d.day::timestamp AT TIME ZONE 'UTC' AND r.served_at < (d.day + 1)::timestamp AT TIME ZONE 'UTC') AS quick
      FROM (SELECT DISTINCT (x.at AT TIME ZONE 'UTC')::date AS day FROM mature m CROSS JOIN LATERAL (VALUES (m.w0), (m.w1 - interval '1 microsecond')) x(at)) d
  ), other_days AS MATERIALIZED (
    -- Only the first look has an index. The days it found nothing for are read together, in one pass and not in one each.
    SELECT DISTINCT (r.served_at AT TIME ZONE 'UTC')::date AS day FROM public.rank_events r
     WHERE r.outcome <> 'analytics' AND r.served_at >= (SELECT min(q.a) FROM asked q WHERE NOT q.quick) AND r.served_at < (SELECT max(q.b) FROM asked q WHERE NOT q.quick)
  ), days AS MATERIALIZED (
    -- Was the visit record alive on that day, for anybody?
    SELECT q.day, q.quick OR EXISTS (SELECT FROM other_days o WHERE o.day = q.day) AS alive FROM asked q
  ), facts AS MATERIALIZED (
    SELECT m.horizon, m.arm, m.who,
      EXISTS (SELECT FROM hits h WHERE h.horizon = m.horizon AND h.who = m.who AND h.in_time) AS completed,
      EXISTS (SELECT FROM hits h WHERE h.horizon = m.horizon AND h.who = m.who AND NOT h.in_time) AS completed_late,
      EXISTS (SELECT FROM presses p WHERE p.who = m.who AND p.horizon = m.horizon) AS pressed,
      EXISTS (SELECT FROM public.rank_event_outcome_receipts o WHERE o.user_id = m.who AND o.recorded_at >= m.w0 AND o.recorded_at < m.w1) AS acted,
      EXISTS (SELECT FROM public.rank_event_outcome_receipts o WHERE o.user_id = m.who AND o.outcome = 'save' AND o.recorded_at >= m.w0 AND o.recorded_at < m.w1) AS saved,
      EXISTS (SELECT FROM public.rank_events r WHERE r.user_id = m.who AND r.served_at >= m.w0 - make_interval(hours => 168) AND r.served_at < m.w1 AND r.first_visible_at >= m.w0 AND r.first_visible_at < m.w1) AS seen,
      EXISTS (SELECT FROM public.rank_events r WHERE r.user_id = m.who AND r.outcome <> 'analytics' AND r.served_at >= m.w0 AND r.served_at < m.w1) AS served,
      EXISTS (SELECT FROM public.event_rsvps p WHERE p.user_id = m.who AND p.status = 'going' AND p.updated_at >= m.w0 AND p.updated_at < m.w1) AS agreed,
      EXISTS (SELECT FROM public.event_rsvps p JOIN held v ON v.id = p.event_id
               WHERE p.user_id = m.who AND p.status = 'going' AND v.starts_at >= m.w0 AND v.starts_at < m.w1
                 AND NOT EXISTS (SELECT FROM attended s WHERE s.event_id = p.event_id AND s.user_id = p.user_id
                       AND least(s.checked_in_at, s.confirmed_at, s.no_show_at) < m.closes)) AS unreported,
      NOT EXISTS (SELECT FROM days y WHERE NOT y.alive AND y.day IN ((m.w0 AT TIME ZONE 'UTC')::date, ((m.w1 - interval '1 microsecond') AT TIME ZONE 'UTC')::date)) AS measured
      FROM mature m
  ), judged AS MATERIALIZED (
    SELECT f.*, f.pressed OR f.acted OR f.seen OR f.served AS active,
      CASE WHEN f.completed AND (f.pressed OR f.acted OR f.seen OR f.served) THEN 'qualified'
           WHEN f.completed THEN 'task_without_visit'
           WHEN NOT f.measured THEN 'unmeasured'
           WHEN f.unreported THEN 'attendance_unreported'
           WHEN f.pressed OR f.acted OR f.seen OR f.served THEN 'active_without_task'
           ELSE 'no_activity' END AS outcome
      FROM facts f
  ), counted AS (
    SELECT h.* FROM hits h JOIN judged j ON j.horizon = h.horizon AND j.who = h.who AND j.outcome = 'qualified' WHERE h.in_time
  ), arms AS (
    SELECT unnest(CASE WHEN v_trial.trial_key IS NULL THEN ARRAY['all'] ELSE ARRAY['treatment','control'] END) AS arm
  )
  SELECT jsonb_build_object(
    'metric_version', 'retention-tasks/v1', 'cohort', p_cohort, 'as_of', v_as_of, 'anchor', p_anchor, 'lateness_hours', 48,
    'trial', CASE WHEN v_trial.trial_key IS NOT NULL THEN jsonb_build_object('protocol_version', v_trial.protocol_version, 'metric_version', v_trial.metric_version, 'policy_version', v_trial.policy_version, 'status', v_trial.status,
       'treatment_share', v_trial.treatment_share, 'target_assigned', v_trial.target_assigned, 'started_at', v_trial.started_at, 'stopped_at', v_trial.stopped_at,
       -- per horizon: since when and how long the trial was not in effect between the first assignment and the end of the last window, or null
       'out_of_effect', (SELECT jsonb_object_agg(h.horizon, (SELECT public.notification_allowance_trial_out_of_effect(v_trial.trial_key, min(m.anchor), least(max(m.anchor) + h.after + make_interval(hours => 24), v_as_of)) FROM members m HAVING count(*) > 0)) FROM horizons h)) END,
    'arms', (SELECT jsonb_object_agg(a.arm, jsonb_build_object(
      'assigned', (SELECT count(*)::int FROM members m WHERE m.arm = a.arm),
      -- accounts that were deleted and people who withdrew, as a count: their records are gone
      'removed', CASE a.arm WHEN 'treatment' THEN v_trial.removed_treatment WHEN 'control' THEN v_trial.removed_control END,
      'horizons', (SELECT jsonb_object_agg(h.horizon, (SELECT jsonb_build_object(
          'mature', count(*)::int,
          'immature', (SELECT count(*)::int FROM spans s WHERE s.arm = a.arm AND s.horizon = h.horizon AND s.closes > v_as_of),
          'next_matures_at', (SELECT min(s.closes) FROM spans s WHERE s.arm = a.arm AND s.horizon = h.horizon AND s.closes > v_as_of),
          'outcomes', jsonb_build_object(
            'qualified', count(*) FILTER (WHERE outcome = 'qualified'), 'task_without_visit', count(*) FILTER (WHERE outcome = 'task_without_visit'),
            'unmeasured', count(*) FILTER (WHERE outcome = 'unmeasured'), 'attendance_unreported', count(*) FILTER (WHERE outcome = 'attendance_unreported'),
            'active_without_task', count(*) FILTER (WHERE outcome = 'active_without_task'), 'no_activity', count(*) FILTER (WHERE outcome = 'no_activity')),
          'measured', count(*) FILTER (WHERE measured),
          'active', count(*) FILTER (WHERE active),
          'not_active_and_not_measured', count(*) FILTER (WHERE NOT active AND NOT measured),
          'stages', jsonb_build_object('served', count(*) FILTER (WHERE served), 'seen', count(*) FILTER (WHERE seen), 'acted', count(*) FILTER (WHERE acted OR pressed),
            'saved', count(*) FILTER (WHERE saved), 'agreed_to_go', count(*) FILTER (WHERE agreed)),
          'qualified_by_served_page_only', count(*) FILTER (WHERE outcome = 'qualified' AND NOT (pressed OR acted OR seen)),
          'late_tasks_not_counted', count(*) FILTER (WHERE completed_late AND NOT completed))
          -- participants: a task done together counts once for each of them. tasks: it counts once.
          || jsonb_build_object('tasks', (SELECT jsonb_build_object('participations', count(*)::int, 'unique', count(DISTINCT (c.source, c.shared))::int,
                'by_source', coalesce((SELECT jsonb_object_agg(z.source, z.n) FROM (SELECT c2.source, count(DISTINCT c2.shared)::int AS n FROM counted c2 WHERE c2.arm = a.arm AND c2.horizon = h.horizon GROUP BY 1) z), '{}'::jsonb),
                'participations_by_evidence', coalesce((SELECT jsonb_object_agg(z.evidence, z.n) FROM (SELECT c3.evidence, count(*)::int AS n FROM counted c3 WHERE c3.arm = a.arm AND c3.horizon = h.horizon GROUP BY 1) z), '{}'::jsonb))
              FROM counted c WHERE c.arm = a.arm AND c.horizon = h.horizon))
        FROM judged j WHERE j.arm = a.arm AND j.horizon = h.horizon)) FROM horizons h))) FROM arms a),
    -- the spillover that can be seen: the same event or trip meeting done by people of both arms. A booking counts for its traveler only
    'tasks_shared_across_arms', (SELECT jsonb_object_agg(h.horizon, (SELECT count(*)::int FROM (SELECT 1 FROM hits c WHERE c.horizon = h.horizon AND c.in_time GROUP BY c.source, c.shared HAVING count(DISTINCT c.arm) > 1) x)) FROM horizons h),
    -- is anything recorded at all, by anybody, in the time the mature windows cover? 0 means: that kind of task cannot be seen
    'records_in_period', (SELECT CASE WHEN p.a IS NULL THEN NULL ELSE jsonb_build_object('from', p.a, 'to', p.b,
        'event', (SELECT count(*) FROM public.event_attendee_states s WHERE (s.checked_in_at >= p.a AND s.checked_in_at < p.b) OR (s.confirmed_at >= p.a AND s.confirmed_at < p.b)),
        'trip_meetup', (SELECT count(*) FROM public.plan_checkins c WHERE c.status IN ('arrived','late','left') AND c.checked_in_at >= p.a AND c.checked_in_at < p.b),
        'hidden_gem', (SELECT count(*) FROM public.hidden_gem_visits g WHERE g.visited_at >= p.a AND g.visited_at < p.b AND g.trust_level = 'gps_verified'),
        'buddy', (SELECT count(*) FROM public.buddy_booking_events e WHERE e.to_status = 'completed' AND e.created_at >= p.a AND e.created_at < p.b),
        'silent_days', (SELECT count(*) FROM days WHERE NOT alive)) END
      FROM (SELECT min(w0) AS a, max(w1) AS b FROM mature) p)
  ) INTO v_out;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.retention_task_report(text,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.retention_task_report(text,timestamptz,timestamptz) TO service_role;
COMMENT ON FUNCTION public.retention_task_report(text,timestamptz,timestamptz) IS
  'retention-tasks/v1: counts of D7 and D28 returns with a completed task, per arm of a trial or for a snapshot. Reads only. The definitions stand in 4509.';

DO $post$
BEGIN
  IF has_function_privilege('anon', 'public.retention_task_report(text,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.retention_task_report(text,timestamptz,timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.retention_task_report(text,timestamptz,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'only the service role may read the retention report';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
