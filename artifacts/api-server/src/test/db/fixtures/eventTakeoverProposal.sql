-- PROPOSAL for review. Not a migration: it gets its number and its ledger entry when it is accepted.
-- Loaded only into disposable databases by eventTakeover.db.test.ts.
--
-- An event whose host deleted the account stays for the people who are part of it, and nobody can invite, change or
-- cancel it any more. As with a trip (tripTakeoverProposal.sql), an administrator asks one of these people, and that
-- person says yes or no. Nobody becomes the host without their own yes.
--
-- Who can be asked: a co-host, a moderator, or somebody who is going, with an active account and no restriction on
-- hosting. A postponed event opens for its co-hosts and moderators only, so only they can be asked about it. Nobody is
-- asked who is across a block with somebody else on the event: a block with the host closes the event, and the other
-- person would lose it without having done anything.
--
-- After a yes the event is by invitation only. Whoever is part of it can open it as before. Without a host it was open
-- to nobody else, and its text and its place are those of a person who is gone, so opening it again is a decision of
-- the new host. A circle of the old host is no audience any more either.
--
-- A question ends with an answer, when it is taken back or put to somebody else, when the person may not host any more
-- or is not part of the event any more, when the event is over, and when who asked is no administrator any more. The
-- row goes with either account. The log of the event says that somebody was asked and that somebody took over. It does
-- not name the administrator, nor who was asked and said no.
--
-- Every change takes the lock of the event first, as admissions and bans do (4337, 4339).
-- Until it is installed the server answers that this is not available and writes nothing.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regclass('public.event_host_offers') IS NOT NULL THEN RAISE EXCEPTION 'The takeover of an event is already installed'; END IF;
END
$guard$;

CREATE TABLE public.event_host_offers (
  event uuid PRIMARY KEY REFERENCES public.events(id) ON DELETE CASCADE,
  offer uuid NOT NULL UNIQUE,
  asked_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  successor uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  asked_at timestamptz NOT NULL DEFAULT now(),
  CHECK (asked_by <> successor)
);
CREATE INDEX event_host_offers_asked_by_idx ON public.event_host_offers(asked_by);
CREATE INDEX event_host_offers_successor_idx ON public.event_host_offers(successor);
ALTER TABLE public.event_host_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_host_offers FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.event_host_offers TO service_role;

-- Not over: the rule of lib/eventListWindow.ts. A postponed event is a draft with its old date, and it is not over.
CREATE FUNCTION public.event_lacks_host(p_event uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.events e WHERE e.id=p_event AND e.host_id IS NULL AND (e.state='draft' OR (e.state IN ('open','full','waitlist','started')
  AND coalesce(e.ends_at,e.starts_at+interval '12 hours','infinity')>statement_timestamp())))
$$;
CREATE FUNCTION public.event_takeover_candidate(p_event uuid,p_person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.events e JOIN public.profiles p ON p.id=p_person AND p.account_status='active'
   LEFT JOIN public.event_roles r ON r.event_id=e.id AND r.user_id=p_person
   LEFT JOIN public.event_rsvps a ON a.event_id=e.id AND a.user_id=p_person AND a.status='going'
   WHERE e.id=p_event AND r.role IS DISTINCT FROM 'banned' AND (r.role IN ('co_host','moderator') OR (a.user_id IS NOT NULL AND e.state<>'draft')))
 AND NOT EXISTS(SELECT FROM public.trust_restrictions r WHERE r.user_id=p_person AND r.restriction_type='hosting'
   AND r.lifted_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>statement_timestamp()))
 AND NOT EXISTS(SELECT FROM public.user_account_states s WHERE s.user_id=p_person AND s.state IN ('banned','suspended')
   AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))
 AND NOT EXISTS(SELECT FROM public.blocks b CROSS JOIN LATERAL (SELECT CASE b.blocker_id WHEN p_person THEN b.blocked_id ELSE b.blocker_id END AS id) o
   WHERE (b.blocker_id=p_person OR b.blocked_id=p_person)
   AND (EXISTS(SELECT FROM public.event_roles r WHERE r.event_id=p_event AND r.user_id=o.id AND r.role<>'banned')
     OR EXISTS(SELECT FROM public.event_rsvps a WHERE a.event_id=p_event AND a.user_id=o.id AND a.status<>'cant_go')
     OR EXISTS(SELECT FROM public.event_waitlist w WHERE w.event_id=p_event AND w.user_id=o.id)))
