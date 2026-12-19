-- PROPOSAL E, not a migration: no number is claimed and nothing applies it.
-- Release keeps Finance's settlement hold (4209, 4317) out of payouts only in
-- payouts.ts. PR 827's server does not know the column, and no database rule
-- covers it: 4209's guard refuses a new charge on a held booking, not a payout.
-- This adds the rule release already follows, whichever server is running.
-- It reads without a lock on purpose. PR 827's payment triggers lock the payment
-- before the booking and release reviews lock them the other way round, so another
-- lock here would add to that deadlock risk. The server must still check the hold
-- again just before it sends money.
-- Rollback: drop the two triggers and the function.
DO $guard$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.rent_buddy_bookings'::regclass AND attname='rab_settlement_hold' AND NOT attisdropped) THEN
    RAISE EXCEPTION '4209 is not applied here';
  END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.rab_refuse_held_payout() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF TG_TABLE_NAME='rent_buddy_monthly_payouts' THEN
    IF EXISTS(SELECT FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_bookings b ON b.id=p.booking_id
              WHERE p.id=ANY(NEW.booking_payment_ids) AND b.rab_settlement_hold) THEN
      RAISE EXCEPTION 'segment_settlement_review' USING ERRCODE='23514';
    END IF;
  ELSIF EXISTS(SELECT FROM public.rent_buddy_bookings WHERE id=NEW.booking_id AND rab_settlement_hold) THEN
    RAISE EXCEPTION 'segment_settlement_review' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.rab_refuse_held_payout() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS rab_refuse_held_payout ON public.rent_buddy_booking_payments;
CREATE TRIGGER rab_refuse_held_payout BEFORE INSERT OR UPDATE OF payout_id ON public.rent_buddy_booking_payments
FOR EACH ROW WHEN (NEW.payout_id IS NOT NULL) EXECUTE FUNCTION public.rab_refuse_held_payout();
DROP TRIGGER IF EXISTS rab_refuse_held_payout ON public.rent_buddy_monthly_payouts;
CREATE TRIGGER rab_refuse_held_payout BEFORE INSERT OR UPDATE OF booking_payment_ids ON public.rent_buddy_monthly_payouts
FOR EACH ROW EXECUTE FUNCTION public.rab_refuse_held_payout();
