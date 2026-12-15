BEGIN;
CREATE TABLE public.roam_core_jobs(
 operation uuid PRIMARY KEY DEFAULT gen_random_uuid(), link uuid NOT NULL REFERENCES public.roam_trip_links ON DELETE CASCADE,
 principal uuid NOT NULL, review text NOT NULL, state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','submitted','fenced','needs_review')),
 due timestamptz NOT NULL DEFAULT clock_timestamp(), lease uuid, receipt jsonb, UNIQUE(link,principal,review));
CREATE INDEX roam_core_due ON public.roam_core_jobs(principal,due) WHERE state='queued';
ALTER TABLE public.roam_core_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_core_jobs FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_core_enqueue(actor uuid,link_key uuid,terms jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE grant_result jsonb; j public.roam_core_jobs;
BEGIN
 grant_result:=public.roam_coordinate(actor,link_key,'delegate',terms);
 IF grant_result?'error' THEN RETURN grant_result; END IF;
 INSERT INTO public.roam_core_jobs(link,principal,review) SELECT link,principal,review FROM public.roam_delegations WHERE link=link_key
 ON CONFLICT(link,principal,review) DO NOTHING;
 SELECT * INTO STRICT j FROM public.roam_core_jobs WHERE link=link_key AND review=grant_result->>'review';
 RETURN jsonb_build_object('operation',j.operation,'state',j.state);
END $$;
CREATE FUNCTION public.roam_core_claim(worker_principal uuid,claim uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE j public.roam_core_jobs;
BEGIN
 SELECT * INTO j FROM public.roam_core_jobs WHERE principal=worker_principal AND state='queued' AND due<=clock_timestamp()
 ORDER BY due,operation LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN '{}'; END IF;
 UPDATE public.roam_core_jobs SET lease=claim,due=clock_timestamp()+interval '30 seconds' WHERE operation=j.operation;
 RETURN jsonb_build_object('operation',j.operation,'review',j.review,'link',j.link);
END $$;
CREATE FUNCTION public.roam_core_finish(key uuid,claim uuid,result text,proof jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF result NOT IN ('submitted','fenced','needs_review') OR (result='submitted' AND (proof->>'actionKey') IS NULL) THEN RETURN false; END IF;
 UPDATE public.roam_core_jobs SET state=result,receipt=proof,lease=NULL WHERE operation=key AND lease=claim AND state='queued';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.roam_core_enqueue(uuid,uuid,jsonb),public.roam_core_claim(uuid,uuid),public.roam_core_finish(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_core_enqueue(uuid,uuid,jsonb),public.roam_core_claim(uuid,uuid),public.roam_core_finish(uuid,uuid,text,jsonb) TO service_role;
COMMIT;
