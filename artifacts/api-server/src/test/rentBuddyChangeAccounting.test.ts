/**
 * What an agreed change of a Buddy booking does to its money, worked out alone (changeAccounting.ts). No provider, no store.
 *
 * Run: node --import tsx/esm --test src/test/rentBuddyChangeAccounting.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createFakeTaxProvider, type TaxProvider } from "../services/payments/TaxProvider.js";
import { quoteBookingCharge } from "../services/payments/bookingPayments/bookingQuote.js";
import {
  agreedAllocation, allocationOf, bothAgreed, notYetRecorded, planCancellation, planDeliveredPayPosting, planPriceChanges, priceRefundKey, supplementsOf, waitsByItself,
  type AdjustmentInstruction, type AdjustmentPart, type ChargeForChange, type ChangeInput, type DeliveryDecision, type SupplementLink,
} from "../services/payments/bookingPayments/changeAccounting.js";
import type { BookingPaymentRecord } from "../services/payments/bookingPayments/model.js";

const LOCAL = { NODE_TEST_CONTEXT: "child-v8" } as unknown as NodeJS.ProcessEnv;
const BOOKING = "booking-1";
const tax = createFakeTaxProvider({ env: LOCAL });
const at = (hour: number) => new Date(Date.UTC(2026, 7, 10, hour)).toISOString();

/** A charge exactly as checkout quotes it. */
async function charge(serviceMinor: number, over: Partial<ChargeForChange> & { tipMinor?: number; market?: string } = {}): Promise<ChargeForChange> {
  const { tipMinor = 0, market = "US", ...rest } = over;
  const q = await quoteBookingCharge({ serviceMinor, tipMinor, currency: "USD", buyerMarket: "US", sellerMarket: market }, tax);
  assert.ok(q.ok, JSON.stringify(q));
  return {
    id: "first", bookingId: BOOKING, attemptNo: 1, state: "succeeded", amount: q.quote.amount, components: q.quote.components, platformFee: q.quote.platformFee, commissionBps: q.quote.commission.bps,
    buyerMarket: "US", sellerMarket: market, amountCapturedMinor: q.quote.amount.amountMinor, amountRefundedMinor: 0, createdAt: at(1), ...rest,
  };
}
let revision = 0;
/** A change that was agreed properly. `over` is what a test makes different. */
function change(from: number, to: number, over: Partial<AdjustmentInstruction> = {}): AdjustmentInstruction {
  const n = over.revision ?? ++revision, up = to > from;
  return {
    changeId: `c${n}`, bookingId: BOOKING, revision: n, kind: up ? "price_increased" : "price_reduced", cause: null, initiator: "buddy", previousServiceMinor: from, revisedServiceMinor: to, currency: "USD",
    consent: up ? { party: "traveller", revision: n } : null, delivery: "not_started", decidedAt: at(1 + n), ...over,
  };
}
const cancel = (price: number, over: Partial<AdjustmentInstruction> = {}) => change(price, price, { kind: "cancelled", cause: "material_change_declined", ...over });
const input = (charges: readonly ChargeForChange[], instructions: readonly AdjustmentInstruction[], links: readonly SupplementLink[] = [], settled: readonly string[] = []): ChangeInput => ({ bookingId: BOOKING, charges, instructions, links, settled, reopened: [], open: false });
const plan = (charges: readonly ChargeForChange[], instructions: readonly AdjustmentInstruction[], links: readonly SupplementLink[] = [], provider: TaxProvider = tax, settled: readonly string[] = []) =>
  planPriceChanges(provider, input(charges, instructions, links, settled));
async function parts(...a: Parameters<typeof plan>): Promise<readonly AdjustmentPart[]> {
  const p = await plan(...a);
  assert.ok(p.ok && p.value, JSON.stringify(p));
  return p.value.parts;
}
const why = (r: { ok: boolean; reason?: string }) => (r.ok ? "fine" : r.reason);
const sum = (p: readonly AdjustmentPart[], k: "refundMinor" | "commissionMinor" | "platformTaxMinor" | "tipMinor" | "taxMinor" | "serviceMinor") => p.reduce((n, x) => n + x[k], 0);
/** An increase of a booking, with the charge that pays for it. */
async function increase(from: number, to: number, over: Partial<ChargeForChange> = {}) {
  const i = change(from, to), extra = await charge(to - from, { id: `extra-${i.changeId}`, attemptNo: 2, createdAt: i.decidedAt, ...over });
  return { i, extra, link: { paymentId: extra.id, changeId: i.changeId } };
}

