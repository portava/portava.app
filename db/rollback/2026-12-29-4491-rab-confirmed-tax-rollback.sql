-- Restore 4232 and 4317 for new attempts. Leave payment history intact.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $guard$
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex')
       FROM pg_proc WHERE oid='public.rab_check_coordinated_charge()'::regprocedure)
       IS DISTINCT FROM '4559ddc4fb5b6823791f1c049841a0c723f01f3cb8bcc5d8628f96f532cee425'
 OR (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex')
       FROM pg_proc WHERE oid='public.rab_check_appointment_charge()'::regprocedure)
       IS DISTINCT FROM 'ab47dada6e54a3046a5638aee4d96a6ea9f7e5fca1d1e4f4b85b1e0683cdad56'
 THEN RAISE EXCEPTION '4491: unexpected booking payment guards'; END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.rab_check_coordinated_charge() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE op public.rab_owner_operations; b public.rent_buddy_bookings;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 SELECT * INTO op FROM public.rab_owner_operations WHERE booking_id=b.id AND state IN ('held','executing','confirmed')
 ORDER BY generation DESC,quote DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF op.state<>'confirmed' OR b.status NOT IN ('scheduled','confirmed') OR NOT EXISTS(
   SELECT FROM public.rab_payer_reservations r WHERE r.operation=op.id AND r.amount_minor=NEW.amount_minor
   AND r.currency=NEW.currency AND r.payer=b.traveler_id AND r.amount_minor=NEW.service_minor)
 THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.rab_check_appointment_charge() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 IF b.rab_quote_version IS NOT NULL AND
   (b.status NOT IN ('scheduled','confirmed','in_progress','completed_pending_traveler_confirmation','completed')
    OR NEW.currency<>'USD' OR b.rab_accepted_version IS DISTINCT FROM b.rab_quote_version
    OR CASE WHEN b.rab_settlement_terms IS NULL THEN NEW.amount_minor-NEW.tip_minor<>b.reviewed_total_minor
       ELSE NEW.service_minor<>b.reviewed_total_minor OR NEW.payer_fee_minor<>0
       OR NEW.amount_minor<>NEW.service_minor+NEW.tip_minor+NEW.tax_minor END)
 THEN RAISE EXCEPTION 'appointment_payment_review_required'; END IF;
 RETURN NEW;
END $$;

-- The allocation is for service. Capture and refund checks still use gross.
-- Leave 4460's dispute policy and all other departure conditions unchanged.
DO $departure$
DECLARE
 target regprocedure:='public.trail_departure_facts(uuid,uuid,uuid,uuid)'::regprocedure;
 needle text:=$from$b.service_minor=(node.s->>'price')::bigint
     AND b.tip_minor=0 AND b.payer_fee_minor=0 AND b.amount_minor=b.service_minor::numeric+b.tax_minor
     AND to_jsonb(b)->>'supplementary_charge_id' IS NULL$from$;
 replacement text:=$to$b.amount_minor=(node.s->>'price')::bigint$to$;
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=target)
      IS DISTINCT FROM 'a80ecf36f778bb1adce2bc22613255c072f07314a7916eeed693f208d1de8c02'
 THEN RAISE EXCEPTION '4491: unexpected departure guard'; END IF;
 EXECUTE replace(pg_get_functiondef(target),needle,replacement);
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=target)
      IS DISTINCT FROM '3120396f63276d3587af6c8c4cd06e0e405c341d96d827a2a11edf64c50f30e8'
 THEN RAISE EXCEPTION '4491: departure guard did not change as expected'; END IF;
END $departure$;

DO $ledger$
BEGIN
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
   DELETE FROM public.schema_migration_ledger WHERE filename='4491_rab_confirmed_tax.sql';
 END IF;
END $ledger$;

COMMIT;