$$;
-- The question that stands for this person.
CREATE FUNCTION public.event_takeover_offer(p_event uuid,p_person uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT o.offer FROM public.event_host_offers o JOIN public.profiles a ON a.id=o.asked_by AND a.role='admin'
 WHERE o.event=p_event AND o.successor=p_person AND public.event_lacks_host(o.event) AND public.event_takeover_candidate(o.event,o.successor)
$$;
-- For the administrators: fifty at a time, and one more that says there are others. Of each event at most twenty people,
-- those with a role first. `others` counts the rest, `deserted` the events that nobody can take over.
CREATE FUNCTION public.events_without_host(p_after uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH open AS MATERIALIZED (SELECT e.id,e.title,e.city,e.starts_at,e.ends_at,e.state,c.people,c.others FROM public.events e CROSS JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'handle',f.handle,'role',f.role) ORDER BY f.place) FILTER (WHERE f.place<=20) AS people,
      count(*) FILTER (WHERE f.place>20) AS others FROM (
      SELECT q.id,coalesce(p.display_name,p.name) AS name,p.handle,q.role,row_number() OVER (ORDER BY q.role='co_host' DESC,q.role='moderator' DESC,q.since,q.id) AS place
      FROM (SELECT coalesce(r.user_id,a.user_id) AS id,coalesce(r.role::text,'guest') AS role,coalesce(r.created_at,a.created_at) AS since
        FROM (SELECT * FROM public.event_roles WHERE event_id=e.id) r FULL JOIN (SELECT * FROM public.event_rsvps WHERE event_id=e.id AND status='going') a ON a.user_id=r.user_id) q
      JOIN public.profiles p ON p.id=q.id WHERE public.event_takeover_candidate(e.id,q.id)) f) c
   WHERE e.host_id IS NULL AND public.event_lacks_host(e.id))
 SELECT jsonb_build_object('deserted',(SELECT count(*) FROM open WHERE people IS NULL),'events',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY page.id) FROM (
   SELECT o.*,(SELECT jsonb_build_object('offer',f.offer,'successor',f.successor,'name',coalesce(p.display_name,p.name),'handle',p.handle) FROM public.event_host_offers f JOIN public.profiles p ON p.id=f.successor
     WHERE f.event=o.id AND public.event_takeover_offer(f.event,f.successor)=f.offer) AS asked
   FROM open o WHERE o.people IS NOT NULL AND (p_after IS NULL OR o.id>p_after) ORDER BY o.id LIMIT 51) page),'[]'::jsonb))
$$;