describe("a lower price", () => {
  it("40 to 30 to 25 gives back 15 in all, with the tax on it: 10 for the first change and 5 for the second", async () => {
    const got = await parts([await charge(4000, { tipMinor: 500 })], [change(4000, 3000, { revision: 1 }), change(3000, 2500, { revision: 2 })]);
    assert.deepEqual(got, [
      { changeId: "c1", paymentId: "first", serviceMinor: 1000, taxMinor: 100, tipMinor: 0, refundMinor: 1100, commissionMinor: 100, platformTaxMinor: 100 },
      { changeId: "c2", paymentId: "first", serviceMinor: 500, taxMinor: 50, tipMinor: 0, refundMinor: 550, commissionMinor: 50, platformTaxMinor: 50 },
    ]);
  });

  it("whatever the prices and however many steps, the booking has then paid exactly what the lower price costs, and the tip", async () => {
    for (const market of ["US", "GB", "JP"]) {
      for (const [start, ...steps] of [[4009, 4000], [4009, 3990, 3989, 3], [777, 776, 775, 770, 1], [100_01, 99_99, 55_55, 11], [10, 9, 5]] as const) {
        const c = await charge(start, { market, tipMinor: 333 }), list: AdjustmentInstruction[] = [];
        let from: number = start;
        for (const [n, to] of steps.entries()) { list.push(change(from, to, { revision: n + 1 })); from = to; }
        const got = await parts([c], list), direct = await charge(from, { market, tipMinor: 333 }), what = `${market} ${start} to ${steps.join()}`;
        assert.equal(c.amount.amountMinor - sum(got, "refundMinor"), direct.amount.amountMinor, what);
        assert.equal(c.platformFee.commissionMinor - sum(got, "commissionMinor"), direct.platformFee.commissionMinor, what);
        assert.equal(c.platformFee.taxMinor - sum(got, "platformTaxMinor"), direct.platformFee.taxMinor, what);
        assert.equal(sum(got, "tipMinor"), 0, what);
        assert.ok(got.every((p) => p.refundMinor === p.serviceMinor + p.taxMinor && p.commissionMinor >= 0 && p.taxMinor >= 0), what);
      }
    }
  });

  it("where the seller remits the tax it goes back to the traveller, and Portava returns none of it", async () => {
    assert.deepEqual((await parts([await charge(4000, { market: "GB" })], [change(4000, 3000)])).map((p) => [p.refundMinor, p.taxMinor, p.platformTaxMinor, p.commissionMinor]), [[1200, 200, 0, 100]]);
  });

  it("the Buddy can lower it alone. For anybody else the Buddy has to agree, to this very revision", async () => {
    const c = [await charge(4000)];
    const asked = async (over: Partial<AdjustmentInstruction>) => why(await plan(c, [change(4000, 3000, { revision: 7, ...over })]));
    const by = (party: "buddy" | "traveller", n = 7) => ({ party, revision: n });
    assert.deepEqual([
      await asked({ initiator: "buddy" }), await asked({ initiator: "traveller", consent: by("buddy") }), await asked({ initiator: "platform", consent: by("buddy") }),
      await asked({ initiator: "traveller" }), await asked({ initiator: "traveller", consent: by("traveller") }), await asked({ initiator: "traveller", consent: by("buddy", 6) }), await asked({ initiator: "platform" }),
    ], ["fine", "fine", "fine", "consent_missing", "consent_missing", "consent_missing", "consent_missing"]);
  });

  it("a change that was agreed before the booking was paid gives nothing back: the charge was for the new price", async () => {
    const before = change(4000, 3000, { revision: 1, decidedAt: at(0) });
    assert.deepEqual(await parts([await charge(3000)], [before]), []);
    assert.equal(why(await plan([await charge(4000)], [before])), "charge_terms_differ");
    assert.deepEqual((await parts([await charge(3000)], [before, change(3000, 2500, { revision: 2 })])).map((p) => p.refundMinor), [550]);
  });

  it("the server that made the charge has another clock than the one that dates the changes: near a change the price of the charge says which came first", async () => {
    const off = (minutes: number) => new Date(Date.parse(at(3)) + minutes * 60_000).toISOString(), down = change(4000, 3000, { revision: 1, decidedAt: at(3) });
    const refunds = async (service: number, minutes: number) => { const p = await plan([await charge(service, { createdAt: off(minutes) })], [down]); return p.ok ? p.value!.parts.map((x) => x.refundMinor) : p.reason; };
    assert.deepEqual([await refunds(3000, -4), await refunds(4000, 4), await refunds(3000, 4), await refunds(4000, -4)], [[], [1100], [], [1100]], "either price, a few minutes to either side of the change");
    assert.deepEqual([await refunds(3000, -6), await refunds(4000, 6)], ["charge_terms_differ", "charge_terms_differ"], "no two clocks are that far apart");
    // 40 to 30 and back to 40 within a minute: the price says nothing then, and the clocks have to.
    const back = change(3000, 4000, { revision: 2, decidedAt: off(1) }), again = await plan([await charge(4000, { createdAt: off(2) })], [down, back]);
    assert.deepEqual(again.ok && again.value && [again.value.parts, again.value.outstanding], [[], null]);
  });
});

