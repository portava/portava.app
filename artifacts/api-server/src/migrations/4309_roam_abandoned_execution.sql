BEGIN;
-- Core records the result of the exact native operation. A newer review,
-- another link's action receipt, or a missing projection cannot close the job.
CREATE OR REPLACE FUNCTION public.roam_core_finish(key uuid,claim uuid,result text,proof jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job public.roam_core_jobs; native public.roam_coord_operations;
BEGIN
 SELECT * INTO job FROM public.roam_core_jobs j WHERE j.operation=key AND j.lease=claim AND j.state='queued' FOR UPDATE;
 IF NOT FOUND OR result IS NULL OR result NOT IN ('submitted','fenced','needs_review') THEN RETURN false; END IF;
 -- Serialize closure with the native owner's reserve, execute and fence commands.
 PERFORM pg_advisory_xact_lock(hashtextextended(job.principal::text||key::text,4063));
 SELECT * INTO native FROM public.roam_coord_operations WHERE principal=job.principal AND operation=key AND link=job.link AND review=job.review FOR SHARE;
 IF result='needs_review' AND (native.state IS NULL OR native.state='reserved') THEN
  INSERT INTO public.roam_coord_operations AS o(principal,operation,link,review,state,receipt)
  VALUES(job.principal,key,job.link,job.review,'fenced',NULL)
  ON CONFLICT(principal,operation) DO UPDATE SET state='fenced'
   WHERE o.link=job.link AND o.review=job.review AND o.state='reserved';
  -- A missing native record leaves historical outcome uncertain. An observed reservation
  -- fenced under the native lock establishes that its execution can no longer proceed.
  IF native.state='reserved' THEN native.state:='fenced'; END IF;
 END IF;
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

-- Close outstanding native authority for earlier terminal jobs. The Core history retains
-- its recorded uncertainty, and a native submission keeps its original receipt.
INSERT INTO public.roam_coord_operations AS o(principal,operation,link,review,state,receipt)
 SELECT j.principal,j.operation,j.link,j.review,'fenced',NULL
 FROM public.roam_core_jobs j WHERE j.state='needs_review'
 ON CONFLICT(principal,operation) DO UPDATE SET state='fenced'
 WHERE o.link=excluded.link AND o.review=excluded.review AND o.state='reserved';
COMMIT;
