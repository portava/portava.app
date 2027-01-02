/**
 * Owner, 2026-12-22: "Block administrators from all other decisions on their own bookings".
 *
 * Every decision about a booking, its money or its reviews, tried by an administrator who is the traveller, the group lead or
 * the Buddy of it, by a colleague who is not, and while it cannot be read whose booking it is. Refunds are in
 * rentBuddyPaymentRoutes.test.ts. Cases that say somebody reported something answer 404 instead (lib/adminOwnCases.ts).
 *
 * Run: node --import tsx/esm --test src/test/adminOwnBookingDecisions.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import rentABuddyRouter from "../routes/rentABuddy.js";
import { keptReportsOr500 } from "../lib/adminOwnCases.js";
import appealsRouter from "../routes/appeals.js";
import reviewsRouter from "../routes/reviews.js";
import rentABuddySpecRouter from "../routes/rentABuddySpec.js";
import { createRentABuddyPaymentsRouter } from "../routes/rentABuddyPayments.js";

type Row = Record<string, any>;
/** With letters, so that capitals are another way to write it. */
const id = (n: number) => `abcdef00-0000-4000-8abc-${String(n).padStart(12, "0")}`;
/** PostgreSQL reads an id with or without hyphens, in braces and in capitals as the same one. A stand-in that did not would hide a booking that the database finds. */
const uuid = (v: unknown) => { const bare = String(v).replace(/^\{(.*)\}$/, "$1").replace(/-/g, "").toLowerCase(); return /^[0-9a-f]{32}$/.test(bare) ? bare : v; };
const ME = id(1), COLLEAGUE = id(2), STRANGER = id(3), PROFILE = id(4), BOOKING = id(5), PAYMENT = id(6), PARTY = id(7), PAYOUT = id(8), REFUND = id(9), REVIEW = id(10), APPEAL = id(11),
  OTHER_PAYMENT = id(12), OTHER_BOOKING = id(13), OLD_PAYOUT = id(14), MONTH = id(15), OTHER_PROFILE = id(16), OTHER_PARTY = id(17), OTHER_MONTH = id(18), TAKEN_BACK = id(19), GENERAL = id(22), OTHER_GENERAL = id(23);
const WHY = "a reason that is long enough";

let tables: Record<string, Row[]>;
let unreadable: Set<string>;
/** Whatever was changed, or handed to the code that decides. */
let done: string[];

function client() {
  const from = (table: string) => {
    const keep: Array<(r: Row) => boolean> = [];
    let write: string | null = null;
    const rows = () => (tables[table] ?? []).filter((r) => keep.every((k) => k(r)));
    const answer = (one: boolean) => {
      if (write) { done.push(`${write} ${table}`); return { data: one ? rows()[0] ?? null : rows(), error: null }; }
      return unreadable.has(table) ? { data: null, error: { message: "stub" } } : { data: one ? rows()[0] ?? null : rows(), error: null };
    };
    const q: any = {
      select: () => q, order: () => q, limit: () => q, or: () => q, is: () => q,
      eq: (c: string, v: unknown) => { keep.push((r) => uuid(r[c]) === uuid(v)); return q; },
      neq: (c: string, v: unknown) => { keep.push((r) => r[c] !== v); return q; },
      in: (c: string, v: unknown[]) => { keep.push((r) => v.map(uuid).includes(uuid(r[c]))); return q; },
      gt: (c: string, v: string) => { keep.push((r) => r[c] > v); return q; },
      insert: () => { write = "insert"; return q; }, update: () => { write = "update"; return q; }, upsert: () => { write = "upsert"; return q; },
      maybeSingle: async () => answer(true), single: async () => answer(true),
      then: (ok: any, no: any) => Promise.resolve(answer(false)).then(ok, no),
    };
    return q;
  };
  return {
    from, rpc: async (name: string) => { done.push(`rpc ${name}`); return { data: null, error: null }; },
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
  };
}

