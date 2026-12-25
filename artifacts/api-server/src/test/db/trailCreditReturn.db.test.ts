/**
 * PROPOSED: a credit of the carrier goes back although its payer never asks for it
 * (fixtures/trailCreditReturnProposal.sql, on top of migration 4395; paidChangeWorld.ts).
 *
 * Every clone here gets the proposal from this file. What went back is counted in the processor's
 * own file and what is owed is read from the database. What a worker says about itself is no proof.
 *
 * Nobody waits here. Time passes for one payment by moving everything that is on record about its
 * credits into the past (`later`): when a credit was stated, asked for, tried, taken over or spoken
 * about, and when the payment is looked at next.
 *
 * Amounts are in minor units. Everybody paid USD 12.00, which is 1200.
 */
import { after, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import fc from "fast-check";

import { persistentPaymentProcessor, type PersistentPaymentProcessor } from "../helpers/persistentPaymentProcessor.ts";
import { rankingDigest } from "../../lib/masterRanking/rank.ts";
import { HAVE_DB } from "./localDb.ts";
import { paidChangeWorld, removeDeletionDependency, WorkerGone, type Person, type Shares, type World } from "./paidChangeWorld.ts";
import { fixture, rollback } from "./proposalFixtures.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
const PROPOSAL = fixture("trailCreditReturnProposal"), UNDO = fixture("trailCreditReturnRollbackProposal");
/** The checks that the proposal has for two existing scripts, each with the name of its file. */
const ORDER = fixture("trailCreditReturnRollbackOrderProposal").split(/^-- @@ /m).slice(1).map((part) => ({ file: part.slice(0, part.indexOf("\n")), check: part.slice(part.indexOf("\n")) }));
const CHECKED = readFileSync(new URL("../../../../../docs/qualification/rc-capture-withdrawal/preflight.sql", import.meta.url), "utf8");
/** Without what only psql understands. */
const sql = (script: string) => script.split("\n").filter((line) => !line.startsWith("\\")).join("\n");

const files = mkdtempSync(join(tmpdir(), "rumazi-credits-"));
after(() => rmSync(files, { recursive: true, force: true }));

// ── one clone at a time, with two servers and a processor that outlives both ──
let w: World, processor: PersistentPaymentProcessor, worker: Worker, other: Worker, opened = 0, made = 0, before = new Set<string>();
/** Every function, trigger, column, index and right in the schema. */
const schema = async () => new Set((await w.all<{ x: string }>(`SELECT pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'')||p.proowner AS x FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','p')
  UNION ALL SELECT format('%s.%s %s %s %s %s',a.attrelid::regclass,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attacl,(SELECT pg_get_expr(d.adbin,d.adrelid) FROM pg_attrdef d WHERE (d.adrelid,d.adnum)=(a.attrelid,a.attnum)))
   FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace='public'::regnamespace AND a.attnum>0 AND NOT a.attisdropped
  UNION ALL SELECT i.indexdef FROM pg_indexes i WHERE i.schemaname='public' UNION ALL SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal UNION ALL SELECT format('%s %s %s',c.relname,c.relrowsecurity,c.relacl) FROM pg_class c WHERE c.relnamespace='public'::regnamespace`)).map((r) => r.x));
const start = async () => {
  processor = persistentPaymentProcessor(join(files, `${++opened}.jsonl`));
  try { w = await paidChangeWorld({ processor: processor.provider }); } catch (why) { processor.close(); throw why; }
  try { before = await schema(); await w.db.query(PROPOSAL); [worker, other] = [await w.worker(), await w.worker()]; } catch (why) { await stop(); throw why; }
};
const stop = async () => { try { await w.close(); } finally { processor.close(); } };
/** What an earlier case left behind has no turn any more: nobody looks at it, and nothing of it is sent again. */
const aside = async () => {
  await w.all("UPDATE public.trail_fare_instructions SET credit_look_at='infinity',hold_read_at='infinity'");
  await w.all("UPDATE public.trail_fare_credit_requests SET tried_at='infinity' WHERE operation IS NULL AND no_effect_event IS NULL");
};

// ── a payment, its carrier and its payer ─────────────────────────────────────
/** `who` paid their share of a day of its own, all of it unless `shares` says something else. */
const paid = async (who: Person = "ben", shares: Shares = { [who]: 1200 }) => {
  const trip = await w.newTrip(), crew = [...new Set<Person>(["ana", "ben", who])], day = await w.day(`Day ${++made}`, { currency: "USD", hour: 1, budget: 9000, crew, trip });
  const booking = await day.offer({ shares }); await booking.share(); await booking.agree(); booking.confirm(`paid-${made}`);
  const id = await w.buy(worker, booking, who), names = new Map<string, string>();
  /** The refund id of the payer's own request for this credit. */
  const key = (ref: string) => `trail-fare-credit:${rankingDigest([id, ref])}`;
  return { id, who, trip, booking, names, key,
    /** The carrier states a credit from now on, and no other one. Nobody has read it yet. */
    credit: (ref: string, minor = 300) => { names.set(key(ref), ref); booking.credit(ref, who, minor); return ref; },
    /** Its payer opens the payment. That puts what the carrier credits on record. */
    opens: async (by = other) => (await by.call("history", w.id[who], trip)).find((r: { id: string }) => r.id === id),
    /** Its payer asks for what the carrier states now, also from a page that is an old one. */
    presses: (by = other) => by.call("decide", booking.scope(who), { action: "request_refund", instruction: id, token: rankingDigest(booking.credited(who)) }) };
};
type Paid = Awaited<ReturnType<typeof paid>>;
/** What its payer is offered. Asking for that puts the credit on record. */
const offer = async (p: Paid): Promise<number | null> => (await p.opens()).refund_offer?.amount_minor ?? null;
/** The carrier credits something, and its payer has seen it. */
const seen = async (p: Paid, ref: string, minor = 300) => { p.credit(ref, minor); assert.equal(await offer(p), minor, `${ref} is offered`); return ref; };

// ── time, and what happens by itself ─────────────────────────────────────────
/** So many hours pass for this payment. Nobody closes a case by that, so the trigger that asks what a case said is off meanwhile. */
const later = (p: Paid, hours: number) => w.db.query(`SET LOCAL session_replication_role='replica'; WITH t AS (SELECT ${hours}*interval '1 hour' AS gone),
  asked AS (UPDATE public.trail_fare_credit_requests SET asked_at=asked_at-t.gone,tried_at=tried_at-t.gone FROM t WHERE instruction='${p.id}'),
  spoken AS (UPDATE public.trail_fare_outside_returns SET recorded_at=recorded_at-t.gone,corrected_at=corrected_at-t.gone FROM t WHERE instruction='${p.id}')
  UPDATE public.trail_fare_instructions g SET credit_look_at=g.credit_look_at-t.gone,case_closed_at=g.case_closed_at-t.gone,
   case_sends=g.case_sends||jsonb_build_object('at',(g.case_sends->>'at')::timestamptz-t.gone),
   held_credits=coalesce((SELECT jsonb_object_agg(c.key,c.value||(SELECT coalesce(jsonb_object_agg(m.key,(m.value#>>'{}')::timestamptz-t.gone),'{}') FROM jsonb_each(c.value) m WHERE m.key IN ('at','tried','taken_at')))
    FROM jsonb_each(g.held_credits) c),'{}') FROM t WHERE g.id='${p.id}'`);
/** One whole run of the background release. It says itself when it failed. */
const tick = async (by = other) => assert.notEqual(await by.call("tick"), null, "the run ended without an error");
/** Time passes and the background release runs twice: what the first run asks for is sent by the second one, a minute later. The processor's messages arrive. */
const passes = async (p: Paid, hours: number) => { await later(p, hours); await tick(); await later(p, 1 / 60); await tick(); await w.deliver(other); };

/** What becomes of its credits, whether support is asked, and what went back. */
const waits = async (p: Paid) => [(await byItself(p)).map((c: unknown[]) => c[2]), await reasons(p), await refunds(p)];
/** The day of a credit passes, with a look on the way that begins nothing, and then a week without an hour, and nothing changes. Two hours after that the week is over, and it is tried once more. An hour later it is a question. */
const aWeek = async (p: Paid, why: string, had: unknown[] = [["waits"], null, []]) => {
  await passes(p, 2); await passes(p, 23); for (const hours of [24, 24, 24, 24, 24, 24, 23, 2]) { await passes(p, hours); assert.deepEqual(await waits(p), had, `${why}: ${hours === 2 ? "it is tried once more" : "the week is not over"}`); }
  await passes(p, 1);
};

/** So much went back in all, this by the processor and the rest by hand, and that is the end of it. */
const settled = async (p: Paid, by: [string, number][], why: string, all = 1200) => {
  for (let day = 0; day < 2; day++) await passes(p, 25); const hand = (await w.one<number>("SELECT coalesce(sum(amount_minor),0)::int FROM public.trail_fare_outside_returns WHERE instruction=$1 AND corrected_at IS NULL", [p.id]))!;
  assert.deepEqual([await refunds(p), by.reduce((n, [, minor]) => n + minor, hand), await owes(p), await listed(p), await offer(p)], [by, all, 0, null, null], why);
};

/** Both come to this payment while somebody else has it, `first` before `second`, and then they go on side by side. */
const together = async <A, B>(p: Paid, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> => {
  const gate = await w.session();
  const waiting = async (n: number) => {
    for (let i = 0; Number((await gate.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")).rows[0].n) < n; i++) {
      assert.ok(i < 400, "both come to the payment"); await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    await gate.query("BEGIN"); await gate.query("SELECT FROM public.trail_fare_instructions WHERE id=$1 FOR UPDATE", [p.id]);
    const one = first(); one.catch(() => {}); await waiting(1);
    const two = second(); two.catch(() => {}); await waiting(2);
    await gate.query("COMMIT"); return await Promise.all([one, two]);
  } finally { await gate.end(); }
};

// ── support, the processor and the payer's bank ──────────────────────────────
/** Support says that they sent `minor` back by hand for `credit`, or, with null, for nothing in particular. */
const byHand = (p: Paid, minor: number, ref: string, credit: string | null, more = {}) => other.call("byHand", w.id.admin, p.id, { entry: randomUUID(), case: ref, amount_minor: minor, credit, ...more });
/** Support says that nothing was sent for this credit, and that it is money of its own. */
const ownMoney = async (p: Paid, credit: string, ref: string) => assert.ok((await byHand(p, 0, ref, credit)).entry, `${credit} is money of its own`);
/** Support says that this credit is the same money as another one, or, with null, that it is money that went back without a name. */
const same = (p: Paid, credit: string, same_as: string | null, ref: string) => other.call("replaced", w.id.admin, p.id, { entry: randomUUID(), case: ref, credit, same_as });
/** An entry was wrong. */
const corrects = async (entry: string, ref: string) => assert.equal((await other.call("correct", w.id.admin, entry, ref)).corrected, true);
/** Support closes the case and says how much they send by hand. */
const closing = (p: Paid, ref: string, sends = 0) => other.call("closeCase", w.id.admin, p.id, ref, undefined, sends), closes = async (p: Paid, ref: string, sends = 0) => assert.deepEqual(await closing(p, ref, sends), { closed: true });
const takeOver = (p: Paid, credit: string, ref: string, who = w.id.admin, by = other) => by.call("takeOver", who, p.id, { case: ref, credit });
/** A case takes a credit over, and hears how much of it can be sent by hand now, or why it does not get it. Null: something has to be said about it first. */
const takesOver = async (...what: Parameters<typeof takeOver>) => { const said = await takeOver(...what); return said.taken === true ? said.sends : said; };
/** Nobody can read the carrier. The answer brings it back, with what it stated. */
const carrierAway = () => { const kept = [...w.desk.credits]; w.desk.credits.clear(); return () => { for (const [name, said] of kept) w.desk.credits.set(name, said); }; };
/** What the carrier says to the next question about a credit, and only to that one. `said`: what it would say. */
const carrierSays = (answer: (said: unknown) => unknown) => { const { credits } = w.desk, get = credits.get.bind(credits); credits.get = (key: string) => { credits.get = get; return answer(get(key)) as any; }; };
/** The next question about a credit reaches the carrier, which answers only after `release()`, with what it stated when it was asked. Start this after the call that asks.
 *  After a minute it answers without that, so that a server that waits for it without a limit fails the case and does not hold up the run. */
const carrierStalls = () => {
  let arrived!: () => void, release!: () => void;
  const came = new Promise<void>((r) => { arrived = r; }), goesOn = new Promise<void>((r) => { release = r; });
  setTimeout(release, 60_000).unref();
  carrierSays((said) => { arrived(); return goesOn.then(() => said); }); return { arrived: came, release };
};
const silent = { status: "unavailable", provider: "fake", reason: "timeout", detail: "slow", retriable: true };
/** The processor does not answer the first question of `f` about a payment, so a take-over goes by what is on record, and it is the first thing that waits for the payment. */
const unread = async <T>(f: () => Promise<T>): Promise<T> => { w.refuse({ method: "getPaymentIntent", get answer() { w.refuse(null); return silent; } }); try { return await f(); } finally { w.refuse(null); } };
/** The processor refuses every refund for good while `f` runs. */
const refusing = async (f: () => Promise<unknown>) => { w.refuse({ method: "refundPayment", answer: { status: "failed", provider: "fake", reason: "illegal_state", detail: "refused", retriable: false } }); try { await f(); } finally { w.refuse(null); } };
/** Its payer asked for this credit, and the processor refused it for good. */
const refused = async (p: Paid, ref: string, minor: number) => { await seen(p, ref, minor); await refusing(async () => assert.deepEqual(await p.presses(), { state: "refund_rejected" })); };
/** Its payer asked for this credit and got it. */
const taken = async (p: Paid, ref: string, minor: number) => { await seen(p, ref, minor); await p.presses(); await w.deliver(other); assert.ok((await booked(p)).includes(minor), `${ref} went back`); };
/** Somebody returns money of this charge on the processor's own website. Nobody asked for that here. */
const onItsSite = async (p: Paid, minor: number) => { const r = await w.processor.refundPayment({ intent: await intentOf(p), idempotencyKey: `site-${randomUUID()}`, amountMinor: minor, reason: "service_unavailable", refundPlatformFee: false, reverseTransfer: false } as any); assert.equal(r.status, "ok"); };
/** The processor takes money back that it had returned. Its report shows `left` as refunded from then on. */
const showsOnly = (p: Paid, left: number) => w.all("INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) SELECT $1,now()+interval '1 minute',$2,1200,max(state_rank),0,'succeeded' FROM public.trail_fare_observations WHERE instruction=$1", [p.id, left]);
/** That was a refund that is in the books. */
const fallsBack = async (p: Paid, ref: string, left: number) => {
  await showsOnly(p, left);
  const [r] = await w.all("SELECT command_key,operation,amount_minor::int AS amount_minor FROM public.trail_fare_credit_requests WHERE instruction=$1 AND credit=$2", [p.id, ref]);
  assert.equal(await w.one("SELECT public.trail_fare_late_credit($1,'fake',$2,$3)", [p.id, await intentOf(p), { ...r, event: `evt-${ref}`, state: "failed", currency: "USD" }]), true);
};
/** What the payer's bank says about the charge. `n`: which dispute, when there is more than one. */
const bankSays = async (p: Paid, state: "under_review" | "won" | "lost", minute: number, minor = 1200, n = 1) => assert.equal((await w.one("SELECT public.trail_record_fare_dispute('fake',$1)", [{ disputeRef: `dispute-${n}-${p.id}`, intentRef: (await intentOf(p)).intentRef, recipientRef: null, state,
  amount: { amountMinor: minor, currency: "USD" }, updatedAt: new Date(Date.UTC(2026, 11, 19, 2, minute)).toISOString(), postsLoss: true }]))?.state, state);

// ── what is true ─────────────────────────────────────────────────────────────
/** What has to go back to its payer, in whatever way. */
const owes = (p: Paid) => w.one<number>("SELECT public.trail_fare_return_owed($1)::int", [p.id]);
/** What was asked for, and that it was asked for under its payer's own refund id. */
const asked = async (p: Paid) => (await w.all<{ credit: string; minor: number; command_key: string }>("SELECT credit,amount_minor::int AS minor,command_key FROM public.trail_fare_credit_requests WHERE instruction=$1 ORDER BY asked_at,credit", [p.id]))
  .map((r) => { assert.equal(r.command_key, p.key(r.credit), "the refund id of its payer's own request"); return [r.credit, r.minor]; });
const intentOf = (p: Paid) => w.one<any>("SELECT jsonb_build_object('processor',processor,'intentRef',intent,'recipientRef',recipient,'chargeModel',charge_model) FROM public.trail_fare_intent_links WHERE instruction=$1", [p.id]);
/** The calls about refunds of this payment that reached the processor after `n`, in its own file. */
const reached = async (p: Paid, n = 0) => { const { intentRef } = await intentOf(p); return processor.journal().filter((c) => c.n > n && ["findRefund", "refundPayment"].includes(c.call) && c.args[0].intent.intentRef === intentRef); };
/** Every refund that the processor made of this payment, once, with the credit that it is for. */
const refunds = async (p: Paid) => (await reached(p)).filter((c) => c.call === "refundPayment" && c.answer.status === "ok" && c.clock[1] !== c.clock[0]).map((c) => [p.names.get(c.args[0].idempotencyKey) ?? c.args[0].idempotencyKey.split("-")[0], c.args[0].amountMinor]);
/** The refunds that are in the books. */
const booked = async (p: Paid) => (await w.all<{ minor: number }>("SELECT minor::int AS minor FROM public.trail_posted_fare_movements WHERE instruction=$1 AND kind='refund' ORDER BY minor", [p.id])).map((m) => m.minor);
/** This payment as operators find it. */
const found = async (p: Paid) => (await other.call("find", p.id)).payments[0];
/** This payment on the operators' list, or null when it is not on it. */
const listed = async (p: Paid) => {
  let after: string | null = null;
  do { const page: any = await other.call("open", after), hit = page.payments.find((o: { instruction: string }) => o.instruction === p.id); if (hit) return hit; after = page.next; } while (after);
  return null;
};
/** What operators read about each credit that goes back without its payer: credit, amount, how, in how many hours, and the case. */
const byItself = async (p: Paid) => (await found(p)).by_itself.map((c: any) => (assert.equal(c.since !== null, c.how === "taken", "since when a case has it"), [c.credit, c.amount, c.how, c.from && Math.round((Date.parse(c.from) - Date.now()) / 3_600_000), c.case]));
/** What operators read about every refund and every credit that is a question: credit, state, what is owed for it and what they have to say. */
const states = async (p: Paid) => (await found(p)).refunds.map((r: any) => [r.credit, r.state, r.owes, r.asks]);
/** Why it is on the operators' list. Null: it is not. Nothing: only because money still has to go back. */
const reasons = async (p: Paid) => { const row = await listed(p); return row && ["others_unpaid", "refund_refused", "refund_unanswered", "refund_accepted", "refund_after_close", "refund_ended", "refund_undone", "credit_held", "credit_changed", "credit_short", "returned_twice", "return_corrected", "bank_after_return", "refund_after_return"].filter((why) => row[why]).join(" "); };
/** All that is on record about its credits and its case. */
const kept = async (p: Paid) => JSON.stringify([await w.one(`SELECT jsonb_build_array(g.held_credits,g.case_closed_ref,g.case_closed_at,g.case_sends,(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.trail_fare_outside_returns e WHERE e.instruction=g.id))
  FROM public.trail_fare_instructions g WHERE g.id=$1`, [p.id]), await asked(p), await states(p), await byItself(p)]);
/** Somebody is told no, and nothing changes. */
const refuses = async (p: Paid, want: unknown, why: string, tries: () => Promise<unknown>) => { const before = await kept(p); assert.deepEqual(await tries(), want, why); assert.equal(await kept(p), before, `${why}: nothing changed`); };

describe("PROPOSED: a credit goes back although its payer never asks for it", { skip: !HAVE_DB }, () => {
  // Each case makes its own payments, and a clone serves a few cases, so that the lists stay short.
  let cases = 0;
  beforeEach(async () => {
    if (cases > 0 && cases < 6) { cases++; return aside(); }
    if (cases) { cases = 0; await stop(); }
    await start(); cases = 1;
  });
  /** What this case did to its clone is nothing for the next one. */
  const spent = () => { cases = 6; };
  /** A clone of its own, for a case that asks about a person and not about one payment: what an earlier case left open would count too. */
  const ownClone = async () => { if (cases > 1) { await stop(); await start(); } spent(); };
  after(async () => { if (cases) await stop(); });

  it("K113 a credit that its payer leaves alone goes back by itself after a day: one refund under the payer's own refund id, in the books, and nothing is owed", async () => {
    const p = await paid(), credit = await seen(p, "c-113"), waits = (hours: number) => [[credit, 300, "waits", hours, null]];
    assert.deepEqual([await owes(p), await byItself(p), await listed(p)], [300, waits(24), null]);
    for (const [gone, left] of [[1, 23], [11, 12], [11, 1]] as const) {
      await passes(p, gone);
      assert.deepEqual([await asked(p), await refunds(p), await byItself(p), await offer(p)], [[], [], waits(left), 300], `${24 - left} hours: nothing is asked for, and its payer can still take it`);
    }
    await later(p, 1.5); await tick();
    assert.deepEqual([await asked(p), await byItself(p)], [[[credit, 300]], [[credit, 300, "asked", null, null]]], "the day is over");
    await tick(); assert.deepEqual([await refunds(p), await listed(p)], [[], null], "on record first, and sent half a minute later at the earliest");
    await later(p, 1 / 60); await tick(); await w.deliver(other);
    const done = [[[credit, 300]], [300], 0, null, null];
    assert.deepEqual([await refunds(p), await booked(p), await owes(p), await listed(p), await offer(p)], done);
    for (let day = 0; day < 3; day++) await passes(p, 25);
    assert.deepEqual([await refunds(p), await booked(p), await owes(p), await listed(p), await offer(p)], done, "and that was all");
    assert.equal((await w.standing(p.id))!.refunded, 300);
  });

  it("K114 a credit that nobody ever read is found, is owed from then on, and goes back a day later", async () => {
    const p = await paid(), credit = p.credit("c-114");
    assert.deepEqual([await owes(p), await byItself(p)], [0, []], "only the carrier knows of it");
    await tick();
    assert.deepEqual([await owes(p), await byItself(p), await asked(p), await listed(p)], [300, [[credit, 300, "waits", 24, null]], [], null], "on record as if its payer had looked");
    await passes(p, 23); assert.deepEqual([await asked(p), await refunds(p), await owes(p)], [[], [], 300], "its payer has a whole day from then on");
    await passes(p, 1.5); assert.deepEqual([await refunds(p), await booked(p), await owes(p), await listed(p)], [[[credit, 300]], [300], 0, null]);
  });

  it("K115 each charged payment is looked at once a day and by one server only, the one that waited longest first, and one without an answer holds up no other", async () => {
    const three = [await paid(), await paid(), await paid()], [a, b, c] = three as [Paid, Paid, Paid];
    /** How often each of them was read at the processor after `n`. */
    const read = async (n: number) => Promise.all(three.map(async (p) => { const { intentRef } = await intentOf(p); return processor.journal().filter((x) => x.n > n && x.call === "getPaymentIntent" && x.args[0].intentRef === intentRef).length; }));
    const both = async () => { const said = await Promise.all([worker.call("credits"), other.call("credits")]); return said[0].looked + said[1].looked; };
    let n = processor.now(); assert.deepEqual([await both(), await read(n)], [3, [1, 1, 1]], "two servers at the same moment");
    n = processor.now(); assert.deepEqual([await both(), await read(n)], [0, [0, 0, 0]]);
    for (const p of three) await later(p, 23); assert.deepEqual([await both(), await read(n)], [0, [0, 0, 0]], "not within the day");
    await later(b, 3); await later(a, 2); await later(c, 1.5);
    assert.deepEqual([await other.call("credits", 1), await read(n)], [{ looked: 1, asked: 0 }, [0, 1, 0]]);
    assert.deepEqual([await worker.call("credits", 1), await read(n)], [{ looked: 1, asked: 0 }, [1, 1, 0]]);
    assert.deepEqual([await other.call("credits"), await read(n)], [{ looked: 1, asked: 0 }, [1, 1, 1]]);
    // Somebody has one of them right now. The server goes on with the others and does not wait.
    for (const p of three) await later(p, 25); const has = await w.session();
    try {
      await has.query("BEGIN"); await has.query("SELECT FROM public.trail_fare_instructions WHERE id=$1 FOR UPDATE", [a.id]); n = processor.now();
      const run = other.call("credits"); run.catch(() => {}); let over: NodeJS.Timeout | undefined;
      const said = await Promise.race([run, new Promise((r) => { over = setTimeout(r, 20_000, "it waits"); })]); clearTimeout(over);
      assert.deepEqual([said, await read(n)], [{ looked: 2, asked: 0 }, [0, 1, 1]], "it does not wait for that one");
    } finally { await has.query("ROLLBACK"); await has.end(); }
    assert.deepEqual([await other.call("credits"), await read(n)], [{ looked: 1, asked: 0 }, [1, 1, 1]], "and it has its turn afterwards");
    // One that was never sent takes nobody's place, also when it would be the first. And the server reads only those of which it could send something back: the second one, and not one that is
    // another processor's, that was charged in another way, or of which everything went back.
    const own = await w.session();
    try {
      await own.query("BEGIN"); await own.query("UPDATE public.trail_fare_instructions SET credit_look_at='infinity'");
      await own.query("CREATE TEMP TABLE seed ON COMMIT DROP AS SELECT n,('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid AS id,gen_random_uuid() AS trip,gen_random_uuid() AS quote,gen_random_uuid() AS payer FROM generate_series(1,103) n");
      await own.query("INSERT INTO public.trail_fare_bookings(issuer,booking,binding,quote_id,line_index,trip_id,invoice) SELECT 'own',id::text,'[]',quote,0,trip,jsonb_build_object('shares',jsonb_build_object(payer::text,1200)) FROM seed");
      await own.query(`INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at)
        SELECT id,gen_random_uuid(),trip,gen_random_uuid(),quote,0,payer,'own',id::text,id::text,jsonb_build_object('amount_minor',1200,'currency','USD','settlement',jsonb_build_object('processor',CASE n WHEN 3 THEN 'another' ELSE 'fake' END,'chargeModel',CASE n WHEN 4 THEN 'another' ELSE 'platform' END)),0,CASE WHEN n>1 THEN now() END FROM seed`);
      await own.query("INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model) SELECT id,'own',id::text,'platform' FROM seed WHERE n BETWEEN 2 AND 5");
      await own.query("INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) SELECT id,now(),CASE n WHEN 5 THEN 1200 ELSE 0 END,1200,1,0,'succeeded' FROM seed WHERE n BETWEEN 2 AND 5");
      const reads = async (most: number) => (await own.query("SELECT s.n FROM public.trail_fare_due_looks($1) d JOIN seed s ON s.id=(d->>'instruction')::uuid ORDER BY s.n", [most])).rows.map((r) => r.n);
      const looked = async () => (await own.query("SELECT s.n FROM seed s JOIN public.trail_fare_instructions i USING (id) WHERE i.credit_look_at>now() ORDER BY s.n")).rows.map((r) => r.n);
      assert.deepEqual([await reads(1), await looked()], [[2], [2]], "the first one that was sent");
      assert.deepEqual([await reads(1000), await looked()], [[], Array.from({ length: 101 }, (_, i) => i + 2)], "never more than 100 at once, and none of these is read");
    } finally { await own.query("ROLLBACK"); await own.end(); }
    // The processor does not answer about one of them.
    for (const p of three) p.credit(`c-115-${p.id.slice(0, 4)}`), await later(p, 25);
    await tick(); for (const p of three) await later(p, 25);
    const silent = w.stall("getPaymentIntent"), run = other.call("credits", 20, 1500);
    await silent.arrived; assert.deepEqual(await run, { looked: 3, asked: 2 }); silent.release();
    assert.equal((await Promise.all(three.map(asked))).flat().length, 2);
  });

  it("K116 its payer asks for it at the moment at which it goes back by itself: one request and one refund, whoever is first", async () => {
    /** Its day is over, and nobody has asked for it yet. */
    const due = async (ref: string) => { const p = await paid(); await seen(p, ref); await later(p, 25); return p; };
    const once = async (p: Paid, ref: string, how: string) => {
      await w.deliver(other); await passes(p, 2); await passes(p, 25);
      assert.deepEqual([await asked(p), await refunds(p), await booked(p), await owes(p), await offer(p), await listed(p)], [[[ref, 300]], [[ref, 300]], [300], 0, null, null], how);
    };
    let p = await due("c-116a"), held = w.stall("refundPayment"); const pressed = p.presses(worker);
    await held.arrived; await later(p, 1); await tick(); held.release(); await pressed; await once(p, "c-116a", "their request is at the processor when the server looks and sends");
    p = await due("c-116b"); held = w.stall("getPaymentIntent"); const look = other.call("credits");
    await held.arrived; await p.presses(worker); held.release(); assert.deepEqual(await look, { looked: 1, asked: 0 }); await once(p, "c-116b", "they press while the server reads the payment");
    p = await due("c-116c"); assert.deepEqual([await other.call("credits"), await refunds(p)], [{ looked: 1, asked: 1 }, []]);
    await p.presses(worker); await once(p, "c-116c", "it is on record and not sent yet when they press");
    p = await due("c-116d"); await tick(); await later(p, 1 / 60); held = w.stall("refundPayment"); const sent = tick();
    await held.arrived; await p.presses(worker); held.release(); await sent; await once(p, "c-116d", "it is on its way to the processor when they press");
    for (const [round, first] of ["server", "payer", "server", "payer"].entries()) {
      const ref = `c-116-${round}`; p = await due(ref); const looks = other.call("credits"), one = carrierStalls(); await one.arrived;
      const presses = p.presses(worker), two = carrierStalls(); await two.arrived; for (const each of [looks, presses]) each.catch(() => {});
      const server = () => { one.release(); return looks; }, payer = () => { two.release(); return presses; };
      await (first === "server" ? together(p, server, payer) : together(p, payer, server)); await once(p, ref, `both have the carrier's answer, and the ${first} is first`);
    }
    p = await due("c-116e"); held = w.stall("getPaymentIntent"); const run = other.call("credits"); await held.arrived;
    await together(p, () => { held.release(); return run; }, () => p.presses(worker)); await once(p, "c-116e", "side by side from the first step on");
  });

  it("K117 a server dies while the refund is under way: the processor is asked for it before it is sent again, and one refund is made in the end", async () => {
    for (const [when, calls] of [["after", ["findRefund"]], ["before", ["findRefund", "refundPayment"]]] as const) {
      const p = await paid(), ref = await seen(p, `c-117-${when}`), doomed = await w.worker();
      await later(p, 25); await tick(); await later(p, 1 / 60); w.loseReply("refundPayment", when);
      await assert.rejects(doomed.call("tick"), WorkerGone);
      assert.deepEqual([await refunds(p), await booked(p)], [when === "after" ? [[ref, 300]] : [], []], `it died ${when} the refund was made`);
      const n = processor.now(); await later(p, 1 / 20); await tick();
      assert.deepEqual((await reached(p, n)).map((c) => c.call), calls, `what the processor was asked after a server died ${when} the refund was made`);
      await w.deliver(other); await passes(p, 25);
      assert.deepEqual([await asked(p), await refunds(p), await booked(p), await owes(p)], [[[ref, 300]], [[ref, 300]], [300], 0], when);
    }
    // It dies right after the request came on record, and before it had put anything on record.
    const p = await paid(), ref = await seen(p, "c-117-asked"); await later(p, 25); await (await w.worker()).lose("credits");
    assert.deepEqual([await asked(p), await refunds(p)], [[[ref, 300]], []]); await later(p, 1 / 60); await tick(); await w.deliver(other); assert.deepEqual([await refunds(p), await owes(p)], [[[ref, 300]], 0]);
    const q = await paid(), late = await seen(q, "c-117-read"); await later(q, 25); w.loseReply("getPaymentIntent", "before"); await assert.rejects((await w.worker()).call("credits"), WorkerGone);
    assert.deepEqual([await asked(q), (await byItself(q))[0].slice(0, 3)], [[], [late, 300, "waits"]]); await passes(q, 1); assert.deepEqual([await refunds(q), await owes(q)], [[[late, 300]], 0], "looked at again after an hour");
  });

  it("K118 what support has to say something about first never goes by itself, and is on their list with the reason", async () => {
    // How it comes to that, what is owed then, how each credit stands, and why the payment is on the list.
    const cases: Record<string, [(p: Paid) => Promise<unknown>, number, unknown[], string]> = {
      "the carrier changed its amount": [async (p) => { await seen(p, "x"); p.credit("x", 400); }, 400, [["x", "held", 400, "new"]], "credit_held"],
      "it was stated after a case was closed": [async (p) => { await refused(p, "r", 200); await closes(p, "CASE-118a", 200); p.credit("x"); }, 500, [["r", "refused", 200, null], ["x", "held", 300, "new"]], "refund_refused credit_held"],
      "a case was closed since it was stated": [async (p) => { await refused(p, "r", 200); await seen(p, "x"); await closes(p, "CASE-118b", 200); }, 500, [["r", "refused", 200, null], ["x", "held", 300, "new"]], "refund_refused credit_held"],
      "support recorded money by hand": [async (p) => { await seen(p, "x"); assert.ok((await byHand(p, 200, "CASE-118c", null)).entry); }, 300, [["x", "held", 300, "new"]], "credit_held"],
      "the processor returned money that nobody asked for here": [async (p) => { await seen(p, "x"); await later(p, 25); await onItsSite(p, 300); }, 300, [["x", "held", 300, "back"]], "credit_held"],
      "so it did before anybody read the credit": [async (p) => { p.credit("x"); await onItsSite(p, 300); }, 300, [["x", "held", 300, "back"]], "credit_held"],
      "the processor took a refund back": [async (p) => { await taken(p, "r", 200); await seen(p, "x"); await fallsBack(p, "r", 0); }, 500, [["r", "undone", 200, null], ["x", "held", 300, "new"]], "refund_refused credit_held"],
      "it is more than is left": [async (p) => { await taken(p, "r", 1000); p.credit("x"); }, 200, [["r", "done", 0, null], ["x", "held", 300, "new"]], "credit_held"],
    };
    for (const [why, [make, owed, stands, reason]] of Object.entries(cases)) {
      const p = await paid(); await make(p); const before = (await refunds(p)).length;
      // The first look comes before the processor's own message about what it did.
      await tick(); await later(p, 1 / 60); await tick(); await w.deliver(other); for (let day = 0; day < 3; day++) await passes(p, 25);
      assert.deepEqual([(await refunds(p)).slice(before), (await asked(p)).filter(([credit]) => credit === "x")], [[], []], `${why}: nothing goes back for it`);
      assert.deepEqual([await owes(p), await states(p), await reasons(p), await byItself(p), await offer(p)], [owed, stands, reason, [], null], why);
    }
    // Its payer has seen it, and then something happens after which it is a question at the next look. Until that look support reads no time at which it goes back by itself.
    for (const [why, happens] of Object.entries<(p: Paid) => Promise<unknown>>({ "money went back on the processor's website": async (p) => { await onItsSite(p, 300); await w.deliver(other); },
      "and the processor took it back": async (p) => { await onItsSite(p, 300); await w.deliver(other); await showsOnly(p, 0); },
      "a case about somebody else's share was closed": (p) => w.all("UPDATE public.trail_fare_instructions SET case_closed_at=clock_timestamp(),case_closed_by=$2,case_closed_ref='CASE-118d' WHERE id=$1", [p.id, w.id.admin]) })) {
      const p = await paid(); await seen(p, "x"); assert.deepEqual(await byItself(p), [["x", 300, "waits", 24, null]], why); await happens(p); const before = await refunds(p);
      assert.deepEqual(await byItself(p), [["x", 300, "waits", null, null]], `${why}: no time is given`); await passes(p, 25); assert.deepEqual([await byItself(p), (await states(p)).map((c: unknown[]) => c[1]), await refunds(p)], [[], ["held"], before], `${why}: it is a question`); assert.match((await reasons(p))!, /credit_held/, why);
    }
  });

  it("K119 only the first credit of a payment goes back by itself, because the carrier can state the same money once more under another name: its payer can take a further one, and after a week support says what it is", async () => {
    // The processor got the first one, and its message about it has not come. It comes, and that changes nothing.
    let p = await paid(), x = "c-119a"; await seen(p, "r", 200); assert.deepEqual(await p.presses(), { state: "partially_refunded" }); await seen(p, x);
    const held = [[x, 300, "waits", null, null]], stands = async () => [await asked(p), await byItself(p), await offer(p), await owes(p)], further = [[["r", 200]], held, 300];
    for (let day = 0; day < 3; day++) { await later(p, 25); await tick(); assert.deepEqual((await stands()).slice(0, 3), further, "accepted, without an end"); }
    await w.deliver(other); assert.deepEqual(await booked(p), [200]); for (let day = 0; day < 3; day++) { await passes(p, 25); assert.deepEqual([await stands(), await listed(p)], [[...further, 300], null], "in the books"); }
    await p.presses(); await w.deliver(other); assert.deepEqual([await refunds(p), await owes(p), await listed(p), await byItself(p)], [[["r", 200], [x, 300]], 0, null, []], "its payer takes it");
    // The processor never got it, and nobody can ask there for refunds.
    p = await paid(); x = "c-119b"; held[0]![0] = x; await seen(p, "r", 200); w.loseReply("refundPayment", "before"); await assert.rejects(p.presses(await w.worker()), WorkerGone); await seen(p, x);
    w.refuse({ method: "findRefund", answer: silent });
    try { for (let day = 0; day < 3; day++) { await passes(p, 25); assert.deepEqual([await stands(), await refunds(p)], [[...further, 300], []], "without an answer"); } } finally { w.refuse(null); }
    await passes(p, 2); for (let day = 0; day < 3; day++) await passes(p, 25); assert.deepEqual([await stands(), await refunds(p)], [[...further, 300], [["r", 200]]], "the first one went, and this one waits for its payer");
    // The processor refused it for good, so support has to send that money first.
    p = await paid(); x = "c-119c"; held[0]![0] = x; await refused(p, "r", 200); await seen(p, x);
    for (let day = 0; day < 3; day++) { await passes(p, 25); assert.deepEqual([await stands(), await refunds(p), await reasons(p)], [[...further, 500], [], "refund_refused"], "support has to send the first one"); }
    assert.equal((await byHand(p, 200, "CASE-119", "r")).owed, 0); await passes(p, 1.5); assert.deepEqual([await states(p), await reasons(p)], [[["r", "refused", 0, null], [x, "held", 300, "new"]], "credit_held"], "and then what this one is");
    await ownMoney(p, x, "CASE-119"); await passes(p, 25); assert.deepEqual([await refunds(p), await owes(p), await listed(p)], [[[x, 300]], 0, null]);
    // The first one went by itself. Then the carrier corrects it and states it under another name, or it credits as much for something else. Nobody takes it, so support is asked after its week, or takes it over before that.
    for (const [end, soon] of [["the same money", false], ["the same money", true], ["further money", false], ["further money", true]] as const) {
      p = await paid(); x = "x"; await seen(p, "r"); await passes(p, 25); assert.deepEqual(await refunds(p), [["r", 300]]); p.credit(x); await passes(p, 25); const had = [["asked", "waits"], null, [["r", 300]]], what = `${end}, ${soon ? "and support does not wait" : "after its week"}`;
      if (soon) { await passes(p, 25); assert.deepEqual([await waits(p), await takesOver(p, x, "CASE-119")], [had, 300], what); } else await aWeek(p, what, had);
      assert.deepEqual([await states(p), await waits(p), await offer(p)], [[["r", "done", 0, null], [x, "held", 300, "new"]], [["asked", soon ? "taken" : "stuck"], "credit_held", [["r", 300]]], null], what);
      if (end === "the same money") assert.equal((await same(p, x, "r", "CASE-119")).owed, 0); else { await ownMoney(p, x, "CASE-119"); await passes(p, 23); assert.deepEqual(await refunds(p), [["r", 300]], what); }
      for (let day = 0; day < 3; day++) await passes(p, day ? 25 : 1.5); assert.deepEqual([await refunds(p), await owes(p), await listed(p), await offer(p)], [end === "the same money" ? [["r", 300]] : [["r", 300], [x, 300]], 0, null, null], what);
    }
  });

  it("K120 while the payer's bank decides nothing goes back and nobody is asked, a won dispute stops nothing, and after a lost one support has to say something first", async () => {
    for (const end of ["won", "lost"] as const) {
      const p = await paid(), x = await seen(p, `c-120-${end}`); await later(p, 20); await bankSays(p, "under_review", 0);
      for (let day = 0; day < 12; day++) await passes(p, 25);
      assert.deepEqual([await asked(p), await refunds(p), await byItself(p), await states(p), await reasons(p), await owes(p), await offer(p)], [[], [], [[x, 300, "waits", null, null]], [], null, 300, null], "for days: it is no question");
      await bankSays(p, end, 1, end === "lost" ? 500 : 1200); for (let day = 0; day < 3; day++) await passes(p, 25);
      if (end === "won") assert.deepEqual([await refunds(p), await booked(p), await owes(p), await listed(p)], [[[x, 300]], [300], 0, null]);
      else assert.deepEqual([await refunds(p), await states(p), await reasons(p), await byItself(p), await offer(p)], [[], [[x, "held", 300, "back"]], "credit_held", [], null], "the bank may have returned that money");
    }
    // The bank asks after it was put on record by itself and before it is sent.
    const p = await paid(), x = await seen(p, "c-120-sent"); await later(p, 25); await tick(); assert.deepEqual(await asked(p), [[x, 300]]); await bankSays(p, "under_review", 0);
    for (let day = 0; day < 3; day++) await passes(p, 25); assert.deepEqual(await refunds(p), []);
    await bankSays(p, "won", 1); await passes(p, 2); assert.deepEqual([await refunds(p), await owes(p)], [[[x, 300]], 0]);
    // The bank asks while the server reads the payment. What it read then goes nowhere, and is no question either.
    const l = await paid(), v = await seen(l, "c-120-while"); await later(l, 25); const held = w.stall("getPaymentIntent"), look = other.call("credits"); await held.arrived; await bankSays(l, "under_review", 0); held.release();
    assert.equal((await look).asked, 0); assert.deepEqual([await states(l), await byItself(l), await asked(l)], [[], [[v, 300, "waits", null, null]], []], "the bank asked meanwhile");
    await bankSays(l, "won", 1); await passes(l, 25); assert.deepEqual([await refunds(l), await owes(l)], [[[v, 300]], 0]);
    // The bank took a part of it, and the carrier credits something after that. Nobody else would ever hear of it, so it is read, and support is asked.
    const asks = async (q: Paid) => [await states(q), await reasons(q), await owes(q), await asked(q), await refunds(q), await offer(q), await byItself(q)], question = (y: string) => [[[y, "held", 300, "back"]], "credit_held", 300, [], [], null, []];
    const q = await paid(); await bankSays(q, "lost", 0, 500); const y = q.credit("c-120-late"); for (let day = 0; day < 3; day++) await passes(q, 25);
    assert.deepEqual(await asks(q), question(y), "after a lost dispute"); assert.deepEqual(await byHand(q, 300, "CASE-148", y), { error: "unclear" }, "what the bank took may be this money, so support has to say that first");
    await ownMoney(q, y, "CASE-148"); assert.deepEqual([await states(q), await reasons(q), await offer(q)], [[[y, "short", 300, null]], "credit_short", null], "its payer cannot get it any more"); assert.equal((await byHand(q, 300, "CASE-148", y)).owed, 0);
    for (let day = 0; day < 3; day++) await passes(q, 25); assert.deepEqual([await states(q), await refunds(q), await owes(q), await listed(q), await offer(q)], [[[y, "by_hand", 0, null]], [], 0, null, null], "read again every day, and that changes nothing");
    // The same while the bank decides about another part, and after it took that too.
    const o = await paid(); await bankSays(o, "lost", 0, 500); await bankSays(o, "under_review", 0, 200, 2); const z = o.credit("c-120-two"); for (let day = 0; day < 3; day++) await passes(o, 25);
    assert.deepEqual([await states(o), await owes(o), await byItself(o)], [[], 0, []], "the carrier is not read while the bank decides"); await bankSays(o, "lost", 1, 200, 2); await passes(o, 25); assert.deepEqual(await asks(o), question(z), "both are lost");
  });

  it("K121 a second credit before the first one went makes both a question, also in the last moment", async () => {
    for (const [when, hours] of [["within the day", 10], ["just before it would go", 25]] as const) {
      const p = await paid(), one = await seen(p, "c-1"), two = "c-2"; await later(p, hours); p.credit(two, 400);
      for (let day = 0; day < 3; day++) await passes(p, day ? 25 : 1.5);
      assert.deepEqual([await refunds(p), await states(p), await reasons(p), await owes(p), await offer(p)], [[], [[one, "held", 300, "new"], [two, "held", 400, "new"]], "credit_held", 700, null], when);
      // Each is money of its own. The carrier does not state the first one any more, so support sends that. The second one waits until they did.
      await ownMoney(p, one, "CASE-121"); await ownMoney(p, two, "CASE-121"); for (let day = 0; day < 2; day++) await passes(p, 25);
      assert.deepEqual([await refunds(p), await states(p), await byItself(p), await reasons(p), await offer(p)], [[], [[one, "short", 300, null], [two, "offered", 400, null]], [[two, 400, "waits", null, null]], "credit_short", 400], when);
      assert.equal((await byHand(p, 300, "CASE-121", one)).owed, 400); await passes(p, 1.5);
      assert.deepEqual([await refunds(p), await owes(p), await listed(p)], [[[two, 400]], 0, null], when);
    }
  });

  it("K122 what support called money of its own goes back a day after that answer, not before, and not while the payment has an open case or support has something to say or to send about anything else of it", async () => {
    const p = await paid(), x = "c-122"; await refused(p, "r", 200); await closes(p, "CASE-122", 200); assert.equal((await byHand(p, 200, "CASE-122", "r")).owed, 0);
    p.credit(x); await passes(p, 1); assert.deepEqual([await states(p), await offer(p)], [[["r", "refused", 0, null], [x, "held", 300, "new"]], null]); for (let day = 0; day < 3; day++) await passes(p, 25);
    await ownMoney(p, x, "CASE-122"); assert.deepEqual([await byItself(p), await offer(p)], [[[x, 300, "waits", 24, null]], 300], "its payer can take it from then on");
    await passes(p, 23); assert.deepEqual([await refunds(p), await byItself(p)], [[], [[x, 300, "waits", 1, null]]], "it is old, but the answer is not");
    await passes(p, 1.5); assert.deepEqual([await refunds(p), await booked(p), await owes(p), await listed(p)], [[[x, 300]], [300], 0, null]);
    // The same money went back twice for another refund, and nobody has closed the case for that.
    const q = await paid(), y = "c-122b"; await taken(q, "r", 200); assert.ok((await byHand(q, 200, "CASE-123", "r", { already_sent: true })).entry); assert.equal(await reasons(q), "returned_twice");
    q.credit(y); await passes(q, 1); await ownMoney(q, y, "CASE-123"); for (let day = 0; day < 3; day++) await passes(q, 25);
    assert.deepEqual([(await refunds(q)).length, await byItself(q), await reasons(q), await offer(q)], [1, [[y, 300, "waits", null, null]], "returned_twice", 300], "an open case");
    await closes(q, "CASE-123"); await passes(q, 25); assert.deepEqual([(await refunds(q)).length, await states(q)], [1, [["r", "done", 0, null], [y, "held", 300, "new"]]], "closing it asks once more");
    await ownMoney(q, y, "CASE-123"); await passes(q, 23); assert.equal((await refunds(q)).length, 1); await passes(q, 1.5); assert.deepEqual([(await refunds(q))[1], await owes(q), await listed(q)], [[y, 300], 0, null]);
    // The carrier credits a, as much as was charged, and then b as well. Support closes the case for both and calls a money of its own. So no case is open. But nobody has said what b is, or a case has it, so a does not go by itself.
    const C = "CASE-176"; for (const has of [false, true]) {
      const why = has ? "a case has b" : "b is a question", stands = (from: number | null) => [["a", 700, "waits", from, null], ...has ? [["b", 300, "taken", null, C]] : []];
      const both = async () => {
        const o = await paid("ben", { ben: 700 }); await seen(o, "a", 700); o.credit("b"); await o.opens(); await closes(o, C); if (has) assert.equal(await takesOver(o, "b", C), 300, why);
        await ownMoney(o, "a", C); assert.equal(await offer(o), null, "the carrier states b"); o.credit("a", 700); assert.equal(await offer(o), 700, "it states a again");
        for (let day = 0; day < 2; day++) { await passes(o, 25); assert.deepEqual([await byItself(o), await states(o), await reasons(o), await asked(o), await offer(o)], [stands(null), [["a", "offered", 700, null], ["b", "held", 300, "new"]], "credit_held", [], 700], why); } return o;
      };
      // It turns out to be the same money. That answer about a is older than a day.
      let o = await both(); assert.equal((await same(o, "b", "a", C)).owed, 700, why); assert.deepEqual(await byItself(o), stands(-26).slice(0, 1), why); await passes(o, 1.5); await settled(o, [["a", 700]], `${why}, and it is the same money`, 700);
      // Its payer takes a, but not beside the money that a case may have sent for b.
      o = await both(); if (!has) { await o.presses(); await w.deliver(other); await settled(o, [["a", 700]], `${why}, and its payer takes a`, 700); continue; }
      const had = await kept(o); assert.deepEqual([await o.presses(), await kept(o)], [null, had], `${why}, and its payer asks for a`);
      assert.equal((await byHand(o, 300, C, "b")).owed, 400, why); assert.equal((await byHand(o, 400, C, "a")).owed, 0, why); await settled(o, [], `${why}, and sends it`, 700);
    }
    // b is money of its own as well, or the processor refused another refund. As far as something is left for that beside a, support sends it first. The rest can never go back, so nobody has to do anything about it, and a goes after its day.
    const andB = async (o: Paid, closed = false) => { await seen(o, "a", 700); o.credit("b"); await o.opens(); if (closed) await closes(o, C); await ownMoney(o, "b", C); await ownMoney(o, "a", C); o.credit("a", 700); };
    for (const [why, charged, first, make] of [["b is money of its own", 700, 0, andB], ["b is money of its own, and a case was closed", 700, 0, (o) => andB(o, true)], ["100 are left for b", 800, 100, andB],
      ["the processor refused r", 700, 0, async (o) => { await refused(o, "r", 200); await seen(o, "a", 700); for (const hours of [25, 24 * 8, 1]) await passes(o, hours); await ownMoney(o, "a", C); }]] as [string, number, number, (o: Paid) => Promise<unknown>][]) {
      const o = await paid("ben", { ben: charged }); await make(o); assert.equal(await offer(o), 700, why); const stands = async () => [await byItself(o), await reasons(o), await refunds(o)];
      if (first) { assert.deepEqual(await stands(), [[["a", 700, "waits", null, null]], "credit_short", []], why); assert.equal((await byHand(o, first, C, "b")).owed, 700, why); }
      assert.deepEqual(await stands(), [[["a", 700, "waits", 24, null]], "", []], why); await passes(o, 23); assert.deepEqual(await stands(), [[["a", 700, "waits", 1, null]], "", []], why); await passes(o, 1.5); await settled(o, [["a", 700]], why, charged);
    }
    // The day of a begins with the answer about a, and not with a later one about another credit.
    const late = await paid(); await seen(late, "b"); late.credit("a", 700); await late.opens(); await ownMoney(late, "a", C); await later(late, 10); await ownMoney(late, "b", C); assert.equal((await byHand(late, 300, C, "b")).owed, 700);
    assert.deepEqual(await byItself(late), [["a", 700, "waits", 14, null]]); await passes(late, 15); await settled(late, [["a", 700]], "ten hours between the answers", 1000);
    // Support closed the case and sent nothing for r. As long as that is owed by hand, a does not go by itself, however old the answer about it is.
    const behind = await paid(), its = async (p: Paid, credit = "a") => (await byItself(p)).filter((c: unknown[]) => c[0] === credit); await refused(behind, "r", 200); await closes(behind, C); behind.credit("a", 700); await behind.opens(); await ownMoney(behind, "a", C); assert.equal(await offer(behind), 700);
    for (let day = 0; day < 2; day++) { await passes(behind, 25); assert.deepEqual([await its(behind), await refunds(behind)], [[["a", 700, "waits", null, null]], []], "support has to send 200 for r"); }
    assert.equal((await byHand(behind, 200, C, "r")).owed, 700); await passes(behind, 1.5); await settled(behind, [["a", 700]], "r is on record as sent", 900);
    // Its payer asked for x, and that is on its way. The carrier states a again, so a is offered beside it. It waits until x is in the books.
    const beside = await paid(); await seen(beside, "x", 100); beside.credit("a", 700); await beside.opens(); for (const credit of ["a", "x"]) await ownMoney(beside, credit, C); beside.credit("x", 100); assert.equal(await offer(beside), 100);
    w.loseReply("refundPayment", "before"); await assert.rejects(beside.presses(await w.worker()), WorkerGone); beside.credit("a", 700); assert.equal(await offer(beside), 700);
    assert.deepEqual([(await states(beside)).find(([credit]: unknown[]) => credit === "x")[1], await its(beside)], ["asked", [["a", 700, "waits", null, null]]], "the processor never got x");
    await later(beside, 1 / 20); await tick(); assert.deepEqual([(await states(beside)).find(([credit]: unknown[]) => credit === "x")[1], await refunds(beside), await its(beside)], ["accepted", [["x", 100]], [["a", 700, "waits", null, null]]], "the processor has x");
    await w.deliver(other); assert.deepEqual(await its(beside), [["a", 700, "waits", 24, null]], "x is in the books"); await passes(beside, 25); await settled(beside, [["x", 100], ["a", 700]], "one after the other", 800);
    // Money goes back on the processor's website, so support has to say again what a is, and then the processor takes that money back. When what they said last does not count any more, the day of a is the one of the answer before.
    for (const [why, speaks] of Object.entries<(p: Paid) => Promise<unknown>>({
      "it was that money": async (p) => { assert.ok((await same(p, "a", null, C)).entry); await showsOnly(p, 0); },
      "it was money of its own once more, and that was wrong": async (p) => { const { entry } = await byHand(p, 0, C, "a"); assert.ok(entry); await showsOnly(p, 0); await corrects(entry, C); assert.equal(await reasons(p), "refund_undone"); assert.ok((await byHand(p, 300, C, null)).entry, "support sends what the processor took back"); } })) {
      const p = await paid(); await refused(p, "r", 200); await closes(p, C, 200); assert.equal((await byHand(p, 200, C, "r")).owed, 0); p.credit("a"); await p.opens(); await ownMoney(p, "a", C); assert.deepEqual(await its(p), [["a", 300, "waits", 24, null]], why);
      await later(p, 10); await onItsSite(p, 300); await w.deliver(other); assert.deepEqual((await states(p)).find(([credit]: unknown[]) => credit === "a"), ["a", "held", 300, "back"], why); await speaks(p);
      assert.equal(await offer(p), 300, why); assert.deepEqual([await its(p), await reasons(p)], [[["a", 300, "waits", 14, null]], ""], `${why}: support has nothing to do`);
    }
  });

  it("K123 support takes a credit over: neither its payer nor the server gets it any more, and it goes back once, by hand or, as money of its own, as before", async () => {
    // The carrier cannot be read any more, so nobody is offered it. Support takes it over, sends the money and records that.
    const p = await paid(), x = await seen(p, "c-123"), back = carrierAway();
    try {
      assert.deepEqual([await offer(p), await owes(p), await listed(p)], [null, 300, null], "nobody can do anything about it");
      assert.deepEqual(await takesOver(p, x, "CASE-124"), 300);
      assert.deepEqual([await states(p), await byItself(p), await reasons(p), await owes(p)], [[[x, "held", 300, "new"]], [[x, 300, "taken", null, "CASE-124"]], "credit_held", 300]);
      assert.equal((await byHand(p, 300, "CASE-124", x)).owed, 0); assert.deepEqual([await owes(p), await listed(p), await byItself(p)], [0, null, []], "its case has said what became of it");
    } finally { back(); }
    for (let day = 0; day < 9; day++) await passes(p, 25);
    assert.deepEqual([await asked(p), await refunds(p), await offer(p), await p.presses(), await owes(p), await listed(p)], [[], [], null, null, 0, null], "the carrier is back and states it still");
    // Nothing had been sent by hand after all.
    const q = await paid(), y = await seen(q, "c-123b"); await takesOver(q, y, "CASE-125"); for (let day = 0; day < 3; day++) await passes(q, 25);
    assert.deepEqual([await refunds(q), await offer(q), await q.presses(), await byItself(q)], [[], null, null, [[y, 300, "taken", null, "CASE-125"]]], "it is support's for as long as they need");
    await ownMoney(q, y, "CASE-125"); assert.deepEqual([await offer(q), await byItself(q), await reasons(q)], [300, [[y, 300, "waits", 24, null]], ""]);
    await passes(q, 23); assert.deepEqual(await refunds(q), []); await passes(q, 1.5); assert.deepEqual([await refunds(q), await booked(q), await owes(q), await listed(q)], [[[y, 300]], [300], 0, null]);
    // The same, and its payer is faster than the day.
    const r = await paid(), z = await seen(r, "c-123c"); await takesOver(r, z, "CASE-126"); await ownMoney(r, z, "CASE-126"); await r.presses(); await w.deliver(other); await passes(r, 25);
    assert.deepEqual([await refunds(r), await booked(r), await owes(r), await byItself(r)], [[[z, 300]], [300], 0, []]);
  });

  it("K124 what cannot be taken over is refused with the reason, and nothing changes: their own payment, a second case, an unknown credit, one that is on its way or went back, and any while the bank decides", async () => {
    const p = await paid(), x = await seen(p, "c-124");
    await refuses(p, { error: "own_payment" }, "their own payment", () => takesOver(p, x, "CASE-127", w.id.ben));
    for (const ref of ["", "abc", "-case", "CASE 127", "x".repeat(129)]) await refuses(p, { error: "invalid" }, `the case ${ref.slice(0, 10)}`, () => takesOver(p, x, ref));
    await refuses(p, { error: "conflict" }, "nobody credited that", () => takesOver(p, "c-125", "CASE-127"));
    assert.deepEqual(await w.one("SELECT public.trail_fare_operator_take_over($1,$2,'c-125','abc')", [w.id.admin, p.id]), { error: "invalid" }, "the database looks at the case first");
    assert.deepEqual(await other.call("takeOver", w.id.admin, randomUUID(), { case: "CASE-127", credit: x }), { error: "not_found" });
    await bankSays(p, "under_review", 0); await refuses(p, { error: "dispute_open" }, "nobody could record it while the bank decides", () => takesOver(p, x, "CASE-127")); await bankSays(p, "won", 1);
    assert.deepEqual(await takesOver(p, x, "CASE-127"), 300); const had = await states(p);
    assert.deepEqual([await takesOver(p, x, "CASE-127"), await states(p), await byItself(p)], [300, had, [[x, 300, "taken", null, "CASE-127"]]], "once more under the same case");
    await refuses(p, { error: "other_case", case: "CASE-127" }, "two cases that both send the money", () => takesOver(p, x, "CASE-128"));
    await refuses(p, { error: "own_payment" }, "still their own payment", () => takesOver(p, x, "CASE-127", w.id.ben));
    await refuses(p, { error: "own_payment" }, "they do not hear which case has it", () => takesOver(p, x, "CASE-128", w.id.ben));
    await refuses(p, { error: "own_payment" }, "nor when they put something on record", () => other.call("byHand", w.id.ben, p.id, { entry: randomUUID(), case: "CASE-128", amount_minor: 300, credit: x }));
    assert.equal((await byHand(p, 300, "CASE-127", x)).owed, 0); await refuses(p, { error: "conflict" }, "nothing has to go back for it any more", () => takesOver(p, x, "CASE-128"));
    // On its way, first as this one itself, then as another one. Then it went back.
    const q = await paid(), y = await seen(q, "c-124b"); await later(q, 25); await other.call("credits");
    await refuses(q, { error: "refund_waiting" }, "asked for by itself and not sent yet", () => takesOver(q, y, "CASE-129"));
    await later(q, 1 / 60); await tick(); await refuses(q, { error: "refund_waiting" }, "the processor has it", () => takesOver(q, y, "CASE-129"));
    const z = await seen(q, "c-124c"); await refuses(q, { error: "refund_waiting" }, "nobody could record it beside another one that is on its way", () => takesOver(q, z, "CASE-129"));
    await w.deliver(other); await refuses(q, { error: "conflict" }, "it went back", () => takesOver(q, y, "CASE-129")); assert.deepEqual(await takesOver(q, z, "CASE-129"), 300);
    // One that is a question already gets the case, so that nobody else takes it, and stays the question that it is.
    const r = await paid(), one = await seen(r, "c-124d"); r.credit("c-124e", 200); await passes(r, 1); const asks = await states(r);
    assert.deepEqual([await takesOver(r, one, "CASE-130"), await takesOver(r, one, "CASE-131"), await states(r), await byItself(r)], [300, { error: "other_case", case: "CASE-130" }, asks, [[one, 300, "taken", null, "CASE-130"]]]);
  });

  it("K125 support takes it over at the moment at which its payer asks for it, it goes back by itself or another case takes it over: whoever is first gets it, and the money goes back once", async () => {
    /** What the processor says would wait for the payment as well, before the take-over. */
    const alone = (p: Paid, credit: string, ref: string, by = other) => unread(() => takesOver(p, credit, ref, w.id.admin, by));
    for (const against of ["payer", "server"] as const) for (const first of ["support", against, "support", against]) {
      const p = await paid(), x = await seen(p, `c-125-${made}`), what = `support and the ${against}, and ${first === "support" ? "support" : `the ${against}`} was first`; await later(p, 25);
      const goes: Promise<unknown> = against === "payer" ? p.presses(other) : other.call("credits"), held = carrierStalls(); goes.catch(() => {}); await held.arrived;
      const goesOn = () => { held.release(); return goes; }, takes = () => alone(p, x, "CASE-132", worker);
      const said = first === "support" ? (await together(p, takes, goesOn))[0] : (await together(p, goesOn, takes))[1];
      await w.deliver(other); await passes(p, 1); await passes(p, 25);
      if (first !== "support") { assert.deepEqual([said, await refunds(p), await owes(p), await listed(p)], [{ error: "refund_waiting" }, [[x, 300]], 0, null], what); continue; }
      assert.deepEqual([said, await asked(p), await refunds(p), await owes(p), await reasons(p)], [300, [], [], 300, "credit_held"], what);
      assert.equal((await byHand(p, 300, "CASE-132", x)).owed, 0); await passes(p, 25); assert.deepEqual([await refunds(p), await owes(p), await listed(p)], [[], 0, null], what);
    }
    for (const [first, second] of [["CASE-132", "CASE-154"], ["CASE-154", "CASE-132"]] as const) {
      const p = await paid(), x = await seen(p, `c-125-${made}`);
      assert.deepEqual(await together(p, () => alone(p, x, first, worker), () => alone(p, x, second)), [300, { error: "other_case", case: first }]); assert.deepEqual(await byItself(p), [[x, 300, "taken", null, first]]);
    }
    // 700 and 700 of 1200. Its payer can take y at the moment at which support takes x over: y goes back, and x waits for that.
    for (const first of ["support", "payer"] as const) {
      const p = await paid(); await seen(p, "x", 700); p.credit("y", 700); await p.opens(); await ownMoney(p, "y", "CASE-132"); const presses = p.presses(other), held = carrierStalls(); presses.catch(() => {}); await held.arrived;
      const goesOn = () => { held.release(); return presses; }, takes = () => alone(p, "x", "CASE-132", worker), said = first === "support" ? (await together(p, takes, goesOn))[0] : (await together(p, goesOn, takes))[1];
      assert.deepEqual([said, await refunds(p)], [{ error: first === "support" ? "too_much" : "refund_waiting" }, [["y", 700]]], first); await w.deliver(other); assert.equal(await takesOver(p, "x", "CASE-132"), 500); assert.equal((await byHand(p, 500, "CASE-132", "x")).owed, 0);
    }
    // Support has x. y had been called the same money, and that was wrong, so its payer is offered it. They press while support gives x back.
    for (const first of ["support", "payer"] as const) {
      const p = await paid(); await seen(p, "x", 700); p.credit("y", 700); await p.opens(); await ownMoney(p, "y", "CASE-132"); const { entry } = await same(p, "y", "x", "CASE-132"); assert.equal(await takesOver(p, "x", "CASE-132"), 700); await corrects(entry, "CASE-132");
      const presses = p.presses(other), held = carrierStalls(); presses.catch(() => {}); await held.arrived; const goesOn = () => { held.release(); return presses; }, gives = () => worker.call("byHand", w.id.admin, p.id, { entry: randomUUID(), case: "CASE-132", amount_minor: 0, credit: "x" });
      const [one, two] = first === "support" ? await together(p, gives, goesOn) : (await together(p, goesOn, gives)).reverse(); assert.ok(one.entry, "x is money of its own"); assert.deepEqual([two === null, await refunds(p)], first === "support" ? [false, [["y", 700]]] : [true, []], first);
      if (two === null) await p.presses(); await w.deliver(other); assert.deepEqual([await refunds(p), await states(p), await owes(p)], [[["y", 700]], [["x", "short", 700, null], ["y", "done", 0, null]], 500]); assert.equal((await byHand(p, 500, "CASE-132", "x")).owed, 0);
    }
  });

  it("K126 what is still there a week after its day is tried once more and is then on support's list, not earlier, and it can still go back once", async () => {
    const stuck = (x: string) => [[[x, "held", 300, "new"]], [[x, 300, "stuck", null, null]], "credit_held"];
    // Nobody can read the carrier.
    const p = await paid(), x = await seen(p, "c-126"); let back = carrierAway(); await aWeek(p, "the carrier is away");
    assert.deepEqual([await states(p), await byItself(p), await reasons(p)], stuck(x)); back(); for (let day = 0; day < 3; day++) await passes(p, 25);
    assert.deepEqual([await states(p), await byItself(p), await reasons(p), await refunds(p), await offer(p), await owes(p)], [...stuck(x), [], null, 300], "the carrier is back, and support has the word");
    await ownMoney(p, x, "CASE-133"); await passes(p, 23); assert.deepEqual(await refunds(p), []); await passes(p, 1.5); assert.deepEqual([await refunds(p), await owes(p), await listed(p), await byItself(p)], [[[x, 300]], 0, null, [[x, 300, "asked", null, null]]]);
    // Nobody can read the processor. Support takes it over and sends it.
    const q = await paid(), y = await seen(q, "c-126b"); w.refuse({ method: "getPaymentIntent", answer: silent }); try { await aWeek(q, "the processor is away"); } finally { w.refuse(null); }
    assert.deepEqual([await states(q), await byItself(q), await reasons(q)], stuck(y)); assert.deepEqual(await takesOver(q, y, "CASE-134"), 300); assert.deepEqual(await byItself(q), [[y, 300, "taken", null, "CASE-134"]]);
    assert.equal((await byHand(q, 300, "CASE-134", y)).owed, 0); await passes(q, 25); assert.deepEqual([await refunds(q), await owes(q), await listed(q), await byItself(q)], [[], 0, null, []]);
    // It cannot go by itself any more, and nobody can read the carrier, so nobody else would hear of it.
    const cannot: Record<string, (p: Paid, z: string) => Promise<unknown>> = {
      "support recorded something meanwhile": async (r, z) => { await seen(r, z); assert.ok((await byHand(r, 200, "CASE-135", null)).entry); },
      "a case was closed meanwhile": async (r, z) => { await refused(r, "r", 200); await seen(r, z); await closes(r, "CASE-136", 200); assert.equal((await byHand(r, 200, "CASE-136", "r")).owed, 0); } };
    for (const [why, make] of Object.entries(cannot)) {
      const r = await paid(), z = `c-126-${made}`; await make(r, z); back = carrierAway();
      try { assert.deepEqual(await byItself(r), [[z, 300, "waits", null, null]], why); await aWeek(r, why); assert.deepEqual([(await states(r)).at(-1), await byItself(r), await reasons(r)], [[z, "held", 300, "new"], ...stuck(z).slice(1)], why); } finally { back(); }
    }
    // The server was off from the first try until long after the week. It is tried once more then: it goes back if the carrier can be read by now, and is a question an hour later if not.
    for (const readable of [true, false]) {
      const o = await paid(), v = await seen(o, `c-126-${readable}`); back = carrierAway(); await passes(o, 25); assert.deepEqual(await waits(o), [["waits"], null, []]); if (readable) back();
      try {
        await later(o, 24 * 20); await tick(); assert.deepEqual([await asked(o), ...await waits(o)], readable ? [[[v, 300]], ["asked"], null, []] : [[], ["waits"], null, []], "the server is back");
        await passes(o, 1); assert.deepEqual(await waits(o), readable ? [["asked"], null, [[v, 300]]] : [["stuck"], "credit_held", []], "an hour later");
      } finally { if (!readable) back(); }
    }
  });

  it("K127 the week begins with the first look after its day, so what is old already goes back at once, and it does not run while the bank decides or while support has something else to settle", async () => {
    // Installed on a payment whose credit is a month old. The carrier can be read, or it cannot, and then there is a week from now on.
    const p = await paid(), x = await seen(p, "c-127"); await later(p, 24 * 30); await tick(); assert.deepEqual([await asked(p), await listed(p)], [[[x, 300]], null]); await passes(p, 1 / 30); assert.deepEqual([await refunds(p), await owes(p)], [[[x, 300]], 0]);
    const q = await paid(), y = await seen(q, "c-127b"); await later(q, 24 * 30); let back = carrierAway();
    try {
      await tick(); for (let day = 0; day < 6; day++) await passes(q, 25); assert.deepEqual([(await byItself(q))[0][2], await reasons(q)], ["waits", null], "a month old, and tried for six days");
      // The bank decides for ten days. After that there is a whole week again.
      await bankSays(q, "under_review", 0); for (let day = 0; day < 10; day++) await passes(q, 25); assert.deepEqual([await byItself(q), await reasons(q)], [[[y, 300, "waits", null, null]], null], "while the bank decides");
      await bankSays(q, "won", 1); await tick(); await passes(q, 1.5); for (let day = 0; day < 6; day++) await passes(q, 25); assert.deepEqual([(await byItself(q))[0][2], await reasons(q)], ["waits", null], "six days after that");
      await passes(q, 25); assert.deepEqual([(await byItself(q))[0][2], await reasons(q)], ["waits", null], "tried once more"); await passes(q, 1); assert.deepEqual([(await byItself(q))[0][2], await reasons(q)], ["stuck", "credit_held"]);
    } finally { back(); }
    // It was tried for a week and once more, and in that hour support called it money of its own. What was tried before that answer does not count: there is a day again, and then a whole week.
    const r = await paid(), z = await seen(r, "c-127c"); back = carrierAway();
    try {
      for (let day = 0; day < 8; day++) await passes(r, 25); assert.deepEqual([(await byItself(r))[0][2], await reasons(r)], ["waits", null], "tried once more"); await takesOver(r, z, "CASE-137"); await ownMoney(r, z, "CASE-137");
      await passes(r, 25); for (let day = 0; day < 6; day++) await passes(r, 25); assert.deepEqual([(await byItself(r))[0][2], await reasons(r)], ["waits", ""], "for six days");
      await passes(r, 25); assert.deepEqual([(await byItself(r))[0][2], await reasons(r)], ["waits", ""], "tried once more after this week too");
      await passes(r, 1); assert.deepEqual([await states(r), await byItself(r), await reasons(r)], [[[z, "held", 300, "new"]], [[z, 300, "stuck", null, null]], "credit_held"], "a question once more");
    } finally { back(); }
    // The same while the payment has an open case. That is on their list anyway, and closing it asks about this one too.
    const o = await paid(), last = "c-127d"; await taken(o, "r", 200); assert.ok((await byHand(o, 200, "CASE-138", "r", { already_sent: true })).entry); o.credit(last); await passes(o, 1); await ownMoney(o, last, "CASE-138"); back = carrierAway();
    try { for (let day = 0; day < 12; day++) await passes(o, 25); assert.deepEqual([(await states(o)).at(-1), await byItself(o), await reasons(o)], [[last, "offered", 300, null], [[last, 300, "waits", null, null]], "returned_twice"]); } finally { back(); }
  });

  it("K128 the account of its payer is gone, or its deletion has begun, when the carrier credits something: it goes back all the same, and a deletion that waited for one can go on", async () => {
    await ownClone();
    // 4411 stops a deletion while money of a payment is owed. A database without it only has the rest.
    const stops = await w.one<boolean>("SELECT to_regprocedure('public.account_trail_payment_needs_operator(uuid)') IS NOT NULL");
    const waits = (who: Person) => stops ? w.one<boolean>("SELECT public.account_trail_payment_needs_operator($1)", [w.id[who]]) : null, yes = stops || null, no = stops ? false : null;
    const requests = (who: Person) => w.all("INSERT INTO public.user_deletion_requests(user_id,status) VALUES($1,'pending')", [w.id[who]]);
    const begins = (who: Person) => w.all("UPDATE public.user_deletion_requests SET status='executing',execution_token=gen_random_uuid(),execution_started_at=now(),execution_lease_expires_at=now()+interval '1 hour' WHERE user_id=$1 RETURNING status", [w.id[who]]);
    // The credit came first, so the deletion waits for it, and nobody has to do anything.
    const early = await paid("cam"), one = await seen(early, "c-128"); await requests("cam"); assert.equal(await waits("cam"), yes); if (stops) await assert.rejects(begins("cam"), /operator|settle/i);
    await passes(early, 25); assert.deepEqual([await refunds(early), await owes(early), await waits("cam"), (await begins("cam")).length], [[[one, 300]], 0, no, 1]);
    // The deletion was first. Ben was on somebody else's trip, and this trip and its plan were Ana's own.
    const theirs = [["cam", false], ["ben", true], ["ana", true]] as const, payments = new Map<Person, Paid>();
    for (const [who] of theirs) payments.set(who, await paid(who));
    for (const [who, gone] of theirs) {
      const p = payments.get(who)!, what = `${who}: ${gone ? "the account is gone" : "the deletion has begun"}`; assert.equal(await waits(who), no, what);
      if (gone) { await w.all("DELETE FROM auth.users WHERE id=$1", [w.id[who]]); assert.equal(await w.one("SELECT count(*)::int FROM public.profiles WHERE id=$1", [w.id[who]]), 0, what); }
      const x = p.credit(`c-128-${who}`); await later(p, 25); await tick(); assert.deepEqual([await owes(p), await waits(who), await refunds(p)], [300, yes, []], what);
      await passes(p, 23); assert.deepEqual(await refunds(p), [], what); await passes(p, 1.5);
      assert.deepEqual([await refunds(p), await booked(p), await owes(p), await waits(who), await listed(p)], [[[x, 300]], [300], 0, no, null], what);
    }
  });

  it("K142 its payer asked for a refund, and their account is gone before it has ended: it goes back once and is in the books, and when the processor does not return it, support has it on their list", async () => {
    await ownClone(); const C = "CASE-190";
    const dies = async (p: Paid, when: "before" | "after") => { w.loseReply("refundPayment", when); await assert.rejects(p.presses(await w.worker()), WorkerGone); };
    const back = [[["x", 300]], [300], 0, null] as unknown[], accepted = async (p: Paid) => assert.deepEqual(await p.presses(), { state: "partially_refunded" });
    // Where the refund is when the account goes, what happens after that, and how it stands then: what the processor returned, what is booked, what is owed and why support is asked.
    const cases: [string, (p: Paid) => Promise<unknown>, (p: Paid) => Promise<unknown>, unknown[]][] = [
      ["the processor never got it", (p) => dies(p, "before"), (p) => passes(p, 1), back],
      ["nobody heard the processor's answer", (p) => dies(p, "after"), (p) => passes(p, 1), back],
      ["the processor accepted it, and its message comes later", accepted, () => w.deliver(other), back],
      ["the processor never got it, and refuses it later", (p) => dies(p, "before"), (p) => refusing(() => passes(p, 1)), [[], [], 300, "refund_refused"]],
      ["it is in the books, and the processor takes it back later", async (p) => { await accepted(p); await w.deliver(other); }, (p) => fallsBack(p, "x", 0), [[["x", 300]], [300], 300, "refund_refused"]],
    ];
    for (let from = 0; from < cases.length; from += 3) {
      if (from) { await stop(); await start(); } const some = cases.slice(from, from + 3), who = ["cam", "ben", "ana"] as const, made: Paid[] = [];
      const stands = async (p: Paid) => [await refunds(p), await booked(p), await owes(p), await reasons(p)];
      const ends = async (p: Paid, [why, , after, want]: typeof cases[number], account: string) => {
        await after(p); assert.deepEqual(await stands(p), want, `${why}, ${account}`); for (let day = 0; day < 2; day++) await passes(p, 25); assert.deepEqual(await stands(p), want, `${why}, ${account}: two days later`);
        if (want[2]) { assert.equal((await byHand(p, 300, C, "x")).owed, 0, why); await passes(p, 25); assert.deepEqual([await owes(p), await listed(p)], [0, null], `${why}, ${account}, and support sends it`); }
      };
      // The same with an account that stays comes first, because it has to end in the same way.
      for (const [i, one] of some.entries()) { const p = await paid(who[i]!); await seen(p, "x"); await one[1](p); await ends(p, one, "with an account"); }
      for (const i of some.keys()) made.push(await paid(who[i]!));
      for (const [i, [, before]] of some.entries()) { await seen(made[i]!, "x"); await before(made[i]!); }
      for (const [i, [why]] of some.entries()) { await w.all("DELETE FROM auth.users WHERE id=$1", [w.id[who[i]!]]); assert.equal(await w.one("SELECT count(*)::int FROM public.profiles WHERE id=$1", [w.id[who[i]!]]), 0, why); }
      for (const [i, one] of some.entries()) await ends(made[i]!, one, "and the account is gone");
    }
  });

  it("K129 support finds the payments of a person by that person's id, those first of which money still has to go back, and one by the case that took a credit over: each once and fifty at most", async () => {
    const all = [await paid(), await paid(), await paid()], [a, b, c] = all as [Paid, Paid, Paid], cams = await paid("cam"), names = new Map(all.concat(cams).map((p, i) => [p.id, "abcd"[i]]));
    /** Which of these payments a word finds, in this order. */
    const finds = async (word: string) => (await other.call("find", word)).payments.map((x: any) => names.get(x.instruction)).filter(Boolean).join("");
    assert.deepEqual([await finds(w.id.ben), await finds(w.id.cam), await finds(randomUUID()), await finds(w.id.host), await finds(a.id)], ["cba", "d", "", "", "a"], "the newest first");
    await seen(a, "c-129a"); await seen(b, "c-129b"); assert.deepEqual([await finds(w.id.ben), await finds(` ${w.id.ben.toUpperCase()} `)], ["bac", "bac"]);
    assert.deepEqual(await takesOver(b, "c-129b", "CASE-139"), 300); assert.deepEqual([await finds("CASE-139"), await finds("CASE-13"), await finds("case-139")], ["b", "", ""], "exactly as written");
    assert.equal((await byHand(b, 300, "CASE-139", "c-129b")).owed, 0); assert.deepEqual([await finds("CASE-139"), await finds(w.id.ben)], ["b", "acb"], "also by the record of the same case, once");
    assert.equal((await other.call("find", w.id.ben)).payers, true, "the database can look for a person");
    // The person's id is an id like that of a payment, so both kinds are looked for. Nobody else may read any of it.
    const many = await w.session();
    try {
      await many.query("BEGIN"); const payer = randomUUID();
      await many.query("CREATE TEMP TABLE seed ON COMMIT DROP AS SELECT n,gen_random_uuid() AS id,gen_random_uuid() AS trip,gen_random_uuid() AS quote FROM generate_series(0,60) n"); // The newest one was never sent.
      await many.query("INSERT INTO public.trail_fare_bookings(issuer,booking,binding,quote_id,line_index,trip_id,invoice) SELECT 'many',id::text,'[]',quote,0,trip,jsonb_build_object('shares',jsonb_build_object($1::text,1200)) FROM seed", [payer]);
      await many.query(`INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at,capture_claimed_at,created_at,held_credits)
        SELECT id,gen_random_uuid(),trip,gen_random_uuid(),quote,0,$1,'many',id::text,id::text,'{"amount_minor":1200,"currency":"USD"}',0,CASE WHEN n>0 THEN now() END,CASE WHEN n>0 THEN now() END,now()-n*interval '1 hour',CASE WHEN n=60 THEN jsonb_build_object('x',jsonb_build_object('amount_minor',300,'at',now(),'open',true)) ELSE '{}' END FROM seed`, [payer]);
      await many.query("INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model) SELECT id,'many',id::text,'platform' FROM seed");
      await many.query("INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) SELECT id,now(),0,1200,1,0,'succeeded' FROM seed");
      const n = new Map((await many.query("SELECT id,n FROM seed")).rows.map((r) => [r.id, r.n])); await many.query("SET LOCAL ROLE service_role");
      const rows = (await many.query("SELECT public.trail_fare_operator_find_payer($1) AS r", [payer])).rows.map((r) => n.get(r.r.instruction));
      assert.deepEqual(rows, [60, ...Array.from({ length: 49 }, (_, i) => i + 1)], "the oldest one owes money, and then the newest ones that were sent");
    } finally { await many.query("ROLLBACK"); await many.end(); }
  });

  it("K130 the processor refuses it for good: it is on support's list like any other refund, and is not sent again", async () => {
    const p = await paid(), x = await seen(p, "c-130"); await later(p, 25); await tick(); await later(p, 1 / 60); await refusing(tick);
    const rests = [[], [[x, "refused", 300, null]], "refund_refused", [[x, 300, "asked", null, null]], 300, null];
    assert.deepEqual([await refunds(p), await states(p), await reasons(p), await byItself(p), await owes(p), await offer(p)], rests);
    const n = processor.now(); for (let day = 0; day < 3; day++) await passes(p, 25);
    assert.deepEqual([await refunds(p), await states(p), await reasons(p), await byItself(p), await owes(p), await offer(p)], rests); assert.deepEqual(await reached(p, n), [], "nothing about it is sent any more");
    assert.deepEqual(await takesOver(p, x, "CASE-140"), { error: "by_hand" }, "support has it already"); assert.equal((await byHand(p, 300, "CASE-140", x)).owed, 0); assert.deepEqual([await owes(p), await listed(p)], [0, null]);
    // It did not answer for a while. Then it is tried again.
    const q = await paid(), y = await seen(q, "c-130b"); await later(q, 25); await tick(); w.refuse({ method: "refundPayment", answer: silent }); try { for (let hour = 0; hour < 5; hour++) await passes(q, 1); } finally { w.refuse(null); }
    assert.deepEqual(await refunds(q), []); await passes(q, 2); assert.deepEqual([await refunds(q), await owes(q), await listed(q)], [[[y, 300]], 0, null]);
  });

  it("K131 only the server can call it, and it comes off without a trace in 4395 or in any row, and can be installed again", async () => {
    spent();
    const calls = ["trail_fare_due_looks(1)", "trail_fare_credit_by_itself(gen_random_uuid(),'{}')", "trail_fare_operator_take_over(gen_random_uuid(),gen_random_uuid(),'x','CASE-141')", "trail_fare_by_itself('{}')", "trail_fare_operator_find_payer('x')", "trail_fare_operator_sent(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'CASE-141',1)"];
    const inside = ["trail_fare_takeable(gen_random_uuid())", "trail_fare_taken(gen_random_uuid())", "trail_fare_taken_elsewhere(gen_random_uuid(),'CASE-141')", "trail_fare_beside(gen_random_uuid(),'x')", "trail_fare_asked_anew(gen_random_uuid(),'x')", "trail_fare_answer_for_taken()", "trail_fare_fits_beside()", "trail_fare_has_again()", "trail_fare_keep_taken()"];
    const somebody = await w.session();
    try {
      for (const [role, may] of [["anon", []], ["authenticated", []], ["service_role", calls]] as const) for (const call of [...calls, ...inside]) {
        await somebody.query(`BEGIN; SET LOCAL ROLE ${role}`);
        const said = await somebody.query(`SELECT public.${call}`).then(() => "ran", (why: Error) => why.message); await somebody.query("ROLLBACK");
        assert.match(said, (may as readonly string[]).includes(call) ? /^ran$/ : /^permission denied for function/, `${role} calls ${call}`);
      }
    } finally { await somebody.end(); }
    // One of every kind: taken over, stuck, asked for and not sent, gone back by itself, tried, one that its payer can take, and one that was taken over and is on record as sent.
    const [took, stuck, sends, went, tried, open, said] = [await paid(), await paid(), await paid(), await paid(), await paid(), await paid(), await paid()] as [Paid, Paid, Paid, Paid, Paid, Paid, Paid], all = [took, stuck, sends, went, tried, open, said], kind = ["taken", "stuck", "asked", "asked", "waits", "waits", ""];
    for (const p of all) await seen(p, `c-131-${all.indexOf(p)}`); for (const p of [took, said]) await takesOver(p, `c-131-${all.indexOf(p)}`, "CASE-141"); assert.equal((await byHand(said, 300, "CASE-141", "c-131-6")).owed, 0);
    await passes(went, 25); const back = carrierAway(); await passes(stuck, 25); for (let day = 0; day < 7; day++) await passes(stuck, 25); await passes(stuck, 1);
    await passes(tried, 25); back(); await later(sends, 25); await other.call("credits");
    const kinds = async () => (await Promise.all(all.map(byItself))).map((x) => x.map((c: any) => c[2]).join());
    assert.deepEqual(await kinds(), kind);
    const tables = ["trail_fare_instructions", "trail_fare_credit_requests", "trail_fare_outside_returns", "trail_fare_observations", "trail_fare_intent_links", "trail_posted_fare_movements", "trail_fare_bookings"];
    const rows = async () => (await Promise.all(tables.map((t) => w.all(`SELECT to_jsonb(x)-'credit_look_at' AS r FROM public.${t} x ORDER BY to_jsonb(x)::text COLLATE "C"`)))).flat().map((r: any) => JSON.stringify(r.r));
    const reads = async () => (await w.all("SELECT public.trail_fare_operator_row(i.id) AS r FROM public.trail_fare_instructions i ORDER BY i.id")).map((r: any) => JSON.stringify(r.r));
    const [had, read] = [await rows(), await reads()];
    const names = await schema(), triggers = [...names].filter((x) => !before.has(x) && x.startsWith("CREATE TRIGGER")), told: string[] = []; w.db.on("notice", (n) => { if (n.severity === "WARNING") told.push(n.message!); });
    await w.db.query(UNDO); const now = await schema(); assert.equal(triggers.length, 6, "it had these, and they are gone too");
    assert.deepEqual([[...now].filter((x) => !before.has(x)), [...before].filter((x) => !now.has(x))], [[], []], "the schema is what it was"); assert.deepEqual([await rows(), await reads()], [had, read]);
    assert.deepEqual(told.filter((line) => all.some((p) => line.includes(p.id))), [`Payment ${took.id}: case CASE-141 took a credit over and has not said yet what became of the money`], "whoever takes it off hears what nobody would see any more");
    // 4395 goes on without it: what is on record is sent, and nothing goes back by itself.
    assert.deepEqual(await other.call("credits"), { looked: 0, asked: 0 }); await w.all("UPDATE public.trail_fare_credit_requests SET asked_at=asked_at-interval '1 minute' WHERE instruction=$1", [sends.id]); await tick(); await w.deliver(other);
    assert.deepEqual([await refunds(sends), await refunds(tried), await byItself(took), await reasons(took), await reasons(stuck)], [[["c-131-2", 300]], [], [], "credit_held", "credit_held"]);
    await assert.rejects(takesOver(open, "c-131-5", "CASE-142"), /storage unavailable/); assert.deepEqual(await other.call("find", w.id.ben), { payments: [], payers: false }, "it cannot look for a person any more, and says so");
    assert.equal((await byHand(stuck, 300, "CASE-141", "c-131-1")).owed, 0, "what support sent goes on record as before");
    // Installed again it goes on where it was.
    await w.db.query(PROPOSAL); assert.deepEqual([await kinds(), await schema()], [kind, names]); assert.deepEqual(await takesOver(took, "c-131-0", "CASE-142"), { error: "other_case", case: "CASE-141" });
    await later(open, 25); await tick(); for (const p of [tried, open]) await later(p, 1 / 60); await tick(); await w.deliver(other); assert.deepEqual([await refunds(tried), await refunds(open), await refunds(took), await refunds(stuck)], [[["c-131-4", 300]], [["c-131-5", 300]], [], []]);
  });

  it("K132 it comes off before 4395: the checks for 4395's rollback and its preflight belong where they say and refuse while it is installed, and it is not installed without 4395", async () => {
    spent();
    assert.deepEqual(ORDER.map((part) => part.file), ["2026-12-18-4395-trail-payment-cancellation-rollback.sql", "preflight.sql"]);
    const undo4395 = rollback(4395), [first, second] = ORDER as [typeof ORDER[0], typeof ORDER[0]];
    assert.equal(undo4395, readFileSync(new URL(`../../../../../db/rollback/${first.file}`, import.meta.url), "utf8"));
    assert.equal(undo4395.match(/^BEGIN;$/gm)?.length, 1); const last = CHECKED.lastIndexOf("\n\\echo "); assert.ok(last > 0 && /^\n\\echo 'ready'\nROLLBACK;\s*$/.test(CHECKED.slice(last)));
    const undone = undo4395.replace(/^BEGIN;$/m, (begin) => begin + first.check), checked = sql(CHECKED.slice(0, last) + second.check + CHECKED.slice(last));
    // 4411 and 4403 come off first, and each of them is named before this.
    await removeDeletionDependency(w, checked, undo4395);
    const says = (script: string) => w.db.query(script).then(() => "ran", async (why: Error) => { await w.db.query("ROLLBACK"); return why.message; }), names = await schema();
    assert.deepEqual([await says(undone), await says(checked)], ["Roll back the automatic return of credits before 4395", "Not ready: the automatic return of credits is installed and has to be rolled back before 4395"]);
    assert.deepEqual(await schema(), names, "nothing came off"); await w.db.query(UNDO); assert.deepEqual([await says(checked), await says(undone)], ["ran", "ran"]);
    assert.match(await says(PROPOSAL), /needs the 4395 that knows a credit nobody asked for/); assert.equal(await w.one("SELECT to_regprocedure('public.trail_fare_due_looks(integer)') IS NULL"), true);
  });

  it("K133 two credits that support called the same money: once the second one is taken over, or stuck, support has to say that again before anybody can record it, and it goes back once", async () => {
    const xIsR = async (p: Paid) => (await same(p, "x", "r", "CASE-143")).owed, unclear = null, sends = 300;
    /** The carrier stated x, and then r instead. Support said that it is the same money, and that r is money of its own. */
    const pair = async () => {
      const p = await paid(); await seen(p, "x"); p.credit("r"); await passes(p, 1); assert.equal(await xIsR(p), 300); await ownMoney(p, "r", "CASE-143");
      assert.deepEqual([await states(p), await owes(p), await byItself(p), await offer(p)], [[["x", "replaced", 0, null], ["r", "offered", 300, null]], 300, [["r", 300, "waits", 24, null]], 300]); return p;
    };
    const both = [["x", "held", 300, "changed"], ["r", "held", 300, "changed"]], once = [["x", "replaced", 0, null], ["r", "held", 300, "new"]];
    /** r went back, by the processor or by hand, and nothing more comes. */
    const settled = async (p: Paid, by: "processor" | "hand", how: string) => {
      for (let day = 0; day < 3; day++) await passes(p, 25);
      // The one that was asked about last comes last, and that can be either of them.
      assert.deepEqual([await refunds(p), new Map((await states(p)).map(([credit, ...rest]: any[]) => [credit, rest])), await owes(p), await listed(p), await offer(p)], [by === "hand" ? [] : [["r", 300]], new Map([["x", ["replaced", 0, null]], ["r", [by === "hand" ? "by_hand" : "done", 0, null]]]), 0, null, null], how);
    };
    let p = await pair(); assert.deepEqual(await takesOver(p, "x", "CASE-144"), { error: "conflict" }, "nothing has to go back for x"); await settled(p, "processor", "nobody took it over");
    // Taken over. What has to go back is not clear until support has said it again, so nobody is told to send anything, and nobody can record it before that. Then the same case asks once more how much it is.
    p = await pair(); assert.deepEqual(await takesOver(p, "r", "CASE-144"), unclear); assert.deepEqual([await states(p), await reasons(p), await offer(p)], [both, "credit_held", null]);
    for (const credit of ["x", "r"]) assert.deepEqual(await byHand(p, 300, "CASE-144", credit), { error: "unclear" }, credit);
    assert.equal(await xIsR(p), 300); assert.deepEqual([await states(p), await byItself(p)], [once, [["r", 300, "taken", null, "CASE-144"]]]); assert.deepEqual([await takesOver(p, "r", "CASE-144"), await states(p)], [sends, once]); assert.equal((await byHand(p, 300, "CASE-144", "r")).owed, 0); await settled(p, "hand", "taken over and sent");
    // Two cases, each with one of the two names. Neither of them is told to send anything, and only the case that has a name can say that it is no further money.
    p = await pair(); assert.deepEqual([await takesOver(p, "r", "CASE-144"), await takesOver(p, "x", "CASE-149")], [unclear, unclear]);
    assert.deepEqual([await same(p, "x", "r", "CASE-144"), await same(p, "r", "x", "CASE-149")], [{ error: "other_case", case: "CASE-149" }, { error: "other_case", case: "CASE-144" }]); assert.equal((await same(p, "x", "r", "CASE-149")).owed, 300);
    assert.deepEqual([await byItself(p), await takesOver(p, "x", "CASE-149"), await takesOver(p, "r", "CASE-144")], [[["r", 300, "taken", null, "CASE-144"]], { error: "conflict" }, sends]); assert.equal((await byHand(p, 300, "CASE-144", "r")).owed, 0); await settled(p, "hand", "two cases");
    // The money had left before support saw that.
    p = await pair(); await takesOver(p, "r", "CASE-145"); assert.equal((await byHand(p, 300, "CASE-145", "r", { already_sent: true })).owed, 300); assert.deepEqual(await states(p), [both[0], ["r", "by_hand", 0, null]], "x is still a question"); assert.equal(await xIsR(p), 0); await settled(p, "hand", "sent first");
    // Support says that r is money of its own, and does not say again what x is. Then r waits for that.
    p = await pair(); await takesOver(p, "r", "CASE-146"); await ownMoney(p, "r", "CASE-146"); for (let day = 0; day < 3; day++) await passes(p, 25);
    assert.deepEqual([await refunds(p), await states(p), await byItself(p), await reasons(p)], [[], [["x", "held", 300, "new"], ["r", "offered", 300, null]], [["r", 300, "waits", null, null]], "credit_held"]); assert.equal(await xIsR(p), 300); await settled(p, "processor", "taken over and given back");
    // What support said about r did not count any more when somebody takes it over: it was wrong, or a case was closed since. What they said about x counts on, so that r can be sent at once.
    p = await pair(); await corrects(await w.one("SELECT id FROM public.trail_fare_outside_returns WHERE instruction=$1 AND credit='r' AND answer='nothing'", [p.id]), "CASE-143"); assert.deepEqual(await states(p), once);
    assert.deepEqual([await takesOver(p, "r", "CASE-144"), await states(p)], [sends, once], "it was wrong"); assert.equal((await byHand(p, 300, "CASE-144", "r")).owed, 0); await settled(p, "hand", "it was wrong");
    p = await paid(); await seen(p, "z", 100); p.credit("x"); await p.opens(); p.credit("r"); await p.opens(); assert.equal(await xIsR(p), 400); await ownMoney(p, "r", "CASE-143"); await closes(p, "CASE-143"); const closed = [["z", "held", 100, "new"], ...once];
    assert.deepEqual(await states(p), closed); assert.deepEqual([await takesOver(p, "r", "CASE-144"), await states(p)], [sends, closed], "a case was closed since"); assert.equal((await byHand(p, 300, "CASE-144", "r")).owed, 100);
    // Nobody could read the carrier for a week.
    p = await pair(); const back = carrierAway(); try { for (let day = 0; day < 9; day++) await passes(p, 25); } finally { back(); }
    assert.deepEqual([await states(p), await byItself(p), await reasons(p)], [both, [["r", 300, "stuck", null, null]], "credit_held"]); assert.equal(await xIsR(p), 300); assert.deepEqual(await states(p), once); await ownMoney(p, "r", "CASE-147"); await settled(p, "processor", "a week without success");
  });

  it("K134 what somebody asked for does not wait for a carrier that does not answer, and an answer that comes too late is not used", async () => {
    const p = await paid(), x = await seen(p, "c-134"), q = await paid(), y = await seen(q, "c-134b"); w.loseReply("refundPayment", "before"); await assert.rejects(p.presses(await w.worker()), WorkerGone);
    assert.deepEqual([await asked(p), await refunds(p)], [[[x, 300]], []], "its payer asked for it, and the processor did not get that");
    await later(p, 1 / 20); await later(q, 25); let held = carrierStalls(); const run = tick(); await held.arrived;
    assert.deepEqual([await refunds(p), await asked(q)], [[[x, 300]], []], "the refund went before the carrier was asked about another payment"); held.release(); await run;
    assert.deepEqual([await asked(q), await refunds(q)], [[[y, 300]], []], "what this run asked for goes in the next one"); await later(q, 1 / 60); await tick(); assert.deepEqual(await refunds(q), [[y, 300]]);
    // It says after the time was over that it credits something. By then that may not be so any more.
    const r = await paid(), z = await seen(r, "c-134c"); await later(r, 25); held = carrierStalls(); assert.deepEqual(await other.call("credits", 20, 1000), { looked: 1, asked: 0 }); held.release();
    for (let i = 0; i < 5; i++) await offer(r); assert.deepEqual([await asked(r), await byItself(r)], [[], [[z, 300, "waits", -1, null]]]); await passes(r, 1); assert.deepEqual([await refunds(r), await owes(r)], [[[z, 300]], 0], "looked at again after an hour");
  });

  it("K136 what could not be recorded is not taken over, and the answer says how much can be sent", async () => {
    const A = "CASE-151", B = "CASE-152";
    /** x is on record. Its payer can take it, or it is a question already, because the carrier stated y after it. */
    const put = async (p: Paid, question: boolean) => { await seen(p, "x"); if (question) { p.credit("y", 200); await p.opens(); } };
    const cases: Record<string, [(p: Paid, question: boolean) => Promise<unknown>, unknown]> = {
      "another refund has no end yet": [async (p, question) => { await seen(p, "r", 200); await p.presses(); await put(p, question); }, { error: "refund_waiting" }],
      "the payer's bank decides": [async (p, question) => { await put(p, question); await bankSays(p, "under_review", 0); }, { error: "dispute_open" }],
      "another case said that it sends money": [async (p, question) => { await refused(p, "r", 200); await put(p, question); await closes(p, B, 200); }, { error: "other_case", case: B }],
    };
    for (const [why, [make, want]] of Object.entries(cases)) for (const question of [false, true]) {
      const p = await paid(), what = `${why}, and ${question ? "it is a question already" : "its payer had not taken it"}`; await make(p, question);
      assert.equal((await states(p)).some((r: unknown[]) => r[0] === "x" && r[1] === "held"), question, what); await refuses(p, want, what, () => unread(() => takesOver(p, "x", A)));
      assert.deepEqual([await takesOver(p, "x", A), (await byItself(p)).filter((c: unknown[]) => c[2] === "taken")], [want, []], `${what}, and it is read first`);
    }
    // Nothing is left, because the processor returned all of it by itself. Nobody had read that, so the server reads it first. It is a question then, as when its payer opens the payment.
    for (const question of [false, true]) {
      const p = await paid(), full = { error: "too_much" }; await put(p, question); await onItsSite(p, 1200); assert.deepEqual([await takesOver(p, "x", A), (await states(p))[0], await byItself(p)], [full, ["x", "held", 300, "back"], []]); await refuses(p, full, "nothing is left", () => takesOver(p, "x", A));
    }
    /** It is taken over, and what the answer says goes on record at once. */
    const sends = async (p: Paid, credit: string, ref: string, minor: number, owed: number) => { assert.deepEqual(await takesOver(p, credit, ref), minor); assert.equal((await byHand(p, minor, ref, credit)).owed, owed); };
    // Somebody has to send it by hand anyway. Once nothing is left of the charge, nobody has to.
    const refusal = await paid(); await refused(refusal, "x", 300); await refuses(refusal, { error: "by_hand" }, "the processor refused it", () => takesOver(refusal, "x", A)); await onItsSite(refusal, 1200); await refusal.opens(); await refuses(refusal, { error: "conflict" }, "and then everything went back", () => takesOver(refusal, "x", A));
    // It is more than what is left. Then that is what can be sent.
    let p = await paid(); await taken(p, "r", 700); p.credit("x", 700); await p.opens(); await sends(p, "x", A, 500, 0); assert.deepEqual([await owes(p), await listed(p)], [0, null]);
    // Something has to be said about it first. Nobody can record anything until then.
    p = await paid(); await put(p, false); await onItsSite(p, 300); await p.opens(); assert.deepEqual([await takesOver(p, "x", A), await byHand(p, 300, A, "x"), await states(p)], [null, { error: "unclear" }, [["x", "held", 300, "back"]]]);
    await ownMoney(p, "x", A); await sends(p, "x", A, 300, 0); assert.deepEqual([await owes(p), await listed(p), await offer(p)], [0, null, null]);
    // This case has an amount on record for it already, the same as what is left or another one. Another case can have it.
    for (const [sent, left] of [[100, 200], [150, 150]] as const) {
      p = await paid(); await put(p, false); await takesOver(p, "x", A); assert.equal((await byHand(p, sent, A, "x")).owed, left); for (const ref of [A, B]) await refuses(p, { error: "by_hand" }, `${left} more has to be sent by hand anyway`, () => takesOver(p, "x", ref)); await onItsSite(p, 200); await p.opens(); assert.deepEqual(await states(p), [["x", "held", left, "back"]]);
      await refuses(p, { error: "other_entry" }, `${left} more under the same case`, () => takesOver(p, "x", A)); assert.deepEqual(await takesOver(p, "x", B), null);
      assert.ok((await byHand(p, 0, B, "x")).entry); assert.equal((await byHand(p, left, B, "x")).owed, 0);
    }
  });

  it("K137 once a case took a credit over, no other case can answer for it or say that it sends the money, until the first one has put on record what became of it", async () => {
    const A = "CASE-161", B = "CASE-162", theirs = { error: "other_case", case: A }, told = 300, nought = (p: Paid, ref: string, credit = "x") => byHand(p, 0, ref, credit);
    /** Which credits are taken over, and by which case. */
    const has = async (p: Paid) => (await byItself(p)).filter((c: unknown[]) => c[2] === "taken").map((c: unknown[]) => [c[0], c[4]]);
    /** x and then y came, so both are questions. A took x over. */
    const two = async () => { const p = await paid(); await seen(p, "x"); p.credit("y"); await p.opens(); assert.deepEqual(await takesOver(p, "x", A), told); return p; };
    /** A has x, and B hears that. */
    const hears = async (p: Paid, why: string) => { assert.deepEqual(await has(p), [["x", A]], why); await refuses(p, theirs, `${why}: B says that nothing was sent for x`, () => nought(p, B)); await refuses(p, theirs, `${why}: B says that they send some of it`, () => closing(p, B, 200)); };
    // A sent the money and did not put that on record. B finds x on the list and thinks that nobody did anything.
    let p = await paid(); await seen(p, "x"); assert.deepEqual(await takesOver(p, "x", A), told); await hears(p, "the money has left"); await refuses(p, theirs, "B takes it over", () => takesOver(p, "x", B));
    await refuses(p, theirs, "B does not name it", () => other.call("byHand", w.id.admin, p.id, { entry: randomUUID(), case: B, amount_minor: 0 }));
    for (let day = 0; day < 9; day++) await passes(p, 25); assert.deepEqual([await asked(p), await refunds(p), await offer(p), await has(p)], [[], [], null, [["x", A]]], "it does not go back a second time");
    assert.equal((await byHand(p, 300, A, "x")).owed, 0); await passes(p, 25); assert.deepEqual([await has(p), await refunds(p), await owes(p), await listed(p)], [[], [], 0, null]);
    // B did send some of it, and the answer to that is lost. Asked once more it is the same one, and no second question.
    p = await paid(); await seen(p, "x"); await takesOver(p, "x", A); const once = { entry: randomUUID() }, on = await byHand(p, 100, B, "x", { ...once, already_sent: true }); assert.deepEqual([on.owed, await byHand(p, 100, B, "x", once), await has(p)], [200, on, [["x", A]]]);
    // The same money under two names. x cannot be the one that is no further money, y can: what A sent for x counts for both.
    p = await two(); await refuses(p, theirs, "x is y", () => same(p, "x", "y", B)); assert.equal((await same(p, "y", "x", B)).owed, 300); await refuses(p, theirs, "B says that they sent y, which is x", () => byHand(p, 300, B, "y")); assert.deepEqual([await has(p), await takesOver(p, "x", A)], [[["x", A]], told], "and nothing has to be said again"); assert.equal((await byHand(p, 300, A, "x")).owed, 0); assert.equal(await listed(p), null);
    // B closes the case and sends nothing, or puts on record what they did send. Once nothing has to go back for x any more, B can say that they send y.
    p = await two(); await closes(p, B); await hears(p, "closed without money"); await refuses(p, theirs, "B says that they sent x", () => byHand(p, 300, B, "x")); assert.equal((await byHand(p, 300, B, "x", { already_sent: true })).owed, 300, "that money has left, so it is on record"); await closes(p, B, 300); assert.equal((await byHand(p, 300, B, "y")).owed, 0);
    // A does not say by closing that they send it. They have it already, and nobody could tell what that amount is for. Once it is on record, they can say that they send y.
    p = await two(); await refuses(p, theirs, "A says that they send some of it", () => closing(p, A, 300)); assert.deepEqual(await has(p), [["x", A]]); assert.equal((await byHand(p, 300, A, "x")).owed, 300); assert.deepEqual(await has(p), []); await closes(p, A, 300); assert.equal((await byHand(p, 300, A, "y")).owed, 0); assert.equal(await listed(p), null);
    // The carrier states another amount.
    p = await two(); p.credit("x", 400); await p.opens(); assert.deepEqual((await byItself(p)).at(-1), ["x", 400, "taken", null, A]); await hears(p, "another amount"); assert.deepEqual(await takesOver(p, "x", A), 400); assert.equal((await byHand(p, 400, A, "x")).owed, 300); assert.deepEqual(await has(p), []);
    // What A says about x ends it, and it is theirs again when that was wrong.
    for (const [what, says] of Object.entries<(p: Paid) => Promise<{ entry: string }>>({ "how much they sent": (p) => byHand(p, 100, A, "x"), "that nothing was sent": (p) => nought(p, A), "that it is other money": (p) => same(p, "x", "y", A) })) {
      p = await two(); const { entry } = await says(p); assert.deepEqual(await has(p), [], `A said ${what}`); await corrects(entry, A); await hears(p, `A said ${what}, and that was wrong`);
      assert.ok((await says(p)).entry); assert.deepEqual(await has(p), [], `A said once more ${what}`); await closes(p, B, 200);
    }
    // Nothing else ends it.
    for (const [why, happens] of Object.entries<(p: Paid) => Promise<unknown>>({ "A said something about y": (p) => ownMoney(p, "y", A), "B sent a part of x": async (p) => assert.ok((await byHand(p, 100, B, "x", { already_sent: true })).entry), "the bank asked and gave up": async (p) => { await bankSays(p, "under_review", 0); await bankSays(p, "won", 1); } })) { p = await two(); await happens(p); await hears(p, why); }
    // A had it before, and what they said then does not end the second time. Once they give it back again, B can have it, and then it is not theirs.
    p = await paid(); await seen(p, "x"); await takesOver(p, "x", A); await ownMoney(p, "x", A); assert.deepEqual(await takesOver(p, "x", A), told); await hears(p, "for the second time");
    await ownMoney(p, "x", A); assert.deepEqual([await takesOver(p, "x", B), await has(p)], [told, [["x", B]]]); await refuses(p, { error: "other_case", case: B }, "it is B's now", () => nought(p, A));
    // A gave it back, its payer asked for it, and the processor refused it. It is nobody's then, also when A had been wrong.
    p = await paid(); await seen(p, "x"); await takesOver(p, "x", A); const { entry } = await nought(p, A); await refusing(async () => assert.deepEqual(await p.presses(), { state: "refund_rejected" })); await corrects(entry, A);
    assert.deepEqual([await has(p), await states(p)], [[], [["x", "refused", 300, null]]]); await closes(p, B, 300); assert.equal((await byHand(p, 300, B, "x")).owed, 0);
    // Both at the same moment.
    for (const first of [A, B]) {
      p = await paid(); await seen(p, "y"); p.credit("x"); await p.opens(); const takes = () => unread(() => takesOver(p, "x", A, w.id.admin, worker)), says = () => nought(p, B);
      if (first === A) { assert.deepEqual(await together(p, takes, says), [told, theirs]); continue; } const [said, got] = await together(p, says, takes); assert.ok(said.entry, "B was first"); assert.deepEqual([got, await has(p)], [told, [["x", A]]]);
    }
    // The same when B says that they sent it. Only one of the two sends the money.
    for (const first of [A, B]) {
      p = await paid(); await seen(p, "y"); p.credit("x"); await p.opens(); const takes = () => unread(() => takesOver(p, "x", A, w.id.admin, worker)), sent = () => byHand(p, 300, B, "x");
      if (first === A) { assert.deepEqual([await together(p, takes, sent), await has(p)], [[told, theirs], [["x", A]]], "A has it, and B hears that"); continue; }
      const [said, got] = await together(p, sent, takes); assert.ok(said.entry, "B was first"); assert.deepEqual([got, await has(p)], [{ error: "conflict" }, []], "nothing has to go back for it any more");
    }
    // B had called x money of its own. Then the processor returned money by itself, so A was told to send nothing. It took that back. What B said before A had x counts no longer, so x is A's and not there for its payer, and B cannot say that they send something.
    p = await paid(); await seen(p, "x"); await takesOver(p, "x", B); await ownMoney(p, "x", B); await onItsSite(p, 200); await p.opens(); assert.deepEqual(await takesOver(p, "x", A), null);
    await refuses(p, theirs, "x is what the processor returned", () => same(p, "x", null, B)); await showsOnly(p, 0); for (let day = 0; day < 2; day++) { assert.deepEqual([await states(p), await byItself(p), await offer(p), await asked(p)], [[["x", "held", 300, "new"]], [["x", 300, "taken", null, A]], null, []]); await passes(p, 25); }
    await refuses(p, theirs, "B sends what the processor took back", () => closing(p, B, 200)); assert.deepEqual(await takesOver(p, "x", A), told); assert.equal((await byHand(p, 300, A, "x")).owed, 0);
  });

  it("K138 the answer of a take-over says whether the carrier states that credit now, by its present amount, and since when the same case has it", async () => {
    const A = "CASE-171", now = (sends: number | null, stated: boolean | null, since: number | null) => ({ taken: true, sends, stated, since });
    /** What A hears about x. `since`: for how many hours it has been theirs. */
    const hears = async (p: Paid, ...more: number[]) => { const said = await other.call("takeOver", w.id.admin, p.id, { case: A, credit: "x" }, ...more); return said.since ? { ...said, since: Math.round((Date.now() - Date.parse(said.since)) / 3_600_000) } : said; };
    const p = await paid(); await seen(p, "x"); assert.deepEqual(await hears(p), now(300, true, null)); await later(p, 5); assert.deepEqual(await hears(p), now(300, true, 5), "whoever works under the same case may have sent it by now");
    await later(p, 2); p.credit("x", 400); assert.deepEqual(await hears(p), now(400, true, 7), "the carrier states another amount, and asking did not change since when it is theirs");
    p.credit("y", 200); assert.deepEqual([await hears(p), (await states(p)).at(-1)], [now(400, false, 7), ["y", "held", 200, "new"]], "it states another one, and that is on record from then on");
    // It cannot be read, or it does not answer in time. Then what is on record counts.
    p.credit("x", 400); for (const [why, says] of Object.entries<() => unknown>({ "it knows of no credit": () => null, "it fails": () => { throw new Error("the carrier is down"); }, "it says something else": () => ({ credit: "x" }) })) { carrierSays(says); assert.deepEqual(await hears(p), now(400, null, 7), why); }
    const asks = hears(p, 1000), held = carrierStalls(); await held.arrived; assert.deepEqual(await asks, now(400, null, 7), "it does not answer"); held.release();
    w.refuse({ method: "getPaymentIntent", answer: silent }); try { assert.deepEqual(await hears(p), now(400, null, 7), "the processor cannot be read"); } finally { w.refuse(null); }
    const { since } = await other.call("takeOver", w.id.admin, p.id, { case: A, credit: "x" }); assert.deepEqual((await found(p)).by_itself.map((c: any) => [c.credit, c.since]), [["x", since]], "the list says it too");
    await ownMoney(p, "x", A); assert.equal((await hears(p)).since, null, "it was not theirs any more");
    // Nobody had read any of this: the processor returned something by itself, and the carrier states more.
    const q = await paid(); await seen(q, "x"); q.credit("x", 500); await onItsSite(q, 200); assert.deepEqual([await hears(q), await states(q)], [now(null, true, null), [["x", "held", 500, "back"]]]);
    // Less than before. What they put on record ends that they have it, and when that was wrong it is theirs again, since the same time.
    const o = await paid(); await seen(o, "x", 700); o.credit("x", 150); assert.deepEqual(await hears(o), now(150, true, null)); await later(o, 5); const said = await byHand(o, 150, A, "x"); assert.equal(said.owed, 0); await corrects(said.entry, A); assert.deepEqual(await hears(o), now(150, true, 5));
    // While their bank decides nothing is read, because that would make a question of it.
    const r = await paid(); await seen(r, "x"); await bankSays(r, "under_review", 0); r.credit("y", 200); await refuses(r, { error: "dispute_open" }, "the bank decides", () => hears(r)); assert.deepEqual([await states(r), await byItself(r)], [[], [["x", 300, "waits", null, null]]]);
  });

  // ── more is credited than was charged, so it does not all fit ──
  const full = { error: "too_much" };
  /** The carrier credits x, 700, and then y, 700 as well, so both are questions. */
  const two = async (charged = 1200) => { const p = await paid("ben", { ben: charged }); await seen(p, "x", 700); p.credit("y", 700); await p.opens(); return p; };
  /** Whatever would let more go back for y than what is left beside 700 is refused. */
  const notY = async (p: Paid, ref: string, why = "") => {
    for (const [what, tries] of Object.entries({ "takes y over": () => takesOver(p, "y", ref), "says that y is money of its own": () => byHand(p, 0, ref, "y"), "says that they sent 700 for y": () => byHand(p, 700, ref, "y"), "says that they sent 501 for y": () => byHand(p, 501, ref, "y") })) await refuses(p, full, `${ref} ${what}${why}`, tries);
  };

  it("K139 what a case took over counts as if it had left: nothing that does not fit beside it goes back, by whatever way, and in the end all of the charge has gone back and nothing more", async () => {
    const A = "CASE-172", B = "CASE-173";
    // As long as nobody took anything over, 4395 says why an amount is refused: here because its payer can take x.
    let p = await paid(); await seen(p, "x", 700); await refuses(p, { error: "conflict" }, "nobody took anything over", () => byHand(p, 1300, A, "x"));
    // A has x. Whatever would let y go back beside it is refused, for A too.
    p = await two(); assert.equal(await takesOver(p, "x", A), 700, "nobody has y"); for (const ref of [A, B]) await notY(p, ref);
    assert.ok((await byHand(p, 500, B, "y")).entry, "that much is left beside x"); assert.equal((await byHand(p, 700, A, "x")).owed, 0); await settled(p, [], "both by hand");
    // The same for money that is for none of them.
    p = await two(); await takesOver(p, "x", A); for (const ref of [A, B]) await refuses(p, full, `${ref} sent 600 for none of them`, () => byHand(p, 600, ref, ""));
    assert.ok((await byHand(p, 500, B, "")).entry, "500 is left beside x"); assert.ok((await byHand(p, 700, A, "x")).entry); await settled(p, [], "by hand, one of them for none");
    // The same while nobody can say what goes back for any of them, because the carrier changed one after support had said that they are the same money. Once support says it again, all of it is there for the one that is left.
    p = await two(); assert.ok((await same(p, "y", "x", A)).entry); p.credit("y", 750); await p.opens(); assert.deepEqual(await states(p), [["x", "held", 700, "changed"], ["y", "held", 750, "changed"]]);
    assert.equal(await takesOver(p, "y", A), null, "something has to be said first"); await refuses(p, full, "B takes x over, about which something has to be said as well", () => takesOver(p, "x", B));
    assert.ok((await same(p, "x", "y", B)).entry); assert.equal(await takesOver(p, "y", A), 750); assert.equal((await byHand(p, 750, A, "y")).owed, 0); await settled(p, [], "one and the same after all", 750);
    // Or A puts on record first what they sent for x. Then B can take y over.
    p = await two(); await takesOver(p, "x", A); assert.equal((await byHand(p, 700, A, "x")).owed, 500); assert.equal(await takesOver(p, "y", B), 500); assert.equal((await byHand(p, 500, B, "y")).owed, 0); await settled(p, [], "one after the other");
    // The other way round: its payer can take y, so nobody takes x over beside it.
    p = await two(); await ownMoney(p, "y", B); assert.equal(await offer(p), 700); for (const ref of [A, B]) await refuses(p, full, `y is offered, and ${ref} takes x over`, () => takesOver(p, "x", ref));
    await p.presses(); await w.deliver(other); assert.equal(await takesOver(p, "x", A), 500); assert.equal((await byHand(p, 500, A, "x")).owed, 0); await settled(p, [["y", 700]], "y went to its payer");
    // y is offered although A has x: somebody had called y the same money, or A had recorded something for x, and that was wrong. Its payer presses, or a day passes, and nothing goes back.
    for (const [why, make] of Object.entries<(p: Paid) => Promise<{ entry: string }>>({
      "y was called the same money": async (p) => { await ownMoney(p, "y", B); const said = await same(p, "y", "x", B); assert.equal(await takesOver(p, "x", A), 700); return said; },
      "x was on record as sent": async (p) => { await takesOver(p, "x", A); const said = await byHand(p, 700, A, "x"); await ownMoney(p, "y", B); return said; } })) {
      p = await two(); const { entry } = await make(p); assert.equal(await offer(p), null, why); await corrects(entry, A); assert.deepEqual([(await states(p)).at(-1), await offer(p)], [["y", "offered", 700, null], 700], why);
      const had = await kept(p); assert.deepEqual([await p.presses(), await kept(p)], [null, had], `${why}: its payer presses`); for (let day = 0; day < 2; day++) await passes(p, 25); assert.deepEqual([await asked(p), await refunds(p)], [[], []], why);
      assert.equal((await byHand(p, 700, A, "x")).owed, 500, why); assert.equal((await byHand(p, 500, B, "y")).owed, 0, why); await settled(p, [], why);
    }
    // y is x under another name. So what A has is this same money, and A can put it on record under either name.
    p = await two(); assert.ok((await same(p, "y", "x", A)).entry); assert.equal(await takesOver(p, "x", A), 700); assert.equal((await byHand(p, 700, A, "y")).owed, 0, "A sent it, and calls it y"); await settled(p, [], "one and the same", 700);
    // What does fit goes back as always, beside x.
    p = await paid(); await seen(p, "x", 700); p.credit("y", 500); await p.opens(); assert.equal(await takesOver(p, "x", A), 700); await ownMoney(p, "y", B); assert.equal(await offer(p), 500); await p.presses(); await w.deliver(other); assert.equal((await byHand(p, 700, A, "x")).owed, 0); await settled(p, [["y", 500]], "both fit");
    // The same, and nobody hears from the processor what became of y. That money is not there for a third one either: what A has and y are all of the charge.
    p = await paid(); await seen(p, "x", 700); p.credit("y", 500); await p.opens(); assert.equal(await takesOver(p, "x", A), 700); await ownMoney(p, "y", B); assert.equal(await offer(p), 500);
    w.refuse({ method: "refundPayment", answer: silent }); try { await p.presses(); await later(p, 3); p.credit("z", 200); assert.equal(await offer(p), null);
      assert.deepEqual(await states(p), [["x", "held", 700, "new"], ["y", "asked", 0, null], ["z", "held", 200, "new"]]); await refuses(p, full, "y is on its way, and B says that z is money of its own", () => byHand(p, 0, B, "z")); } finally { w.refuse(null); }
    assert.equal(await offer(p), null); await passes(p, 1); assert.equal((await byHand(p, 700, A, "x")).owed, 0); await settled(p, [["y", 500]], "nothing is left for z");
  });

  it("K140 a case says in one way at a time what it sends, by taking a credit over or by closing with an amount: while one is not on record the other is refused, and nothing goes back that does not fit beside it", async () => {
    const A = "CASE-174", B = "CASE-175", theirs = { error: "other_case", case: A };
    const records = async (p: Paid, minor: number, credit: string, owed: number, by = A) => assert.equal((await byHand(p, minor, by, credit)).owed, owed, `after ${minor} for ${credit}`);
    /** A said by closing that they send money. Until that is on record nobody takes this one over. */
    const nobody = async (p: Paid, credit: string, why: string) => { await refuses(p, { error: "promised" }, `${why}: A takes ${credit} over`, () => takesOver(p, credit, A)); await refuses(p, theirs, `${why}: B takes ${credit} over`, () => takesOver(p, credit, B)); };
    /** Nor is it left to its payer beside that. */
    const notOwn = (p: Paid, credit: string, why: string) => refuses(p, full, `${why}: A says that ${credit} is money of its own`, () => byHand(p, 0, A, credit));

    // Both are questions, so what A says can be for either. They put it on record, or close once more: they send nothing after all, or less, and the rest is there for its payer.
    let p = await two(), why = "both are questions"; await closes(p, A, 700); for (const credit of ["x", "y"]) await nobody(p, credit, why); await notOwn(p, "y", why);
    await records(p, 700, "x", 500); assert.equal(await takesOver(p, "y", A), 500, "it is on record"); await records(p, 500, "y", 0); await settled(p, [], why);
    p = await two(); await closes(p, A, 700); await closes(p, A); assert.equal(await takesOver(p, "x", B), 700, "A sends nothing"); await records(p, 700, "x", 500, B); await records(p, 500, "y", 0); await settled(p, [], why);
    p = await two(); await closes(p, A, 700); await closes(p, A, 500); await nobody(p, "x", "they send less"); await ownMoney(p, "y", A); assert.equal(await offer(p), 700); await p.presses(); await w.deliver(other); await records(p, 500, "x", 0); await settled(p, [["y", 700]], "they send less");
    // It is for a refund that was refused, and would fit beside x, whatever x was when A said it.
    for (const [how, make] of Object.entries<(p: Paid) => Promise<unknown>>({ "x was a question then": async (p) => { await seen(p, "x", 200); p.credit("x"); await p.opens(); await closes(p, A, 300); }, "its payer could take x then": async (p) => { await seen(p, "x"); await closes(p, A, 300); await p.opens(); },
      "x came later": async (p) => { await closes(p, A, 300); p.credit("x"); await p.opens(); } })) {
      p = await paid(); await refused(p, "r", 300); await make(p); await nobody(p, "x", how); await records(p, 300, "r", 300); assert.equal(await takesOver(p, "x", A), 300, how); await records(p, 300, "x", 0); await settled(p, [], how, 600);
    }
    // They said 500 more than was owed. That is for whatever comes later, so it counts in full.
    for (const recorded of [false, true]) {
      const more = async (minor: number) => { const p = await paid("ben", { ben: 1400 }); await refused(p, "r", 200); await closes(p, A, 700); if (recorded) assert.ok((await byHand(p, 200, A, "r")).entry); p.credit("x", minor); await p.opens(); return p; };
      const r = recorded ? 0 : 200, how = `500 more, and what was owed is ${recorded ? "" : "not "}on record`, ends = async (p: Paid, all: number, by: [string, number][] = []) => { if (r) await records(p, r, "r", 0); await settled(p, by, how, all); };
      p = await more(900); await nobody(p, "x", how); await notOwn(p, "x", how); await records(p, 500, "x", 400 + r); await refuses(p, { error: "by_hand" }, "the rest of x", () => takesOver(p, "x", A)); if (r) await records(p, r, "r", 400); await records(p, 400, "x", 0, B); await settled(p, [], how, 1100);
      p = await more(900); await closes(p, A); assert.equal(await takesOver(p, "x", A), 900, how); await records(p, 900, "x", r); await ends(p, 1100);
      p = await more(700); await ownMoney(p, "x", A); assert.equal(await offer(p), 700, "it fits"); await p.presses(); await w.deliver(other); await closes(p, A); await ends(p, 900, [["x", 700]]);
    }
    p = await paid(); why = "all of the charge is on its way"; await refused(p, "r", 200); await closes(p, A, 1200); p.credit("x", 700); await p.opens(); await nobody(p, "x", why); await notOwn(p, "x", why); await records(p, 700, "x", 500); await records(p, 200, "r", 300); await closes(p, A); await settled(p, [], `${why}, and they sent 300 less`, 900);
    // It was for x, which had been called the same money as z. The carrier changes x, so support has to say that again. It may have left all the same.
    p = await paid(); why = "the carrier changed x"; await seen(p, "z", 700); p.credit("x", 700); await p.opens(); assert.ok((await same(p, "z", "x", A)).entry); await closes(p, A, 700); p.credit("x", 800); await p.opens(); p.credit("y", 700); await p.opens();
    assert.deepEqual(await states(p), [["z", "held", 700, "changed"], ["x", "held", 800, "changed"], ["y", "held", 700, "new"]]); for (const credit of ["y", "z", "x"]) await nobody(p, credit, why); await notOwn(p, "y", why);
    assert.ok((await same(p, "z", "x", A)).entry); await records(p, 700, "x", 500); assert.equal(await takesOver(p, "y", A), 500); await records(p, 500, "y", 0); await settled(p, [], why);
    // What is in the way for everybody is said first.
    p = await two(); await closes(p, A, 700); await bankSays(p, "under_review", 0); await refuses(p, { error: "dispute_open" }, "the bank decides", () => takesOver(p, "x", A)); await bankSays(p, "won", 1); await onItsSite(p, 1200); await w.deliver(other); await p.opens(); await refuses(p, full, "nothing is left", () => takesOver(p, "x", A));

    // The other way round: A has y. Nobody says by closing that they send money, A neither, and then nothing is closed. Without an amount it goes, and A has y all the same.
    const has = async (p: Paid) => (await byItself(p)).map((c: unknown[]) => [c[0], c[2], c[4]]);
    for (const [ref, less] of [[A, 0], [B, 0], [A, null], [B, null]] as const) {
      p = await two(); why = `A has y, and ${ref} closes${less === null ? " without an amount" : ""}`; assert.equal(await takesOver(p, "y", A), 700); for (const said of [1, 500, 700, 1200]) await refuses(p, theirs, `${why} with ${said}`, () => closing(p, ref, said));
      assert.deepEqual(await other.call("closeCase", w.id.admin, p.id, ref, undefined, less), { closed: true }, why); assert.deepEqual(await has(p), [["y", "taken", A]], why); await records(p, 700, "y", 500);
      if (ref === A) await closes(p, A, 500); else assert.equal(await takesOver(p, "x", B), 500, why); await records(p, 500, "x", 0, ref); await settled(p, [], why);
    }
    // A gives y back, and then they can say what they send for x.
    p = await two(); assert.equal(await takesOver(p, "y", A), 700); await ownMoney(p, "y", A); await closes(p, A, 500); await ownMoney(p, "y", A); assert.equal(await offer(p), 700); await p.presses(); await w.deliver(other); await records(p, 500, "x", 0); await settled(p, [["y", 700]], "A gives y back");
    // A has y, and what they would say is for a refund that was refused. The carrier credits z after that, and there is no more for z than what is left beside both.
    p = await paid("ben", { ben: 1400 }); why = "y and r come first"; await refused(p, "r", 500); p.credit("y", 700); await p.opens(); assert.equal(await takesOver(p, "y", A), 700); await refuses(p, theirs, why, () => closing(p, A, 500)); await records(p, 700, "y", 500); await closes(p, A, 500);
    p.credit("z", 500); await p.opens(); await nobody(p, "z", why); await notOwn(p, "z", why); await records(p, 500, "r", 200); assert.equal(await takesOver(p, "z", A), 200); await records(p, 200, "z", 0); await settled(p, [], why, 1400);
    // What A had put on record for x was wrong, and they closed with an amount since. So there is both at once, and both count. They put the one that they said on record first, or close once more and say that they send nothing for it.
    for (const way of ["it is on record", "they send nothing for it"]) {
      p = await two(); assert.equal(await takesOver(p, "x", A), 700); const { entry } = await byHand(p, 700, A, "x"); await closes(p, A, 500); await corrects(entry, A); assert.deepEqual(await has(p), [["x", "taken", A]]);
      for (const credit of ["x", "y"]) await refuses(p, { error: "promised" }, `${credit}, while there is both`, () => takesOver(p, credit, A)); await notOwn(p, "y", "there is both"); if (way === "it is on record") await records(p, 500, "y", 700); else await closes(p, A);
      assert.equal(await takesOver(p, "x", A), 700, way); await records(p, 700, "x", way === "it is on record" ? 0 : 500); if (way !== "it is on record") await records(p, 500, "y", 0); await settled(p, [], way);
    }
    // A has x again, and what they said by closing was for x or y. For x that is the same money, so it does not count twice, and y fits beside it.
    p = await paid(); why = "what A has does not count twice"; await seen(p, "x", 700); assert.equal(await takesOver(p, "x", A), 700); const nought = (await byHand(p, 0, A, "x")).entry; p.credit("y"); await p.opens(); await closes(p, A, 700); await corrects(nought, A); assert.deepEqual(await has(p), [["x", "taken", A]], why);
    await ownMoney(p, "y", A); assert.equal(await offer(p), 300, why); await p.presses(); await w.deliver(other); await records(p, 700, "x", 0); await settled(p, [["y", 300]], why, 1000);
    // The same with two cases: B had said that y is money of its own, A closed and sends 500 for x, and then what B said was wrong. B puts nothing on record beside that, and A cannot say another amount. So A has to be able to say that they send nothing after all.
    p = await two(); why = "B has y again beside what A sends"; assert.equal(await takesOver(p, "y", B), 700); const wrongly = (await byHand(p, 0, B, "y")).entry; await closes(p, A, 500); await corrects(wrongly, B); assert.deepEqual(await has(p), [["y", "taken", B]], why);
    await refuses(p, theirs, `${why}: B sent it`, () => byHand(p, 700, B, "y")); await refuses(p, { error: "other_case", case: B }, `${why}: A sends less`, () => closing(p, A, 300)); await closes(p, A);
    await records(p, 700, "y", 500, B); assert.equal(await takesOver(p, "x", A), 500, why); await records(p, 500, "x", 0); await settled(p, [], why);

    // One of them is offered to its payer although A sends 700: the carrier states the older one once more, or A had put on record what they sent, and that was wrong. Its payer presses, or a day passes, and nothing goes back until that is on record.
    for (const [how, make] of Object.entries<(p: Paid) => Promise<[own: string, sent: string]>>({
      "the older one was stated once more": async (p) => { await ownMoney(p, "x", A); assert.deepEqual([(await states(p))[0], await offer(p)], [["x", "short", 700, null], null], "the carrier states only y"); p.credit("x", 700); return ["x", "y"]; },
      "x was on record as sent": async (p) => { const { entry } = await byHand(p, 700, A, "x"); await ownMoney(p, "y", A); assert.equal(await offer(p), null, "500 are left"); await corrects(entry, A); return ["y", "x"]; } })) {
      p = await two(); await closes(p, A, 700); const [own, sent] = await make(p); assert.equal(await offer(p), 700, how); const had = await kept(p); assert.deepEqual([await p.presses(), await kept(p)], [null, had], `${how}: its payer presses`);
      for (let day = 0; day < 2; day++) await passes(p, 25); assert.deepEqual([await asked(p), await refunds(p)], [[], []], how); await records(p, 700, sent, 500); assert.equal(await offer(p), null, how); await records(p, 500, own, 0); await settled(p, [], how);
    }
    // The processor refused 100, and the case closes with 400. So 300 of that are for something that nobody had credited. z can be a part of it, but nobody has said so. All of the 400 may have left, and x has to fit beside them.
    for (const [minor, fits] of [[850, false], [800, true]] as const) {
      const p = await paid(); await refused(p, "r", 100); await closes(p, A, 400); p.credit("z", 200); await p.opens(); p.credit("x", minor); await p.opens();
      if (!fits) { await refuses(p, full, `${minor} beside 400`, () => byHand(p, 0, A, "x")); continue; }
      await ownMoney(p, "x", A); assert.equal(await offer(p), minor, `${minor} beside 400`); await p.presses(); await w.deliver(other); assert.deepEqual(await booked(p), [minor], `${minor} beside 400`);
    }
    // The case promised 100 for r and 300 for y. Then the carrier states the money of y under another name, x, and support says so. The promise is for that money still, whatever it is called, so z has to fit beside all of the 400.
    for (const [minor, fits] of [[850, false], [800, true]] as const) {
      const p = await paid(); await refused(p, "r", 100); await closes(p, A, 100); p.credit("y"); await p.opens(); await closes(p, A, 400); p.credit("x"); await p.opens(); assert.ok((await same(p, "y", "x", A)).entry); p.credit("z", minor); await p.opens();
      if (!fits) { await refuses(p, full, `${minor} beside 400 under another name`, () => byHand(p, 0, A, "z")); continue; }
      await ownMoney(p, "z", A); assert.equal(await offer(p), minor, `${minor} beside 400 under another name`); await p.presses(); await w.deliver(other); assert.deepEqual(await booked(p), [minor], `${minor} beside 400 under another name`);
    }
  });

  it("K141 a credit that a case has is never there for its payer at the same time: when it is theirs again because an entry was wrong, what somebody else said about it meanwhile or before counts no longer, and it goes back once", async () => {
    const A = "CASE-177", B = "CASE-178", theirs = { error: "other_case", case: A };
    /** How it comes that A has x, 300, although B called it money of its own. The carrier states x in the end. And what else has to go back by hand. */
    const ways: [string, (p: Paid) => Promise<unknown>, string, number][] = [
      ["A had given it back, and that was wrong", async (p) => {
        await refused(p, "r", 200); await seen(p, "x"); await takesOver(p, "x", A); const { entry } = await byHand(p, 0, A, "x"); await closes(p, B); await ownMoney(p, "x", B); assert.equal(await offer(p), 300, "a case was closed, and B answered"); await corrects(entry, A);
      }, "r", 200],
      ["A had sent a part of it, and that was wrong", async (p) => {
        await seen(p, "x"); await takesOver(p, "x", A); const { entry } = await byHand(p, 100, A, "x"); p.credit("y", 200); await p.opens(); assert.ok((await byHand(p, 0, B, "x")).entry, "y is no part of what is missing"); await corrects(entry, A); p.credit("x");
      }, "y", 200],
      ["A took it over while y was in question, and what had been said about y was wrong", async (p) => {
        await seen(p, "x"); p.credit("y"); await p.opens(); const { entry } = await same(p, "y", "x", B); await ownMoney(p, "x", B); p.credit("y", 400); await p.opens(); assert.equal(await takesOver(p, "x", A), null, "the carrier changed y"); await corrects(entry, B); p.credit("x");
      }, "y", 400],
    ];
    for (const [how, make, rest, minor] of ways) for (const sent of [true, false]) {
      const p = await paid(), why = `${how}, and A ${sent ? "had sent it" : "had not sent it"}`; await make(p); await later(p, 2);
      const stands = async () => [await offer(p), (await states(p)).find((r: unknown[]) => r[0] === "x"), (await byItself(p)).filter((c: unknown[]) => c[0] === "x"), /credit_held/.test(await reasons(p) ?? "")], held = [null, ["x", "held", 300, "new"], [["x", 300, "taken", null, A]], true];
      assert.deepEqual(await stands(), held, why); const had = await kept(p); assert.deepEqual([await p.presses(), await kept(p)], [null, had], `${why}: its payer presses`);
      await refuses(p, theirs, `${why}: B takes it over`, () => takesOver(p, "x", B)); await refuses(p, theirs, `${why}: B says once more that it is money of its own`, () => byHand(p, 0, B, "x"));
      for (let day = 0; day < 2; day++) await passes(p, 25); assert.deepEqual([await stands(), (await asked(p)).filter(([credit]) => credit === "x"), await refunds(p)], [held, [], []], `${why}: two days later`);
      const said = await takeOver(p, "x", A); assert.deepEqual([said.sends, said.since !== null], [300, true], `${why}: A asks, and hears that it is theirs already`);
      if (sent) assert.equal((await byHand(p, 300, A, "x")).owed, minor, why); else { await ownMoney(p, "x", A); assert.equal(await offer(p), 300, why); await p.presses(); await w.deliver(other); }
      assert.equal((await byHand(p, minor, B, rest)).owed, 0, why); await settled(p, sent ? [] : [["x", 300]], why, 300 + minor);
    }
    // A had given x back. Then B said that it is the same money as y, and that y is money of its own, so y is there for its payer. That A had given it back was wrong. x is theirs again and stands behind nothing, and what the two are is asked once more.
    for (const closed of [false, true]) for (const sent of [true, false]) {
      const p = await paid(), why = `B said that x is y${closed ? ", and then the case was closed" : ""}, and A ${sent ? "had sent x" : "had not sent it"}`; await seen(p, "x"); await takesOver(p, "x", A); const { entry } = await byHand(p, 0, A, "x"); p.credit("y"); await p.opens();
      assert.equal((await same(p, "x", "y", B)).owed, 300, why); if (closed) await closes(p, B); await ownMoney(p, "y", B); assert.deepEqual([await offer(p), await byItself(p)], [300, [["y", 300, "waits", 24, null]]], why); await corrects(entry, A);
      const stands = async () => [await offer(p), (await states(p)).sort(), await byItself(p), await reasons(p)], asks = [null, [["x", "held", 300, "changed"], ["y", "held", 300, "changed"]], [["x", 300, "taken", null, A]], "credit_held"];
      assert.deepEqual(await stands(), asks, why); const had = await kept(p); assert.deepEqual([await p.presses(), await kept(p)], [null, had], `${why}: its payer presses`); await refuses(p, theirs, `${why}: B says it once more`, () => same(p, "x", "y", B));
      for (let day = 0; day < 2; day++) await passes(p, 25); assert.deepEqual([await stands(), await asked(p), await refunds(p)], [asks, [], []], `${why}: two days later`);
      if (sent) { assert.equal(await takesOver(p, "x", A), null, "that has to be said first"); assert.equal((await same(p, "y", "x", B)).owed, 300, why); assert.equal((await byHand(p, 300, A, "x")).owed, 0, why); }
      else { assert.equal((await same(p, "x", "y", A)).owed, 300, why); assert.equal(await offer(p), 300, why); await p.presses(); await w.deliver(other); } await settled(p, sent ? [] : [["y", 300]], why, 300);
    }
    // Nothing is owed for x for a while, because B recorded money for y, which is x under another name. A has it all the same, so B cannot put it behind z meanwhile. That entry was wrong, and z is there for its payer. x still waits for A.
    const p = await paid(); await seen(p, "x"); await takesOver(p, "x", A); p.credit("y"); await p.opens(); await same(p, "y", "x", B); const { entry } = await byHand(p, 300, B, "y", { already_sent: true }); assert.equal(await owes(p), 0);
    p.credit("z"); await p.opens(); await refuses(p, theirs, "B says that x is z", () => same(p, "x", "z", B)); await corrects(entry, B); await ownMoney(p, "z", B);
    assert.deepEqual([(await states(p)).sort(), (await byItself(p)).filter((c: unknown[]) => c[0] === "x")], [[["x", "held", 300, "new"], ["y", "replaced", 0, null], ["z", "offered", 300, null]], [["x", 300, "taken", null, A]]]);
    await p.presses(); await w.deliver(other); assert.equal((await byHand(p, 300, A, "x")).owed, 0); await settled(p, [["z", 300]], "each of them once", 600);
  });
});

/** Orders nobody thought of. The seed is fixed; the two variables look elsewhere. */
const SEED = Number(process.env["TRAIL_SCHEDULE_SEED"] ?? 4395), RUNS = Number(process.env["TRAIL_SCHEDULE_RUNS"] ?? 15), STEPS = 16;
describe("PROPOSED: a credit goes back by itself, in generated orders", { skip: !HAVE_DB }, () => {
  /** Money that left by hand: for which credit, and under which case. `again`: something on record turned out to be wrong since. */
  type Sent = { by: string; ref: string; minor: number; again?: boolean };
  /** What a case has on record about a credit: that they sent money for it, that it is money of its own, or that it is no further money. `theirs`: they had it until then. `at`: when that was. */
  type Entry = Sent & { entry: string; what: "sent" | "own" | "same"; theirs: boolean; at: number };
  /**
   * One payment, and what everybody around it knows. `money`: what the carrier stated, the newest last. Those of one `lot` are the same money under another name.
   * `site`: the lot that somebody returned on the processor's website. `hand`: what support sent. `sent`: of that, what is not on record yet. `entries`: what is on record, without what was wrong.
   * `has`: the credits that a case has, and which case. `took`: the last case that took it over, and what was on record then. `own`: what support called money of its own. `away` brings the carrier back.
   * `clock`: how many hours have passed. `since`: when its payer could take a credit for the first time, or when support called it money of its own.
   */
  type Run = { p: Paid; money: { ref: string; lot: number; minor: number }[]; away: (() => void) | null; bank: "" | "under_review" | "won"; site: number | null; hand: [string, number][]; sent: Sent[]; entries: Entry[]; has: Map<string, string>; took: Map<string, { by: string; then: Entry[] }>;
    own: Set<string>; clock: number; since: Map<string, number>; doomed: Worker | null; log: string[] };
  type Refund = { credit: string; amount: number; state: string; owes: number; asks: string | null; same_as: string | null };
  type Said = { error?: string; case?: string; entry?: string; owed?: number };
  const ONE = "CASE-180", TWO = "CASE-181", UNDERWAY = ["asked", "accepted", "accepted_after_close"], sum = (all: [string, number][]) => all.reduce((n, [, minor]) => n + minor, 0), lots = (r: Run) => [...new Set(r.money.map((m) => m.lot))];
  const lotOf = (r: Run, ref: string) => ref === "site" ? r.site : r.money.find((m) => m.ref === ref)!.lot, newest = (r: Run, lot: number) => r.money.filter((m) => m.lot === lot).at(-1)!;
  const room = (r: Run) => 1200 - lots(r).reduce((n, lot) => n + newest(r, lot).minor, 0), wait = (r: Run, hours: number) => { r.clock += hours; return later(r.p, hours); };
  /** The carrier states this from now on, also when nobody can read that at the moment. */
  const says = (r: Run, m: Run["money"][number]) => { r.away?.(); r.p.credit(m.ref, m.minor); if (r.away) r.away = carrierAway(); return `${m.ref} ${m.minor}`; };
  const credits = (r: Run, lot: number, minor: number) => { r.money.push({ ref: `r${r.money.length + 1}`, lot, minor }); return says(r, r.money.at(-1)!); };
  /** The carrier's newest money, if nothing went back for it and nobody asked for it. */
  const untouched = async (r: Run) => { const m = r.money.at(-1)!, gone = [...(await asked(r.p)).map(([ref]) => ref as string), ...r.hand.map(([ref]) => ref), ...r.site === null ? [] : ["site"]]; return gone.some((ref) => lotOf(r, ref) === m.lot) ? null : m; };
  /** How many things have happened. The log has two lines for each, after the one about the first credit. */
  const steps = (r: Run) => (r.log.length - 1) / 2;
  type Row = { refunds: Refund[]; by_itself: { credit: string; amount: number; how: string; from: string | null; case: string | null }[] };
  const row = async (r: Run): Promise<Row> => found(r.p), left = async (r: Run) => (await w.one<number>("SELECT public.trail_fare_left($1)::int", [r.p.id]))!;
  /** What could still go back if all of it fitted: what is owed for each credit, also for one that nobody has asked for or spoken about. */
  const wanted = ({ refunds: rows, by_itself }: Row) => rows.reduce((n, x) => n + x.owes, 0) + by_itself.filter((c) => c.how === "waits" && !rows.some((x) => x.credit === c.credit)).reduce((n, c) => n + c.amount, 0);

  // ── two operators ──
  // Each works under a case of their own and does what the rules say. They know what the carrier's money is and what they did themselves, and nothing of each other but what they are told when they try.
  /** Only this may be in their way: the bank decides, a refund is on its way, the other case has a credit or money that is not on record, there is not enough left for all that can still go back, or they have money that is not on record themselves.
   *  When they close, it can also be a credit that they have themselves. And what its payer is not offered, because the carrier states another one now or the processor refused it, is sent without a take-over. */
  const mayRefuse = async (r: Run, by: string, what: string, said: Said, now: Row) => assert.ok(said.error === "dispute_open" ? r.bank === "under_review" : said.error === "refund_waiting" ? now.refunds.some((x) => UNDERWAY.includes(x.state))
    : said.error === "by_hand" ? now.refunds.some((x) => what === `take over ${x.credit}` && x.owes && x.asks === null && ["short", "refused", "ended", "undone"].includes(x.state))
    : said.error === "too_much" ? wanted(now) > await left(r) : said.error === "promised" ? r.sent.some((s) => s.by === by)
    : said.error === "other_case" && [...r.has.values(), ...said.case === by ? [] : r.sent.map((s) => s.by)].includes(said.case!) && (said.case !== by || what === "close"), `${by}: ${what}: ${JSON.stringify(said)}`);
  const leaves = (r: Run, by: string, ref: string, minor: number) => { r.hand.push([ref, minor]); r.sent.push({ by, ref, minor }); return `${by} sends ${minor} for ${ref}`; };
  /** What a case puts on record about a credit ends that they have it. */
  const enters = (r: Run, by: string, ref: string, entry: string, what: Entry["what"], minor = 0) => { const theirs = r.has.get(ref) === by; if (theirs) r.has.delete(ref); r.entries.push({ by, ref, entry, what, minor, theirs, at: r.clock }); };
  /** Another name of the same money that nobody has said this about yet. */
  const twin = (r: Run, rows: Refund[], ref: string) => r.money.find((m) => m.ref !== ref && m.lot === lotOf(r, ref) && rows.some((x) => x.credit === m.ref && x.same_as === null));
  /** They sent money for this and did not put it on record yet, or somebody returned it on the website. */
  const gone = (r: Run, by: string, ref: string) => r.site === lotOf(r, ref) || r.sent.some((s) => s.by === by && lotOf(r, s.ref) === lotOf(r, ref));

  /** Before they send money by hand they look at the processor's page. There is money that somebody returned there and that is not known here yet, so they wait for its report. */
  const unseen = async (r: Run) => r.site !== null && await left(r) > 1200 - sum([...await refunds(r.p) as [string, number][], ...r.hand]) + r.sent.reduce((n, s) => n + s.minor, 0);

  /** An operator takes over the first credit that they can, or the last one, and sends what the answer says. `alone`: nothing else happens at that moment. */
  const takesOne = async (r: Run, by: string, { only, alone = true, via = other }: { only?: string; alone?: boolean; via?: Worker } = {}) => {
    const had = await row(r), all = [...had.by_itself.filter((c) => c.how === "waits"), ...had.refunds.filter((x) => x.asks)].map((c) => c.credit), credit = (steps(r) % 2 ? all : all.reverse()).find((ref) => (only ?? ref) === ref && !gone(r, by, ref) && !twin(r, had.refunds, ref)); if (!credit) return null;
    const said = await takeOver(r.p, credit, by, w.id.admin, via), now = await row(r), x = now.refunds.find((x) => x.credit === credit);
    if (!said.taken) { await mayRefuse(r, by, `take over ${credit}`, said, now); return `${credit}: ${JSON.stringify(said)}`; }
    assert.ok(x?.state === "held" && x.owes && x.asks, "support is asked about what they took over"); const whose = r.has.get(credit); assert.ok((whose ?? by) === by, `${by} got ${credit}, which ${whose} has`); r.has.set(credit, by); if (whose !== by) r.took.set(credit, { by, then: [...r.entries] });
    assert.equal(said.since !== null, whose === by, `since when they have ${credit} already: ${said.since}`);
    // At the same moment the server may have read something new, about which somebody has to say something first.
    if (alone || said.sends === null) assert.equal(said.sends, x.asks === "new" ? Math.min(x.owes, await left(r)) : null, `what can be sent now for ${credit}`);
    if (alone) assert.equal(said.stated, r.away ? null : r.money.at(-1)!.ref === credit, `whether the carrier states ${credit}`);
    return `${credit}: ${JSON.stringify(said)}${said.sends === null ? "" : `, ${leaves(r, by, credit, said.sends)}`}`;
  };
  /** They put on record what they sent. If something came up since, they say that it has left already. `atOnce`: nothing did. */
  const records = async (r: Run, by: string, atOnce = false) => {
    const one = r.sent.find((s) => s.by === by); if (!one) return null; let said: Said = await byHand(r.p, one.minor, by, one.ref), came = "";
    if (said.error) {
      const now = await row(r), clear = !["back", "changed"].includes(now.refunds.find((x) => x.credit === one.ref)?.asks ?? ""); came = `, ${said.error}`; assert.ok(!atOnce && (said.error !== "other_case" || one.again), `${by}: record ${one.ref}: ${JSON.stringify(said)}`);
      if (said.error !== "unclear" || clear) await mayRefuse(r, by, `record ${one.ref}`, said, now); said = await byHand(r.p, one.minor, by, one.ref, { already_sent: true });
    }
    assert.ok(said.entry, `${by}: what was sent for ${one.ref} goes on record: ${JSON.stringify(said)}`); r.sent.splice(r.sent.indexOf(one), 1); enters(r, by, one.ref, said.entry, "sent", one.minor);
    return `${by} put ${one.minor} for ${one.ref} on record${came}`;
  };
  /** The last thing that they have on record was wrong, for example the number of a transfer. That money has left all the same, and goes on record again later. If they had the credit until then, and nobody else took it over since, they have it again. */
  const wrong = async (r: Run, by: string, this_one = (e: Entry) => e.what !== "sent" || e.theirs) => {
    const at = r.entries.map((e) => e.by === by && this_one(e)).lastIndexOf(true); if (at < 0) return null; const [{ entry, ref, what, minor }] = r.entries.splice(at, 1) as [Entry]; await corrects(entry, by);
    if (what === "sent") r.sent.push({ by, ref, minor }); for (const one of r.sent) one.again = true; const open = !(await asked(r.p)).some(([credit]) => credit === ref);
    if (what === "own" && open) { const own = r.entries.filter((e) => e.ref === ref && e.what === "own").at(-1); if (own) r.since.set(ref, own.at); else { r.own.delete(ref); r.since.delete(ref); } }
    const took = r.took.get(ref); if (open && took?.by === by && !r.entries.some((e) => e.by === by && e.ref === ref && !took.then.includes(e))) r.has.set(ref, by);
    return `${by} corrected ${what === "sent" ? `${minor} for ${ref}` : what === "own" ? `that ${ref} is money of its own` : `that ${ref} is no further money`}`;
  };
  /** They say that it is the same money. If there are more names for it, all of them together are more than the one that stands for them, and they say that they know that. */
  const isSame = async (r: Run, by: string, ref: string, as: string): Promise<Said> => { const said = await same(r.p, ref, as, by); return said.error === "smaller" ? other.call("replaced", w.id.admin, r.p.id, { entry: randomUUID(), case: by, credit: ref, same_as: as, smaller: true }) : said; };
  /** They close the case. They see at the processor what it did, so they wait for the message about a refund that it made. `sends`: they say that they send all that is owed, as far as there is something left, or what is owed for the first one, and do it. */
  const shuts = async (r: Run, by: string, sends?: "all" | "first") => {
    const now = await row(r), { refunds: rows } = now, made = (await refunds(r.p)).map(([ref]) => ref), due = rows.filter((x) => x.owes && x.state !== "offered"), out: [string, number][] = []; if (rows.some((x) => x.state === "asked" && made.includes(x.credit))) return null;
    if (sends && (!due.length || await unseen(r) || due.some((x) => ["back", "changed"].includes(x.asks ?? "") || gone(r, by, x.credit) || twin(r, rows, x.credit)))) return null;
    if (sends) for (const x of sends === "all" ? due : due.slice(0, 1)) { const minor = Math.min(x.owes, await left(r) - sum(out)); if (minor > 0) out.push([x.credit, minor]); }
    const said = await closing(r.p, by, sum(out)); if (!said.closed) { if (!["conflict", "already_closed"].includes(said.error)) await mayRefuse(r, by, "close", said, now); return `${by} cannot close: ${JSON.stringify(said)}`; }
    return `${by} closed${out.map(([ref, minor]) => `, ${leaves(r, by, ref, minor)}`).join("")}`;
  };
  /** They read the payment and do the first thing that they can do about it. `own`: they leave it to its payer and do not send it themselves. Null: there is nothing for them. */
  const answers = async (r: Run, by: string, own: boolean): Promise<string | null> => {
    const now = await row(r), { refunds: rows } = now, open = r.money.flatMap((m) => rows.filter((x) => x.credit === m.ref && x.owes && x.state !== "offered").map((x) => ({ ...m, x }))), no: string[] = [];
    /** They say it, and hear whether it counts. */
    const say = async (what: string, said: Said, ref: string, is: Entry["what"], sent = 0) => { if (said.entry) { enters(r, by, ref, said.entry, is, sent); return `${by}: ${what}, ${said.owed} left`; } await mayRefuse(r, by, what, said, now); no.push(`${what}: ${said.error}`); return null; };
    for (const { ref, minor, x } of open) {
      // The carrier states more now than when they said that it went back on the website, and more did go back there. They correct that entry and say it again.
      if (r.site === lotOf(r, ref) && !x.asks && (await refunds(r.p) as [string, number][]).some(([one, there]) => one === "site" && there > x.amount - x.owes)) { const done = await wrong(r, by, (e) => e.ref === ref && e.what === "same"); if (done) return done; }
      if (gone(r, by, ref) && !(r.site === lotOf(r, ref) && x.asks === "back")) continue; // They put that on record first, or wait until the processor's report shows it.
      const also = twin(r, rows, ref);
      if (also) {
        // The older name is no further money. If another case has that one, it is the other way round, unless the carrier states more now.
        const [old, anew] = r.money.findIndex((m) => m.ref === ref) < r.money.indexOf(also) ? [{ ref, minor }, also] : [also, { ref, minor }], done = await say(`${old.ref} is ${anew.ref}`, await isSame(r, by, old.ref, anew.ref), old.ref, "same")
          ?? (old.minor < anew.minor ? null : await say(`${anew.ref} is ${old.ref}`, await isSame(r, by, anew.ref, old.ref), anew.ref, "same"));
        if (done) return done; continue;
      }
      if (r.site === lotOf(r, ref)) { const done = await say(`${ref} went back on the website`, await same(r.p, ref, null, by), ref, "same"); if (done) return done; continue; }
      if (x.asks && (own || x.asks !== "new")) { const done = await say(`${ref} is money of its own`, await byHand(r.p, 0, by, ref), ref, "own"); if (done) { r.since.set(ref, r.clock); r.own.add(ref); return done; } continue; }
      if (x.asks) { const done = await takesOne(r, by, { only: ref }); if (done?.includes('"taken"')) return done; no.push(done!); continue; }
      const most = Math.min(x.owes, await left(r)); if (!most || await unseen(r)) continue;
      const done = await say(`${most} by hand for ${ref}`, await byHand(r.p, most, by, ref), ref, "sent", most); if (done) { r.hand.push([ref, most]); return done; }
    }
    if (no.length) return `${by} is told no: ${no.join("; ")}`;
    // Nothing is left to say. What else brought the payment on their list they have looked at, and a refund without an end is not theirs to end.
    // Of what is owed nothing can be sent any more once all of the charge went back.
    const why = await reasons(r.p); return open.some(({ x }) => x.asks) || open.length && await left(r) > 0 || !why || /refund_(accepted|unanswered)/.test(why) ? null : shuts(r, by);
  };
  /** A server dies when it asks the processor for a refund: before that arrived, or after it took effect. */
  const dies = async (r: Run, when: "before" | "after", f: (by: Worker) => Promise<unknown>) => {
    const unused = w.loseReply("refundPayment", when), by = r.doomed ??= await w.worker();
    try { const said = await f(by); unused(); return `it asked for no refund${said ? ` (${said})` : ""}`; } catch (why) { if (!(why instanceof WorkerGone)) throw why; r.doomed = null; return `it is gone`; }
  };
  /** Its payer asks for what the carrier states now. They know what they got, so they do not ask for the same money once more under another name. */
  const takes = async (r: Run, by: Worker) => { const { ref, lot } = r.money.at(-1)!, got = [...await asked(r.p) as [string, number][], ...r.hand]; return got.some(([one]) => one !== ref && lotOf(r, one) === lot) ? null : JSON.stringify(await r.p.presses(by)); }, runs = async (r: Run, by = other) => { await wait(r, 1 / 60); await tick(by); };
  const without = async (r: Run, method: string, answer: unknown) => { w.refuse({ method, answer } as any); try { await runs(r); } finally { w.refuse(null); } return ""; };

  /** Everything that can happen, how often, and what came of it. Null: it cannot happen now. */
  const EVENTS: Record<string, [number, (r: Run) => Promise<string | null>]> = {
    "the carrier credits more": [5, async (r) => room(r) < 200 ? null : credits(r, r.money.at(-1)!.lot + 1, 200)],
    "the carrier credits far more than was charged": [2, async (r) => r.money.some((m) => m.minor >= 1000) ? null : credits(r, r.money.at(-1)!.lot + 1, 1000)],
    "the carrier states the same money anew": [4, async (r) => { const m = r.money.at(-1)!; return r.site === m.lot ? null : credits(r, m.lot, m.minor); }],
    "the carrier corrects the amount": [1, async (r) => { const m = room(r) < 100 ? null : await untouched(r); if (m) m.minor += 100; return m && says(r, m); }],
    "the carrier goes away": [1, async (r) => { if (r.away) return null; r.away = carrierAway(); return ""; }],
    "the carrier is back": [2, async (r) => { if (!r.away) return null; r.away(); r.away = null; return ""; }],
    "nobody can read the carrier for a week": [4, async (r) => { r.away ??= carrierAway(); for (const hours of [25, 24 * 8, 1]) { await wait(r, hours); await runs(r); } return ""; }],
    "the payer looks": [2, async (r) => `offered ${await offer(r.p)}`],
    "the payer asks for it": [5, async (r) => r.away ? null : takes(r, worker)],
    "the payer asks for it, and the server dies before the refund": [1, async (r) => r.away ? null : dies(r, "before", (by) => takes(r, by))],
    "the payer asks for it, and the server dies after the refund": [1, async (r) => r.away ? null : dies(r, "after", (by) => takes(r, by))],
    "the payer asks for it while the server runs": [1, async (r) => r.away ? null : (await Promise.all([takes(r, worker), runs(r)]))[0] ?? ""],
    "an hour passes": [1, async (r) => { await wait(r, 1); return ""; }],
    "a day passes": [2, async (r) => { await wait(r, 25); return ""; }],
    "the server runs": [2, async (r) => { await runs(r); return ""; }],
    "a day passes and the server runs": [3, async (r) => {
      await wait(r, 25); await runs(r); await runs(r); if (r.away || r.bank === "under_review" || !await w.one("SELECT public.trail_fare_left($1)>0", [r.p.id])) return "";
      const { refunds: rows, by_itself } = await row(r); assert.ok([...rows, ...by_itself].some((x) => x.credit === r.money.at(-1)!.ref), "what the carrier credits is on record after a day"); return "";
    }],
    "the server runs and dies before the refund": [1, async (r) => dies(r, "before", (by) => runs(r, by))],
    "the server runs and dies after the refund": [1, async (r) => dies(r, "after", (by) => runs(r, by))],
    "the processor refuses every refund for good": [3, async (r) => { await refusing(() => runs(r)); return ""; }],
    "the processor answers no refund": [1, (r) => without(r, "refundPayment", silent)],
    "the processor cannot be read": [1, (r) => without(r, "getPaymentIntent", silent)],
    "the processor's messages come": [2, async () => `${(await w.deliver(other)).length}`],
    "somebody returns it on the processor's website": [2, async (r) => { const m = r.site === null ? await untouched(r) : null; if (!m || m.minor + r.sent.reduce((n, s) => n + s.minor, 0) > await left(r)) return null; // Nobody there can see what support sent and did not put on record yet, so more than was charged could go back. README, known limits.
      r.site = m.lot; await onItsSite(r.p, m.minor); return `${m.ref} ${m.minor}`; }],
    "the payer's bank asks": [1, async (r) => { if (r.bank) return null; r.bank = "under_review"; await bankSays(r.p, r.bank, 0); return ""; }],
    "the payer's bank gives up": [2, async (r) => { if (r.bank !== "under_review") return null; r.bank = "won"; await bankSays(r.p, r.bank, 1); return ""; }],
    "support takes one over while the server runs": [1, async (r) => (await Promise.all([takesOne(r, ONE, { alone: false, via: worker }), runs(r)]))[0]],
    "support takes one over while the payer asks for it": [1, async (r) => { if (r.away) return null; const [one, said] = await Promise.all([takesOne(r, ONE, { alone: false }), takes(r, worker)]); return `${one}, ${said}`; }],
  };
  for (const [who, by] of [["support", ONE], ["another operator", TWO]] as const) Object.assign(EVENTS, {
    [`${who} takes one over and sends it`]: [4, (r: Run) => takesOne(r, by)],
    [`${who} takes one over, sends it and puts that on record`]: [2, async (r: Run) => { if (r.sent.some((s) => s.by === by)) return null; const said = await takesOne(r, by); return said && `${said}; ${await records(r, by, true) ?? "nothing to put on record"}`; }],
    [`${who} puts on record what they sent`]: [2, (r: Run) => records(r, by)],
    [`${who} corrects what is on record`]: [2, (r: Run) => wrong(r, by)],
    [`${who} says what the first one is, or sends it`]: [1, (r: Run) => answers(r, by, false)],
    [`${who} says what the first one is, or leaves it to the payer`]: [2, (r: Run) => answers(r, by, true)],
    [`${who} closes the case`]: [1, (r: Run) => shuts(r, by)],
    [`${who} closes the case and sends the money`]: [1, (r: Run) => shuts(r, by, "all")],
    [`${who} closes the case and sends the money for the first one`]: [1, (r: Run) => shuts(r, by, "first")],
  } satisfies typeof EVENTS);

  /** What has to be true after every single event. */
  const holds = async (r: Run) => {
    const went = await refunds(r.p) as [string, number][], back = [...went, ...r.hand], { refunds: rows, by_itself: self } = await row(r), owed = await owes(r.p), list = await listed(r.p), requests = await asked(r.p);
    assert.equal(new Set(went.map(([ref]) => ref)).size, went.length, "one refund for a credit at most"); assert.ok(sum(back) <= 1200, "never more than was charged");
    for (const lot of lots(r)) { const minor = sum(back.filter(([ref]) => lotOf(r, ref) === lot)); assert.ok(minor <= newest(r, lot).minor, `${minor} went back for ${newest(r, lot).ref}, which is ${newest(r, lot).minor}`); }
    for (const [ref] of went) assert.ok(!r.has.has(ref), `${ref} is support's`);
    for (const ref of r.has.keys()) { const x = rows.find((x) => x.credit === ref); assert.ok(x && x.state !== "offered" && x.same_as === null, `${ref} is support's, so it is not there for its payer and stands behind no other one`); }
    assert.deepEqual(self.filter((c) => c.how === "taken").map((c) => [c.credit, c.case]), [...r.has].sort(([a], [b]) => a < b ? -1 : 1), "a case has a credit until it has something on record for it");
    // It goes by itself after a day, and not before. Only the first one does, and what support called money of its own.
    for (const { credit, how } of self) if (how === "waits" && !r.since.has(credit)) r.since.set(credit, r.clock); else if (how === "asked" && r.since.has(credit)) {
      const hours = r.clock - r.since.get(credit)!; r.since.delete(credit); assert.ok(hours > 23.9, `${credit} was asked for after ${hours} hours`); assert.ok(requests.length === 1 || r.own.has(credit), `${credit} went by itself, and it is not the first one`);
    }
    // Without support, all that is owed is there for its payer. What has no time at which it goes by itself is not the first one, or it is on support's list, or the bank decides.
    const waits = self.filter((c) => c.how === "waits"), theirs = waits.reduce((n, c) => n + c.amount, 0); if (!list) assert.ok(room(r) < 0 ? owed <= theirs : owed === theirs, `nobody is asked, so all that is owed is there for its payer: ${owed} of ${theirs}`);
    for (const c of waits) assert.ok(c.from !== null || list || r.bank === "under_review" || requests.length, `${c.credit} waits, and nobody knows for what`);
    // What support called money of its own waits for something that they can see, unless another refund is on its way.
    for (const c of waits) if (c.from === null && r.bank !== "under_review" && rows.some((x) => x.credit === c.credit) && !rows.some((x) => UNDERWAY.includes(x.state)))
      assert.ok(await w.one("SELECT public.trail_fare_open_case($1) OR public.trail_fare_to_settle($1)<>'{}' OR (public.trail_fare_operator_row($1)->>'refund_ended')::boolean", [r.p.id]), `${c.credit} is money of its own and waits, and support does not see for what`);
    return `${Math.round(r.clock)} h, owes ${owed}, ${rows.map((x) => `${x.credit} ${x.state} ${x.owes} ${x.asks ?? ""}`).join(", ")}; ${self.map((c) => `${c.credit} ${c.how} ${c.amount} ${c.from ?? c.case ?? ""}`).join(", ")}${list ? "; listed" : ""}; back ${JSON.stringify(back)}${r.sent.length ? `; not on record ${JSON.stringify(r.sent)}` : ""}`;
  };
  /** Everybody is there again and does what they have to. After a week support is asked about what does not go by itself and nobody took. Then all that anybody ever read goes back, once. */
  const settles = async (r: Run, own: boolean) => {
    const day = async () => { await wait(r, 25); await runs(r); await runs(r); await w.deliver(other); };
    r.away?.(); r.away = null; await EVENTS["the payer's bank gives up"]![1](r);
    for (let days = 0, open = true; open; days++, own = !own) {
      assert.ok(days < 12, "it comes to an end");
      for (const by of [ONE, TWO]) for (let said: string | null = "", n = 0; said !== null && !/ is told no/.test(said); n++) { assert.ok(n < 20, "support has said everything"); said = await records(r, by) ?? await answers(r, by, own); if (said) r.log.push(said); }
      await day(); if (days % 2) for (const hours of [24 * 8, 1]) { await wait(r, hours); await runs(r); await runs(r); } await w.deliver(other); r.log.push(`${days % 2 ? "a week and a day" : "a day"} later: ${await holds(r)}`);
      open = await owes(r.p) > 0 || await listed(r.p) !== null || (await row(r)).refunds.some((x) => UNDERWAY.includes(x.state));
    }
    const read = new Map((await w.all<{ credit: string; minor: number }>(`SELECT h.key AS credit,(h.value->>'amount_minor')::int AS minor FROM public.trail_fare_instructions g CROSS JOIN LATERAL jsonb_each(g.held_credits) h WHERE g.id=$1
      UNION ALL SELECT credit,amount_minor::int FROM public.trail_fare_credit_requests WHERE instruction=$1`, [r.p.id])).map((c) => [c.credit, c.minor]));
    // What somebody returned on the website was as much as the carrier said then, also if nobody here has read that.
    const went = await refunds(r.p) as [string, number][], site = went.find(([ref]) => ref === "site")?.[1] ?? 0, due = lots(r).map((lot) => Math.max(read.get(r.money.filter((m) => m.lot === lot && read.has(m.ref)).at(-1)?.ref ?? "") ?? 0, r.site === lot ? site : 0));
    assert.equal(sum([...went, ...r.hand]), Math.min(due.reduce((n, minor) => n + minor, 0), 1200), "all of it went back, as far as it was charged, and nothing else"); assert.deepEqual(r.sent, [], "all of it is on record");
    assert.deepEqual([(await booked(r.p)).reduce((n, minor) => n + minor, 0), await offer(r.p)], [sum(went), null], "the books have what the processor returned, and the payer is offered nothing more");
    await day(); assert.deepEqual([await refunds(r.p), await owes(r.p), await listed(r.p)], [went, 0, null], "that was all");
  };

  it("K135 whoever does what in whatever order: never more goes back than was charged, never twice for one credit, and what is owed goes back by itself, can be taken by its payer or is on support's list", async (t) => {
    await start(); const logs: string[] = [];
    try {
      // Much of it cannot happen when its turn comes. So more is drawn than is needed, and an order ends after STEPS that did happen.
      const order = fc.array(fc.constantFrom(...Object.entries(EVENTS).flatMap(([name, [often]]) => Array<string>(often).fill(name))), { minLength: 3 * STEPS, maxLength: 3 * STEPS + 1 });
      const result = await fc.check(fc.asyncProperty(order, async (names) => {
        await aside(); const r: Run = { p: await paid(), money: [], away: null, bank: "", site: null, hand: [], sent: [], entries: [], has: new Map(), took: new Map(), own: new Set(), clock: 0, since: new Map(), doomed: null, log: [] }; r.log.push(`the carrier credits ${credits(r, 1, 300)}`);
        let now = "";
        try { for (const name of names) { if (steps(r) === STEPS) break; now = name; const said = await EVENTS[name]![1](r); if (said !== null) r.log.push(`${name}${said && `: ${said}`}`, `    ${await holds(r)}`); } now = "everybody settles it"; await settles(r, names.length % 2 === 1); }
        catch (why) { throw new Error(`${r.log.join("\n")}\n${now}:\n${(why as Error).stack}`); } finally { r.away?.(); await r.doomed?.stop(); logs.push(r.log.join("\n")); }
      }), { seed: SEED, numRuns: RUNS });
      w.evidence("K135-orders", { seed: SEED, runs: result.numRuns, failed: result.failed, path: result.counterexamplePath, counterexample: result.counterexample, logs });
      assert.ok(!result.failed, `${fc.defaultReportMessage(result) ?? ""}\n${String(result.errorInstance)}`); assert.equal(result.numRuns, RUNS);
      // Orders that never come to these would pass without testing anything.
      const met = Object.entries({ "went back by itself": /; r\d+ asked/, "was asked for by its payer": /the payer asks for it.*refunded"/, "was taken over": /"taken":true/, "was sent by hand": / sends \d+ for r|\d+ by hand for r/, "was not on record at once": /not on record/, "was on record and corrected": / corrected \d+/, "was called something that it is not": / corrected that/, "was somebody else's": /other_case/,
        "was left to its payer": /is money of its own/, "was stuck": / stuck /, "came after another one was asked for": / waits \d+ [;,]| waits \d+ $/, "had a server that died": /it is gone/, "was refused by the processor": / refused /, "was the same money as another one": /r\d+ is r\d+/, "waited for the bank": /the payer's bank asks/, "was more than what was left": /too_much/, "was not taken over beside what the same case had promised": /"promised"/, "was in the way of an amount that somebody says by closing": /cannot close: .*other_case/ }).map(([what, line]) => [what, logs.filter((log) => line.test(log)).length] as const);
      t.diagnostic(`seed ${SEED}, ${RUNS} orders: ${met.map(([what, n]) => `${n} ${what}`).join(", ")}`);
    } finally { await stop(); }
  });
});