describe("a higher price", () => {
  it("30 to 35 needs the traveller to agree, also when 40 was the first price, and costs the difference", async () => {
    const c = await charge(4000, { tipMinor: 500 }), down = change(4000, 3000, { revision: 1 }), up = change(3000, 3500, { revision: 2 });
    for (const consent of [null, { party: "buddy" as const, revision: 2 }, { party: "traveller" as const, revision: 1 }]) assert.equal(why(await plan([c], [down, { ...up, consent }])), "consent_missing");
    const p = await plan([c], [down, up]);
    assert.deepEqual(p.ok && p.value?.outstanding, { changeId: "c2", paidServiceMinor: 3000, agreedServiceMinor: 3500, serviceMinor: 500 });
  });

  it("is in force only once it is paid: until then a reduction counts from the price that was paid for", async () => {
    const c = await charge(4000), list = [change(4000, 3000, { revision: 1 }), change(3000, 3500, { revision: 2 })];
    const p = await plan([c], list);
    assert.deepEqual(p.ok && p.value && [p.value.priceMinor, p.value.outstanding], [3000, { changeId: "c2", paidServiceMinor: 3000, agreedServiceMinor: 3500, serviceMinor: 500 }]);
    // Whether the booking side counts the unpaid increase as the price before it or not: 25 was agreed and 30 is paid for.
    for (const before of [3000, 3500]) assert.deepEqual((await parts([c], [...list, change(before, 2500, { revision: 3 })])).map((x) => x.refundMinor), [1100, 550]);
    assert.equal(why(await plan([c], [...list, change(3400, 2500, { revision: 3 })])), "price_chain_broken");
  });

  it("40 to 50 to 55 to 45 to 40 to 35, and only the 40 were paid: 10, 15 and 5 to pay, then nothing, then 5 go back", async () => {
    revision = 0;
    const c = await charge(4000), list: AdjustmentInstruction[] = [], got: unknown[] = [];
    for (const [from, to] of [[4000, 5000], [5000, 5500], [5500, 4500], [4500, 4000], [4000, 3500]] as const) {
      list.push(change(from, to));
      const p = await plan([c], list);
      assert.ok(p.ok && p.value, JSON.stringify(p));
      const o = p.value.outstanding;
      got.push([p.value.agreedMinor, p.value.priceMinor, o && [o.changeId, o.serviceMinor, o.paidServiceMinor, o.agreedServiceMinor], p.value.parts.map((x) => x.serviceMinor)]);
    }
    assert.deepEqual(got, [
      [5000, 4000, ["c1", 1000, 4000, 5000], []], [5500, 4000, ["c2", 1500, 4000, 5500], []], [4500, 4000, ["c3", 500, 4000, 4500], []], [4000, 4000, null, []], [3500, 3500, null, [500]],
    ], "the charge is always tied to what was decided last");
  });

  it("after every order of changes, each increase paid or not: what was taken less what goes back is the price in force, and the rest is outstanding", async () => {
    const PRICES = [3500, 4000, 4500, 5000], charges = new Map<number, ChargeForChange>();
    for (const n of [500, 1000, 1500]) charges.set(n, await charge(n));
    const first = await charge(4000);
    let seen = 0;
    for (const a of PRICES) for (const b of PRICES) for (const d of PRICES) for (let paid = 0; paid < 8; paid++) {
      revision = 0;
      const list: AdjustmentInstruction[] = [], taken = [first], links: SupplementLink[] = [];
      let agreed = 4000, covered = 4000, last = "";
      for (const [n, to] of [a, b, d].entries()) {
        if (to === agreed) continue;
        const i = change(agreed, to);
        list.push(i); last = i.changeId; agreed = to; covered = Math.min(covered, to);
        if (agreed > covered && paid & (1 << n)) {
          taken.push({ ...charges.get(agreed - covered)!, id: `x${n}`, attemptNo: 2 + n, createdAt: i.decidedAt }); links.push({ paymentId: `x${n}`, changeId: last }); covered = agreed;
        }
      }
      const p = await plan(taken, list, links), what = JSON.stringify([a, b, d, paid]);
      assert.ok(p.ok && p.value, `${what} ${JSON.stringify(p)}`);
      assert.deepEqual([p.value.agreedMinor, p.value.priceMinor, p.value.outstanding?.serviceMinor ?? 0], [agreed, covered, agreed - covered], what);
      assert.equal(taken.reduce((n, c) => n + c.components.serviceMinor, 0) - sum(p.value.parts, "serviceMinor"), covered, what);
      seen++;
    }
    assert.equal(seen, 512);
  });

  it("the sequences of the payment contract: what is outstanding and what is owed back", async () => {
    const c = await charge(4000), steps = (...prices: number[]) => { revision = 0; return prices.slice(1).map((to, n) => change(prices[n]!, to)); };
    const of = async (charges: readonly ChargeForChange[], list: readonly AdjustmentInstruction[], links: readonly SupplementLink[] = []) => {
      const p = await plan(charges, list, links);
      return p.ok && p.value ? [p.value.outstanding?.serviceMinor ?? 0, p.value.parts.map((x) => x.serviceMinor)] : p;
    };
    assert.deepEqual(await of([c], steps(4000, 5000)), [1000, []]);
    assert.deepEqual(await of([c], steps(4000, 5000, 5500)), [1500, []], "the first increase was not paid: the later one asks for both steps");
    assert.deepEqual(await of([c], steps(4000, 3600, 3200)), [0, [400, 400]]);
    assert.deepEqual(await of([c], steps(4000, 3600, 4400)), [800, [400]]);
    const ten = await charge(1000, { id: "ten", attemptNo: 2, createdAt: at(2) }), five = await charge(500, { id: "five", attemptNo: 3, createdAt: at(3) }), fifteen = await charge(1500, { id: "fifteen", attemptNo: 2, createdAt: at(3) });
    assert.deepEqual(await of([c, ten], steps(4000, 5000, 5500), [{ paymentId: "ten", changeId: "c1" }]), [500, []]);
    assert.deepEqual(await of([c, ten, five], steps(4000, 5000, 5500), [{ paymentId: "ten", changeId: "c1" }, { paymentId: "five", changeId: "c2" }]), [0, []]);
    assert.deepEqual(await of([c, fifteen], steps(4000, 5000, 5500), [{ paymentId: "fifteen", changeId: "c2" }]), [0, []]);
    assert.deepEqual(await of([c, fifteen], steps(4000, 5000, 5500, 4500), [{ paymentId: "fifteen", changeId: "c2" }]), [0, [1000]]);
    for (const [paymentId, changeId] of [["five", "c2"], ["fifteen", "c1"]] as const) {
      const extra = paymentId === "five" ? five : fifteen;
      assert.equal(why(await plan([c, extra], steps(4000, 5000, 5500), [{ paymentId, changeId }])), "unexplained_charge", `${paymentId} for ${changeId} is not what was outstanding then`);
    }
  });

  it("a later reduction takes from the newest charge first, and never more than that charge took", async () => {
    revision = 0;
    const c = await charge(4000), { i, extra, link } = await increase(4000, 4500), list = [i, change(4500, 4200), change(4200, 3700)];
    assert.deepEqual((await parts([c, extra], list, [link])).map((p) => [p.changeId, p.paymentId, p.serviceMinor, p.refundMinor]), [
      ["c2", "extra-c1", 300, 330], ["c3", "first", 300, 330], ["c3", "extra-c1", 200, 220],
    ]);
  });
});

