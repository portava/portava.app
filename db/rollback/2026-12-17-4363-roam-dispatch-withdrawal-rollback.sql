BEGIN;
-- Order 4434, 4432, 4391, 4369, 4363.
DO $order$ BEGIN
 -- 4434 calls roam_fence_delegation, which this file removes.
 IF to_regprocedure('public.roam_end_unsubmitted(uuid,text)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4434 before 4363'; END IF;
 IF to_regprocedure('public.roam_apply_block_endings(public.roam_trip_links)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4391 before 4363'; END IF;
 IF to_regprocedure('public.trail_retire_unsubmitted(public.trail_mixed_recoveries,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4369 before 4363'; END IF;
 -- 4432 has to run again after 4363 returns: without it an ended approval leaves the handover usable.
 IF EXISTS(SELECT FROM public.schema_migration_ledger WHERE filename='4432_roam_fresh_handover.sql') THEN RAISE EXCEPTION 'Roll back 4432 before 4363'; END IF;
END $order$;
-- Drain workers first. Rollback never restores a grant or a cancelled operation.
LOCK TABLE public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
DO $patch$
DECLARE
  change record;
  target regprocedure;
  body text;
  prior text;
  replacement text;
BEGIN
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
    THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
  -- Both the standalone Roam installation and the combined Trips owner are supported.
  FOR change IN SELECT * FROM (VALUES
    ('public.roam_coordinate(uuid,uuid,text,jsonb)', true,
     '79a2e9bcffc03a04e3f04094b57b584ec929faff6397b7e0f19e22cf67d3fc59',
     '5038da42b5e54c684a0642fa5bd4f0f6b31b7c8ea854fe11e507d195a6ff454b',
     $a$UPDATE public.roam_coord_operations SET state='fenced' WHERE link=l.id AND state='reserved';
 DELETE FROM public.roam_delegations WHERE link=l.id;$a$,
     $b$-- The booker can withdraw while the first dispatch is still in transit.
 UPDATE public.roam_trip_links SET roster_revision=gen_random_uuid() WHERE id=l.id;
 PERFORM public.roam_fence_delegation(l.id);$b$),
    ('public.roam_trip_action(uuid,uuid,text,jsonb)', true,
     'cd7274bdea72096022ebbf8d73cf91715a0bfe56be85627fe47eeaf4c7427a30',
     'e2932cc8a8f8a1707cd6019702a38f7d8b18fa61e29d4771150bea52780c8469',
     $a$UPDATE public.roam_trip_links SET consented=array_remove(consented,actor) WHERE id=l.id RETURNING * INTO l;$a$,
     $b$-- Reapproval cannot revive an earlier delegation. Only the admission
  -- owner may withdraw an already submitted request.
  IF l.receipt IS NULL AND actor=ANY(l.consented) THEN
   l.roster_revision:=gen_random_uuid();
   PERFORM public.roam_fence_delegation(l.id);
  END IF;
  UPDATE public.roam_trip_links SET consented=array_remove(consented,actor),
    roster_revision=l.roster_revision WHERE id=l.id RETURNING * INTO l;$b$),
    ('public.roam_forget_member_consent(uuid,uuid)', false,
     '893f7d36cac6c98b5c8323e0e95cc52c1ab8f3a8498e9e6e5c86608d9eb5181e', NULL,
     $a$PERFORM public.roam_coordinate(item.booker,item.id,'undelegate','{}');$a$,
     $b$-- The membership update already rotated this revision. A second link
    -- write can take an outing key lock behind a concurrent host approval.
    PERFORM public.roam_fence_delegation(item.id);$b$)
  ) AS edits(signature,definer,standalone,combined,old_text,new_text) LOOP
    target:=change.signature::regprocedure;
    prior:=change.new_text;
    replacement:=change.old_text;
    body:=pg_get_functiondef(target);
    IF length(body)-length(replace(body,prior,''))<>length(prior)
      THEN RAISE EXCEPTION '4363 unexpected owner %',target; END IF;
    EXECUTE replace(body,prior,replacement);
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=target AND prosecdef=change.definer
        AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') IN (change.standalone,change.combined))
      THEN RAISE EXCEPTION '4363 unrecognized body for %',target; END IF;
  END LOOP;
END $patch$;
DROP FUNCTION public.roam_fence_delegation(uuid);
-- Reapply 4363 and verify both owners before resuming new work.
-- Keep the planner and the installed protections in the same transaction.
DELETE FROM public.schema_migration_ledger WHERE filename='4363_roam_dispatch_withdrawal.sql';
COMMIT;
