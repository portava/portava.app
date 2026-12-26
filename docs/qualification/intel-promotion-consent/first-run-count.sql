-- What the first pass after 4424 would take, counted without changing anything. Run it as the owner of the database
-- (the SQL editor), right before 4424: only the owner can read the peppers. It returns totals, no ids.
-- The conditions are those of 4424; src/test/intelPromotionContributorConsent.pglite.test.ts holds the two together.
BEGIN READ ONLY;
WITH consented AS MATERIALIZED (
  SELECT id.contributor_id
  FROM public.intel_contribution_consent c
  CROSS JOIN LATERAL (
    SELECT c.user_id AS contributor_id
    UNION ALL
    SELECT public.intel_contributor_token_for_pepper(c.user_id, p.epoch, p.pepper) FROM public.intel_contributor_pepper p
  ) id
  WHERE c.enabled = true AND c.withdrawn_at IS NULL
)
SELECT count(DISTINCT o.id) AS reports,
       count(DISTINCT (o.subject_id, coalesce(o.zone_id, ''), o.claim_type)) AS new_claims,
       min(o.observed_at) AS oldest_report
FROM public.intel_observations o
JOIN consented ON consented.contributor_id = o.actor_id
WHERE o.moderation_state IN ('pending', 'allowed') AND o.expires_at > now()
  AND o.claim_type <> 'experience.next_move' AND o.subject_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.intel_claims a
    WHERE a.subject_id = o.subject_id AND coalesce(a.zone_id, '') = coalesce(o.zone_id, '')
      AND a.claim_type = o.claim_type AND a.status IN ('active', 'conflicting'));
COMMIT;