describe("a further charge", () => {
  it("is legitimate when the traveller agreed to it, it is linked to that change, and it is for exactly that", async () => {
    revision = 0;
    const c = await charge(4000), { i, extra, link } = await increase(4000, 4500);
    const kept = (charges: readonly ChargeForChange[], list: readonly AdjustmentInstruction[], links: readonly SupplementLink[]) => bothAgreed(charges[0]!, charges[1]!, supplementsOf(input(charges, list, links)));
    assert.equal(kept([c, extra], [i], [link]), true);
    const when = { id: extra.id, attemptNo: 2, createdAt: extra.createdAt }, tipped = await charge(500, { ...when, tipMinor: 100 }), more = await charge(501, when), less = await charge(499, when);
    assert.equal(kept([c, await charge(500, when)], [i], [link]), true, "made then, and nothing else about it");
    for (const [what, got] of [
      ["no link", kept([c, extra], [i], [])], ["a link to no change", kept([c, extra], [i], [{ ...link, changeId: "c9" }])], ["a link to a reduction", kept([c, extra], [change(4000, 3500, { revision: 1 })], [link])],
      ["linked twice", kept([c, extra], [i, change(4500, 5000, { revision: 2 })], [link, { ...link, changeId: "c2" }])], ["a tip on it", kept([c, tipped], [i], [link])], ["more than that", kept([c, more], [i], [link])], ["less than that", kept([c, less], [i], [link])],
      ["another booking", kept([c, { ...extra, bookingId: "booking-2" }], [i], [link])],
    ] as const) assert.equal(got, false, what);
  });

  it("two charges for the same thing are never both kept: twice for the booking, or twice for one increase", async () => {
    revision = 0;
    const c = await charge(4000), late = { ...c, id: "late", attemptNo: 3 }, { i, extra, link } = await increase(4000, 4500), again = { ...extra, id: "again", attemptNo: 4 };
    const links = [link, { paymentId: "again", changeId: i.changeId }], known = supplementsOf(input([c, late, extra, again], [i], links));
    assert.deepEqual([bothAgreed(c, late, known), bothAgreed(extra, again, known), bothAgreed(c, extra, known)], [false, false, true]);
    assert.equal(why(await plan([c, late], [change(4000, 3000, { revision: 2 })])), "unexplained_charge");
    assert.equal(why(await plan([c, extra, again], [i, change(4500, 4000, { revision: 2 })], links)), "unexplained_charge");
    // One of the two is back in full. That does not say which of them pays for the booking, and Finance's decision does.
    const gone = { ...late, amountRefundedMinor: 4400, state: "refunded" as const }, lower = [change(4000, 3000, { revision: 2 })];
    assert.equal(why(await plan([c, gone], lower)), "unexplained_charge");
    assert.deepEqual((await parts([c, gone], lower, [], tax, ["late"])).map((p) => p.paymentId), ["first"]);
  });

  it("counts from when it was made: a change that was agreed while it was on its way comes after it", async () => {
    revision = 0;
    const c = await charge(4000), up = change(4000, 5000), list = (to: number) => [up, change(5000, to, { revision: 2 })];
    const ten = await charge(1000, { id: "ten", attemptNo: 2, createdAt: up.decidedAt }), links = [{ paymentId: "ten", changeId: "c1" }];
    const of = async (to: number) => { const p = await plan([c, ten], list(to), links); assert.ok(p.ok && p.value, JSON.stringify(p)); return [p.value.parts.map((x) => [x.paymentId, x.serviceMinor]), p.value.outstanding?.serviceMinor ?? 0]; };
    assert.deepEqual([await of(5500), await of(4500), await of(4000), await of(3500)], [[[], 500], [[["ten", 500]], 0], [[["ten", 1000]], 0], [[["first", 500], ["ten", 1000]], 0]]);
    // Made after the price was lowered, 10 is more than was outstanding. Made before anybody agreed to 50, it was for nothing.
    assert.equal(why(await plan([c, { ...ten, createdAt: at(4) }], list(4500), links)), "unexplained_charge");
    assert.equal(why(await plan([c, { ...ten, createdAt: at(1) }], [up], links)), "unexplained_charge");
    // The server that made it has a clock that is slow or fast. When the traveller agreed to it is dated like the changes are.
    for (const createdAt of [at(1), at(4)]) {
      const p = await plan([c, { ...ten, createdAt }], list(4500), [{ ...links[0]!, agreedAt: up.decidedAt }]);
      assert.deepEqual(p.ok && p.value?.parts.map((x) => [x.paymentId, x.serviceMinor]), [["ten", 500]], createdAt);
    }
  });

  it("the price was lowered before the increase was paid: 5 are owed up to that lower price, and only a charge tied to it is explained", async () => {
    revision = 0;
    const c = await charge(4000), list = [change(4000, 5000), change(5000, 4500)], five = await charge(500, { id: "five", attemptNo: 3, createdAt: at(4) });
    const p = await plan([c, five], list, [{ paymentId: "five", changeId: "c2" }]);
    assert.deepEqual(p.ok && p.value && [p.value.priceMinor, p.value.outstanding, p.value.parts], [4500, null, []]);
    assert.equal(why(await plan([c, five], list, [{ paymentId: "five", changeId: "c1" }])), "unexplained_charge", "tied to a price that was replaced before it was made");
    assert.equal(why(await plan([c, await charge(1000, { id: "five", attemptNo: 3, createdAt: at(4) })], list, [{ paymentId: "five", changeId: "c2" }])), "unexplained_charge", "10 was accepted and is no longer owed");
  });

  it("an old charge went through after all, and one was made instead of it: both are held, also when one of them is back, until Finance decided which one counts", async () => {
    revision = 0;
    const c = await charge(4000), back = (x: ChargeForChange): ChargeForChange => ({ ...x, amountRefundedMinor: x.amountCapturedMinor, state: "refunded" });
    for (const [to, instead] of [[5500, 1500], [4500, 500]] as const) {
      revision = 0;
      const list = [change(4000, 5000), change(5000, to)], old = await charge(1000, { id: "old", attemptNo: 2, createdAt: at(2) }), fresh = await charge(instead, { id: "fresh", attemptNo: 3, createdAt: at(3) });
      const links = [{ paymentId: "old", changeId: "c1" }, { paymentId: "fresh", changeId: "c2" }];
      const of = async (o: ChargeForChange, f: ChargeForChange, ...settled: string[]) => { const p = await plan([c, o, f], list, links, tax, settled); return p.ok && p.value ? [p.value.priceMinor, p.value.outstanding?.serviceMinor ?? 0, p.value.parts.map((x) => [x.paymentId, x.serviceMinor])] : why(p); };
      assert.equal(await of(old, fresh), "unexplained_charge", `both, ${to}`);
      assert.deepEqual([await of(back(old), fresh), await of(old, back(fresh)), await of(back(old), back(fresh))], Array(3).fill("unexplained_charge"), `money that went back decides nothing, ${to}`);
      assert.deepEqual(await of(back(old), fresh, "old"), [to, 0, []], `the old one counts for nothing, ${to}`);
      assert.deepEqual(await of(old, back(fresh), "fresh"), to === 5500 ? [5000, 500, []] : [4500, 0, [["old", 500]]], `the new one counts for nothing, ${to}`);
      assert.deepEqual(await of(back(old), back(fresh), "old", "fresh"), [4000, to - 4000, []], `neither of them counts, so the increase is outstanding again, ${to}`);
      const known = supplementsOf(input([c, back(old), fresh], list, links, ["old"]));
      assert.equal(bothAgreed(c, fresh, known), true);
    }
  });

  it("the booking was paid again after the first payment went back: once Finance decided that the new one takes its place, the price counts from there", async () => {
    revision = 0;
    const list = [change(4000, 3500), change(3500, 3000, { decidedAt: at(5) })], old = await charge(4000, { amountRefundedMinor: 4400, state: "refunded" }), anew = await charge(3500, { id: "anew", attemptNo: 2, createdAt: at(4) });
    assert.deepEqual((await parts([old, anew], list, [], tax, ["first"])).map((p) => [p.changeId, p.paymentId, p.serviceMinor]), [["c2", "anew", 500]]);
    assert.deepEqual([why(await plan([old, anew], list)), why(await plan([{ ...old, amountRefundedMinor: 0, state: "succeeded" }, anew], list))], ["unexplained_charge", "unexplained_charge"]);
  });

  it("one that is linked and was never agreed to holds every price change of the booking", async () => {
    revision = 0;
    const c = await charge(4000), { extra, link } = await increase(4000, 4500);
    assert.equal(why(await plan([c, extra], [change(4000, 3000, { revision: 2 })], [link])), "unexplained_charge");
  });
});

