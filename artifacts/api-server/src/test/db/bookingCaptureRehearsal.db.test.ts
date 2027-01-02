import { readFileSync } from "node:fs";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { buddyWorld, type BuddyWorld } from "./bookingOwnerBuddyWorld.ts";
import { attempts, attempt } from "./bookingDecisionsWorld.ts";
import { besideTheDrafts } from "./paymentDrafts.ts";

const proposal = readFileSync(new URL("./fixtures/bookingCaptureRehearsal.sql", import.meta.url), "utf8");

describe("Booking decision 5, proposed database guard in an isolated clone", { skip: !HAVE_DB }, () => {
  let w: World, r: BuddyWorld;
  before(async () => {
    w = await bookingOwnerWorld("capture_guard");
    await w.root.all(proposal);
    r = await buddyWorld(w);
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { try { await r?.stopApi(); } finally { await w?.close(); } });

  async function confirmed() {
    const a = await r.appointment(), op = randomUUID();
    assert.equal(await a.attest(op), "recorded");
    assert.equal(await a.reserve(op), "held");
    const done = await a.execute(op);
    assert.equal(done.state, "confirmed");
    return { a, op, done };
  }

  it("decision 5: a second captured attempt for one checkout is refused by the database", async () => {
    const { a, op, done } = await confirmed();
    assert.equal(await a.charge(`first-${op}`), "charged");
    const second = await a.charge(`second-${op}`, r.service, 0, 2);
    assert.deepEqual(second, { raised: "booking_already_captured" });
    assert.deepEqual(await attempts(w, a), [{ no: 1, state: "succeeded", captured: 4000 }]);
    assert.deepEqual((await a.durable()).confirmations, [done.receipt]);
  });

  it("decision 5: two captures arriving at once for one checkout leave one", async () => {
    const { a, op, done } = await confirmed();
    const x = await w.session(), y = await w.session();
    const row = await w.hold("SELECT id FROM public.rent_buddy_bookings WHERE id=$1 FOR UPDATE", [a.booking]);
    const one = a.charge(`one-${op}`, x, 0, 1);
    await w.waitingOnLock(x.pid);
    const two = a.charge(`two-${op}`, y, 0, 2);
    await w.waitingTogether(x.pid, y.pid);
    assert.deepEqual(await attempts(w, a), [], "nothing is stored while both wait");
    await row.release();
    const results = [await one, await two];
    assert.equal(results.filter((v) => v === "charged").length, 1, `DECISION 5: two captures at once were both stored (${JSON.stringify(results)})`);
    assert.deepEqual(results.find(v => v !== "charged"), { raised: "booking_already_captured" });
    assert.deepEqual((await attempts(w, a)).map((t) => [t.state, t.captured]), [["succeeded", 4000]]);
    assert.deepEqual((await a.durable()).confirmations, [done.receipt]);
  });
  it("a failed attempt can be retried, but changing another attempt into a capture cannot displace it", async () => {
    const { a, op } = await confirmed();
    assert.equal(await attempt(r, a, "failed-" + op, 1, "failed"), "stored");
    assert.equal(await a.charge("retry-" + op, r.service, 0, 2), "charged");
    await assert.rejects(r.service.all("UPDATE public.rent_buddy_booking_payments SET state='succeeded', amount_captured_minor=amount_minor WHERE booking_id=$1 AND attempt_no=1", [a.booking]), /booking_already_captured/);
    assert.deepEqual(await attempts(w, a), [{ no: 1, state: "failed", captured: 0 }, { no: 2, state: "succeeded", captured: 4000 }]);
  });

  it("an outside duplicate leaves one private report across retries and never becomes a payable charge", async () => {
    const { a, op } = await confirmed();
    assert.equal(await a.charge("paid-" + op), "charged");
    const [sql, args] = a.statement.charge("outside-" + op, 0, 2);
    const external = sql.replace("(id,booking_id", "(intent_ref,id,booking_id").replace("SELECT gen_random_uuid()", "SELECT 'pi_external',gen_random_uuid()");
    assert.notEqual(external, sql);
    for (let i = 0; i < 2; i++) assert.deepEqual(await r.service.all(external, args), []);
    const reports = await r.service.all("SELECT intent_ref,amount_minor::int AS amount,currency FROM public.rab_duplicate_capture_reports WHERE booking_id=$1", [a.booking]);
    assert.deepEqual(reports, [{ intent_ref: "pi_external", amount: 4000, currency: "USD" }]);
    assert.deepEqual(await attempts(w, a), [{ no: 1, state: "succeeded", captured: 4000 }]);
    await assert.rejects(r.service.all("DELETE FROM public.rab_duplicate_capture_reports WHERE booking_id=$1", [a.booking]), /permission denied/);
    await assert.rejects(w.root.all("UPDATE public.rent_buddy_booking_payments SET payout_id=gen_random_uuid() WHERE booking_id=$1", [a.booking]), /duplicate_capture_reconciliation_required/);
    for (const role of ["anon","authenticated"]) {
      assert.equal(await w.root.one("SELECT has_table_privilege($1,'public.rab_duplicate_capture_reports','SELECT')", [role]), false);
    }
  });
  it("a refund preserves the original capture and a second reported intent still blocks replacement", async () => {
    const { a, op } = await confirmed();
    assert.equal(await a.charge("original-" + op), "charged");
    const payment = "public.rent_buddy_booking_payments";
    await w.root.all("UPDATE " + payment + " SET state='refunded',amount_refunded_minor=amount_minor WHERE booking_id=$1", [a.booking]);
    await assert.rejects(w.root.all("UPDATE " + payment + " SET state='failed',amount_refunded_minor=0,amount_captured_minor=0 WHERE booking_id=$1", [a.booking]), /capture_history_required/);
    await assert.rejects(w.root.all("DELETE FROM " + payment + " WHERE booking_id=$1", [a.booking]), /capture_history_required/);
    assert.equal(await besideTheDrafts(w.root.client, () => attempt(r, a, "retry-" + op, 2, "failed", w.root)), "stored");
    assert.deepEqual(await r.service.all("UPDATE " + payment + " SET intent_ref='pi_late', state='succeeded',amount_captured_minor=amount_minor WHERE booking_id=$1 AND attempt_no=2 RETURNING id", [a.booking]), []);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.rab_duplicate_capture_reports WHERE booking_id=$1", [a.booking]), 1);
    assert.deepEqual(await attempts(w, a), [{ no: 1, state: "refunded", captured: 4000 }, { no: 2, state: "failed", captured: 0 }]);
    assert.equal((await a.quote(r.service, a.providers[0]!, "release", 1)).receipt?.action, "release");
    await assert.rejects(a.offer(randomUUID(), 1, { booking: a.booking, quote: 1, generation: 2 }), /prior_payment_reconciliation_required/);
  });
});
