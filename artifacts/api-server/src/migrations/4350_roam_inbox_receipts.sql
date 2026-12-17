BEGIN;
-- Keep the original signatures, owners, restricted grants and active leases.
-- Accept only the exact reviewed PostgreSQL definitions before or after 4350.
DO $check$
DECLARE item record; target regprocedure;
BEGIN
 FOR item IN SELECT * FROM (VALUES
   ('public.roam_inbox_delivery(text,uuid,uuid)',
    'f48aaa2cbc2332eb435ab879dece97b3','96f272a79788393af9536151c250adaf',true),
   ('public.roam_unscoped_delivery_step(text,uuid,uuid,text)',
    'acb361673b0f48d29c87f7879cb84f4e','eeb33f8c22309e24e3f6cc6d56bab4f2',false),
   ('public.roam_delivery_step(text,uuid,uuid,text)',
    'd0d1189977646440b0040b74ca84fc78','a3c35c73451c4e688a1b46a1bfc15fac',true)
 ) AS expected(signature,original,updated,exposed)
 LOOP
   target := item.signature::regprocedure;
   IF md5(pg_get_functiondef(target)) NOT IN (item.original,item.updated)
      OR has_function_privilege('anon',target,'EXECUTE')
      OR has_function_privilege('authenticated',target,'EXECUTE')
      OR has_function_privilege('service_role',target,'EXECUTE') IS DISTINCT FROM item.exposed
   THEN RAISE EXCEPTION 'Unexpected Roam delivery definition or grant for %',item.signature; END IF;
 END LOOP;
 IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.roam_inbox_receipts'::regclass AND attname='recipient' AND NOT attisdropped)
    OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.roam_delivery_jobs'::regclass AND attname='channel' AND NOT attisdropped)
 THEN RAISE EXCEPTION '4350 requires the 4241 inbox and delivery channel'; END IF;
END $check$;

