/**
 * rabFinanceRollbackProposals.db.test.ts: taking Finance's two proposals back (fixtures/rabDuplicateDecisionsRollbackProposal.sql,
 * fixtures/rabChangeFinanceRollbackProposal.sql).
 *
 * An installation that nothing has gone through goes away without a trace: every function, table, column, constraint, index,
 * trigger, view and grant is what it was before. One that was used does not: a decision, a record of money, or a booking that
 * only these files keep from being paid out wrongly stays where it is.
 *
 * The second part loads all six proposals in their order and takes them back in reverse. Four of them, and their rollbacks,
 * belong to other work and are not part of this branch; without them it skips, and says so.
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { settleBookingChanges } from "../../services/payments/bookingPayments/changeRefunds.ts";
import { supabaseDuplicateFinance } from "./fixtures/changeStore.ts";
import { resolveDuplicatePayment } from "../../services/payments/bookingPayments/duplicateResolution.ts";
import { supabaseDisputeFinance, writeOffDebt } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import { repeatRefund } from "../../services/payments/bookingPayments/refunds.ts";
import { NET, financeProposalWorld, raised, type Earned, type FinanceWorld } from "./financeProposalWorld.ts";
import { HAVE_DB } from "./localDb.ts";

const at = (name: string) => new URL(`./fixtures/${name}.sql`, import.meta.url), text = (name: string) => readFileSync(at(name), "utf8");
const undo = (name: string) => name.replace(/Proposal$/, "RollbackProposal");
const WHY = "Compared both charges at Stripe";

/** Every object of the public schema with its grants, one to a line. */
const SHAPE = `SELECT coalesce(string_agg(x, E'\\n' ORDER BY x),'') FROM (
  SELECT 'function '||p.oid::regprocedure||' '||md5(pg_get_functiondef(p.oid))||' '||(SELECT string_agg(a::text,',' ORDER BY a::text) FROM unnest(coalesce(p.proacl,acldefault('f',p.proowner))) a) AS x FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f'
  UNION ALL SELECT 'relation '||c.relkind::text||' '||c.relname||' '||c.relrowsecurity||' '||coalesce((SELECT string_agg(a::text,',' ORDER BY a::text) FROM unnest(coalesce(c.relacl,acldefault('r',c.relowner))) a),'')||' '||CASE WHEN c.relkind='v' THEN md5(pg_get_viewdef(c.oid)) ELSE '' END
    FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','v','m','S','p')
  UNION ALL SELECT 'column '||c.relname||'.'||a.attname||' '||format_type(a.atttypid,a.atttypmod)||' '||a.attnotnull||' '||coalesce(pg_get_expr(d.adbin,d.adrelid),'')||' '||coalesce(a.attacl::text,'')
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','v','p') AND a.attnum>0 AND NOT a.attisdropped
  UNION ALL SELECT 'constraint '||conrelid::regclass||' '||conname||' '||pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace AND conrelid<>0
  UNION ALL SELECT 'index '||indexdef FROM pg_indexes WHERE schemaname='public'
  UNION ALL SELECT 'policy '||tablename||' '||policyname||' '||coalesce(qual,'')||' '||coalesce(with_check,'') FROM pg_policies WHERE schemaname='public'
  UNION ALL SELECT 'trigger '||tgrelid::regclass||' '||tgname||' '||tgenabled::text||' '||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal) q`;

function parts(f: () => FinanceWorld) {
  const shape = () => f().w.one<string>(SHAPE);
  /** "allowed", or why not. Each file is a transaction of its own, so a refused one has changed nothing. */
  const run = async (name: string) => { const said = await raised(f().w.db.query(text(name))); if (said !== "allowed") await f().w.db.query("ROLLBACK"); return said; };
  const lines = (a: string, b: string) => { const have = new Set(b.split("\n")); return a.split("\n").filter((l) => !have.has(l)); };
  /** Nothing that was there is missing, and nothing is there that was not. */
  const same = async (was: string, when: string) => { const now = await shape(); assert.deepEqual([lines(was, now), lines(now, was)], [[], []], when); };
  return { shape, run, same };
}

