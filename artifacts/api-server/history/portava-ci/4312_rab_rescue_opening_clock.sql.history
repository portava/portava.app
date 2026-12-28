BEGIN;
-- An older case can have multiple delay reports. There is no trustworthy way
-- to reconstruct its opening time from its most recent report.
ALTER TABLE public.rab_late_rescues ADD COLUMN opened_at timestamptz;
CREATE FUNCTION public.rab_preserve_rescue_clock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   NEW.opened_at:=public.rab_rescue_now();
 ELSIF NEW.opened_at IS DISTINCT FROM OLD.opened_at
    OR (NEW.policy_version,NEW.policy_reference) IS DISTINCT FROM (OLD.policy_version,OLD.policy_reference)
    OR NEW.cutoff>OLD.cutoff THEN
   RAISE EXCEPTION 'immutable_rescue_clock';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_preserve_rescue_clock BEFORE INSERT OR UPDATE OF opened_at,policy_version,policy_reference,cutoff
 ON public.rab_late_rescues FOR EACH ROW EXECUTE FUNCTION public.rab_preserve_rescue_clock();
REVOKE ALL ON FUNCTION public.rab_preserve_rescue_clock() FROM PUBLIC,anon,authenticated;
ALTER FUNCTION public.rab_late_rescue_view(uuid,uuid) RENAME TO rab_scoped_late_rescue_view;
CREATE FUNCTION public.rab_late_rescue_view(p_actor uuid,p_offer uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN scoped IS NULL OR scoped->>'outcome'='unreported' THEN scoped
   ELSE scoped||jsonb_build_object('openedAt',(SELECT opened_at FROM public.rab_late_rescues WHERE offer_id=p_offer)) END
 FROM (SELECT public.rab_scoped_late_rescue_view(p_actor,p_offer) AS scoped) v
$$;
REVOKE ALL ON FUNCTION public.rab_late_rescue_view(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_late_rescue_view(uuid,uuid) TO service_role;
COMMIT;
