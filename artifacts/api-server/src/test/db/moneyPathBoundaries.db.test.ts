/**
 * What may and may not move money beside one Buddy payment (paidChangeWorld.ts).
 *
 * A read, an estimate, a readiness check and a non-cash reward sit next to the
 * payment ledger and are easily taken for it. Each is run here against the real
 * schema while every table that records money, and every operation that reached
 * the processor, is compared before and after. Nothing may differ.
 *
 *   Ana pays Maya USD 44.00 = 40.00 service + 4.00 tax. Commission is 4.00, so 36.00 is Maya's.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
type Buddy = Awaited<ReturnType<World["buddyBooking"]>>;

/** Everything that says money moved, is owed, or is on its way. Estimates and rewards are not in it. */
const MONEY = ["payment_transactions", "payment_ledger_entries", "payment_account_balances", "rent_buddy_booking_payments", "rent_buddy_payment_refunds",
  "rent_buddy_monthly_payouts", "rent_buddy_payouts", "rab_segment_settlements", "rab_payout_responsibility", "creator_earning_entries",
  "trail_fare_instructions", "trail_fare_observations", "trail_fare_intent_links", "trail_posted_fare_movements", "trail_fare_disputes"];

describe("what may move money beside one Buddy payment", { skip: !HAVE_DB }, () => {
  let w: World, worker: Worker, maya: Buddy, profile: Record<string, unknown>;
  const get = (who: string, path: string, by = worker) => by.call("http", who, "GET", path);

  beforeEach(async () => {
    w = await paidChangeWorld();
    worker = await w.worker();
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) SELECT f,true FROM unnest(ARRAY['rent_buddy_enabled','payment_ledger_reads_enabled','intel_rewards']) f ON CONFLICT(flag) DO UPDATE SET enabled=true");
    maya = await w.buddyBooking(worker, "maya", "ana", { service: 4000 });
    await w.db.query("UPDATE public.rent_buddy_profiles SET categories=ARRAY['layover'], admin_status='active', verified=true WHERE user_id=$1", [maya.user]);
    await w.db.query("UPDATE public.profiles SET verification_level='id_verified', date_of_birth='1990-01-01' WHERE id=$1", [maya.user]);
    await w.db.query("INSERT INTO public.identity_verifications(user_id,provider,provider_session_id,provider_mode,status,is_over_18,document_country,verified_at) VALUES($1,'stripe','synthetic','live','verified',true,'US',now())", [maya.user]);
    [profile] = await w.all("SELECT to_jsonb(b) AS row FROM public.rent_buddy_profiles b WHERE user_id=$1", [maya.user]).then((r) => [r[0]!["row"] as Record<string, unknown>]);
  });
  afterEach(async () => { await w?.close(); });

  const money = async () => ({
    tables: Object.fromEntries(await Promise.all(MONEY.map(async (t) => [t, await w.one(`SELECT count(*)||':'||coalesce(md5(string_agg(x::text,'|' ORDER BY x::text)),'') FROM public.${t} x`)] as const))),
    operations: w.operations.length, books: await w.buddyBooks(),
  });
  /** Run something that must not move money. */
  async function still<T>(run: () => Promise<T>): Promise<T> {
    const before = await money(), answer = await run();
    assert.deepEqual(await money(), before);
    return answer;
  }
  const pay = async () => { assert.equal((await maya.checkout(worker, 4400)).httpStatus, 201); await maya.confirm(worker); await w.deliver(worker); };
  const shown = async () => {
    const [summary, accounts] = await Promise.all([get(maya.user, "/rent-a-buddy/me/earnings/summary"), get(maya.user, "/payments/me/accounts")]);
    return { collected: Math.round(summary.body.completed.inAppAmountCollected * 100), balance: Number(accounts.body.accounts.find((a: { accountType: string }) => a.accountType === "user_payable")?.balanceMinor ?? 0) };
  };
  /** 2930's one view over estimates and rewards. It lists both, in their own units, and says of each how much cash it is. */
  const shares = () => w.all("SELECT source_ledger, count(*)::int AS rows, sum(cash_recorded)::int AS cash FROM public.creator_share_ledger WHERE creator_id=$1 GROUP BY 1 ORDER BY 1", [maya.user]);
  const ready = async (by = worker) => (await by.call("specialists", [profile])).rows.length;

  it("G1 a Buddy who may be paid has not been paid, and being paid does not make them ready", async () => {
    assert.equal(await still(() => ready()), 1, "ready");
    assert.deepEqual(await shown(), { collected: 0, balance: 0 }, "ready, and nothing collected");
    await pay();
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now() WHERE id=$1", [maya.booking]);
    assert.deepEqual(await shown(), { collected: 3600, balance: 3600 });
    // The processor stops the account. Maya can take no new booking; what was collected for this one stands.
    w.processor.control.setRecipientOnboarding(maya.recipient, "rejected");
    await w.deliver(worker);
    assert.equal(await still(() => ready()), 0, "no longer ready");
    assert.deepEqual(await shown(), { collected: 3600, balance: 3600 });
  });

  it("G2 readiness that cannot be read is withheld, not assumed, and moves nothing", async () => {
    await w.db.query("ALTER TABLE public.rent_buddy_payment_recipients RENAME COLUMN charges_enabled TO hidden");
    const answer = await still(() => worker.call("specialists", [profile]));
    assert.deepEqual([answer.rows.length, answer.unavailable], [0, true]);
  });

  it("G3 an estimate is written beside the books and never into them", async () => {
    const [booking] = await w.all<{ row: Record<string, unknown> }>("SELECT to_jsonb(b) AS row FROM public.rent_buddy_bookings b WHERE id=$1", [maya.booking]);
    const wrote = await still(() => worker.call("estimate", booking!.row, profile["id"]));
    assert.equal(wrote.status, "written", JSON.stringify(wrote));
    assert.equal(Number(await w.one("SELECT count(*) FROM public.rent_buddy_earnings_ledger WHERE booking_id=$1", [maya.booking])), 1);
    assert.deepEqual(await shown(), { collected: 0, balance: 0 }, "an estimate is not a collection");
    const listed = await shares();
    assert.deepEqual(listed.map((r) => [r["source_ledger"], r["cash"]]), [["rent_buddy_earnings_entries", 0]], JSON.stringify(listed));
    await pay();
    const [estimates, row] = [await w.one("SELECT count(*) FROM public.rent_buddy_earnings_ledger WHERE booking_id=$1", [maya.booking]), (await w.buddyBooks())["user_payable maya USD"]];
    assert.deepEqual([Number(estimates), row], [1, 3600], "the collection is the journal's, once; the estimate stayed one row");
  });

  it("G4 correcting a reward takes back units, never money", async () => {
    await pay();
    const reward = (units: number, cash = 0) => w.one<string>("INSERT INTO public.intel_reward_ledger(actor_id,source,qiu,earned_units,cash_amount,ledger_version) VALUES($1,'synthetic',$2::int,$2::int,$3::int,'v1') RETURNING id", [maya.user, units, cash]);
    const id = await still(() => reward(25));
    const reverse = (entry: string) => still(() => worker.call("reverseReward", { originalEntryId: entry, reason: "contradicted by a later observation" }));
    const first = await reverse(id);
    assert.deepEqual([first.ok, Math.abs(first.reversedUnits), Number(first.ledgerEntry.earned_units), Number(first.ledgerEntry.cash_amount)], [true, 25, -25, 0]);
    assert.equal((await reverse(id)).replayed, true, "asked again, it is the same correction");
    assert.equal((await reverse(first.ledgerEntry.id)).reason, "not_reversible", "a correction is not corrected back into an earning");
    assert.deepEqual(await w.all("SELECT count(*)::int AS rows, sum(earned_units)::int AS units, sum(cash_amount)::int AS cash FROM public.intel_reward_ledger WHERE actor_id=$1", [maya.user]), [{ rows: 2, units: 0, cash: 0 }]);
    await assert.rejects(reward(1, 5), /intel_reward_ledger_cash_amount_check/, "the table cannot hold cash");
    assert.deepEqual(await shares(), [{ source_ledger: "intel_reward_ledger", rows: 4, cash: 0 }], "each of the two entries once per unit it counts in");
    assert.equal((await shown()).balance, 3600);
  });

  it("G5 reading changes nothing, whoever reads, and a stranger is shown none of it", async () => {
    await pay();
    const paths = ["/payments/me/accounts", "/payments/me/entries", `/payments/me/entries?causeKind=booking&causeId=${maya.booking}`, `/rent-a-buddy/bookings/${maya.booking}/segment-settlement`,
      "/rent-a-buddy/me/earnings/summary", "/rent-a-buddy/me/earnings/ledger", "/rent-a-buddy/dashboard/earnings", "/rent-a-buddy/dashboard/earnings/summary"];
    const seen = await still(async () => {
      const out: Record<string, string> = {};
      for (const who of [maya.user, w.id.ana, w.id.ben]) for (const p of paths) out[who] = (out[who] ?? "") + JSON.stringify((await get(who, p)).body);
      return out;
    });
    assert.match(seen[maya.user]!, /"amountMinor":"3600"/);
    for (const trace of [maya.booking, maya.user, maya.recipient, "3600", "4400"]) assert.ok(!seen[w.id.ben]!.includes(trace), `Ben was shown ${trace}`);
  });

  it("G6 the Buddy's history adds up page by page, across a restart, and a page belongs to the person who asked", async () => {
    await pay();
    await maya.refund(worker, { trigger: "support_decision", amountMinor: 1100, requestKey: "one", actorUserId: w.id.ben, actorIsAdmin: true });
    await w.deliver(worker, { duplicates: 1 });
    await maya.refund(worker, { trigger: "support_decision", amountMinor: 1100, requestKey: "two", actorUserId: w.id.ben, actorIsAdmin: true });
    await w.deliver(worker, { duplicates: 1 });
    type Entry = { entryId: string; amountMinor: string; currency: string };
    const all: Entry[] = [], cursors: string[] = [];
    for (let by = worker, query = "limit=1"; ; by = await w.worker()) {
      const page = (await get(maya.user, `/payments/me/entries?${query}`, by)).body;
      all.push(...page.entries);
      if (!page.nextCursor) break;
      query = `limit=1&beforeOccurredAt=${encodeURIComponent(page.nextCursor.beforeOccurredAt)}&beforeEntryId=${page.nextCursor.beforeEntryId}`;
      cursors.push(query);
    }
    const whole = (await get(maya.user, "/payments/me/entries?limit=200")).body.entries as Entry[];
    assert.deepEqual(all, whole, "pages of one are the whole history, in order, with nothing twice");
    // 36.00 earned; each 11.00 returned takes 9.00 of it (1.00 commission and 1.00 tax are not hers).
    assert.deepEqual(all.map((e) => [Number(e.amountMinor), e.currency]), [[-900, "USD"], [-900, "USD"], [3600, "USD"]]);
    assert.equal((await shown()).balance, 1800);
    for (const q of cursors) assert.deepEqual((await get(w.id.ben, `/payments/me/entries?${q}`)).body.entries, [], "somebody else's cursor opens nothing");
  });

  it("G7 one balanced transaction for each confirmed movement, each correction tied to its charge, and none for what is pending", async () => {
    const transactions = () => w.all<{ kind: string; external_ref: string | null; cause_id: string; net: number }>(`SELECT t.kind, t.external_ref, t.cause_id, (SELECT sum(amount_minor)::int FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id) AS net
      FROM public.payment_transactions t WHERE t.scope='rab_payments' ORDER BY t.created_at, t.kind`);
    assert.equal((await maya.checkout(worker, 4400)).httpStatus, 201);
    await maya.confirm(worker);
    assert.deepEqual(await transactions(), [], "confirmed at the processor and not yet reported: pending");
    await w.deliver(worker, { duplicates: 2 });
    const charged = await transactions();
    assert.equal(charged.length, 1);
    await maya.refund(worker, { trigger: "support_decision", amountMinor: 1100, requestKey: "one", actorUserId: w.id.ben, actorIsAdmin: true });
    assert.deepEqual(await transactions(), charged, "a refund that is not reported has not happened in the books");
    await w.deliver(worker, { duplicates: 2 });
    const after = await transactions();
    assert.deepEqual(after.map((t) => [t.net, t.cause_id, t.external_ref]), Array.from({ length: 2 }, () => [0, maya.booking, charged[0]!.external_ref]), JSON.stringify(after));
    assert.deepEqual(after[0], charged[0], "the charge is kept as it was");
  });

  it("G8 time is added only when the database took it: never to agreed terms, and once for each of two at the same moment", async () => {
    await pay();
    // A longer booking has to be one that the two could make now: the city is open, and Ana is a checked adult like Maya.
    await w.db.query("INSERT INTO public.rent_buddy_city_rollouts(city,country,status) VALUES('Lisbon','PT','public_mvp') ON CONFLICT DO NOTHING");
    await w.db.query("UPDATE public.profiles SET verification_level='id_verified', date_of_birth='1990-01-01' WHERE id=$1", [w.id.ana]);
    await w.db.query("INSERT INTO public.identity_verifications(user_id,provider,provider_session_id,provider_mode,status,is_over_18,document_country,verified_at) VALUES($1,'stripe','synthetic_ana','live','verified',true,'US',now())", [w.id.ana]);
    const thread = await w.one<string>("INSERT INTO public.message_threads DEFAULT VALUES RETURNING id::text");
    await w.db.query("UPDATE public.rent_buddy_bookings SET telegraph_thread_id=$2 WHERE id=$1", [maya.booking, thread]);
    const add = (who: string, by = worker) => by.call("http", who, "POST", `/rent-a-buddy/bookings/${maya.booking}/add-time`, { hours: 1 });
    const state = async () => (await w.all<{ hours: number; price: string; messages: number }>(`SELECT b.duration_h::float AS hours, b.total_usd::text AS price,
      (SELECT count(*)::int FROM public.messages m WHERE m.thread_id=b.telegraph_thread_id) AS messages FROM public.rent_buddy_bookings b WHERE b.id=$1`, [maya.booking]))[0]!;
    const before = await state(), other = await w.worker();
    const answers: Array<{ status: number; body: { error?: string } }> = [];
    for (let i = 0; i < 4; i++) answers.push(...await still(() => Promise.all([add(w.id.ana), add(maya.user, other)])));
    const added = answers.filter((r) => r.status === 200), later = await state();
    assert.ok(answers.every((r) => r.status === 200 || (r.status === 409 && r.body.error === "booking_changed")), JSON.stringify(answers));
    assert.deepEqual(later, { ...before, hours: before.hours + added.length, messages: before.messages + added.length }, "each answer of added is an hour on the booking");
    // The same booking with agreed terms (4202 refuses to turn an old booking into one, so the trigger is set aside for this one line).
    await w.db.query("BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.rent_buddy_bookings SET rab_quote_version=1 WHERE id='" + maya.booking + "'; COMMIT");
    const refused = await still(() => add(w.id.ana));
    assert.deepEqual([refused.status, refused.body.error], [409, "appointment_review_required"], JSON.stringify(refused));
    assert.deepEqual(await state(), later, "no hour, and no message that one was added");
  });
});