const ok = <T,>(value: T) => ({ ok: true as const, value }), failed = { ok: false as const, reason: "stub" };
/** "once <what>": only the next read of it fails. */
const read = <T,>(what: string, value: T) => (unreadable.has(what) || unreadable.delete(`once ${what}`) ? failed : ok(value));
/** Not an operator: that is asked after the check of the booking, so it shows that this one let the person through. */
const operator = { isOperator: async () => { done.push("asked for the operator"); return ok(false); } };
const payouts: Record<string, Row> = {
  [MONTH]: { id: MONTH, provider: "fake", recipientPartyId: PARTY, bookingPaymentIds: [OTHER_PAYMENT, PAYMENT], state: "planned", payoutRef: null, failureCode: null },
  [OTHER_MONTH]: { id: OTHER_MONTH, provider: "fake", recipientPartyId: OTHER_PARTY, bookingPaymentIds: [OTHER_PAYMENT], state: "planned", payoutRef: null, failureCode: null },
  // The plan was taken back, so its own list is empty (4394).
  [TAKEN_BACK]: { id: TAKEN_BACK, provider: "fake", recipientPartyId: OTHER_PARTY, bookingPaymentIds: [], state: "carried_forward", payoutRef: null, failureCode: null },
};
const deps = {
  provider: { id: "fake" }, now: () => new Date("2026-12-22T12:00:00.000Z"),
  store: { loadBooking: async (b: string) => { done.push("booking loaded"); return ok(uuid(b) === uuid(BOOKING) ? { bookingId: BOOKING, currency: "USD", travelerId: ME, buddyUserId: STRANGER } : null); },
    ensurePlatformParty: async () => failed, getPayout: async (p: string) => read("payout", payouts[p] ?? null), transitionPayout: async () => { done.push("payout changed"); return ok(null); } },
} as any;
const refundFinance = { ...operator, load: async (r: string) => read("refund", r === REFUND ? { refund: { id: REFUND, provider: "fake" }, payment: { bookingId: BOOKING.toUpperCase(), provider: "fake" } } : null) } as any;

let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", createRentABuddyPaymentsRouter(() => deps, () => refundFinance, () => operator as any, () => ({}) as any), rentABuddyRouter, rentABuddySpecRouter, reviewsRouter, appealsRouter);
  await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", () => up()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(() => { server.close(); _setTestClient(null as never, false); _setTestServiceClient(null); });

const AS = {
  traveller: { traveler_id: ME, group_lead_id: null, buddy_id: OTHER_PROFILE }, "group lead": { traveler_id: STRANGER, group_lead_id: ME, buddy_id: OTHER_PROFILE }, Buddy: { traveler_id: STRANGER, group_lead_id: null, buddy_id: PROFILE },
};
function world(as: keyof typeof AS): void {
  unreadable = new Set();
  done = [];
  tables = {
    profiles: [ME, COLLEAGUE].map((p) => ({ id: p, role: "admin", account_status: null })),
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }],
    rent_buddy_profiles: [{ id: PROFILE, user_id: ME }, { id: OTHER_PROFILE, user_id: STRANGER }],
    rent_buddy_bookings: [{ id: BOOKING, status: "disputed", ...AS[as] }, { id: OTHER_BOOKING, status: "disputed", traveler_id: STRANGER, group_lead_id: null, buddy_id: OTHER_PROFILE }],
    rent_buddy_booking_payments: [{ id: PAYMENT, booking_id: BOOKING, recipient_party_id: PARTY }, { id: OTHER_PAYMENT, booking_id: OTHER_BOOKING, recipient_party_id: PARTY }],
    payment_parties: [{ id: as === "Buddy" ? PARTY : id(21), profile_id: ME }],
    rent_buddy_disputes: [{ id: id(20), booking_id: BOOKING, status: "open", raised_by: STRANGER, reason: "quality" }],
    rent_buddy_monthly_payouts: [{ id: TAKEN_BACK, carried_payment_ids: [OTHER_PAYMENT, PAYMENT.toUpperCase()] }],
    rent_buddy_payouts: [{ id: OLD_PAYOUT, booking_id: BOOKING, status: "pending" }],
    rent_buddy_reviews: [{ id: REVIEW, booking_id: BOOKING, reviewee_id: STRANGER }],
    reviews: [{ id: GENERAL, reviewer_id: STRANGER, state: "published", entity_type: "rent_buddy_booking", entity_id: BOOKING }, { id: OTHER_GENERAL, reviewer_id: STRANGER, state: "published", entity_type: "rent_buddy_booking", entity_id: OTHER_BOOKING }],
    appeals: [{ id: APPEAL, appellant_id: STRANGER, target_type: "review", target_id: GENERAL, state: "submitted" }],
    rab_review_appeals: [{ id: APPEAL, review_id: REVIEW }],
  };
  const c = client();
  _setTestClient(c as never, true);
  _setTestServiceClient(c as never);
}
beforeEach(() => world("traveller"));