-- An administrator asks, or asks no longer. The same request sent twice is carried out once: the log knows the question.
CREATE FUNCTION public.event_offer_host(p_event uuid,p_admin uuid,p_successor uuid,p_offer uuid,p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE done text:=CASE p_action WHEN 'offer' THEN 'host_takeover_offered' WHEN 'withdraw' THEN 'host_takeover_withdrawn' END;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'A takeover requires READ COMMITTED' USING ERRCODE='invalid_transaction_state'; END IF;
 IF done IS NULL OR p_event IS NULL OR p_admin IS NULL OR p_successor IS NULL OR p_offer IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_TAKEOVER_MALFORMED'); END IF;
 IF NOT EXISTS(SELECT FROM public.profiles WHERE id=p_admin AND role='admin') THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_TAKEOVER_NOT_ADMIN'); END IF;
 PERFORM FROM public.events WHERE id=p_event FOR NO KEY UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_NOT_FOUND'); END IF;
 IF EXISTS(SELECT FROM public.event_activity_log WHERE event_id=p_event AND action=done AND metadata->>'offer'=p_offer::text) THEN RETURN jsonb_build_object('ok',true,'duplicate',true); END IF;
 IF NOT public.event_lacks_host(p_event) THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_HAS_HOST'); END IF;
 IF p_action='offer' THEN
   IF p_successor=p_admin THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_TAKEOVER_OWN_CASE'); END IF;
   IF NOT public.event_takeover_candidate(p_event,p_successor) THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_TAKEOVER_NOT_ELIGIBLE'); END IF;
   INSERT INTO public.event_host_offers(event,offer,asked_by,successor) VALUES (p_event,p_offer,p_admin,p_successor)
   ON CONFLICT (event) DO UPDATE SET offer=excluded.offer,asked_by=excluded.asked_by,successor=excluded.successor,asked_at=excluded.asked_at;
 ELSE
   DELETE FROM public.event_host_offers WHERE event=p_event AND offer=p_offer AND successor=p_successor;
   IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_TAKEOVER_OFFER_GONE'); END IF;
 END IF;
 INSERT INTO public.event_activity_log(event_id,actor_id,action,metadata) VALUES (p_event,NULL,done,jsonb_build_object('offer',p_offer));
 RETURN jsonb_build_object('ok',true,'duplicate',false);
END
$$;
-- The person who was asked says yes or no, for themselves.
CREATE FUNCTION public.event_take_over(p_event uuid,p_person uuid,p_offer uuid,p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE done text:=CASE p_action WHEN 'accept' THEN 'host_taken_over' WHEN 'decline' THEN 'host_takeover_declined' END; was text;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'A takeover requires READ COMMITTED' USING ERRCODE='invalid_transaction_state'; END IF;
 IF done IS NULL OR p_event IS NULL OR p_person IS NULL OR p_offer IS NULL THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_TAKEOVER_MALFORMED'); END IF;
 SELECT visibility::text INTO was FROM public.events WHERE id=p_event FOR NO KEY UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_TAKEOVER_OFFER_GONE'); END IF;
 IF EXISTS(SELECT FROM public.event_activity_log WHERE event_id=p_event AND action=done AND metadata->>'offer'=p_offer::text AND (p_action='decline' OR actor_id=p_person)) THEN
   RETURN jsonb_build_object('ok',true,'duplicate',true); END IF;
 IF NOT public.event_lacks_host(p_event) THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_HAS_HOST'); END IF;
 IF public.event_takeover_offer(p_event,p_person) IS DISTINCT FROM p_offer THEN RETURN jsonb_build_object('ok',false,'reason','EVENT_TAKEOVER_OFFER_GONE'); END IF;
 DELETE FROM public.event_host_offers WHERE event=p_event;
 IF p_action='accept' THEN
   DELETE FROM public.event_cohosts WHERE event_id=p_event AND user_id=p_person;
   INSERT INTO public.event_roles(event_id,user_id,role) VALUES (p_event,p_person,'host') ON CONFLICT (event_id,user_id) DO UPDATE SET role='host';
   UPDATE public.events SET host_id=p_person,visibility='invite_only',circle_id=NULL,updated_at=clock_timestamp() WHERE id=p_event;
   -- As a host who changes it on the page (recordHostVisibilityChange), so that a moderator's restore reads whose it is.
   IF was<>'invite_only' THEN
     INSERT INTO public.event_activity_log(event_id,actor_id,action,metadata)
     VALUES (p_event,p_person,'visibility_changed',jsonb_build_object('from_visibility',was,'to_visibility','invite_only','via','takeover'));
   END IF;
 END IF;
 INSERT INTO public.event_activity_log(event_id,actor_id,action,metadata)
 VALUES (p_event,CASE p_action WHEN 'accept' THEN p_person END,done,jsonb_build_object('offer',p_offer));
 RETURN jsonb_build_object('ok',true,'duplicate',false);
END
$$;
REVOKE ALL ON FUNCTION public.event_lacks_host(uuid),public.event_takeover_candidate(uuid,uuid),public.event_takeover_offer(uuid,uuid),public.events_without_host(uuid),
  public.event_offer_host(uuid,uuid,uuid,uuid,text),public.event_take_over(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.event_lacks_host(uuid),public.event_takeover_candidate(uuid,uuid),public.event_takeover_offer(uuid,uuid),public.events_without_host(uuid),
  public.event_offer_host(uuid,uuid,uuid,uuid,text),public.event_take_over(uuid,uuid,uuid,text) TO service_role;

DO $post$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.event_lacks_host(uuid)','public.event_takeover_candidate(uuid,uuid)','public.event_takeover_offer(uuid,uuid)','public.events_without_host(uuid)',
      'public.event_offer_host(uuid,uuid,uuid,uuid,text)','public.event_take_over(uuid,uuid,uuid,text)']::regprocedure[] LOOP
    IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN
      RAISE EXCEPTION '% must be for the server alone',f; END IF;
  END LOOP;
  IF has_table_privilege('anon','public.event_host_offers','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated','public.event_host_offers','SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'event_host_offers must be for the server alone'; END IF;
END
$post$;
COMMIT;
