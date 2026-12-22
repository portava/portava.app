/**
 * One term of a booking changes at a time. Whatever Ana had agreed to, at
 * whatever stage it was, must not pay for the changed booking.
 *
 * Each case makes four USD 1000 bookings for Ana and leaves each at a different
 * stage, then makes the same single change to all four:
 *   reviewed    she has seen the offer and holds its token
 *   authorized  she has accepted it; nothing has reached the processor
 *   held        the processor holds USD 1000
 *   captured    the processor has taken USD 1000
 *
 * A changed booking for the same activity is charged to the same payer only after what they paid for the first
 * one has come back in full (4395, the owner's decision of 2026-12-19). It is approved and held before that.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";

type Day = Awaited<ReturnType<World["day"]>>;
type Booking = Awaited<ReturnType<Day["offer"]>>;
type Worker = Awaited<ReturnType<World["worker"]>>;
type Person = "ana" | "ben" | "cam";

const BUDGET = 9000;
const CHANGES: Record<string, { payer?: Person; currency?: string; another?: true; make: (d: Day, b: Booking) => Promise<Booking> }> = {
  "the payer": { payer: "ben", make: (d) => d.offer({ shares: { ben: 1000 } }) },
  "a traveler": { make: (d) => d.offer({ shares: { ana: 1000 }, crew: ["ana", "cam"] }) },
  "the time": { make: (d, b) => d.offer({ shares: { ana: 1000 }, start: b.start + 900 }) },
  "the date": { make: (d, b) => d.offer({ shares: { ana: 1000 }, hour: b.hour + 24 }) },
  "the quote": { make: (_, b) => b.requote() },
  "the currency": { currency: "EUR", make: (d) => d.offer({ shares: { ana: 1000 }, currency: "EUR" }) },
  // Another one each day: one name for two dates would count as the same activity.
  "the service occurrence": { another: true, make: (d, b) => d.offer({ shares: { ana: 1000 }, occurrence: `another-occurrence-${b.hour}` }) },
};

describe("a booking with one changed term", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker;
  beforeEach(async () => { w = await paidChangeWorld(); worker = await w.worker(); });
  afterEach(async () => { await w?.close(); });

  for (const [what, change] of Object.entries(CHANGES)) {
    it(`V1 ${what}: no earlier approval, token, hold or capture pays for it, and a fresh approval pays once`, async () => {
      const payer = change.payer ?? "ana", unit = change.currency ?? "USD";
      const stages = ["reviewed", "authorized", "held", "captured"] as const;
      const old: Record<string, { day: Day; booking: Booking; token: string; line: number; generation: number; instruction: string | null }> = {};
      for (const [i, stage] of stages.entries()) {
        const day = await w.day(stage, { currency: "USD", hour: 1 + 5 * i, budget: BUDGET, crew: ["ana", "ben"] });
        const booking = await day.offer({ shares: { ana: 1000 } });
        await booking.share(); await booking.agree(); booking.confirm(stage);
        const ana = booking.scope("ana"), [offer] = (await worker.call("review", ana)).offers;
        const instruction = stage === "reviewed" ? null : (await worker.call("decide", ana, { action: "authorize", line: offer.line, token: offer.token })).instruction as string;
        if (stage === "held" || stage === "captured") assert.deepEqual(await worker.call("decide", ana, { action: "place_hold", instruction }), { state: "held" });
        if (stage === "captured") assert.deepEqual(await worker.call("decide", ana, { action: "capture", instruction }), { state: "captured" });
        old[stage] = { day, booking, token: offer.token, line: offer.line, generation: (await booking.read("ana")).generation, instruction };
      }
      await w.deliver(worker);
      assert.deepEqual(await w.balances(), { "ana USD": 1000 });
      const kept = await w.receipts(old["captured"]!.instruction!);

      const next: Record<string, Booking> = {};
      for (const stage of stages) { next[stage] = await change.make(old[stage]!.day, old[stage]!.booking); next[stage]!.confirm(`${stage}-changed`); }
      const before = w.operations.length;
      for (const stage of stages) {
        const was = old[stage]!, now = next[stage]!;
        const scopes = [was.booking.scope("ana"), now.scope("ana"), now.scope(payer)];
        for (const scope of scopes) {
          assert.equal(await worker.call("decide", scope, { action: "authorize", line: was.line, token: was.token }), null, `${stage}: the old token`);
          if (!was.instruction) continue;
          // Asking again about money that already moved may read back where it stands. It may not move more.
          const standing = { authorized: null, held: "held", captured: "captured" }[stage as "held"];
          const held = await worker.call("decide", scope, { action: "place_hold", instruction: was.instruction });
          const took = await worker.call("decide", scope, { action: "capture", instruction: was.instruction });
          assert.ok(held === null || held.state === standing, `${stage}: the old hold ${JSON.stringify(held)}`);
          assert.ok(took === null || (stage === "captured" && took.state === "captured"), `${stage}: the old capture ${JSON.stringify(took)}`);
          assert.equal(w.operations.length, before, `${stage}: nothing reached the processor`);
        }
        const offers = (await worker.call("review", now.scope(payer)))?.offers ?? [];
        assert.equal(offers[0]?.token ?? null, null, `${stage}: nothing to accept before a fresh approval`);
        // Her old approval, sent again to the changed booking.
        for (const version of [was.booking.version, now.version]) {
          const r = await w.command("trail_review_action($1,NULL,$2,$3,'approve_payment',$4)", [w.id.ana, w.trip, now.request,
            { version, quote: was.booking.quote, generation: was.generation, expected: (await now.read("ana").catch(() => null))?.revision ?? 1, amount: 1000, currency: "USD" }]);
          assert.ok(r === null || r.error, `${stage}: the old approval ${JSON.stringify(r)}`);
        }
      }
      assert.deepEqual(await w.balances(), { "ana USD": 1000 });

      // The desk lets the unpaid originals go. The held one is released at the processor, never captured.
      for (const stage of ["reviewed", "authorized", "held"]) old[stage]!.booking.cancel(`${stage}-released`);
      const paid: string[] = [];
      const captured = old["captured"]!, waits = !change.another; // whoever pays: the activity is the same
      for (const stage of stages) {
        const now = next[stage]!;
        await now.share(); await now.agree();
        if (stage !== "captured" || !waits) { paid.push(await w.buy(worker, now, payer)); continue; }
        const instruction = await w.hold(worker, now, payer), capture = () => worker.call("decide", now.scope(payer), { action: "capture", instruction });
        assert.equal(await capture(), null, "this activity is paid already");
        assert.deepEqual(await w.receipts(captured.instruction!), kept, "what she paid before is unchanged, row for row");
        assert.deepEqual([await w.refund(worker, captured.booking, "ana", captured.instruction!, 1000), await capture()], [{ state: "refunded" }, { state: "captured" }]);
        await w.deliver(worker);
        paid.push(instruction);
      }
      assert.equal(new Set([...paid, ...stages.map((s) => old[s]!.instruction)]).size, 8);
      const expected: Record<string, number> = { "ana USD": waits ? 0 : 1000 };
      expected[`${payer} ${unit}`] = (expected[`${payer} ${unit}`] ?? 0) + 4000;
      assert.deepEqual(await w.balances(), expected);
      assert.deepEqual(w.operations.filter((o) => o.method === "capturePaymentIntent").map((o) => o.key), [old["captured"]!.instruction, ...paid].map((i) => `trail-fare-capture:${i}`));
      if (!waits) assert.deepEqual(await w.receipts(captured.instruction!), kept, "what she paid before is unchanged, row for row");
      assert.equal((await w.standing(old["held"]!.instruction!))?.captured, 0);
      assert.deepEqual(await worker.call("bridge"), { unmodelled: [], failed: [] });
    });
  }

  /** One USD 1000 booking for Ana, confirmed by the desk, with her current authorization. */
  async function authorized(title = "Museum", hour = 1) {
    const day = await w.day(title, { currency: "USD", hour, budget: BUDGET, crew: ["ana", "ben"] });
    const booking = await day.offer({ shares: { ana: 1000 } });
    await booking.share(); await booking.agree(); booking.confirm(title);
    const ana = booking.scope("ana"), [offer] = (await worker.call("review", ana)).offers;
    const { instruction } = await worker.call("decide", ana, { action: "authorize", line: offer.line, token: offer.token });
    const act = (action: string) => worker.call("decide", ana, { action, instruction });
    return { day, booking, ana, instruction: instruction as string, act };
  }

  it("V2 the desk's confirmation is read again before the hold and before the capture, and every field of it counts", async () => {
    const { booking, act } = await authorized();
    const key = [...w.desk.bookings.keys()][0]!, truth = w.desk.bookings.get(key)!, now = Math.floor(Date.now() / 1000);
    type Row = Record<string, any>;
    const wrong: Record<string, (b: Row) => unknown> = {
      "no booking": () => null,
      "another booking": (b) => { b["booking"] = "another-booking"; },
      "another receipt": (b) => { b["receipt"] = "another-receipt"; },
      "another issuer": (b) => { b["issuer"] = "another-desk"; },
      "not confirmed yet": (b) => { b["state"] = "pending"; },
      "expired": (b) => { b["valid_until"] = now - 1; },
      "one minor unit more": (b) => { b["billing"].amount_minor = 1001; b["billing"].shares = { [w.id.ana]: 1001 }; b["terms"].price = 1001; },
      "one minor unit less": (b) => { b["billing"].amount_minor = 999; b["billing"].shares = { [w.id.ana]: 999 }; b["terms"].price = 999; },
      "a total its shares do not add up to": (b) => { b["billing"].amount_minor = 1001; },
      "another currency": (b) => { b["billing"].currency = "EUR"; b["terms"].currency = "EUR"; },
      "another payer": (b) => { b["billing"].shares = { [w.id.ben]: 1000 }; },
      "a split": (b) => { b["billing"].shares = { [w.id.ana]: 500, [w.id.ben]: 500 }; },
      "another traveler": (b) => { b["terms"].passengers = [w.id.ana, w.id.cam].sort(); },
      "a missing traveler": (b) => { b["terms"].passengers = [w.id.ana]; },
      "another time": (b) => { b["terms"].start += 60; b["terms"].end += 60; },
      "another occurrence": (b) => { b["terms"].service = { ...b["terms"].service, occurrence: "another-occurrence" }; },
      "another place": (b) => { b["terms"].place = w.id.host; },
      "another source revision": (b) => { b["terms"].source_revision += 1; },
      "another source receipt": (b) => { b["terms"].source_receipt = "another-source"; },
      "another recipient": (b) => { b["settlement"] = { processor: "fake", chargeModel: "destination", recipientRef: "acct_other", recipientCountry: "PT" }; },
    };
    const refused = async (action: string) => {
      const before = w.operations.length;
      for (const [what, change] of Object.entries(wrong)) {
        const copy = structuredClone(truth);
        const answer = change(copy) === null ? null : copy;
        if (answer) w.desk.bookings.set(key, answer); else w.desk.bookings.delete(key);
        assert.equal(await act(action), null, `${action} with ${what}`);
        assert.equal(w.operations.length, before, `${action} with ${what} moved money`);
      }
      w.desk.bookings.set(key, truth);
    };
    await refused("place_hold");
    assert.deepEqual(await act("place_hold"), { state: "held" });
    await refused("capture");
    assert.deepEqual(await act("capture"), { state: "captured" });
    await w.deliver(worker);
    assert.deepEqual(await w.balances(), { "ana USD": 1000 });
    assert.deepEqual(w.operations.map((o) => o.method), ["createPaymentIntent", "confirmPaymentIntent", "capturePaymentIntent"]);
    assert.equal((await booking.read("ana")).payment_approved, true);
  });

  it("V3 a second replacement charges a third payer once and leaves both earlier payments where they are", async () => {
    const day = await w.day("Museum", { currency: "USD", hour: 1, budget: BUDGET, crew: ["ana", "ben", "cam"] });
    const chain: Array<{ payer: Person; minor: number; instruction: string }> = [];
    for (const [payer, minor] of [["ana", 1000], ["ben", 1200], ["cam", 900]] as const) {
      const booking = await day.offer({ shares: { [payer]: minor }, occurrence: `museum-for-${payer}` }); // another occurrence: the same activity is not charged twice on a trip
      await booking.share({ [payer]: payer === "ana" ? BUDGET : minor }); await booking.agree(); booking.confirm(`for-${payer}`);
      const kept = await Promise.all(chain.map((c) => w.receipts(c.instruction)));
      for (const c of chain) {
        for (const who of [c.payer, payer]) assert.equal(await worker.call("decide", booking.scope(who), { action: "place_hold", instruction: c.instruction }).then((r) => r && r.state !== "captured" ? r : null), null);
      }
      chain.push({ payer, minor, instruction: await w.buy(worker, booking, payer) });
      assert.deepEqual(await Promise.all(chain.slice(0, -1).map((c) => w.receipts(c.instruction))), kept);
    }
    const total = { "ana USD": 1000, "ben USD": 1200, "cam USD": 900 };
    assert.deepEqual(await w.balances(), total);
    assert.deepEqual(w.operations.filter((o) => o.method === "capturePaymentIntent").map((o) => o.key), chain.map((c) => `trail-fare-capture:${c.instruction}`));
    // Nobody was refunded by being replaced. That needs the desk's own statement, and the first two have none.
    for (const c of chain) assert.equal((await worker.call("history", w.id[c.payer], w.trip)).find((r: { id: string }) => r.id === c.instruction).refund_offer ?? null, null);
    w.evidence("V3", await w.books());
  });

  it("V4 what a payer paid for the original is not money for its replacement", async () => {
    const day = await w.day("Museum", { currency: "USD", hour: 1, budget: BUDGET, crew: ["ana", "ben"] });
    const original = await day.offer({ shares: { ben: 1000 } });
    await original.share({ ben: 1000 }); await original.agree(); original.confirm("original");
    const first = await w.buy(worker, original, "ben");
    const replacement = await day.offer({ shares: { ben: 1200 } });
    for (const [limit, fits] of [[1200, false], [2199, false], [2200, true]] as const) {
      await replacement.share({ ben: limit }); await replacement.agree();
      assert.equal((await worker.call("reserve", replacement.scope("ben"), await replacement.terms("ben")))?.reserved ?? false, fits, `limit ${limit}`);
    }
    replacement.confirm("replacement");
    const second = await w.hold(worker, replacement, "ben"), capture = () => worker.call("decide", replacement.scope("ben"), { action: "capture", instruction: second });
    assert.deepEqual([await capture(), await w.balances()], [null, { "ben USD": 1000 }], "nor is he charged for the same visit twice");
    assert.deepEqual([await w.refund(worker, original, "ben", first, 1000), await capture()], [{ state: "refunded" }, { state: "captured" }]);
    await w.deliver(worker);
    assert.deepEqual(await w.balances(), { "ben USD": 1200 });
  });

  /** Three bookings on one trip: one paid, one held, one only agreed. */
  async function threeStages() {
    const paid = await authorized("Paid", 1), held = await authorized("Held", 6), agreed = await authorized("Agreed", 11);
    assert.deepEqual(await paid.act("place_hold"), { state: "held" });
    assert.deepEqual(await paid.act("capture"), { state: "captured" });
    assert.deepEqual(await held.act("place_hold"), { state: "held" });
    await w.deliver(worker);
    return { paid, held, agreed };
  }

  it("V5 renaming the trip moves no money and changes no receipt", async () => {
    const { paid, held, agreed } = await threeStages();
    const rows = async () => [await w.receipts(paid.instruction), await w.receipts(held.instruction), await w.receipts(agreed.instruction)];
    const before = { rows: await rows(), operations: w.operations.length, held: await w.standing(held.instruction) };
    await w.kernel("ana", "UPDATE_TRIP", { patch: { title: "A better title" } });
    assert.deepEqual({ rows: await rows(), operations: w.operations.length, held: await w.standing(held.instruction) }, before);
    assert.deepEqual(await w.balances(), { "ana USD": 1000 });
    assert.deepEqual(await paid.act("capture"), { state: "captured" });
    assert.equal(w.operations.length, before.operations);
  });

  // The itinerary binding holds the whole trip's version. Since 4349 a later version still matches the review when the
  // trip's history shows nothing but new titles in between (trail_review_binding_matches), so the payers are not asked again.
  it("V5 renaming the trip leaves unpaid approvals usable", async () => {
    const { held, agreed } = await threeStages();
    await w.kernel("ana", "UPDATE_TRIP", { patch: { title: "A better title" } });
    assert.deepEqual([await agreed.act("place_hold"), await held.act("capture")], [{ state: "held" }, { state: "captured" }]);
  });

  it("V6 a copied itinerary carries no approval, hold, receipt or charge, and the original keeps all of them", async () => {
    const square = await w.place("Public square");
    const { result } = await w.kernel("ana", "ADD_PLAN", { source_type: "place", source_id: square, title: "My note", location_is_private: false });
    const { paid, held, agreed } = await threeStages();
    const rows = async () => [await w.receipts(paid.instruction), await w.receipts(held.instruction), await w.receipts(agreed.instruction)];
    const before = { rows: await rows(), operations: w.operations.length, open: await w.reservations() };
    const copied = await w.command("trip_place_snapshot($1,$2,$3,$4,$5)", [w.id.ana, w.trip, await w.one("SELECT version FROM public.trips WHERE id=$1", [w.trip]), [result.id], "00000000-0000-4000-8000-000000000001"]);
    assert.ok(copied.trip && copied.trip !== w.trip, JSON.stringify(copied));
    for (const [table, column] of [["trail_itinerary_requests", "trip"], ["trail_party_funding", "trip"], ["trip_reservations", "trip_id"], ["rent_buddy_bookings", "trip_id"]] as const) {
      assert.equal(Number(await w.one(`SELECT count(*) FROM public.${table} WHERE ${column}=$1`, [copied.trip])), 0, table);
    }
    assert.deepEqual(await worker.call("history", w.id.ana, copied.trip), []);
    for (const b of [paid, held, agreed]) for (const action of ["place_hold", "capture"]) {
      assert.equal(await worker.call("decide", { ...b.ana, target: copied.trip }, { action, instruction: b.instruction }), null);
    }
    assert.deepEqual({ rows: await rows(), operations: w.operations.length, open: await w.reservations() }, before);

    // A booking made on the copy cannot be confirmed with the original's receipt. It needs its own, and its own approval.
    const day = await w.day("Copied", { currency: "USD", hour: 16, budget: BUDGET, crew: ["ana"], trip: copied.trip });
    const own = await day.offer({ shares: { ana: 1000 } });
    await own.share(); await own.agree();
    own.confirm("Paid");
    const offers = async () => (await worker.call("review", own.scope("ana"))).offers.map((o: Record<string, unknown>) => [o["booking"], !!o["token"]]);
    assert.deepEqual(await offers(), [[null, false]], "the original's receipt is not a receipt for the copy");
    assert.equal(w.operations.length, before.operations);
    own.confirm("copy");
    assert.deepEqual(await offers(), [["copy-booking", true]]);
    const bought = await w.buy(worker, own, "ana");
    assert.notEqual(bought, paid.instruction);

    // The original's approvals still work: copying is not a change to it.
    assert.deepEqual(await agreed.act("place_hold"), { state: "held" });
    assert.deepEqual(await held.act("capture"), { state: "captured" });
    await w.deliver(worker);
    assert.deepEqual(await w.balances(), { "ana USD": 3000 });
    assert.deepEqual((await w.receipts(paid.instruction)), before.rows[0]);
  });
});