async function post(as: string, path: string, body: Row, method = "POST", headers: Record<string, string> = {}): Promise<{ status: number; error: unknown; message: string }> {
  const r = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${as}`, ...headers }, body: JSON.stringify(body) });
  const b = (await r.json().catch(() => null) ?? {}) as Row;
  return { status: r.status, error: b["error"], message: String(b["message"] ?? "") };
}

/** The decision, what is sent with it, and what says whose booking it is besides the list of bookings. */
const DECISIONS: Record<string, [string, Row, string]> = {
  "settle a refund": [`/admin/rent-a-buddy/refunds/${REFUND}/reconcile`, { reason: WHY }, "refund"],
  "give a failed refund up": [`/admin/rent-a-buddy/refunds/${REFUND}/give-up`, { reason: WHY, amountMinor: 1, paidOutsideMinor: 0 }, "refund"],
  "settle a payout": [`/admin/rent-a-buddy/payouts/${MONTH}/reconcile`, { reason: WHY }, "payout"],
  "hold a payout": [`/admin/rent-a-buddy/payouts/${MONTH}/hold`, { reason: WHY }, "payout"],
  "release a payout": [`/admin/rent-a-buddy/payouts/${MONTH}/release`, { reason: WHY }, "rent_buddy_booking_payments"],
  "settle a dispute of the bank": [`/admin/rent-a-buddy/payments/${PAYMENT}/disputes/dp_1/settle`, { reason: WHY }, "rent_buddy_booking_payments"],
  "write a debt off": [`/admin/rent-a-buddy/debts/${PARTY}/USD/write-off`, { reason: WHY, paymentId: PAYMENT, amountMinor: 1, seenMinor: 1 }, "rent_buddy_booking_payments"],
  "take a write-off back": [`/admin/rent-a-buddy/debts/${PARTY}/USD/write-off`, { reason: WHY, takeBack: true, seenMinor: 1 }, "rent_buddy_booking_payments"],
  "resolve the dispute of a booking": [`/rent-a-buddy/admin/bookings/${BOOKING}/resolve-dispute`, { resolution: "resolved" }, "rent_buddy_profiles"],
  "hold a payout of the older kind": [`/rent-a-buddy/admin/payouts/${OLD_PAYOUT}/hold`, { reason: WHY }, "rent_buddy_payouts"],
  "release a payout of the older kind": [`/rent-a-buddy/admin/payouts/${OLD_PAYOUT}/release`, { notes: WHY }, "rent_buddy_payouts"],
  "approve a review": [`/rent-a-buddy/admin/reviews/${REVIEW}/approve`, {}, "rent_buddy_reviews"],
  "reject a review": [`/rent-a-buddy/admin/reviews/${REVIEW}/reject`, { reason: WHY }, "rent_buddy_reviews"],
  "hold a review": [`/rent-a-buddy/admin/reviews/${REVIEW}/eligibility-hold`, { basis: "eligibility", reason: WHY }, "rent_buddy_reviews"],
  "decide the appeal about a review": [`/rent-a-buddy/admin/review-appeals/${APPEAL}`, { uphold: true, reason: WHY }, "rab_review_appeals"],
};

for (const [what, [path, body, names]] of Object.entries(DECISIONS)) describe(what, () => {
  for (const as of Object.keys(AS) as Array<keyof typeof AS>) it(`is refused to the ${as} of the booking, and nothing is changed`, async () => {
    world(as);
    const r = await post(ME, path, body);
    assert.deepEqual([r.status, r.error, done], [403, "own_booking", []], r.message);
    assert.match(r.message, /Another administrator has to decide it\. Nothing was changed\./);
  });
  it("is open to a colleague who is not on the booking", async () => {
    const r = await post(COLLEAGUE, path, body);
    assert.notEqual(r.error, "own_booking");
    // The payout's own code asks the provider first, and there is none here.
    if (what === "settle a payout") assert.equal(r.error, "capability_not_supported");
    else if (what === "give a failed refund up") assert.equal(r.error, "not_a_finance_operator");
    else assert.notEqual(done.length, 0, `${r.status} ${String(r.error)}: it never got as far as deciding`);
  });
  for (const table of ["rent_buddy_bookings", names]) it(`is refused while ${table} cannot be read`, async () => {
    unreadable.add(table);
    const r = await post(ME, path, body);
    assert.deepEqual([r.status >= 500, done], [true, []], `${r.status} ${String(r.error)}`);
  });
});

it("one read that fails is enough: whose it is, is not taken from a later one", async () => {
  for (const what of ["settle a refund", "settle a payout", "hold a payout"]) {
    const [path, body, names] = DECISIONS[what]!;
    unreadable.add(`once ${names}`);
    const r = await post(ME, path, body);
    assert.deepEqual([r.status, r.error, unreadable.size, done], [503, "degraded_unavailable", 0, []], what);
  }
});

describe("a booking written as only the database understands it", () => {
  const bare = BOOKING.replace(/-/g, ""), forms = { "without hyphens": bare, "in braces": `{${BOOKING}}`, "in braces, without hyphens": `{${bare}}`, "with hyphens elsewhere": bare.replace(/(.{4})(?=.)/g, "$1-"), "without hyphens, in capitals": bare.toUpperCase() };
  const routes: Record<string, [(b: string) => string, Row]> = {
    "resolve the dispute": [(b) => `/rent-a-buddy/admin/bookings/${encodeURIComponent(b)}/resolve-dispute`, { resolution: "resolved" }],
    "refund it": [(b) => `/rent-a-buddy/bookings/${encodeURIComponent(b)}/payment/refund`, { trigger: "support_decision" }],
    "refund it for its safety": [(b) => `/rent-a-buddy/bookings/${encodeURIComponent(b)}/payment/refund`, { trigger: "safety_issue_upheld" }],
  };
  for (const [what, [path, body]] of Object.entries(routes)) {
    for (const [form, written] of Object.entries(forms)) it(`${what}: the id ${form} is refused, and nothing is read or changed`, async () => {
      assert.equal(uuid(written), uuid(BOOKING), "the database would find it");
      const r = await post(ME, path(written), body);
      assert.deepEqual([r.status, r.error, done], [400, "invalid_payload", []], r.message);
    });
    it(`${what}: in capitals it is their own booking, and a colleague may`, async () => {
      const r = await post(ME, path(BOOKING.toUpperCase()), body);
      assert.deepEqual([r.status, r.error, done], [403, "own_booking", []]);
      await post(COLLEAGUE, path(BOOKING.toUpperCase()), body);
      assert.notEqual(done.length, 0, "it never got as far as the booking");
    });
  }
  it("the payments of a booking are not listed for it either: the list would say that it is not their own", async () => {
    const r = await fetch(`${base}/admin/rent-a-buddy/bookings/${bare}/payments`, { headers: { authorization: `Bearer ${ME}` } });
    assert.deepEqual([r.status, done], [400, []]);
  });
});

describe("a general review of the booking", () => {
  const T = "a".repeat(64);
  const acts: Record<string, () => [string, Row, string, Record<string, string>?]> = {
    "remove it": () => [`/reviews/${GENERAL}`, {}, "DELETE"],
    "remove it for a report": () => [`/reviews/${GENERAL}/reported-removal`, REMOVAL, "POST", { "idempotency-key": id(30) }],
    "decide the appeal about it": () => [`/appeals/${APPEAL}`, { state: "under_review" }, "PATCH"],
  };
  const REMOVAL = { report_id: id(31), reason: WHY, expected_review_token: T, expected_report_token: T };
  for (const [what, act] of Object.entries(acts)) {
    for (const as of Object.keys(AS) as Array<keyof typeof AS>) it(`${what}: refused to the ${as}, open to a colleague`, async () => {
      world(as);
      const own = await post(ME, ...act());
      assert.deepEqual([own.status, own.error, done], [403, "own_booking", []], own.message);
      const other = await post(COLLEAGUE, ...act());
      assert.notEqual(done.length, 0, `${other.status} ${String(other.error)} ${other.message}`);
    });
    it(`${what}: refused while it cannot be read whose booking it is`, async () => {
      for (const table of ["reviews", "rent_buddy_bookings"]) {
        unreadable = new Set([table]);
        const r = await post(ME, ...act());
        assert.deepEqual([r.status >= 400, r.error === "own_booking", done], [true, false, []], `${table}: ${r.status}`);
      }
    });
  }
  it("whoever wrote it may still withdraw it, and one about another booking or a trip can be removed", async () => {
    tables["reviews"]![0]!["reviewer_id"] = ME;
    assert.equal((await post(ME, `/reviews/${GENERAL}`, {}, "DELETE")).status, 200);
    assert.equal((await post(ME, `/reviews/${OTHER_GENERAL}`, {}, "DELETE")).status, 200);
    Object.assign(tables["reviews"]![1]!, { entity_type: "trip", entity_id: BOOKING });
    assert.equal((await post(ME, `/reviews/${OTHER_GENERAL}`, {}, "DELETE")).status, 200);
  });
  for (const table of ["reports", "moderation_reports"] as const) it(`a report about it in ${table} is left out of their list, and one about another booking is not`, async () => {
    const report = (n: number, thing: string) => table === "reports" ? { id: id(n), reporter_id: COLLEAGUE, target_type: "review", target_id: thing } : { id: id(n), reporter_id: COLLEAGUE, subject_type: "review", subject_id: thing, subject_user_id: STRANGER, thread_id: null };
    tables[table] = [report(40, GENERAL), report(41, OTHER_GENERAL)];
    const kept = async (who: string) => (await keptReportsOr500({}, {}, client(), who, table))?.ids;
    assert.deepEqual([await kept(ME), await kept(id(50))], [[id(40)], []]);
  });
});

describe("a payout whose plan was taken back", () => {
  for (const [name, history] of [
    ["missing row", []], ["missing list", [{ id: TAKEN_BACK }]],
    ["malformed list", [{ id: TAKEN_BACK, carried_payment_ids: [null] }]],
  ] as const) it(`does not allow a decision with a ${name}`, async () => {
    tables.rent_buddy_monthly_payouts = [...history];
    const r = await post(ME, `/admin/rent-a-buddy/payouts/${TAKEN_BACK}/reconcile`, { reason: WHY });
    assert.deepEqual([r.status, r.error, done], [503, "degraded_unavailable", []]);
  });
  const paths = { reconcile: "settle", hold: "hold", release: "release" };
  for (const action of Object.keys(paths)) it(`${action}: refused to the traveller whose payment it was planned with, open to a colleague, and refused while that cannot be read`, async () => {
    const path = `/admin/rent-a-buddy/payouts/${TAKEN_BACK}/${action}`;
    const own = await post(ME, path, { reason: WHY });
    assert.deepEqual([own.status, own.error, done], [403, "own_booking", []]);
    assert.notEqual((await post(COLLEAGUE, path, { reason: WHY })).error, "own_booking");
    done = []; unreadable.add("rent_buddy_monthly_payouts");
    const unread = await post(ME, path, { reason: WHY });
    assert.deepEqual([unread.status, unread.error, done], [503, "degraded_unavailable", []]);
  });
});

describe("send payouts", () => {
  const send = async (as: string, ...payoutIds: string[]) => {
    const r = await fetch(`${base}/admin/rent-a-buddy/payouts/execute`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${as}` }, body: JSON.stringify({ payoutIds }) });
    return { status: r.status, results: Object.fromEntries(((await r.json() as Row)["results"] ?? []).map((x: Row) => [x["payoutId"], x["result"]])) as Row };
  };
  // Marked as possibly sent: "outcome_unknown" is said by the code that sends, before it needs a provider.
  before(() => { for (const p of Object.values(payouts)) p["failureCode"] = "no_answer_recorded"; });
  after(() => { for (const p of Object.values(payouts)) p["failureCode"] = null; });
  for (const as of Object.keys(AS) as Array<keyof typeof AS>) it(`one of the ${as}'s own among several is not sent, and the others are`, async () => {
    world(as);
    assert.deepEqual(await send(ME, MONTH, OTHER_MONTH), { status: 200, results: { [MONTH]: "own_booking", [OTHER_MONTH]: "outcome_unknown" } });
    assert.deepEqual(await send(ME, MONTH), { status: 200, results: { [MONTH]: "own_booking" } });
    assert.deepEqual((await send(COLLEAGUE, MONTH)).results, { [MONTH]: "outcome_unknown" });
  });
  it("one whose plan was taken back is theirs as well", async () => {
    assert.deepEqual((await send(ME, TAKEN_BACK, OTHER_MONTH)).results, { [TAKEN_BACK]: "own_booking", [OTHER_MONTH]: "outcome_unknown" });
    unreadable.add("rent_buddy_monthly_payouts");
    assert.deepEqual((await send(ME, TAKEN_BACK)).results, { [TAKEN_BACK]: "unreadable" });
  });
  it("nothing is sent while it cannot be read whose it is", async () => {
    unreadable.add("once payout");
    assert.deepEqual((await send(ME, MONTH)).results, { [MONTH]: "unreadable" });
    for (const table of ["rent_buddy_bookings", "rent_buddy_booking_payments", "payment_parties"]) {
      unreadable = new Set([table]);
      assert.deepEqual(await send(ME, MONTH, OTHER_MONTH), { status: 500, results: {} }, table);
    }
  });
});