describe("what does not add up is held", () => {
  it("the same change delivered twice counts once. The same name with other terms, two changes with one revision, or a gap in the prices are held", async () => {
    const c = [await charge(4000)], a = change(4000, 3000, { revision: 1 }), b = change(3000, 2500, { revision: 2 });
    assert.deepEqual(await parts(c, [a, { ...a }, b, a]), await parts(c, [b, a]), "in any order");
    assert.deepEqual([
      why(await plan(c, [a, { ...a, revisedServiceMinor: 2000 }])), why(await plan(c, [a, { ...b, revision: 1 }])), why(await plan(c, [a, { ...b, previousServiceMinor: 4000 }])),
      why(await plan(c, [b])), why(await plan(c, [{ ...a, currency: "EUR" }])), why(await plan(c, [{ ...a, bookingId: "booking-2" }])), why(await plan(c, [{ ...a, revisedServiceMinor: 2999.5 }])), why(await plan(c, [{ ...a, revisedServiceMinor: 4000 }])), why(await plan(c, [a, { ...b, decidedAt: at(1.5) }])),
    ], ["instruction_changed", "revision_conflict", "price_chain_broken", "charge_terms_differ", "instruction_invalid", "instruction_invalid", "instruction_invalid", "instruction_invalid", "revision_conflict"]);
  });

  it("a tax rule that changed since the charge is held, and one that cannot be asked now is asked again. An answer that will never come is for a person", async () => {
    const c = [await charge(4000)], a = [change(4000, 3000)];
    const now = createFakeTaxProvider({ env: LOCAL, markets: { US: { rateBps: 1200, remittedBy: "platform" } } }), seller = createFakeTaxProvider({ env: LOCAL, markets: { US: { rateBps: 1000, remittedBy: "seller" } } }), none = createFakeTaxProvider({ env: LOCAL, markets: {} });
    const down: typeof none = { ...none, computeTax: async () => ({ status: "unavailable", provider: "fake", reason: "tax_provider_unreachable", detail: "down (injected)", retriable: true }) as never };
    const got = [await plan(c, a, [], now), await plan(c, a, [], seller), await plan(c, a, [], none), await plan(c, a, [], down)];
    assert.deepEqual(got.map(why), ["tax_rules_changed", "tax_rules_changed", "tax_not_answered", "tax_unavailable"]);
    assert.deepEqual(got.map((r) => !r.ok && waitsByItself(r.reason)), [false, false, false, true]);
    // Where the seller remits it, Portava's fee has no tax in it that would tell.
    const abroad = createFakeTaxProvider({ env: LOCAL, markets: { GB: { rateBps: 1900, remittedBy: "seller" } } });
    assert.equal(why(await plan([await charge(4000, { market: "GB" })], a, [], abroad)), "tax_rules_changed");
  });

  it("a charge with another commission, or one that took another amount, is held", async () => {
    const c = await charge(4000), a = [change(4000, 3000)];
    assert.deepEqual([why(await plan([{ ...c, platformFee: { ...c.platformFee, commissionMinor: 399 } }], a)), why(await plan([{ ...c, amountCapturedMinor: 4300 }], a))], ["charge_terms_differ", "charge_terms_differ"]);
  });

  it("a disputed charge is named, and what the others give back is worked out all the same", async () => {
    revision = 0;
    const c = await charge(4000), { i, extra, link } = await increase(4000, 5000), down = change(5000, 3500);
    for (const state of ["disputed", "reversed"] as const) {
      const p = await plan([{ ...c, state }, extra], [i, down], [link]);
      assert.deepEqual(p.ok && p.value && [p.value.disputed, p.value.parts.map((x) => [x.paymentId, x.refundMinor])], [["first"], [["first", 550], [extra.id, 1100]]]);
    }
    const none = await plan([c, extra], [i, down], [link]);
    assert.deepEqual(none.ok && none.value?.disputed, []);
  });

  it("nothing was paid: nothing goes back. While a payment may still go through, nobody can say", async () => {
    const none = await charge(4000, { amountCapturedMinor: 0, state: "canceled" }), a = [change(4000, 3000)];
    assert.deepEqual(await plan([none], a), { ok: true, value: null });
    assert.equal(why(await planPriceChanges(tax, { ...input([none], a), open: true })), "payment_open");
  });

  it("what is recorded is never worked out anew: a difference, or a record that nothing explains, goes to a person", async () => {
    const got = await parts([await charge(4000)], [change(4000, 3000, { revision: 1 }), change(3000, 2500, { revision: 2 })]);
    assert.deepEqual(notYetRecorded(got, [got[0]!]), { ok: true, value: [got[1]] });
    assert.deepEqual(notYetRecorded(got, got), { ok: true, value: [] });
    assert.deepEqual([why(notYetRecorded(got, [{ ...got[0]!, taxMinor: 99 }])), why(notYetRecorded([got[0]!], got))], ["recorded_differs", "recorded_differs"]);
  });
});

