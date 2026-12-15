BEGIN;
CREATE TABLE public.roam_watch_slates(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),viewer uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
 scope jsonb NOT NULL,ids uuid[] NOT NULL,signing_key uuid NOT NULL DEFAULT gen_random_uuid(),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes');
CREATE INDEX roam_watch_slates_expiry ON public.roam_watch_slates(expires_at);
ALTER TABLE public.roam_watch_slates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_watch_slates FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_watch_slate(actor uuid,context jsonb,identity uuid,candidates uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s public.roam_watch_slates; t timestamptz:=statement_timestamp();
BEGIN
 IF identity IS NULL THEN
  IF candidates IS NULL OR cardinality(candidates)>200 THEN RETURN NULL;END IF;
  DELETE FROM public.roam_watch_slates WHERE id IN (SELECT id FROM public.roam_watch_slates WHERE expires_at<=t ORDER BY expires_at LIMIT 128 FOR UPDATE SKIP LOCKED);
  INSERT INTO public.roam_watch_slates(viewer,scope,ids) VALUES(actor,context,candidates) RETURNING * INTO s;
 ELSE
  SELECT * INTO s FROM public.roam_watch_slates WHERE id=identity AND viewer=actor AND scope=context AND expires_at>t;
  IF NOT FOUND THEN RETURN NULL;END IF;
 END IF;
 RETURN jsonb_build_object('id',s.id,'ids',s.ids,'key',s.signing_key);
END $$;
REVOKE ALL ON FUNCTION public.roam_watch_slate(uuid,jsonb,uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_watch_slate(uuid,jsonb,uuid,uuid[]) TO service_role;
ALTER TABLE public.roam_watch_selections ADD COLUMN trip uuid REFERENCES public.trips ON DELETE CASCADE;
CREATE FUNCTION public.roam_watch_trips(actor uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('trips',coalesce(jsonb_agg(to_jsonb(t)),'[]')) FROM
 (SELECT id,title,destination_city city FROM public.trips t WHERE t.status::text NOT IN ('archived','cancelled','completed') AND nullif(btrim(destination_city),'') IS NOT NULL
 AND (owner_id=actor OR EXISTS(SELECT FROM public.trip_members WHERE trip_id=t.id AND user_id=actor AND status='accepted'))
 ORDER BY title,id LIMIT 100) t
$$;
CREATE FUNCTION public.roam_watch_trip_choice(actor uuid,watch_session text,op text,chosen_city text,chosen_trip uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; prior uuid; existed boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||watch_session,4070));
 SELECT trip INTO prior FROM public.roam_watch_selections WHERE viewer=actor AND session_key=watch_session;
 existed:=FOUND;
 IF op<>'clear' AND chosen_trip IS NOT NULL AND NOT EXISTS(SELECT FROM public.trips t WHERE id=chosen_trip AND t.status::text NOT IN ('archived','cancelled','completed') AND lower(btrim(destination_city))=lower(btrim(chosen_city)) AND
 (owner_id=actor OR EXISTS(SELECT FROM public.trip_members WHERE trip_id=t.id AND user_id=actor AND status='accepted'))) THEN RETURN '{"error":"not_found"}';END IF;
 IF op<>'clear' AND existed AND prior IS DISTINCT FROM chosen_trip THEN RETURN '{"error":"review_selection_again"}';END IF;
 result:=public.roam_watch_selection(actor,watch_session,op,chosen_city);
 IF result->'selection' IS DISTINCT FROM 'null'::jsonb AND result ? 'selection' AND chosen_trip IS NOT NULL THEN
  IF op='choose' AND NOT existed THEN UPDATE public.roam_watch_selections SET trip=chosen_trip WHERE viewer=actor AND session_key=watch_session;END IF;
  result:=jsonb_set(result,'{selection,trip}',to_jsonb(chosen_trip));
 END IF; RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.roam_watch_trips(uuid),public.roam_watch_trip_choice(uuid,text,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_watch_trips(uuid),public.roam_watch_trip_choice(uuid,text,text,text,uuid) TO service_role;
COMMIT;