describe("what is not their own", () => {
  it("a traveller still decides about another booking of the same Buddy, and about a payout without a booking of theirs", async () => {
    const off = await post(ME, `/admin/rent-a-buddy/debts/${PARTY}/USD/write-off`, { reason: WHY, paymentId: OTHER_PAYMENT, amountMinor: 1, seenMinor: 1 });
    assert.deepEqual([off.error, done], ["not_a_finance_operator", ["asked for the operator"]]);
    const held = await post(ME, `/admin/rent-a-buddy/payouts/${OTHER_MONTH}/hold`, { reason: WHY });
    assert.deepEqual([held.status, done.at(-1)], [200, "payout changed"]);
  });
  it("a Buddy never decides about a debt or a payout of their own, whichever booking it is named with", async () => {
    world("Buddy");
    const off = await post(ME, `/admin/rent-a-buddy/debts/${PARTY.toUpperCase()}/USD/write-off`, { reason: WHY, paymentId: OTHER_PAYMENT, amountMinor: 1, seenMinor: 1 });
    payouts[MONTH]!["bookingPaymentIds"] = [];
    try {
      const held = await post(ME, `/admin/rent-a-buddy/payouts/${MONTH}/hold`, { reason: WHY });
      assert.deepEqual([off.error, held.error, done], ["own_booking", "own_booking", []]);
    } finally { payouts[MONTH]!["bookingPaymentIds"] = [OTHER_PAYMENT, PAYMENT]; }
  });
  it("whoever owes something without any booking does not decide about it", async () => {
    tables["rent_buddy_bookings"] = [];
    const off = await post(ME, `/admin/rent-a-buddy/debts/${id(21)}/USD/write-off`, { reason: WHY, paymentId: OTHER_PAYMENT, amountMinor: 1, seenMinor: 1 });
    unreadable.add("payment_parties");
    const unread = await post(ME, `/admin/rent-a-buddy/debts/${id(21)}/USD/write-off`, { reason: WHY, paymentId: OTHER_PAYMENT, amountMinor: 1, seenMinor: 1 });
    assert.deepEqual([off.error, unread.status, done], ["own_booking", 500, []]);
  });
  it("what does not exist is answered as before", async () => {
    const NONE = id(99);
    for (const path of [`/admin/rent-a-buddy/payouts/${NONE}/hold`, `/rent-a-buddy/admin/reviews/${NONE}/approve`, `/rent-a-buddy/admin/bookings/${NONE}/resolve-dispute`]) {
      assert.equal((await post(ME, path, { reason: WHY, resolution: "resolved" })).status, 404, path);
    }
    assert.deepEqual(done, []);
  });
});
