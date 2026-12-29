-- Rollback of 4492_rab_booking_change_amounts.sql. Close price changes first.
-- Restores 4467's old pricing rules without undoing accepted prices or payment records.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL search_path = pg_catalog;
LOCK TABLE public.rent_buddy_bookings, public.rent_buddy_booking_payments,
           public.buddy_booking_change_requests IN SHARE ROW EXCLUSIVE MODE;

DO $pricing$
DECLARE
  known record;
  installed text;
  qualified boolean;
  version integer;
  seen integer;
BEGIN
  IF to_regclass('public.buddy_booking_change_requests_one_open') IS NULL THEN
    RAISE EXCEPTION '4492 requires 4467';
  END IF;
  -- Validate all four functions before writing and after replacing the two pricing bodies.
  -- An exact retry is harmless. A partial install or an unknown definition stops the transaction.
  FOR pass IN 1..2 LOOP
    version := NULL;
    FOR known IN SELECT * FROM (VALUES
      ('public.rab_change_refusal(public.rent_buddy_bookings,text,jsonb,timestamptz)', 's',
       '2ee3157df96ecac132faf6f474ecd4ad45fe57cd2961b4ca31135d8cfc8c146f',
       '73925168082a52030faa23f4340899c56decc9cd613a4d822db6da6d719d7297'),
      ('public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)', 'v',
       '2cc16ca70152a4a1ac0d1651c1838b3b33281dd6feb3087c21453e6a93092bfa',
       'b96448550371ca3f9d6ac3336f5eda86b9a0bb01fe7582de06f679974469725b'),
      ('public.rab_change_is_current(public.rent_buddy_bookings,text,jsonb)', 's',
       '3d3bae9fc86bab3cfe453017ad46de00c2d483670c34b1be9dcce73f6f0ed8ca',
       NULL),
      ('public.rab_raise_booking_change(uuid,uuid,text,jsonb,text)', 'v',
       'e6a706201571d1a8a6986df7567cf49075d20026de7a6ec592b889e5223a4154',
       NULL)
    ) v(signature, volatility, original, revised) LOOP
      SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex'),
             proowner = 'postgres'::regrole AND NOT prosecdef AND provolatile::text = known.volatility
             AND prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
             AND proconfig = ARRAY['search_path=pg_catalog, public']
             AND NOT has_function_privilege('anon',oid,'EXECUTE')
             AND NOT has_function_privilege('authenticated',oid,'EXECUTE')
             AND has_function_privilege('service_role',oid,'EXECUTE')
        INTO installed, qualified FROM pg_proc WHERE oid = to_regprocedure(known.signature);
      IF installed IS DISTINCT FROM known.original AND (installed IS NULL OR installed IS DISTINCT FROM known.revised) THEN
        RAISE EXCEPTION '% is not the text of 4492 or its predecessor', known.signature;
      END IF;
      IF qualified IS DISTINCT FROM true THEN RAISE EXCEPTION '4492: unexpected settings or grants for %', known.signature; END IF;
      IF known.revised IS NOT NULL THEN
        seen := CASE WHEN installed = known.original THEN 4467 ELSE 4492 END;
        IF seen <> version THEN RAISE EXCEPTION '4492: mixed pricing definitions'; END IF;
        version := seen;
      END IF;
    END LOOP;
    IF version = 4467 THEN RETURN; END IF;
    IF pass = 2 THEN RAISE EXCEPTION '4492: pricing definitions did not change as expected'; END IF;

    EXECUTE replace(pg_get_functiondef('public.rab_change_refusal(public.rent_buddy_bookings,text,jsonb,timestamptz)'::regprocedure),
$from$    WHEN 'price_usd' THEN
      -- A price that is paid stays, and so does one that is being paid: cash that one of the two confirmed, or a payment that is not given up (4412).
      IF b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR b.payment_status::text IN ('authorized','captured','partial','refunded')
         OR EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id = b.id AND (p.amount_captured_minor > 0 OR p.provider_cancel_owed
           OR p.state NOT IN ('canceled','failed') OR (p.intent_ref IS NOT NULL AND p.state <> 'canceled' AND p.intent_state IS DISTINCT FROM 'canceled'))) THEN RETURN 'price_settled'; END IF;$from$,
$to$    WHEN 'price_usd' THEN$to$);

    EXECUTE replace(pg_get_functiondef('public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)'::regprocedure),
$from$    -- The whole price is due in one place, as splitBookingPayment (PricingService.ts) has it for a new booking.
    ELSIF new_price IS NOT NULL THEN UPDATE public.rent_buddy_bookings SET total_usd = new_price, updated_at = at_write,
        deposit_usd = CASE WHEN b.payment_mode::text = 'full_in_app' THEN new_price ELSE 0 END,
        cash_balance_usd = CASE WHEN b.payment_mode::text = 'full_in_app' THEN 0 ELSE new_price END WHERE id = b.id;$from$,
$to$    ELSIF new_price IS NOT NULL THEN UPDATE public.rent_buddy_bookings SET total_usd = new_price, updated_at = at_write WHERE id = b.id;$to$);
  END LOOP;
END $pricing$;

DO $ledger$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4492_rab_booking_change_amounts.sql';
  END IF;
END $ledger$;

COMMIT;