CREATE OR REPLACE FUNCTION public.roam_inbox_delivery(op text, offer uuid, recipient uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE job public.roam_delivery_jobs;x public.roam_assisted_offers;prior public.roam_inbox_receipts;peek jsonb;ack uuid;
BEGIN
 SELECT * INTO prior FROM public.roam_inbox_receipts WHERE token=offer;
 IF op IS NULL OR op NOT IN ('lookup','settle') THEN RETURN '{"error":"invalid_action"}';END IF;
 -- A settled decision answers only the recipient it was settled for. A retry with
 -- changed facts never inherits another recipient's receipt.
 -- The normal lookup is by token alone. A supplied recipient must match.
 IF prior.token IS NOT NULL AND (op='settle' OR recipient IS NOT NULL)
    AND prior.recipient IS DISTINCT FROM recipient THEN RETURN '{"error":"receipt_conflict"}'; END IF;
 IF prior.token IS NOT NULL OR op='lookup' THEN RETURN jsonb_build_object('receipt',prior.receipt); END IF;
 SELECT * INTO job FROM public.roam_delivery_jobs WHERE token=offer AND viewer=recipient FOR UPDATE;
 IF NOT FOUND OR job.state<>'sending' OR job.channel IS DISTINCT FROM 'app_inbox' OR job.lease_until<=clock_timestamp() THEN RETURN '{"error":"claim_lost"}'; END IF;
 SELECT * INTO prior FROM public.roam_inbox_receipts WHERE token=offer;
 IF FOUND THEN
   IF prior.recipient IS DISTINCT FROM recipient THEN RETURN '{"error":"receipt_conflict"}'; END IF;
   RETURN jsonb_build_object('receipt',prior.receipt);
 END IF;
 SELECT * INTO x FROM public.roam_assisted_offers WHERE token=offer;
 PERFORM 1 FROM public.places WHERE id=x.venue FOR SHARE;
 peek:=public.roam_recovery_action(job.viewer,'inspect',jsonb_build_object('token',offer));
 IF NOT(peek?'error') AND NOT EXISTS(SELECT FROM public.notification_preferences WHERE user_id=recipient AND NOT in_app_enabled)
 AND NOT EXISTS(SELECT FROM public.notification_category_preferences WHERE user_id=recipient AND category='social' AND NOT in_app_enabled) THEN
  INSERT INTO public.notifications(user_id,category,event_type,title,body,action_url,expires_at)
  VALUES(recipient,'social','roam_last_call','Outing offer','Open to check your current offer.','/roam/offer/'||offer,x.expires) RETURNING id INTO ack;
 END IF;
 INSERT INTO public.roam_inbox_receipts VALUES(offer,ack,recipient);
 RETURN jsonb_build_object('receipt',ack);
END $function$;

CREATE OR REPLACE FUNCTION public.roam_unscoped_delivery_step(op text, offer uuid, worker uuid, proof text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE j public.roam_delivery_jobs;x public.roam_assisted_offers;peek jsonb;t timestamptz;
BEGIN
 IF op='claim' THEN
  SELECT * INTO j FROM public.roam_delivery_jobs WHERE state='queued' OR (state='sending' AND lease_until<=clock_timestamp())
  ORDER BY lease_until NULLS FIRST,token LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN '{"job":null}';END IF;
  UPDATE public.roam_delivery_jobs SET state='sending',claim=worker,lease_until=clock_timestamp()+interval '30 seconds' WHERE token=j.token;
  RETURN jsonb_build_object('token',j.token,'recipient',j.viewer);
 END IF;
 SELECT * INTO j FROM public.roam_delivery_jobs WHERE token=offer FOR UPDATE;
 IF NOT FOUND OR j.state<>'sending' OR j.claim IS DISTINCT FROM worker OR j.lease_until<=clock_timestamp() THEN RETURN '{"error":"claim_lost"}';END IF;
 IF op='authorize' THEN
  peek:=public.roam_recovery_action(j.viewer,'inspect',jsonb_build_object('token',offer));
  RETURN jsonb_build_object('allowed',NOT(peek?'error'));
 -- An in-app job resolves only to the decision its own recipient's inbox receipt records:
 -- accepted with that receipt, or suppressed after a settled decision without a notice.
 ELSIF op='accepted' AND nullif(btrim(proof),'') IS NOT NULL AND (j.channel IS DISTINCT FROM 'app_inbox' OR EXISTS(
   SELECT FROM public.roam_inbox_receipts r WHERE r.token=offer AND r.recipient=j.viewer AND r.receipt::text=proof))
   THEN UPDATE public.roam_delivery_jobs SET state='accepted',provider_receipt=proof WHERE token=offer;
 ELSIF op='suppressed' AND (j.channel IS DISTINCT FROM 'app_inbox' OR (proof IS NULL AND EXISTS(
   SELECT FROM public.roam_inbox_receipts r WHERE r.token=offer AND r.recipient=j.viewer AND r.receipt IS NULL)))
   THEN UPDATE public.roam_delivery_jobs SET state='suppressed' WHERE token=offer;
 ELSE RETURN '{"error":"invalid_resolution"}'; END IF;
 RETURN jsonb_build_object('state',op);
END $function$;

CREATE OR REPLACE FUNCTION public.roam_delivery_step(op text, offer uuid, worker uuid, proof text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE lane text;job public.roam_delivery_jobs;
BEGIN
 -- NULL must not fall through CASE to a claim on the external channel.
 IF op IS NULL OR worker IS NULL THEN RETURN '{"error":"invalid_action"}'; END IF;
 IF op NOT IN ('claim','claim_app_inbox') THEN RETURN public.roam_unscoped_delivery_step(op,offer,worker,proof);END IF;
 lane:=CASE op WHEN 'claim_app_inbox' THEN 'app_inbox' ELSE 'external' END;
 SELECT * INTO job FROM public.roam_delivery_jobs WHERE (channel IS NULL OR channel=lane)
 AND (state='queued' OR (state='sending' AND lease_until<=clock_timestamp()))
 ORDER BY lease_until NULLS FIRST,token LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN '{"job":null}';END IF;
 UPDATE public.roam_delivery_jobs SET channel=lane,state='sending',claim=worker,lease_until=clock_timestamp()+interval '30 seconds' WHERE token=job.token;
 RETURN jsonb_build_object('token',job.token,'recipient',job.viewer);
END $function$;
COMMIT;