describe("a change that the traveller declined, or did not answer in time", () => {
  const cancelled = (charges: readonly ChargeForChange[], list: readonly AdjustmentInstruction[], over: { recorded?: readonly AdjustmentPart[]; delivery?: DeliveryDecision | null; links?: SupplementLink[]; open?: boolean } = {}) =>
    planCancellation({ ...input(charges, list, over.links), open: over.open ?? false, recorded: over.recorded ?? [], delivery: over.delivery ?? null, closed: [] });
  const ALL = { serviceMinor: 4000, taxMinor: 400, tipMinor: 500, refundMinor: 4900, commissionMinor: 400, platformTaxMinor: 400 };

  it("both give everything back, the tip and the tax too, at Portava's and the Buddy's cost alike", async () => {
    const c = [await charge(4000, { tipMinor: 500 })];
    for (const cause of ["material_change_declined", "reconfirmation_expired"] as const) {
      for (const [initiator, trigger] of [["buddy", "provider_cancelled"], ["platform", "service_unavailable"]] as const) {
        const p = cancelled(c, [cancel(4000, { revision: 1, cause, initiator })]);
        assert.deepEqual(p.ok && p.value && [p.value.trigger, p.value.parts, p.value.compensation], [trigger, [{ changeId: "c1", paymentId: "first", ...ALL }], null]);
      }
    }
  });

  it("the traveller's own request that the Buddy declined refunds nothing: the booking stays as it was agreed", async () => {
    assert.equal(why(cancelled([await charge(4000)], [cancel(4000, { initiator: "traveller" })])), "instruction_invalid");
    assert.deepEqual(cancelled([await charge(4000)], [change(4000, 3000)]), { ok: true, value: null });
  });

  it("the traveller's own request was changed by somebody else and handed back, and the traveller cancels: everything goes back, for the party that had imposed", async () => {
    const c = [await charge(4000, { tipMinor: 500 })], own = cancel(4000, { revision: 1, initiator: "traveller" });
    for (const [imposedBy, trigger] of [["buddy", "provider_cancelled"], ["platform", "service_unavailable"]] as const) {
      const p = cancelled(c, [{ ...own, imposedBy }]);
      assert.deepEqual(p.ok && p.value && [p.value.trigger, p.value.parts], [trigger, [{ changeId: "c1", paymentId: "first", ...ALL }]]);
    }
    assert.equal(why(cancelled(c, [{ ...own, imposedBy: "buddy" }, own])), "instruction_changed", "a second version of the record that names nobody is not the same one");
  });

  it("after a lower price only the rest goes back, and what is already owed for that price is not owed twice", async () => {
    const c = [await charge(4000, { tipMinor: 500 })], down = change(4000, 3000, { revision: 1 }), recorded = await parts(c, [down]);
    const p = cancelled(c, [down, cancel(3000, { revision: 2 })], { recorded });
    assert.deepEqual(p.ok && p.value?.parts, [{ changeId: "c2", paymentId: "first", serviceMinor: 3000, taxMinor: 300, tipMinor: 500, refundMinor: 3800, commissionMinor: 300, platformTaxMinor: 300 }]);
    // Recorded once more, it is still the same: its own record is not taken off.
    const own = p.ok ? p.value!.parts : [];
    assert.deepEqual(cancelled(c, [down, cancel(3000, { revision: 2 })], { recorded: [...recorded, ...own] }), p);
  });

  it("nothing that is unclear about the price keeps the traveller waiting: also a charge that nobody can explain goes back", async () => {
    const c = await charge(4000), late = await charge(4000, { id: "late", attemptNo: 2 });
    for (const unclear of [change(9000, 8000, { revision: 1 }), change(4000, 3000, { revision: 1, initiator: "traveller" })]) {
      const p = cancelled([c, late], [unclear, cancel(4000, { revision: 2 })], { open: true });
      assert.deepEqual(p.ok && p.value?.parts.map((x) => [x.paymentId, x.refundMinor]), [["first", 4400], ["late", 4400]]);
    }
  });

  it("a disputed charge is left to its dispute, and the others go back", async () => {
    const p = cancelled([await charge(4000, { state: "disputed" }), await charge(4000, { id: "late" })], [cancel(4000)]);
    assert.deepEqual(p.ok && p.value && [p.value.parts.map((x) => x.paymentId), p.value.disputed], [["late"], ["first"]]);
  });

  it("nothing can change after it", async () => {
    assert.equal(why(cancelled([await charge(4000)], [cancel(4000, { revision: 1 }), change(4000, 3000, { revision: 2 })])), "changed_after_cancellation");
  });

  describe("and the service had begun", () => {
    const began = cancel(4000, { revision: 1, delivery: "started" });
    const decided = (over: Partial<DeliveryDecision> = {}): DeliveryDecision => ({ changeId: "c1", deliveredServiceMinor: 1505, basis: "verified_time", reference: "case-7", conductReview: false, ...over });

    it("is never taken for undelivered: without a Finance decision nothing goes back by itself", async () => {
      const c = [await charge(4000)];
      assert.deepEqual([
        why(cancelled(c, [began])), why(cancelled(c, [{ ...began, delivery: "unknown" }])), why(cancelled(c, [began], { delivery: decided({ changeId: "c0" }) })),
        why(cancelled(c, [{ ...began, delivery: "not_started" }], { delivery: decided() })),
      ], ["delivery_review_required", "delivery_unknown", "delivery_review_required", "recorded_differs"]);
    });

    it("nobody knows whether it had: Finance's decision says what was given, a part of it or nothing", async () => {
      const c = [await charge(4000)], unknown = [{ ...began, delivery: "unknown" as const }];
      const [part, nothing] = [cancelled(c, unknown, { delivery: decided() }), cancelled(c, unknown, { delivery: decided({ deliveredServiceMinor: 0 }) })];
      assert.ok(part.ok && part.value && nothing.ok && nothing.value);
      assert.deepEqual([part.value.parts, part.value.compensation?.deliveredServiceMinor, nothing.value.compensation], [nothing.value.parts, 1505, null]);
      assert.equal(why(cancelled(c, unknown, { delivery: decided({ changeId: "c0" }) })), "delivery_unknown", "one about another change says nothing");
    });

    it("the traveller gets everything back, the Buddy is paid for what was delivered, and Portava bears that", async () => {
      const c = [await charge(4000, { tipMinor: 500 })], p = cancelled(c, [began], { delivery: decided() });
      assert.ok(p.ok && p.value);
      assert.deepEqual(p.value.parts, [{ changeId: "c1", paymentId: "first", ...ALL }]);
      assert.deepEqual(p.value.compensation, { changeId: "c1", deliveredServiceMinor: 1505, undeliveredServiceMinor: 2495, commissionMinor: 150, payMinor: 1355, currency: "USD", basis: "verified_time", reference: "case-7" });
      const posting = planDeliveredPayPosting(p.value.compensation!, { id: "first", bookingId: BOOKING, provider: "fake", recipientPartyId: "party-b" }, at(9));
      assert.deepEqual(posting.entries.map((e) => [e.account, e.partyId, e.amountMinor]), [["platform_revenue", null, 1355], ["user_payable", "party-b", -1355]]);
      assert.equal(posting.entries.reduce((n, e) => n + e.amountMinor, 0), 0);
    });

    it("is paid from the price in force, not from the first one", async () => {
      const list = [change(4000, 3000, { revision: 1 }), cancel(3000, { revision: 2, delivery: "started" })], c = [await charge(4000)], recorded = await parts(c, [list[0]!]);
      const p = cancelled(c, list, { recorded, delivery: decided({ changeId: "c2", deliveredServiceMinor: 1000 }) });
      assert.deepEqual(p.ok && p.value?.compensation && [p.value.compensation.undeliveredServiceMinor, p.value.compensation.payMinor, p.value.parts[0]!.refundMinor], [2000, 900, 3300]);
      assert.equal(why(cancelled(c, list, { recorded, delivery: decided({ changeId: "c2", deliveredServiceMinor: 3001 }) })), "instruction_invalid");
    });

    it("nothing was delivered after all: no pay. All of it was, or the Buddy's conduct is under review: a person decides", async () => {
      const c = [await charge(4000)], p = cancelled(c, [began], { delivery: decided({ deliveredServiceMinor: 0 }) });
      assert.deepEqual(p.ok && p.value && [p.value.compensation, p.value.parts.length], [null, 1]);
      assert.deepEqual([
        why(cancelled(c, [began], { delivery: decided({ deliveredServiceMinor: 4000 }) })), why(cancelled(c, [began], { delivery: decided({ conductReview: true }) })), why(cancelled(c, [began], { delivery: decided({ reference: " " }) })),
      ], ["delivered_in_full", "conduct_review", "instruction_invalid"]);
    });

    it("nothing was delivered: what is unclear about the price, or in dispute on another charge, keeps nothing back", async () => {
      const c = [await charge(4000), await charge(1000, { id: "second", attemptNo: 2, state: "disputed" })], nothing = decided({ changeId: "c2", deliveredServiceMinor: 0 });
      const p = cancelled(c, [change(4000, 5000, { revision: 1 }), cancel(5000, { revision: 2, delivery: "started" })], { delivery: nothing, links: [{ paymentId: "second", changeId: "c1", agreedAt: at(2) }] });
      assert.deepEqual(p.ok && p.value && [p.value.parts.map((x) => x.paymentId), p.value.disputed, p.value.compensation], [["first"], ["second"], null]);
      const gap = cancelled([await charge(4000)], [change(3900, 3000, { revision: 1 }), cancel(3000, { revision: 2, delivery: "started" })], { delivery: nothing });
      assert.deepEqual(gap.ok && gap.value && [gap.value.parts.length, gap.value.compensation], [1, null], "nor does a price that nobody can follow");
    });

    it("a dispute decides about a charge that the pay would come from: the pay waits for a person", async () => {
      assert.equal(why(cancelled([await charge(4000, { state: "disputed" })], [began], { delivery: decided() })), "charge_disputed");
    });
  });
});

