BEGIN;
-- A booking keeps the allocation rule it was offered across payment attempts.
-- Installing this migration leaves the new rule off for newly created bookings.
INSERT INTO public.feature_flags(flag,enabled) VALUES('rab_cumulative_booking_allocation',false)
ON CONFLICT(flag) DO NOTHING;
ALTER TABLE public.rent_buddy_bookings ADD COLUMN IF NOT EXISTS ledger_allocation_version smallint NOT NULL DEFAULT 1
  CHECK (ledger_allocation_version IN (1,2));

CREATE OR REPLACE FUNCTION public.lock_booking_allocation_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.ledger_allocation_version := CASE WHEN EXISTS (
      SELECT FROM public.feature_flags WHERE flag='rab_cumulative_booking_allocation' AND enabled
    ) THEN 2 ELSE 1 END;
  ELSIF NEW.ledger_allocation_version IS DISTINCT FROM OLD.ledger_allocation_version THEN
    RAISE EXCEPTION 'Allocation version is fixed when a booking is created' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.lock_booking_allocation_version() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS lock_booking_allocation_version ON public.rent_buddy_bookings;
CREATE TRIGGER lock_booking_allocation_version BEFORE INSERT OR UPDATE OF ledger_allocation_version ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.lock_booking_allocation_version();

-- A ledger post precedes its webhook's separate payment-row compare-and-set.
-- Two in-flight events can therefore initially think the same money is unposted.
-- Advance each v2 counter with the actual ledger insert. A refused or rolled
-- back ledger transaction rolls back this movement too; an idempotent replay
-- doesn't insert a transaction and doesn't fire the trigger again.
CREATE TABLE IF NOT EXISTS public.rent_buddy_ledger_allocation_cursors (
  payment_id uuid NOT NULL REFERENCES public.rent_buddy_booking_payments(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('capture','refund')),
  amount_minor bigint NOT NULL CHECK(amount_minor>=0),
  fee_minor bigint NOT NULL CHECK(fee_minor>=0),
  PRIMARY KEY (payment_id,kind)
);
ALTER TABLE public.rent_buddy_ledger_allocation_cursors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rent_buddy_ledger_allocation_cursors FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.check_booking_allocation_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  parts text[] := string_to_array(NEW.idempotency_key,':');
  version smallint;
  payment uuid;
BEGIN
  IF NEW.subject_kind <> 'booking' OR NEW.subject_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    IF parts[3]='v2' THEN RAISE EXCEPTION 'Invalid booking subject' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  SELECT b.ledger_allocation_version INTO version FROM public.rent_buddy_bookings b WHERE b.id=NEW.subject_id::uuid;
  IF version IS DISTINCT FROM 2 THEN
    IF parts[3]='v2' THEN RAISE EXCEPTION 'Booking does not use allocation v2' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  IF array_length(parts,1) IS DISTINCT FROM 9 OR parts[1]<>'rabpay' OR parts[3]<>'v2' OR parts[4]<>NEW.kind
     OR parts[2] !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' OR parts[9] !~ '^[0-9a-f]{64}$'
     OR parts[5] !~ '^[0-9]{1,16}$' OR parts[6] !~ '^[0-9]{1,16}$' OR parts[7] !~ '^[0-9]{1,16}$' OR parts[8] !~ '^[0-9]{1,16}$' THEN
    RAISE EXCEPTION 'Booking requires a v2 allocation transition' USING ERRCODE='23514';
  END IF;
  SELECT p.id INTO payment FROM public.rent_buddy_booking_payments p WHERE p.id=parts[2]::uuid AND p.booking_id=NEW.subject_id::uuid;
  IF payment IS NULL THEN RAISE EXCEPTION 'Payment does not belong to this booking' USING ERRCODE='23514'; END IF;
  INSERT INTO public.rent_buddy_ledger_allocation_cursors(payment_id,kind,amount_minor,fee_minor)
    VALUES(payment,NEW.kind,0,0) ON CONFLICT DO NOTHING;
  UPDATE public.rent_buddy_ledger_allocation_cursors SET amount_minor=parts[7]::bigint,fee_minor=parts[8]::bigint
    WHERE payment_id=payment AND kind=NEW.kind AND amount_minor=parts[5]::bigint AND fee_minor=parts[6]::bigint;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Re-read the current payment before allocating a new transition' USING ERRCODE='40001';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.check_booking_allocation_post() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS check_booking_allocation_post ON public.payment_transactions;
CREATE TRIGGER check_booking_allocation_post AFTER INSERT ON public.payment_transactions
FOR EACH ROW WHEN (NEW.scope='rab_payments' AND NEW.kind IN ('capture','refund'))
EXECUTE FUNCTION public.check_booking_allocation_post();
COMMIT;
