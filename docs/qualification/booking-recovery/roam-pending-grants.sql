-- Roam coordinator grants: what the stored rows establish about each one.
--
-- Read-only. It takes no locks beyond a plain read, calls no owner function and
-- can run in a READ ONLY transaction. It reports link ids and states only: no
-- person, place or message.
--
-- Before 4363 a member could withdraw approval and approve again, and the
-- delegation the booker had given earlier became usable again. 4363 fences a
-- delegation at every withdrawal and records a roster revision when it does.
-- Nothing records when a delegation or an approval was written, so for a
-- delegation that predates 4363 the rows cannot say whether approval was ever
-- interrupted. This query names those rows. It does not decide what to do
-- with them and it infers no consent in either direction.
--
-- class
--   submitted                      the request was made; its receipt is the record
--   retired                        replaced by the booker; cannot execute
--   closed                         the outing ended or is inactive
--   not_delegated                  no coordinator grant is stored
--   consent_incomplete             a grant is stored but the party has not all approved; cannot execute
--   grant_follows_recorded_revision  a withdrawal was recorded and fenced; the grant was given after it
--   consent_history_not_recorded   a grant, a fully approved party and no recorded revision:
--                                  continuous approval and withdraw-then-reapprove are indistinguishable
SELECT
  l.id AS link,
  CASE
    WHEN l.receipt IS NOT NULL THEN 'submitted'
    WHEN l.retired_by_request IS NOT NULL THEN 'retired'
    WHEN NOT (o.active AND o.ends_at > clock_timestamp()) THEN 'closed'
    WHEN d.link IS NULL THEN 'not_delegated'
    WHEN NOT l.people <@ l.consented THEN 'consent_incomplete'
    WHEN l.roster_revision IS NOT NULL THEN 'grant_follows_recorded_revision'
    ELSE 'consent_history_not_recorded'
  END AS class,
  (SELECT string_agg(j.state, ',' ORDER BY j.state)
     FROM public.roam_core_jobs j
    WHERE j.link = l.id AND j.principal = d.principal AND j.review = d.review) AS job,
  (SELECT string_agg(z.state, ',' ORDER BY z.state)
     FROM public.roam_coord_operations z
    WHERE z.link = l.id AND z.principal = d.principal AND z.review = d.review) AS operation,
  d.approved_until > clock_timestamp() AS grant_unexpired
FROM public.roam_trip_links l
JOIN public.roam_occurrences o ON o.id = l.outing_id
LEFT JOIN public.roam_delegations d ON d.link = l.id
ORDER BY 2, 1;
