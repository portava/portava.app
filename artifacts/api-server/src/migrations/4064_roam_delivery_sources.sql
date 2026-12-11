BEGIN;
-- One authorized publisher per canonical venue. Source sequence is monotone across credential rotation.
CREATE TABLE public.roam_bulletin_owners(venue uuid PRIMARY KEY REFERENCES public.places ON DELETE CASCADE,
 principal uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,city text NOT NULL,expires_at timestamptz NOT NULL);
CREATE TABLE public.roam_bulletin_versions(venue uuid PRIMARY KEY REFERENCES public.places ON DELETE CASCADE,
 revision bigint NOT NULL,terms jsonb NOT NULL,published_at timestamptz NOT NULL);
CREATE TABLE public.roam_inbox_receipts(token uuid PRIMARY KEY REFERENCES public.roam_delivery_jobs ON DELETE CASCADE,
 receipt uuid,recipient uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE);
ALTER TABLE public.roam_bulletin_owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_bulletin_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_inbox_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_bulletin_owners,public.roam_bulletin_versions,public.roam_inbox_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_receive_bulletin(actor uuid,venue_id uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE owner_row public.roam_bulletin_owners; prior public.roam_bulletin_versions; city_name text;t timestamptz; rev bigint:=(terms->>'revision')::bigint;
BEGIN
 SELECT city INTO city_name FROM public.places WHERE id=venue_id FOR UPDATE;
 SELECT * INTO owner_row FROM public.roam_bulletin_owners WHERE venue=venue_id AND principal=actor AND city=city_name AND city=terms->>'city' FOR SHARE;
 t:=clock_timestamp();
 IF NOT FOUND OR owner_row.expires_at<=t THEN RETURN '{"error":"forbidden"}'; END IF;
 SELECT * INTO prior FROM public.roam_bulletin_versions WHERE venue=venue_id;
 IF prior.revision=rev AND prior.terms=terms THEN RETURN jsonb_build_object('revision',rev,'publishedAt',prior.published_at);END IF;
 IF prior.revision>=rev THEN RETURN '{"error":"stale_revision"}'; END IF;
 IF terms->>'action'='publish' AND (terms->>'bindingEnd')::timestamptz<=t THEN RETURN '{"error":"expired_bulletin"}';END IF;
 DELETE FROM public.roam_entry_bulletins WHERE venue=venue_id AND published_at=prior.published_at;
 IF terms->>'action'='publish' THEN
 INSERT INTO public.roam_entry_bulletins VALUES(venue_id,city_name,t,(terms->>'bindingEnd')::timestamptz,(terms->>'allRoutes')::boolean,(terms->>'minimumSeconds')::int);
 END IF;
 INSERT INTO public.roam_bulletin_versions VALUES(venue_id,rev,terms,t)
 ON CONFLICT(venue) DO UPDATE SET revision=excluded.revision,terms=excluded.terms,published_at=excluded.published_at;
 RETURN jsonb_build_object('revision',rev,'publishedAt',t);
END $$;

-- Preserve the original provider through uncertain acceptance, lease takeover and configuration changes.
ALTER TABLE public.roam_delivery_jobs ADD COLUMN channel text CHECK(channel IN ('app_inbox','external'));
UPDATE public.roam_delivery_jobs SET channel='external' WHERE state<>'queued';
ALTER FUNCTION public.roam_delivery_step(text,uuid,uuid,text) RENAME TO roam_unscoped_delivery_step;
REVOKE ALL ON FUNCTION public.roam_unscoped_delivery_step(text,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_delivery_step(op text,offer uuid,worker uuid,proof text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE lane text;job public.roam_delivery_jobs;
BEGIN
 IF op NOT IN ('claim','claim_app_inbox') THEN RETURN public.roam_unscoped_delivery_step(op,offer,worker,proof);END IF;
 lane:=CASE op WHEN 'claim_app_inbox' THEN 'app_inbox' ELSE 'external' END;
 SELECT * INTO job FROM public.roam_delivery_jobs WHERE (channel IS NULL OR channel=lane)
 AND (state='queued' OR (state='sending' AND lease_until<=clock_timestamp()))
 ORDER BY lease_until NULLS FIRST,token LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN '{"job":null}';END IF;
 UPDATE public.roam_delivery_jobs SET channel=lane,state='sending',claim=worker,lease_until=clock_timestamp()+interval '30 seconds' WHERE token=job.token;
 RETURN jsonb_build_object('token',job.token,'recipient',job.viewer);
END $$;
REVOKE ALL ON FUNCTION public.roam_delivery_step(text,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_delivery_step(text,uuid,uuid,text) TO service_role;

-- The named inbox is an application-owned channel. The receipt survives notification dismissal.
CREATE FUNCTION public.roam_inbox_delivery(op text,offer uuid,recipient uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job public.roam_delivery_jobs;x public.roam_assisted_offers;prior public.roam_inbox_receipts;peek jsonb;ack uuid;
BEGIN
 SELECT * INTO prior FROM public.roam_inbox_receipts WHERE token=offer;
 IF op NOT IN ('lookup','settle') THEN RETURN '{"error":"invalid_action"}';END IF;
 IF prior.token IS NOT NULL OR op='lookup' THEN RETURN jsonb_build_object('receipt',prior.receipt); END IF;
 SELECT * INTO job FROM public.roam_delivery_jobs WHERE token=offer AND viewer=recipient FOR UPDATE;
 IF NOT FOUND OR job.state<>'sending' OR job.channel IS DISTINCT FROM 'app_inbox' OR job.lease_until<=clock_timestamp() THEN RETURN '{"error":"claim_lost"}'; END IF;
 SELECT * INTO prior FROM public.roam_inbox_receipts WHERE token=offer;
 IF FOUND THEN RETURN jsonb_build_object('receipt',prior.receipt); END IF;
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
END $$;
REVOKE ALL ON FUNCTION public.roam_receive_bulletin(uuid,uuid,jsonb),public.roam_inbox_delivery(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_receive_bulletin(uuid,uuid,jsonb),public.roam_inbox_delivery(text,uuid,uuid) TO service_role;
COMMIT;
