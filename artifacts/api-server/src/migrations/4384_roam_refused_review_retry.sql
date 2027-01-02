BEGIN;
-- 4330 still owns replacement and retirement. Only an explicit refusal
-- without an admission releases this review slot. Preserve the original
-- request, consent history and receipt. A new proposal starts unconfirmed.
LOCK TABLE public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_index i WHERE i.indexrelid='public.roam_current_trip_review'::regclass
      AND i.indrelid='public.roam_trip_links'::regclass AND i.indisunique AND i.indisvalid
      AND pg_get_expr(i.indpred,i.indrelid)='(retired_by_request IS NULL)'
      AND pg_get_indexdef(i.indexrelid) LIKE '% USING btree (stop_id, stop_version, outing_id, booker, checkpoint) WHERE %'
  ) THEN RAISE EXCEPTION '4384 requires the original 4330 review index'; END IF;
  IF EXISTS (
    SELECT FROM public.roam_trip_links l JOIN public.roam_parties p
      ON p.outing_id=l.outing_id AND p.booker_id=l.booker AND p.request_id=l.id
    WHERE l.receipt->>'outcome' IN ('joining_closed','party_unavailable','full','waitlist')
  ) THEN RAISE EXCEPTION '4384 found an admission with a refusal receipt'; END IF;
END $guard$;
DROP INDEX public.roam_current_trip_review;
CREATE UNIQUE INDEX roam_current_trip_review
  ON public.roam_trip_links(stop_id,stop_version,outing_id,booker,checkpoint)
  WHERE retired_by_request IS NULL
    AND coalesce(receipt->>'outcome','') NOT IN ('joining_closed','party_unavailable','full','waitlist');
COMMIT;
