-- Reads only. What the first run after intel_promotion_weekly_ids.sql would promote, counted before it is applied.
-- Run it as the owner of the tables (the SQL editor): no application role may read intel_contributor_pepper.
--
--   reports   waiting reports of this kind: fresh, admissible, about a place that has no live claim of this kind
--   consented those whose reporter consents today. The others are never promoted
--   claims    the claims that come of them: one for each place and zone
--   oldest    when the oldest consented one was observed
-- No row means that nothing is waiting. It names no place and no person.
WITH waiting AS MATERIALIZED (
  SELECT o.actor_id, o.subject_id, coalesce(o.zone_id, '') AS zone, o.claim_type, o.observed_at
  FROM public.intel_observations o
  WHERE o.moderation_state IN ('pending', 'allowed') AND o.expires_at > now()
    AND o.claim_type <> 'experience.next_move' AND o.subject_id IS NOT NULL AND o.actor_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.intel_claims a WHERE a.subject_id = o.subject_id
      AND coalesce(a.zone_id, '') = coalesce(o.zone_id, '') AND a.claim_type = o.claim_type AND a.status IN ('active', 'conflicting'))
), stored_as AS MATERIALIZED (
  SELECT c.user_id AS actor_id FROM public.intel_contribution_consent c WHERE c.enabled AND c.withdrawn_at IS NULL
  UNION
  SELECT public.intel_contributor_token_for_pepper(c.user_id, p.epoch, p.pepper)
  FROM public.intel_contribution_consent c CROSS JOIN public.intel_contributor_pepper p WHERE c.enabled AND c.withdrawn_at IS NULL
)
SELECT w.claim_type, count(*) AS reports, count(s.actor_id) AS consented,
       count(DISTINCT (w.subject_id, w.zone)) FILTER (WHERE s.actor_id IS NOT NULL) AS claims,
       min(w.observed_at) FILTER (WHERE s.actor_id IS NOT NULL) AS oldest
FROM waiting w LEFT JOIN stored_as s USING (actor_id)
GROUP BY w.claim_type ORDER BY w.claim_type;
