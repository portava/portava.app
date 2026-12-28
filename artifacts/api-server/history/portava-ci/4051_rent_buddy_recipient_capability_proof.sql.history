-- Connected-account state, restricted to the existing service-role-only table.
-- Existing rows must acquire explicit processor proof before becoming bookable.
ALTER TABLE public.rent_buddy_payment_recipients
  ADD COLUMN IF NOT EXISTS transfers_active boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS card_payments_active boolean NOT NULL DEFAULT false;

-- A positive status must have an observation time for ordering later updates.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.rent_buddy_payment_recipients'::regclass AND conname = 'rbpr_ready_has_observation') THEN
    ALTER TABLE public.rent_buddy_payment_recipients ADD CONSTRAINT rbpr_ready_has_observation CHECK (
      provider_updated_at IS NOT NULL OR NOT (onboarding = 'verified' AND charges_enabled AND payouts_enabled AND transfers_active AND card_payments_active)
    );
  END IF;
END;
$$;

-- An older request can finish after a newer one. PostgreSQL compares against
-- the latest locked row, including concurrent webhook, refresh and booking reads.
CREATE OR REPLACE FUNCTION public.rent_buddy_guard_recipient_observation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.provider = NEW.provider AND OLD.recipient_ref = NEW.recipient_ref
     AND OLD.provider_updated_at IS NOT NULL AND (
       NEW.provider_updated_at IS NULL OR NEW.provider_updated_at < OLD.provider_updated_at OR (
         NEW.provider_updated_at = OLD.provider_updated_at
         AND NEW.onboarding = 'verified' AND NEW.charges_enabled AND NEW.payouts_enabled AND NEW.transfers_active AND NEW.card_payments_active
         AND NOT (OLD.onboarding = 'verified' AND OLD.charges_enabled AND OLD.payouts_enabled AND OLD.transfers_active AND OLD.card_payments_active)
       )
     ) THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rent_buddy_guard_recipient_observation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS rent_buddy_guard_recipient_observation ON public.rent_buddy_payment_recipients;
CREATE TRIGGER rent_buddy_guard_recipient_observation BEFORE UPDATE ON public.rent_buddy_payment_recipients
  FOR EACH ROW EXECUTE FUNCTION public.rent_buddy_guard_recipient_observation();
