BEGIN;
-- Retire stale coordination reviews under the same link lock as reserve and execute.
LOCK TABLE public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;

-- Each owner already holds the link lock and invalidates its revision once.
-- Preserve submitted operations, receipts, seat counts and unrelated links.
CREATE FUNCTION public.roam_fence_delegation(target uuid)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $fence$
  UPDATE public.roam_coord_operations SET state='fenced' WHERE link=target AND state='reserved';
  DELETE FROM public.roam_delegations WHERE link=target;
$fence$;
REVOKE ALL ON FUNCTION public.roam_fence_delegation(uuid) FROM PUBLIC,anon,authenticated,service_role;
DO $patch$
DECLARE
  change record;
  target regprocedure;
  body text;
  prior text;
  replacement text;
BEGIN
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
    prior:=change.old_text;
    replacement:=change.new_text;
    body:=pg_get_functiondef(target);
    IF length(body)-length(replace(body,prior,''))<>length(prior)
      THEN RAISE EXCEPTION '4363 unexpected owner %',target; END IF;
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid=target AND prosecdef=change.definer
        AND encode(sha256(convert_to(prosrc,'UTF8')),'hex') IN (change.standalone,change.combined))
      THEN RAISE EXCEPTION '4363 unrecognized body for %',target; END IF;
    EXECUTE replace(body,prior,replacement);
    IF change.definer AND NOT has_function_privilege((SELECT proowner FROM pg_proc WHERE oid=target),
        'public.roam_fence_delegation(uuid)','EXECUTE')
      THEN RAISE EXCEPTION '4363 owner cannot fence a delegation'; END IF;
  END LOOP;
END $patch$;

-- During cutover a pending link may have lost consent on the previous owner,
-- or a proposal may still be in transit with no stored delegation. Leave
-- approved, delegated work and all submitted or retired requests untouched.
SELECT public.roam_coordinate(l.booker,l.id,'undelegate','{}')
FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id
WHERE l.receipt IS NULL AND l.retired_by_request IS NULL AND o.active AND o.ends_at>clock_timestamp()
  AND (NOT l.people<@l.consented OR NOT EXISTS (SELECT FROM public.roam_delegations d WHERE d.link=l.id))
ORDER BY l.id;
COMMIT;
