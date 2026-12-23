/**
 * The agreed changes of bookings in memory, with the rules their tables are to have: one adjustment for each change on each
 * charge, all of one call or none, and nothing is changed afterwards. It also puts what was recorded beside the payment,
 * where the journal and the fee rules read it, as the store does for a reviewed settlement.
 */
import { agreedAllocation, type AdjustmentInstruction, type DeliveryDecision, type SupplementLink } from "../../services/payments/bookingPayments/changeAccounting.js";
import type { AdjustmentRecord, ChangeRecords, CompensationRecord, RefundCover } from "../../services/payments/bookingPayments/changeRecords.js";
import type { MemoryStore } from "./memoryBookingPayments.js";

export interface MemoryChanges extends ChangeRecords {
  readonly instructions: AdjustmentInstruction[];
  readonly links: SupplementLink[];
  readonly adjustments: AdjustmentRecord[];
  readonly deliveries: DeliveryDecision[];
  readonly compensations: CompensationRecord[];
  readonly covers: RefundCover[];
  /** How many bookings one page has. */
  pageSize: number;
  failNext(op: "listChangedBookings" | "listInstructions" | "listAdjustments" | "record"): void;
}

export function createMemoryChanges(store: MemoryStore): MemoryChanges {
  const failing = new Set<string>(), fails = (op: string) => failing.delete(op);
  const down = { ok: false as const, detail: "down (injected)" };
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const c: MemoryChanges = {
    instructions: [], links: [], adjustments: [], deliveries: [], compensations: [], covers: [], pageSize: 2,
    failNext(op) { failing.add(op); },
    listInstructions: async (id) => (fails("listInstructions") ? down : { ok: true, value: copy(c.instructions.filter((i) => i.bookingId === id)) }),
    listSupplementLinks: async (id) => ({ ok: true, value: copy(c.links.filter((l) => store.payments.get(l.paymentId)?.bookingId === id)) }),
    listAdjustments: async (id) => (fails("listAdjustments") ? down : { ok: true, value: copy(c.adjustments.filter((a) => a.bookingId === id)) }),
    readDelivery: async (id) => ({ ok: true, value: copy(c.deliveries.find((d) => c.instructions.some((i) => i.changeId === d.changeId && i.bookingId === id)) ?? null) }),
    readCompensation: async (id) => ({ ok: true, value: copy(c.compensations.find((x) => x.bookingId === id) ?? null) }),
    listRefundCovers: async (id) => ({ ok: true, value: copy(c.covers.filter((x) => c.instructions.some((i) => i.changeId === x.changeId && i.bookingId === id))) }),
    listChangedBookings: async (after) => {
      if (fails("listChangedBookings")) return down;
      const all = [...new Set(c.instructions.map((i) => i.bookingId))].filter((id) => after === null || id > after).sort();
      return { ok: true, value: { bookingIds: all.slice(0, c.pageSize), last: all.length <= c.pageSize } };
    },
    record: async (adjustments, compensation) => {
      if (fails("record")) return { ...down, conflict: false };
      if (adjustments.some((a) => c.adjustments.some((b) => b.changeId === a.changeId && b.paymentId === a.paymentId)) || (compensation && c.compensations.some((x) => x.bookingId === compensation.bookingId))) {
        return { ok: false, conflict: true, detail: "recorded already" };
      }
      c.adjustments.push(...copy(adjustments));
      if (compensation) c.compensations.push(copy(compensation));
      return { ok: true };
    },
  };
  const find = store.findPaymentByIntent;
  store.findPaymentByIntent = async (provider, ref) => {
    const r = await find(provider, ref);
    if (!r.ok || !r.value) return r;
    const refundAllocation = agreedAllocation(c.adjustments, r.value);
    return refundAllocation ? { ok: true, value: { ...r.value, refundAllocation } } : r;
  };
  return c;
}