describe("taking it back beside a bank transfer that was entered by mistake", { skip: !HAVE_DB }, () => {
  const NAME = "rabDuplicateDecisionsProposal";
  let f: FinanceWorld;
  const { run } = parts(() => f);
  before(async () => { f = await financeProposalWorld([text(NAME)]); });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  it("11.00 go back by hand, and 4393 still counts the entry, so a later refund of the rest stops at 22.00. Installed again, Finance opens the refund, and all of it goes back", async () => {
    const { duplicates: _, transfers: __, ...older } = f.deps, on = (yes: boolean) => f.w.one(`SELECT public.rab_${yes ? "enable" : "disable"}_payouts('database owner','Taking the file back')`);
    const b = await f.completed(await f.paid("entered_by_mistake"));
    await f.refunded(b, b.payment, 1100);
    const r = await f.w.one<{ id: string; ref: string; intent: string }>("SELECT jsonb_build_object('id',r.id,'ref',r.refund_ref,'intent',p.intent_ref) FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id WHERE p.id=$1", [b.payment]);
    f.sim.control.settleRefund(r.ref, "failed");
    await f.deliver();
    assert.equal((await f.w.one<Record<string, unknown>>("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", [f.fin, r.id, WHY]))["refused"], undefined);
    await on(false);
    assert.equal(await run(undo(NAME)), "allowed");
    f.sim.control.refundByHand(r.intent, 1100);
    await f.deliver(older);
    // A refund that is asked for in the second of one by hand could be the same one: the provider's side refuses it.
    await new Promise((next) => setTimeout(next, 1100));
    const most = await f.refund(b, b.payment, 3300, older);
    assert.deepEqual([most.httpStatus, most.body["leftMinor"]], [409, 2200], JSON.stringify(most.body));
    assert.equal(await run(NAME), "allowed");
    assert.equal((await f.reopened(r.id)).httpStatus, 200);
    await f.refunded(b, b.payment, 3300);
    assert.equal(await f.w.one("SELECT amount_refunded_minor::int FROM public.rent_buddy_booking_payments WHERE id=$1", [b.payment]), 4400);
  });
});

