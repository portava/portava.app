/**
 * bookingDecisionsWorld — what the tests of the owner's decisions of
 * 2026-12-22 share. Used by bookingDecisions.db.test.ts. Not a test file.
 *
 * It adds nothing to the database and changes no fixture. Time passes by
 * moving a row's own timestamps back, never by waiting.
 */
import assert from "node:assert/strict";

import type { Session, World } from "./bookingOwnerWorld.ts";
import type { Appointment, BuddyWorld } from "./bookingOwnerBuddyWorld.ts";

/**
 * The row is `seconds` older: every timestamp it carries moves back by that
 * much. The columns are read from the catalog, so that a time column a later
 * migration adds to the table (an enqueue time, say) ages with the rest.
 * `where` names exactly one row.
 */
export async function age(w: World, table: string, where: string, args: unknown[], seconds: number) {
  assert.match(table, /^[a-z_]+$/);
  const columns = (await w.root.all<{ column_name: string }>(`SELECT column_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name=$1 AND data_type='timestamp with time zone' ORDER BY ordinal_position`, [table])).map((c) => c.column_name);
  assert.ok(columns.length > 0, `${table} carries no time`);
  const moved = columns.map((c) => `"${c}"="${c}"-make_interval(secs=>$${args.length + 1}::double precision)`).join(",");
  const rows = await w.root.all(`UPDATE public.${table} SET ${moved} WHERE ${where} RETURNING 1`, [...args, seconds]);
  assert.equal(rows.length, 1, `one ${table} row ages`);
  return columns;
}

/** The traveler's permission for this coordinator is switched off, or back on. */
export const coordinatorPermission = (w: World, a: Appointment, enabled: boolean) =>
  w.root.all("UPDATE public.rab_source_contracts SET enabled=$2 WHERE kind='coordinator' AND subject=$1", [a.traveler, enabled]);

/**
 * One payment attempt for this appointment in the state given, as Payments
 * stores one. The fixture's own `charge` writes only a captured attempt.
 * "stored", or the refusal it met.
 */
export const attempt = (r: BuddyWorld, a: Appointment, key: string, no: number, state: "failed" | "canceled" | "succeeded", s: Session = r.service) =>
  r.call<string>(s, `INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,
      recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,
      commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
    SELECT gen_random_uuid(),$1,$2,'stripe',$3,'fixture',p.id,'direct',$4,'USD',$5,$5,0,0,0,$6,0,0,1000,'fixture','none','PT','PT',$7
      FROM public.payment_parties p WHERE p.profile_id=$8 RETURNING 'stored'`,
    [a.booking, no, key, state, a.terms.amount, a.terms.amount / 10, state === "succeeded" ? a.terms.amount : 0, a.providers[0]]);

/** Every attempt stored for this appointment, in attempt order. */
export const attempts = (w: World, a: Appointment) =>
  w.root.all<{ no: number; state: string; captured: number }>(`SELECT attempt_no AS no, state, amount_captured_minor::int AS captured
    FROM public.rent_buddy_booking_payments WHERE booking_id=$1 ORDER BY attempt_no`, [a.booking]);
