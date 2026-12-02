import { randomUUID } from "node:crypto";
import { exec } from "./localDb.js";
import { lit } from "./creatorLedgerPsqlClient.js";

/** The persisted result of a positive sandbox capture for a synthetic booking. */
export function seedSandboxBookingCapture(bookingId: string, buddyUserId: string): () => void {
  const party = randomUUID();
  const payment = randomUUID();
  exec(`
    INSERT INTO public.payment_parties (id, kind, profile_id)
    VALUES (${lit(party)}, 'user', ${lit(buddyUserId)}) ON CONFLICT (profile_id) DO NOTHING;
    INSERT INTO public.rent_buddy_booking_payments
      (id, booking_id, attempt_no, provider, idempotency_key, intent_ref, recipient_ref, recipient_party_id,
       charge_model, state, intent_state, currency, amount_minor, service_minor, payer_fee_minor, tip_minor,
       tax_minor, commission_minor, platform_payer_fee_minor, platform_tax_minor, commission_bps,
       commission_rule_version, tax_provider, buyer_market, seller_market, amount_captured_minor)
    SELECT ${lit(payment)}, ${lit(bookingId)}, 1, 'fake', ${lit(payment)}, ${lit(`fake_pi_${payment}`)}, 'fake_buddy', id,
       'direct', 'succeeded', 'succeeded', 'USD', 1000, 1000, 0, 0, 0, 100, 0, 0, 1000,
       'synthetic', 'fake', 'US', 'US', 1000
    FROM public.payment_parties WHERE profile_id = ${lit(buddyUserId)};
  `, { single: true });
  return () => exec(`
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.rent_buddy_booking_payments WHERE id = ${lit(payment)};
    DELETE FROM public.payment_parties WHERE id = ${lit(party)};
  `, { single: true });
}

/** A separate own-traveler confirmation event for suites exercising the verified-service producer. */
export function seedTravelerServiceConfirmation(bookingId: string): void {
  exec(`INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status)
    SELECT id,traveler_id,'traveler_confirmed','completed_pending_traveler_confirmation','completed'
    FROM public.rent_buddy_bookings WHERE id=${lit(bookingId)} AND status='completed';`);
}