it("the fee that belongs to several changes is their sum, and each keeps its own part. One that other money covered has none", async () => {
  const got = await parts([await charge(4000)], [change(4000, 3000, { revision: 1 }), change(3000, 2500, { revision: 2 })]), rows = got.map((p) => ({ ...p, request: priceRefundKey(p.paymentId, p.changeId) }));
  assert.deepEqual(allocationOf(rows, "first"), { taxCreditMinor: 150, commissionCreditMinor: 150, refundMinor: 1650, parts: [
    { request: "rab-refund:first:price_reduced:req:change/c1", refundMinor: 1100, taxCreditMinor: 100, commissionCreditMinor: 100 },
    { request: "rab-refund:first:price_reduced:req:change/c2", refundMinor: 550, taxCreditMinor: 50, commissionCreditMinor: 50 },
  ] });
  assert.equal(allocationOf(rows, "other"), undefined);
  assert.deepEqual([allocationOf([{ ...rows[0]!, coveredBy: "decision-1" }, rows[1]!], "first")?.parts?.map((p) => p.request), allocationOf(rows.map((r) => ({ ...r, coveredBy: "decision-1" })), "first")], [[rows[1]!.request], undefined]);
});

it("a reviewed settlement works from the charge as it was made: beside lower prices its own refund carries the rest of the fee, and where it gives back less than they did it adds nothing", async () => {
  const got = await parts([await charge(4000)], [change(4000, 3000, { revision: 1 })]), rows = got.map((p) => ({ ...p, request: priceRefundKey(p.paymentId, p.changeId) }));
  const beside = (refundAllocation: BookingPaymentRecord["refundAllocation"], recorded: Parameters<typeof agreedAllocation>[0] = rows) => agreedAllocation(recorded, { id: "first", bookingId: BOOKING, ...(refundAllocation && { refundAllocation }) });
  const review = { taxCreditMinor: 200, commissionCreditMinor: 150, refundMinor: 2200 }, prices = allocationOf(rows, "first")!;
  assert.deepEqual(beside(review), { ...review, parts: [...prices.parts!, { request: `rab-refund:first:support_decision:req:segment/${BOOKING}`, refundMinor: 1100, taxCreditMinor: 100, commissionCreditMinor: 50 }] });
  assert.deepEqual([beside(undefined), beside(review, []), beside(undefined, [])], [prices, review, undefined], "one alone stays as it is");
  assert.deepEqual([beside({ ...review, refundMinor: 1100 }), beside({ ...review, taxCreditMinor: 99 }), beside({ ...review, commissionCreditMinor: 99 }), beside({ taxCreditMinor: 200, commissionCreditMinor: 150 })], [prices, prices, prices, prices]);
  // Other money covered the lower price, so it has no refund and no fee of its own. The review gives back the rest all the same.
  assert.deepEqual(beside(review, rows.map((r) => ({ ...r, coveredBy: "decision-1" }))), review);
});
