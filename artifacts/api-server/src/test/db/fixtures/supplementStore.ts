/** SupplementPort over a service-role client. Test-only adapter for bookingSupplementaryCaptureProposal.sql. */
import { paymentRow } from "../../../services/payments/bookingPayments/supabaseStore.js";
import { readFail, readOk, writeFail, writeOk, type Read } from "../../../services/payments/bookingPayments/model.js";
import type { Answer, SupplementDue, SupplementPort } from "../../../services/payments/bookingPayments/supplementaryCheckout.js";

/** Refusals that the database raises when an attempt is stored; the rest is a failed write. */
const RAISED = /^[a-z]+(_[a-z]+)+$/;

/** The price agreed last, from the booking side's records (Chat 05), for PaymentSliceDeps.agreedServiceMinor. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped service client, as in supabaseStore.ts
export async function readAgreedServiceMinor(sc: any, bookingId: string): Promise<Read<number | null>> {
  try {
    const { data, error } = await sc.from("rab_material_change_price_state").select("latest_accepted_minor, price_change_id").eq("booking_id", bookingId).maybeSingle();
    if (error) return readFail("agreed price read failed");
    if (!data || data.price_change_id === null) return readOk(null);
    const minor = Number(data.latest_accepted_minor);
    return Number.isSafeInteger(minor) && minor >= 0 ? readOk(minor) : readFail("agreed price unreadable");
  } catch { return readFail("agreed price read threw"); }
}

/** The last check of a first payment, for PaymentSliceDeps.clearFirstCapture. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped service client, as in supabaseStore.ts
export async function clearFirstCapture(sc: any, paymentId: string, actorUserId: string): Promise<Read<{ refused: string } | { cleared: string }>> {
  try {
    const { data, error } = await sc.rpc("rab_clear_first_capture", { p_payment: paymentId, p_actor: actorUserId });
    if (error || typeof data !== "object" || data === null) return readFail("payment check failed");
    if (typeof data.refused === "string") return readOk({ refused: data.refused });
    return data.cleared === paymentId ? readOk({ cleared: paymentId }) : readFail("unexpected answer");
  } catch { return readFail("payment check threw"); }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped service client, as in supabaseStore.ts
export function supabaseSupplements(sc: any): SupplementPort {
  const ask = async <T>(fn: string, args: Record<string, unknown>, map: (r: Record<string, unknown>) => T | null): Promise<Answer<T>> => {
    try {
      const { data, error } = await sc.rpc(fn, args);
      if (error || typeof data !== "object" || data === null) return readFail("read failed");
      if (typeof data.refused === "string") return readOk({ refused: data.refused });
      const value = map(data);
      return value === null ? readFail("unexpected answer") : readOk(value);
    } catch { return readFail("read threw"); }
  };
  const due = (r: Record<string, unknown>): SupplementDue | null => {
    const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.trim() === v;
    const amount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
    const { obligation, currency, service_minor: serviceMinor, total_minor: totalMinor, charge, open_payment: openPayment } = r;
    if (!id(obligation) || !id(currency) || !amount(serviceMinor)) return null;
    if (charge === null) {
      if (totalMinor !== null || openPayment !== null) return null;
      return { obligation, currency, serviceMinor, charge: null, totalMinor: null, openPayment: null };
    }
    if (!id(charge) || !amount(totalMinor) || totalMinor < serviceMinor || (openPayment !== null && !id(openPayment))) return null;
    return { obligation, currency, serviceMinor, totalMinor, charge, openPayment };
  };
  return {
    due: (bookingId, actorUserId, changeId) => ask("rab_supplement_due", { p_booking: bookingId, p_actor: actorUserId, p_change: changeId }, due),
    authorize: (bookingId, actorUserId, changeId, agreed) =>
      ask("rab_authorize_supplement", { p_booking: bookingId, p_actor: actorUserId, p_change: changeId, p_obligation: agreed.obligation, p_service_minor: agreed.serviceMinor, p_total_minor: agreed.totalMinor, p_currency: agreed.currency }, due),
    insert: async (rec, charge) => {
      try {
        const { data, error } = await sc.from("rent_buddy_booking_payments").insert({ ...paymentRow(rec), supplementary_charge_id: charge }).select("id");
        if (error) return writeFail(error.code === "P0001" && RAISED.test(error.message) ? error.message : "write failed", error.code === "23505");
        return Array.isArray(data) && data.length === 1 ? writeOk : writeFail("write failed");
      } catch { return writeFail("write threw"); }
    },
    toEnd: async (after, limit) => {
      try {
        const { data, error } = await sc.rpc("rab_attempts_to_end", { p_after: after, ...(limit === undefined ? {} : { p_limit: limit }) });
        if (error || !Array.isArray(data)) return readFail("attempts to end read failed");
        return readOk(data.map((r: { payment_id: string; booking_id: string; owed: boolean | null }) => ({ paymentId: r.payment_id, bookingId: r.booking_id, owed: r.owed })));
      } catch { return readFail("attempts to end read threw"); }
    },
    clear: (paymentId, actorUserId) =>
      ask("rab_clear_supplement_capture", { p_payment: paymentId, p_actor: actorUserId }, (r) => r["cleared"] === paymentId && paymentId.length > 0 ? { cleared: paymentId } : null),
  };
}