describe("taking back Finance's decisions about second payments", { skip: !HAVE_DB }, () => {
  const NAME = "rabDuplicateDecisionsProposal";
  let f: FinanceWorld;
  const { shape, run, same } = parts(() => f);
  before(async () => { f = await financeProposalWorld([]); });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  it("unused, it goes away without a trace, and can be installed again", async () => {
    // Every booking has at most one payment here. What Finance decided about other things is no use of it.
    const b = await f.paid("once"), { closes } = await f.disputed(b.payment);
    await closes("lost", 1);
    // What 4394's rollback does with its guard, which this file changes.
    const guardGoes = async () => { const said = await raised(f.w.db.query("BEGIN; DROP TRIGGER rab_payout_api_guard ON public.rent_buddy_monthly_payouts; DROP FUNCTION public.rab_payout_api_guard()")); await f.w.db.query("ROLLBACK"); return said; };
    const was = await shape();
    assert.equal(await guardGoes(), "allowed");
    assert.equal(await run(NAME), "allowed");
    const installed = await shape();
    assert.notEqual(installed, was);
    assert.match(await guardGoes(), /other objects depend on it/, "4394 is not taken off under it");
    assert.equal(await run(undo(NAME)), "allowed");
    await same(was, "after the rollback");
    assert.equal(await guardGoes(), "allowed");
    assert.notEqual(await run(undo(NAME)), "allowed", "there is nothing to take back twice");
    assert.equal(await run(NAME), "allowed");
    await same(installed, "installed again");
  });

  it("a bank transfer was entered and nobody confirmed it: it stays while payouts are on. With payouts off it goes away, and nothing is paid out", async () => {
    const { duplicates: _, transfers: __, ...older } = f.deps, on = (yes: boolean) => f.w.one(`SELECT public.rab_${yes ? "enable" : "disable"}_payouts('database owner','Taking the file back')`);
    const b = await f.completed(await f.paid("entered"));
    await f.refunded(b, b.payment, 1100);
    const r = await f.w.one<{ id: string; ref: string }>("SELECT jsonb_build_object('id',id,'ref',refund_ref) FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]);
    f.sim.control.settleRefund(r.ref, "failed");
    await f.deliver();
    const closed = await f.w.one<Record<string, unknown>>("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", [f.fin, r.id, WHY]);
    assert.equal(closed["refused"], undefined, JSON.stringify(closed));
    const planned = async () => { assert.deepEqual(await f.planning(1, [b.payment], older), [null]); return (await f.payoutOf(b.payment))!; };
    const installed = await shape();
    assert.equal(await run(undo(NAME)), "transfer_not_confirmed");
    await same(installed, "after the refusal");
    assert.equal(await f.send(await planned(), older), "transfer_not_confirmed");
    assert.equal(await on(false), true);
    assert.equal(await run(undo(NAME)), "allowed");
    assert.equal(await f.w.one("SELECT to_regprocedure('public.rab_unconfirmed_transfers()')"), null);
    const payout = await planned();
    assert.equal(await f.send(payout, older), "payouts_not_enabled");
    assert.deepEqual([await run(NAME), await on(true), await f.send(payout, older)], ["allowed", true, "transfer_not_confirmed"]);
    await same(installed, "installed again");
  });

  it("a booking that was paid twice waits for Finance, and after that Finance's decision is on record: it stays, whole", async () => {
    const b = await f.paid("twice"), late = await f.again(b), installed = await shape();
    assert.equal(await run(undo(NAME)), "second_payment_undecided");
    await f.refunded(b, late.id);
    assert.equal(await run(undo(NAME)), "second_payment_undecided", "the refund alone settles nothing");
    const decided = await resolveDuplicatePayment(f.deps, supabaseDuplicateFinance(f.bridge.client), { paymentId: late.id, replacesId: null, operatorUserId: f.fin, reason: WHY });
    assert.equal(decided.httpStatus, 200, JSON.stringify(decided.body));
    assert.equal(await run(undo(NAME)), "duplicate_decisions_in_use");
    await same(installed, "after three refusals");
  });

  it("a bank transfer that Finance confirmed is on record nowhere else: it stays, also when it was taken back. So does the opening of a refund that was closed wrongly", async () => {
    // In a database of its own, where nothing else keeps the file from going.
    await f.close();
    f = await financeProposalWorld([text(NAME)]);
    const b = await f.paid("transfer"), installed = await shape();
    await f.refunded(b, b.payment);
    const [r] = await f.w.all<{ id: string; refund_ref: string }>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds");
    f.sim.control.settleRefund(r!.refund_ref, "failed");
    await f.deliver();
    const closed = await f.w.one<Record<string, unknown>>("SELECT public.rab_close_failed_refund($1,$2,4400,4400,$3)", [f.fin, r!.id, WHY]);
    assert.equal(closed["refused"], undefined, JSON.stringify(closed));
    // Entered wrongly, opened again, and closed again: that record goes nowhere either.
    const opened = await f.reopened(r!.id);
    assert.deepEqual([opened.httpStatus, await run(undo(NAME))], [200, "duplicate_decisions_in_use"], JSON.stringify(opened.body));
    assert.equal((await f.w.one<Record<string, unknown>>("SELECT public.rab_close_failed_refund($1,$2,4400,4400,$3,$4)", [f.fin, r!.id, WHY, opened.body["decisionId"]]))["refused"], undefined);
    const sent = await f.transfer(r!.id, 4400);
    assert.deepEqual([sent.httpStatus, await run(undo(NAME))], [200, "duplicate_decisions_in_use"], JSON.stringify(sent.body));
    assert.equal((await f.transferBack(String(sent.body["decisionId"]))).httpStatus, 200);
    assert.equal(await run(undo(NAME)), "duplicate_decisions_in_use");
    await same(installed, "after three refusals");
  });

  it("Finance settled a refund that the provider made after it had been closed: how much the traveller got twice is on record nowhere else, so it stays", async () => {
    await f.close();
    f = await financeProposalWorld([text(NAME)]);
    const b = await f.paid("made"), installed = await shape();
    await f.refunded(b, b.payment);
    const [r] = await f.w.all<{ id: string; refund_ref: string }>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds");
    f.sim.control.settleRefund(r!.refund_ref, "failed");
    await f.deliver();
    assert.equal((await f.w.one<Record<string, unknown>>("SELECT public.rab_close_failed_refund($1,$2,4400,4400,$3)", [f.fin, r!.id, WHY]))["refused"], undefined);
    await new Promise((later) => setTimeout(later, 1001 - (Date.now() % 1000)));
    f.sim.control.settleRefund(r!.refund_ref, "succeeded");
    await f.deliver();
    assert.equal((await f.settledMade(r!.id, 4400, { reference: "SEEN-LATER" })).httpStatus, 200);
    assert.equal(await run(undo(NAME)), "duplicate_decisions_in_use");
    await same(installed, "after the refusal");
  });
});

describe("bank transfers that were entered before Finance's file about them was installed", { skip: !HAVE_DB }, () => {
  let f: FinanceWorld;
  const { run } = parts(() => f), NAME = "rabDuplicateDecisionsProposal";
  before(async () => { f = await financeProposalWorld([]); });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  it("one that is not paid out yet waits from then on. Where the Buddy had been paid it, nothing is taken from other bookings until Finance confirms the transfer, and then it comes off later ones", async () => {
    const { duplicates: _, transfers: __, ...older } = f.deps, one = <T,>(sql: string, ...of: unknown[]) => f.w.one<T>(sql, of);
    const balance = (id: string) => one<number>("SELECT public.rab_payout_balance((SELECT recipient_party_id FROM public.rent_buddy_booking_payments WHERE id=$1),'USD',NULL)::int", id);
    const pays = async (back: number, id: string, by = f.deps): Promise<unknown[]> => { assert.deepEqual(await f.planning(back, [id], by), [null]); const payout = (await f.payoutOf(id))!; return [await f.send(payout, by), (await f.payoutRow(payout))["amount"], await balance(id)]; };
    const bouncedAndEntered = async (id: string) => {
      const r = (await f.w.all<{ id: string; refund_ref: string }>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [id]))[0]!;
      f.sim.control.settleRefund(r.refund_ref, "failed");
      await f.deliver(older);
      const closed = await one<Record<string, unknown>>("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", f.fin, r.id, WHY);
      assert.equal(closed["refused"], undefined, JSON.stringify(closed));
      return r.id;
    };
    // The first Buddy was paid the rest of a booking, then its refund bounced, and 4393 paid them the 11.00 with their next one.
    const b = await f.completed(await f.paid("before", older)), next = await f.completed(await f.another(b, older));
    for (const [months, x] of [[2, b], [1, next]] as const) await f.w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-make_interval(months=>$2), dispute_window_expires_at=dispute_window_expires_at-make_interval(months=>$2) WHERE id=$1", [x.booking, months]);
    await f.refunded(b, b.payment, 1100, older);
    assert.deepEqual(await pays(4, b.payment, older), ["requested", NET - 900, 0], f.trouble());
    const paidOut = await bouncedAndEntered(b.payment);
    assert.deepEqual([await balance(b.payment), await pays(3, next.payment, older)], [1100, ["requested", NET + 1100, 0]], f.trouble());
    // The second one's payment was planned after the entry, and has not left.
    const c = await f.completed(await f.paid("planned", older));
    await f.refunded(c, c.payment, 1100, older);
    const waiting = await bouncedAndEntered(c.payment);
    assert.deepEqual(await f.planning(2, [c.payment], older), [null]);
    const plan = (await f.payoutOf(c.payment))!;

    assert.equal(await run(NAME), "allowed");
    assert.deepEqual((await f.w.all<Record<string, unknown>>("SELECT refund_id, open_minor::int, already_paid_out FROM public.rab_unconfirmed_transfers()")).map((x) => Object.values(x)).sort(), [[paidOut, 1100, true], [waiting, 1100, false]].sort());
    assert.deepEqual([await f.send(plan, older), await f.planning(2, [c.payment])], ["transfer_not_confirmed", ["transfer_not_confirmed"]]);
    assert.equal((await f.transfer(waiting, 1100)).httpStatus, 200);
    assert.deepEqual(await pays(2, c.payment), ["requested", NET - 900, 0], f.trouble());

    const third = await f.completed(await f.another(b));
    assert.deepEqual([await balance(b.payment), await pays(2, third.payment)], [0, ["requested", NET, 0]], f.trouble());
    assert.deepEqual([(await f.transfer(paidOut, 1100)).httpStatus, await balance(b.payment)], [200, -1100]);
    assert.deepEqual(await pays(1, (await f.completed(await f.another(b))).payment), ["requested", NET - 1100, 0], f.trouble());
  });

  it("4393 had paid the 11.00 together with something that the Buddy owed: nothing is asked back until Finance confirms the transfer. After that it is no debt that can be written off, and a refund that is opened again is not taken from the Buddy twice", async () => {
    await f.close();
    f = await financeProposalWorld([]);
    const { duplicates: _, transfers: __, ...older } = f.deps, one = <T,>(sql: string, ...of: unknown[]) => f.w.one<T>(sql, of);
    const party = (b: Earned) => one<string>("SELECT recipient_party_id FROM public.rent_buddy_booking_payments WHERE id=$1", b.payment), balance = async (b: Earned) => one<number>("SELECT public.rab_payout_balance($1,'USD',NULL)::int", await party(b));
    const intent = (b: Earned) => one<string>("SELECT intent_ref FROM public.rent_buddy_booking_payments WHERE id=$1", b.payment);
    const pays = async (back: number, b: Earned, by = f.deps): Promise<unknown[]> => { assert.deepEqual(await f.planning(back, [b.payment], by), [null]); const payout = (await f.payoutOf(b.payment))!; const sent = [await f.send(payout, by), (await f.payoutRow(payout))["amount"], await balance(b)]; f.sim.control.payPayout((await f.payoutRow(payout))["payout_ref"]); await f.deliver(by); return sent; };
    const all: { b: Earned; refund: string; says: boolean; opens: boolean }[] = [];
    for (const says of [true, false]) for (const opens of [false, true]) {
      const b = await f.completed(await f.paid(`netted_${says}_${opens}`, older)), fell = await f.completed(await f.another(b, older)), next = await f.completed(await f.another(b, older));
      for (const [months, x] of [[2, b], [2, fell], [1, next]] as const) await f.w.db.query("UPDATE public.rent_buddy_bookings SET completed_at=completed_at-make_interval(months=>$2), dispute_window_expires_at=dispute_window_expires_at-make_interval(months=>$2) WHERE id=$1", [x.booking, months]);
      await f.refunded(b, b.payment, 1100, older);
      assert.deepEqual(await pays(4, b, older), ["requested", 2 * NET - 900, 0], f.trouble());
      const [r] = await f.w.all<{ id: string; refund_ref: string }>("SELECT id, refund_ref FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=$1", [b.payment]);
      f.sim.control.settleRefund(r!.refund_ref, "failed");
      await f.deliver(older);
      assert.equal((await one<Record<string, unknown>>("SELECT public.rab_close_failed_refund($1,$2,1100,1100,$3)", f.fin, r!.id, WHY))["refused"], undefined);
      f.sim.control.refundByHand(await intent(fell), 440);
      await f.deliver(older);
      assert.deepEqual([await balance(b), await pays(3, next, older)], [1100 - 360, ["requested", NET + 1100 - 360, 0]], f.trouble());
      if (!says) await f.w.db.query("SET session_replication_role=replica").then(async () => f.w.db.query("UPDATE public.rent_buddy_monthly_payouts SET refunds_counted=NULL, settled=NULL WHERE recipient_party_id=$1", [await party(b)])).finally(() => f.w.db.query("RESET session_replication_role"));
      all.push({ b, refund: r!.id, says, opens });
    }
    assert.equal(await run(NAME), "allowed");
    for (const { b, refund, says, opens } of all) {
      const at_ = JSON.stringify({ says, opens });
      assert.equal(await balance(b), 0, at_);
      if (opens) {
        assert.equal((await f.reopened(refund)).httpStatus, 200);
        const p = await f.deps.store.listPaymentsForBooking(b.booking), rows = await f.deps.store.listRefundsForPayment(b.payment);
        assert.ok(p.ok && rows.ok);
        const again = await repeatRefund(f.deps, p.value[0]!, rows.value.find((x) => x.id === refund)!);
        assert.deepEqual([await balance(b), again.httpStatus, again.body["error"]], [-1100, 409, "prior_payout_review"], at_);
        // Finance sends it in Stripe, as any refund after a payout. The Buddy owes it already, and not a second time.
        f.sim.control.refundByHand(await intent(b), 1100);
        await f.deliver();
        assert.equal(await balance(b), -1100, at_);
      } else {
        assert.equal((await f.transfer(refund, 1100)).httpStatus, 200);
        const off = await writeOffDebt(supabaseDisputeFinance(f.bridge.client), { partyId: await party(b), currency: "USD", operatorUserId: f.fin, reason: WHY, paymentId: b.payment, amountMinor: 1100, seenMinor: 1100 });
        assert.deepEqual([off.httpStatus, off.body["error"], await balance(b)], [409, "not_this_charge", -1100], at_);
      }
      assert.deepEqual(await pays(2, await f.completed(await f.another(b))), ["requested", NET - 1100, 0], `${at_} ${f.trouble()}`);
    }
  });
});

