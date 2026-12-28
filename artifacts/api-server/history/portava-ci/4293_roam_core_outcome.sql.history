BEGIN;
-- Core records the result of the exact native operation. A newer review,
-- another link's action receipt, or a missing projection cannot close the job.
CREATE OR REPLACE FUNCTION public.roam_core_finish(key uuid,claim uuid,result text,proof jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job public.roam_core_jobs; native public.roam_coord_operations;
BEGIN
 SELECT * INTO job FROM public.roam_core_jobs j WHERE j.operation=key AND j.lease=claim AND j.state='queued' FOR UPDATE;
 IF NOT FOUND OR result IS NULL OR result NOT IN ('submitted','fenced','needs_review') THEN RETURN false; END IF;
 SELECT * INTO native FROM public.roam_coord_operations WHERE principal=job.principal AND operation=key AND link=job.link AND review=job.review FOR SHARE;
 IF result='needs_review' AND native.state IN ('submitted','fenced') THEN
  -- The caller may have lost access after the native commit. No new effect is issued.
  result:=native.state;
  proof:=native.receipt;
 END IF;
 IF result IN ('submitted','fenced') AND native.state IS DISTINCT FROM result THEN RETURN false; END IF;
 IF result='submitted' AND (nullif(proof->>'actionKey','') IS NULL OR proof IS DISTINCT FROM native.receipt) THEN RETURN false; END IF;
 UPDATE public.roam_core_jobs SET state=result,receipt=CASE WHEN result='submitted' THEN proof END,lease=NULL WHERE operation=key;
 RETURN true;
END; $$;
CREATE FUNCTION public.roam_core_finish_outcome(key uuid,claim uuid,result text,proof jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT public.roam_core_finish(key,claim,result,proof) THEN RETURN NULL; END IF;
 RETURN (SELECT state FROM public.roam_core_jobs WHERE operation=key);
END; $$;
REVOKE ALL ON FUNCTION public.roam_core_finish_outcome(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_core_finish_outcome(uuid,uuid,text,jsonb) TO service_role;
COMMIT;
