/** SupplementPort over a service-role client. DRAFT: see supplementaryCheckout.ts. */
import { paymentRow } from "./supabaseStore.js";
import { readFail, readOk, writeFail, writeOk } from "./model.js";
import type { Answer, SupplementDue, SupplementPort } from "./supplementaryCheckout.js";

/** Refusals that the database raises when an attempt is stored; the rest is a failed write. */
const RAISED = /^[a-z]+(_[a-z]+)+$/;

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
    const minor = (k: string) => (r[k] === null || r[k] === undefined ? null : Number(r[k])), text = (k: string) => (typeof r[k] === "string" ? r[k] as string : null);
    const obligation = text("obligation"), currency = text("currency"), serviceMinor = minor("service_minor"), totalMinor = minor("total_minor");
    if (!obligation || !currency || serviceMinor === null || !Number.isSafeInteger(serviceMinor) || serviceMinor <= 0 || (totalMinor !== null && !Number.isSafeInteger(totalMinor))) return null;
    return { obligation, currency, serviceMinor, totalMinor, charge: text("charge"), openPayment: text("open_payment") };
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
    clear: (paymentId, actorUserId) =>
      ask("rab_clear_supplement_capture", { p_payment: paymentId, p_actor: actorUserId }, (r) => typeof r["cleared"] === "string" ? { cleared: r["cleared"] } : null),
  };
}