const ORDER = ["bookingMaterialChangeProposal", "bookingCaptureOutcomeProposal", "rabDuplicateDecisionsProposal", "rabChangeFinanceProposal", "bookingSupplementaryCaptureProposal", "bookingMaterialChangeFinanceLinkProposal"];
const missing = [...ORDER, ...ORDER.map(undo)].filter((name) => !existsSync(at(name)));

const SKIP = { skip: !HAVE_DB || (missing.length > 0 && `not on this branch: ${missing.join(", ")}`) };

describe("taking back all six proposals", SKIP, () => {
  let f: FinanceWorld;
  const { shape, run, same } = parts(() => f);
  before(async () => { f = await financeProposalWorld([]); });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  it("unused, each goes away without a trace in the reverse order, and Finance's two refuse to go before what reads them", async () => {
    await f.paid("ordinary");
    const was: string[] = [];
    for (const name of ORDER) {
      was.push(await shape());
      if (name === "rabChangeFinanceProposal") {
        // An earlier version of the decision rules had the same names, and other answers. Over that one it does not install, nor over
        // one of the agreed prices that does not know who keeps the full refund.
        const now = await f.w.one<string>("SELECT pg_get_functiondef('public.rab_paid_for_the_same(public.rent_buddy_booking_payments)'::regprocedure)"), outside = await f.w.one<string>("SELECT pg_get_functiondef('public.rab_confirmed_outside(uuid)'::regprocedure)");
        for (const [older, current] of [[now.replaceAll("rab_payment_was_for", "rab_payment_slot"), now], ["ALTER FUNCTION public.rab_payment_made_for(public.rent_buddy_booking_payments) RENAME TO older", "ALTER FUNCTION public.older(public.rent_buddy_booking_payments) RENAME TO rab_payment_made_for"],
          ["CREATE OR REPLACE FUNCTION public.rab_confirmed_outside(p_payment uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$ SELECT coalesce(sum(paid_outside_minor),0)::bigint FROM public.rent_buddy_payment_refunds WHERE booking_payment_id=p_payment $$", outside],
          ["ALTER TABLE public.rab_material_changes RENAME COLUMN kept_from TO older", "ALTER TABLE public.rab_material_changes RENAME COLUMN older TO kept_from"]] as const) {
          await f.w.db.query(older);
          assert.equal(await run(name), "change_finance_prerequisite_missing");
          await f.w.db.query(current);
        }
        await same(was.at(-1)!, "as before");
      }
      assert.equal(await run(name), "allowed", name);
    }
    const installed = await shape();
    assert.deepEqual([await run(undo("rabDuplicateDecisionsProposal")), await run(undo("rabChangeFinanceProposal"))], ["duplicate_decisions_still_read", "change_finance_still_read"]);
    await same(installed, "after two refusals");
    for (const name of [...ORDER].reverse()) {
      if (name === "bookingSupplementaryCaptureProposal") assert.equal(await run(undo("rabChangeFinanceProposal")), "change_finance_still_read", "the capture rules still read it");
      if (name === "rabChangeFinanceProposal") assert.equal(await run(undo("rabDuplicateDecisionsProposal")), "duplicate_decisions_still_read");
      assert.equal(await run(undo(name)), "allowed", name);
      await same(was[ORDER.indexOf(name)]!, `after the rollback of ${name}`);
    }
  });
});

