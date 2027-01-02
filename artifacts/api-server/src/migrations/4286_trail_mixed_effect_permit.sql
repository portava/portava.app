BEGIN;
-- The next service may act only once the preceding owner's exact receipt is visible.
CREATE FUNCTION public.trail_mixed_effect_permit(worker uuid,key uuid,claim uuid,plan jsonb,effect uuid,rab_receipt jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; facts jsonb;
BEGIN
 IF public.trail_mixed_permit(worker,key,claim,plan) IS DISTINCT FROM true THEN RETURN false; END IF;
 SELECT * INTO x FROM public.trail_mixed_recoveries WHERE id=key AND principal=worker AND lease=claim AND due>clock_timestamp();
 IF NOT FOUND OR effect IS NULL OR effect NOT IN (x.rab,x.roam) THEN RETURN false; END IF;
 IF EXISTS(SELECT FROM public.trail_party_funding f WHERE f.trip=x.trip AND f.version=x.version AND f.generation=x.generation
   AND f.closed_at IS NULL AND f.valid_until<=extract(epoch FROM clock_timestamp())) THEN RETURN false; END IF;
 facts:=public.trail_mixed_native(x);
 IF x.rab=effect THEN RETURN coalesce(facts->>'rabState'='held',false); END IF;
 RETURN coalesce(facts->'assigned'='true' AND jsonb_typeof(rab_receipt)='object' AND rab_receipt<>'{}'::jsonb
   AND facts->'rabReceipt'=rab_receipt,false);
END; $$;
REVOKE ALL ON FUNCTION public.trail_mixed_effect_permit(uuid,uuid,uuid,jsonb,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_mixed_effect_permit(uuid,uuid,uuid,jsonb,uuid,jsonb) TO service_role;
COMMIT;
