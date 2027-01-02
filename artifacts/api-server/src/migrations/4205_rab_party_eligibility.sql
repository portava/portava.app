BEGIN;
CREATE FUNCTION public.rab_party_evidence_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE who uuid; traveler_loss boolean:=false; buddy_loss boolean:=false; latest boolean;
BEGIN
  IF TG_TABLE_NAME='profiles' THEN
    who:=NEW.id;
    traveler_loss:=OLD.verification_level IN ('id_verified','id_selfie_verified')
      AND coalesce(NEW.verification_level::text,'') NOT IN ('id_verified','id_selfie_verified');
    buddy_loss:=traveler_loss;
  ELSIF TG_TABLE_NAME='identity_verifications' THEN
    who:=coalesce(NEW.user_id,OLD.user_id);
    IF TG_OP<>'DELETE' AND NEW.status IN ('verified','failed','expired','canceled') THEN
      SELECT NOT EXISTS(SELECT FROM public.identity_verifications i WHERE i.user_id=who
        AND i.status IN ('verified','failed','expired','canceled') AND i.created_at>NEW.created_at) INTO latest;
      traveler_loss:=latest AND (NEW.status IN ('failed','expired','canceled') OR NEW.is_over_18 IS FALSE OR NEW.provider_mode='test');
      buddy_loss:=traveler_loss;
    END IF;
  ELSE
    who:=coalesce(NEW.user_id,OLD.user_id);
    IF TG_OP<>'DELETE' AND NEW.lifted_at IS NULL AND (NEW.expires_at IS NULL OR NEW.expires_at>now()) THEN
      traveler_loss:=NEW.restriction_type='private_plan_access';
      buddy_loss:=NEW.restriction_type='hosting';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(who::text,4028));
  INSERT INTO public.rab_party_epochs(user_id,revision)
    SELECT who,1 WHERE EXISTS(SELECT FROM public.profiles WHERE id=who)
    ON CONFLICT(user_id) DO UPDATE SET revision=public.rab_party_epochs.revision+1;
  IF traveler_loss OR buddy_loss THEN
    UPDATE public.rent_buddy_bookings b SET rab_quote_retired=true,rab_accepted_version=NULL
      FROM public.rent_buddy_profiles p WHERE p.id=b.buddy_id AND b.rab_quote_version IS NOT NULL
      AND b.status='requested' AND NOT b.rab_quote_retired
      AND ((traveler_loss AND b.traveler_id=who) OR (buddy_loss AND p.user_id=who));
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_party_evidence_changed() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER rab_party_profile_changed AFTER UPDATE OF verification_level ON public.profiles
  FOR EACH ROW WHEN (OLD.verification_level IS DISTINCT FROM NEW.verification_level) EXECUTE FUNCTION public.rab_party_evidence_changed();
CREATE TRIGGER rab_party_attempt_changed AFTER INSERT OR UPDATE OR DELETE ON public.identity_verifications
  FOR EACH ROW EXECUTE FUNCTION public.rab_party_evidence_changed();
CREATE TRIGGER rab_party_restriction_changed AFTER INSERT OR UPDATE OR DELETE ON public.trust_restrictions
  FOR EACH ROW EXECUTE FUNCTION public.rab_party_evidence_changed();
COMMIT;