describe("taking back a proposal that was used", SKIP, () => {
  let f: FinanceWorld;
  const { shape, run, same } = parts(() => f);
  before(async () => { f = await financeProposalWorld(ORDER.map(text)); });
  after(async () => { await f?.close(); });
  afterEach(() => f.checked());

  it("a price was changed: Finance's file stays, whether the difference has gone back or not, and keeps the Buddy from being paid for the old price", async () => {
    const { w } = f, back = undo("rabChangeFinanceProposal");
    const lowered = async (name: string) => {
      const b = await f.paid(name, f.withChanges);
      await w.db.query("UPDATE public.rent_buddy_bookings SET reviewed_total_minor=4000 WHERE id=$1", [b.booking]);
      const change = await w.one<Record<string, unknown>>("SELECT public.rab_material_change_open($1,'buddy',3000,false,600,'synthetic change',$2,$3)", [b.booking, randomUUID(), b.user]);
      assert.ok(change["change"], JSON.stringify(change));
      return b;
    };
    const after = ["bookingMaterialChangeFinanceLinkProposal", "bookingSupplementaryCaptureProposal"];
    // Agreed just now, and nothing about it is on Finance's record yet.
    const owed = await lowered("still_owed");
    for (const name of after) assert.equal(await run(undo(name)), "allowed", name);
    assert.equal(await run(back), "change_finance_in_use");
    for (const name of [...after].reverse()) assert.equal(await run(name), "allowed", name);
    const gone = await lowered("given_back");
    await settleBookingChanges(f.withChanges, gone.booking);
    await f.deliver(f.withChanges);
    assert.equal(await w.one("SELECT amount_refunded_minor::int FROM public.rent_buddy_booking_payments WHERE id=$1", [gone.payment]), 1100, f.trouble());
    for (const name of after) assert.equal(await run(undo(name)), "allowed", name);
    const installed = await shape();
    assert.equal(await run(back), "change_finance_in_use");
    await same(installed, "after the refusal");
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='scheduled' WHERE id=$1", [owed.booking]);
    await f.completed(owed);
    assert.deepEqual(await f.planning(2, [owed.payment]), [null], "as a server from before all this plans it");
    assert.equal(await f.send((await f.payoutOf(owed.payment))!), "finance_answer_required");
  });
});
