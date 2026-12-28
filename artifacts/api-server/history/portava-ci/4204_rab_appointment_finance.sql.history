BEGIN;
-- Finance retains all attempt/refund/payout state. Pair a new charge to the
-- currently confirmed appointment and the full amount both parties reviewed.
CREATE FUNCTION public.rab_check_appointment_charge() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
  IF b.rab_quote_version IS NOT NULL AND
     (b.status NOT IN ('scheduled','confirmed','in_progress','completed_pending_traveler_confirmation','completed')
      OR NEW.currency<>'USD' OR NEW.amount_minor-NEW.tip_minor<>b.reviewed_total_minor
      OR b.rab_accepted_version IS DISTINCT FROM b.rab_quote_version)
    THEN RAISE EXCEPTION 'appointment_payment_review_required'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_check_appointment_charge() FROM PUBLIC;
CREATE TRIGGER rab_check_appointment_charge BEFORE INSERT ON public.rent_buddy_booking_payments
FOR EACH ROW EXECUTE FUNCTION public.rab_check_appointment_charge();

CREATE FUNCTION public.rab_check_replacement_finance() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.rab_supersedes IS NOT NULL AND EXISTS (
    SELECT FROM public.rent_buddy_bookings b WHERE b.rab_request_id=NEW.rab_request_id AND
      (b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR EXISTS(
        SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id
        AND p.state NOT IN ('failed','canceled','refunded','reversed'))))
    THEN RAISE EXCEPTION 'prior_payment_reconciliation_required'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_check_replacement_finance() FROM PUBLIC;
-- Runs after rab_apply_quote_guard resolves/locks the original logical request.
CREATE TRIGGER rab_check_replacement_finance BEFORE INSERT ON public.rent_buddy_bookings
FOR EACH ROW WHEN (NEW.rab_supersedes IS NOT NULL) EXECUTE FUNCTION public.rab_check_replacement_finance();
-- Estimated earnings have a double-entry source. Retire an uncollected
-- estimate by appending its opposite, preserving the source and beneficiary.
CREATE FUNCTION public.rab_fence_estimate_write() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR SHARE;
  IF b.rab_quote_version IS NOT NULL AND b.status IN ('declined','expired','cancelled_by_buddy','cancelled_by_traveler','cancelled') THEN
    IF TG_TABLE_NAME='rent_buddy_earnings_entries' THEN
      IF NEW.entry_reason<>'reversal' THEN RAISE EXCEPTION 'appointment_offer_closed'; END IF;
    ELSIF NEW.buddy_net_estimated_amount<>0 OR NEW.cash_balance_due<>0 THEN RAISE EXCEPTION 'appointment_offer_closed';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_fence_estimate_write() FROM PUBLIC;
CREATE TRIGGER rab_fence_estimate_entries BEFORE INSERT ON public.rent_buddy_earnings_entries FOR EACH ROW EXECUTE FUNCTION public.rab_fence_estimate_write();
CREATE TRIGGER rab_fence_estimate_summary BEFORE INSERT OR UPDATE ON public.rent_buddy_earnings_ledger FOR EACH ROW EXECUTE FUNCTION public.rab_fence_estimate_write();

CREATE FUNCTION public.rab_retire_uncollected_estimate() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.rab_quote_version IS NULL OR NEW.status=OLD.status OR NEW.status NOT IN
    ('declined','expired','cancelled_by_buddy','cancelled_by_traveler','cancelled') THEN RETURN NULL; END IF;
  IF NEW.cash_balance_confirmed_by_buddy OR NEW.cash_balance_confirmed_by_traveler OR
    EXISTS (SELECT FROM public.rent_buddy_booking_payments WHERE booking_id=NEW.id AND state NOT IN ('canceled','failed'))
    THEN RETURN NULL; END IF;
  INSERT INTO public.rent_buddy_earnings_entries(transaction_key,booking_id,account,entry_reason,amount_minor,
    currency,rule_version,attribution_kind,attribution_id,beneficiary_user_id,reverses_entry_id,idempotency_key)
  SELECT 'reversal:'||e.transaction_key,e.booking_id,e.account,'reversal',-e.amount_minor,e.currency,e.rule_version,
    e.attribution_kind,e.attribution_id,e.beneficiary_user_id,e.id,'rab-retire/'||e.id
    FROM public.rent_buddy_earnings_entries e WHERE e.booking_id=NEW.id AND e.entry_reason<>'reversal' AND e.provider='none'
    AND NOT EXISTS(SELECT FROM public.rent_buddy_earnings_entries r WHERE r.reverses_entry_id=e.id)
    ON CONFLICT DO NOTHING;
  UPDATE public.rent_buddy_earnings_ledger SET total_booking_usd=0,addons_usd=0,tip_usd=0,
    platform_fee_amount=0,traveler_service_fee_amount=0,buddy_gross_amount=0,buddy_net_estimated_amount=0,
    deposit_amount=0,cash_balance_due=0,updated_at=now()
    WHERE booking_id=NEW.id AND is_estimated AND in_app_amount_collected=0 AND NOT cash_balance_confirmed;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_retire_uncollected_estimate() FROM PUBLIC;
CREATE TRIGGER rab_retire_uncollected_estimate AFTER UPDATE OF status ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.rab_retire_uncollected_estimate();
COMMIT;
