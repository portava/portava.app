-- Roam coordinator grants: what the stored rows establish about each one.
--
-- Read-only. It takes no locks beyond a plain read, calls no owner function and
-- can run in a READ ONLY transaction. It reports link ids and states only: no
-- person, place or message.
--
-- Before 4363 a member could withdraw approval and approve again, and the
-- delegation the booker had given earlier became usable again. 4363 fences a
-- delegation at every withdrawal. Nothing records when a delegation or an
-- approval was written, so for a delegation that predates 4363 the rows cannot
-- say whether approval was ever interrupted. This query names those rows. It
-- does not decide what to do with them and it infers no consent in either
-- direction.
--
-- A roster revision on the link does not settle it. 4343 already wrote one
-- when a member left the trip, so a revision can predate 4363, and a member
-- who withdrew and approved again under the earlier owner changed neither the
-- revision nor the delegation. revision_recorded is reported for the reader;
-- it is not used to class a row.
--
-- class
--   submitted                      the request was made; its receipt is the record
--   refused                        the owner answered and made no request (the outing had ended, for
--                                  example); its refusal is the record, and the link cannot execute again
--   retired                        replaced by the booker; cannot execute
--   closed                         the outing ended or is inactive
--   not_delegated                  no coordinator grant is stored
--   consent_incomplete             a grant is stored but the party has not all approved; cannot execute
--   consent_history_not_recorded   a grant and a fully approved party, not yet submitted:
--                                  continuous approval and withdraw-then-reapprove are indistinguishable
--
-- A grant given after 4363 is in the last class too, because nothing dates it.
-- The list is a reconciliation list only when it is run in the drained window
-- of the cutover, before any new grant can be given.
SELECT
  l.id AS link,
  CASE
    WHEN l.receipt ->> 'requestId' IS NOT NULL THEN 'submitted'
    WHEN l.receipt IS NOT NULL THEN 'refused'
    WHEN l.retired_by_request IS NOT NULL THEN 'retired'
    WHEN NOT (o.active AND o.ends_at > clock_timestamp()) THEN 'closed'
    WHEN d.link IS NULL THEN 'not_delegated'
    WHEN NOT l.people <@ l.consented THEN 'consent_incomplete'
    ELSE 'consent_history_not_recorded'
  END AS class,
  l.receipt ->> 'outcome' AS receipt_outcome,
  (SELECT string_agg(j.state, ',' ORDER BY j.state)
     FROM public.roam_core_jobs j
    WHERE j.link = l.id AND j.principal = d.principal AND j.review = d.review) AS job,
  (SELECT string_agg(z.state, ',' ORDER BY z.state)
     FROM public.roam_coord_operations z
    WHERE z.link = l.id AND z.principal = d.principal AND z.review = d.review) AS operation,
  d.approved_until > clock_timestamp() AS grant_unexpired,
  l.roster_revision IS NOT NULL AS revision_recorded
FROM public.roam_trip_links l
JOIN public.roam_occurrences o ON o.id = l.outing_id
LEFT JOIN public.roam_delegations d ON d.link = l.id
ORDER BY 2, 1;
