BEGIN;
-- A changed proposal frees its checkout slot for a fresh, independently accepted quote.
CREATE FUNCTION public.rab_retire_market_quotes() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_TABLE_NAME='rent_buddy_offers' THEN
    UPDATE public.rent_buddy_bookings SET rab_quote_retired=true,rab_accepted_version=NULL
      WHERE offer_id=NEW.id AND status='requested' AND NOT rab_quote_retired AND rab_market_offer_terms IS NOT NULL;
  ELSE
    UPDATE public.rent_buddy_bookings SET rab_quote_retired=true,rab_accepted_version=NULL
      WHERE request_id=NEW.id AND status='requested' AND NOT rab_quote_retired AND rab_market_offer_terms IS NOT NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_retire_offer_quotes AFTER UPDATE ON public.rent_buddy_offers FOR EACH ROW
  WHEN (OLD.status='pending' AND NEW.status<>'accepted' AND OLD.rab_terms_revision<>NEW.rab_terms_revision)
  EXECUTE FUNCTION public.rab_retire_market_quotes();
CREATE TRIGGER rab_retire_request_quotes AFTER UPDATE ON public.rent_buddy_requests FOR EACH ROW
  WHEN (OLD.status='open' AND NEW.status<>'matched' AND OLD.rab_terms_revision<>NEW.rab_terms_revision)
  EXECUTE FUNCTION public.rab_retire_market_quotes();
REVOKE ALL ON FUNCTION public.rab_retire_market_quotes() FROM PUBLIC,anon,authenticated;
COMMIT;
