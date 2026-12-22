-- 4412 provisional, post-batch only. Install before the API switch.
BEGIN;
SET LOCAL lock_timeout = '10s';
-- Drain older two-write API instances before enabling this endpoint. The booking
-- lock orders retries, acceptance and cancellation. No caller supplies a price.
CREATE FUNCTION public.rab_attach_booking_addons(p_booking uuid,p_traveler uuid,p_addons uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $attach$
DECLARE
 b public.rent_buddy_bookings%ROWTYPE;
 a public.rent_buddy_addons%ROWTYPE;
 profile public.rent_buddy_profiles%ROWTYPE;
 limits public.rent_buddy_user_limits%ROWTYPE;
 wanted uuid[];
 added integer:=0;
 delta numeric:=0;
 pay_all boolean;
 rule text;
 reason text;
 old_total numeric;
 old_addons numeric;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking AND traveler_id=p_traveler FOR UPDATE;
 IF NOT FOUND OR b.status NOT IN ('pending','requested','scheduled','confirmed') THEN
   RAISE EXCEPTION 'booking_addons_changed';
 END IF;
 IF cardinality(p_addons) IS NULL OR cardinality(p_addons)=0 OR array_position(p_addons,NULL) IS NOT NULL THEN
   RAISE EXCEPTION 'booking_addons_invalid';
 END IF;
 SELECT array_agg(DISTINCT id ORDER BY id) INTO wanted FROM unnest(p_addons) AS x(id)
 WHERE NOT EXISTS (SELECT 1 FROM public.rent_buddy_booking_addons j WHERE j.booking_id=b.id AND j.addon_id=x.id);
 IF wanted IS NULL THEN
   RETURN jsonb_build_object('ok',true,'alreadyAttached',true,'totalUsd',b.total_usd,
     'depositUsd',b.deposit_usd,'cashBalanceUsd',b.cash_balance_usd);
 END IF;

 FOR a IN SELECT * FROM public.rent_buddy_addons
    WHERE id=ANY(wanted) AND buddy_id=b.buddy_id AND is_active AND admin_approved
      AND price_usd>=0 AND price_usd<>'NaN'::numeric ORDER BY id FOR SHARE
 LOOP
   -- The booking summary can lag the provider. Payment inserts also lock
   -- this booking. A free extra or a retry never changes the agreement.
   IF a.price_usd>0 AND EXISTS (
     SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id
       AND (p.amount_captured_minor>0 OR p.provider_cancel_owed
         OR p.state IN ('creating','awaiting_payment','processing','succeeded','disputed','refunded','partially_refunded','reversed')
         OR (p.intent_ref IS NOT NULL AND p.state<>'canceled' AND p.intent_state IS DISTINCT FROM 'canceled'))
   ) THEN RAISE EXCEPTION 'booking_addons_payment_pending'; END IF;
   IF a.price_usd>0 AND (b.rab_quote_version IS NOT NULL OR
      (b.reviewed_total_minor IS NOT NULL AND b.status IN ('confirmed','scheduled')) OR
      b.payment_status IN ('authorized','captured','partial','refunded')) THEN
     RAISE EXCEPTION 'booking_price_change_unrecorded';
   END IF;
   INSERT INTO public.rent_buddy_booking_addons(booking_id,addon_id,title,price_usd)
     VALUES(b.id,a.id,a.title,a.price_usd);
   IF NOT FOUND THEN RAISE EXCEPTION 'booking_addons_changed'; END IF;
   added:=added+1;
   delta:=delta+a.price_usd;
 END LOOP;
 IF added<>cardinality(wanted) THEN RAISE EXCEPTION 'booking_addons_invalid'; END IF;

 IF delta>0 THEN
   -- Mirror PricingService.calculateDeposit. Free extras leave the payment agreement intact.
   SELECT * INTO STRICT profile FROM public.rent_buddy_profiles WHERE id=b.buddy_id FOR SHARE;
   SELECT * INTO limits FROM public.rent_buddy_user_limits WHERE user_id=b.traveler_id FOR SHARE;
   IF profile.risk_hold THEN
     rule:='risk_hold';
     reason:='Risk hold — the full price is paid in app';
   ELSIF limits.cash_balance_disabled OR limits.full_in_app_payment_required THEN
     rule:='admin_full_in_app';
     reason:='Admin restriction — the full price is paid in app';
   ELSIF profile.disable_deposit_cash OR NOT profile.cash_balance_accepted THEN
     rule:='cash_not_accepted';
     reason:='This Buddy does not take cash — the full price is paid in app';
   ELSE
     rule:='no_deposit_first_release';
     reason:='No deposit is taken. The full amount is settled with your Buddy directly.';
   END IF;
   pay_all:=rule<>'no_deposit_first_release';
   old_total:=b.total_usd;
   old_addons:=b.addons_total_usd;
   UPDATE public.rent_buddy_bookings SET
     total_usd=old_total+delta,addons_total_usd=old_addons+delta,
     deposit_usd=CASE WHEN pay_all THEN old_total+delta ELSE 0 END,
     cash_balance_usd=CASE WHEN pay_all THEN 0 ELSE old_total+delta END,
     payment_mode=(CASE WHEN pay_all THEN 'full_in_app' ELSE 'deposit_plus_cash' END)::public.rent_buddy_payment_mode,
     deposit_percent=CASE WHEN pay_all THEN 100 ELSE 0 END,
     deposit_rule_applied=rule,deposit_reason=reason,updated_at=clock_timestamp()
     WHERE id=p_booking AND traveler_id=p_traveler AND status=b.status RETURNING * INTO b;
   IF NOT FOUND OR b.total_usd IS DISTINCT FROM old_total+delta OR b.addons_total_usd IS DISTINCT FROM old_addons+delta THEN
     RAISE EXCEPTION 'booking_addons_changed';
   END IF;
 END IF;
 RETURN jsonb_build_object('ok',true,'newTotal',b.total_usd,'depositUsd',b.deposit_usd,
   'cashBalanceDue',b.cash_balance_usd,'addonsAdded',added,'addedUsd',delta);
END $attach$;
REVOKE ALL ON FUNCTION public.rab_attach_booking_addons(uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_attach_booking_addons(uuid,uuid,uuid[]) TO service_role;

-- The opposite ordering. A checkout may already have read the previous
-- total before the attachment committed. Check under the same booking lock.
CREATE FUNCTION public.rab_check_addon_charge() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $price$
DECLARE b public.rent_buddy_bookings%ROWTYPE; agreed bigint;
BEGIN
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 IF coalesce(b.addons_total_usd,0)<=0 OR to_jsonb(NEW)->>'supplementary_charge_id' IS NOT NULL THEN
   RETURN NEW;
 END IF;
 -- The change rehearsal may have replaced the price after acceptance.
 IF to_regprocedure('public.rab_material_change_price_in_force(uuid)') IS NOT NULL THEN
   agreed:=public.rab_material_change_price_in_force(b.id);
 END IF;
 IF b.payment_mode IS DISTINCT FROM 'full_in_app'
    OR NEW.service_minor IS DISTINCT FROM coalesce(agreed,round(b.total_usd*100)::bigint) THEN
   RAISE EXCEPTION 'price_revision_superseded';
 END IF;
 RETURN NEW;
END $price$;
REVOKE ALL ON FUNCTION public.rab_check_addon_charge() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_check_addon_charge BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_check_addon_charge();

COMMIT;
