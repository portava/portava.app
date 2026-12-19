/**
 * rabLostDisputeReconciliation.db.test.ts — lost disputes reconciled from several places at once, per currency, and the
 * states that must stop 4344 and 4347 from being rolled back.
 *
 *   L1 one loss in each of USD, EUR and JPY, told twice and out of order to separate worker processes while the owner's
 *      replay keeps running in two sessions: one chargeback each, every currency balances, stored balances equal the
 *      entries, and the report's table per currency says the same
 *   L2 one charge, two disputes lost for a part each: both are booked; a third that would pass the charge is held
 *   L3 the loss recorded while the journal is unreachable: named, never counted as settled, booked by the next delivery
 *   L4 the report names each unresolved state, is silent once it is settled, and changes nothing
 *   L5 4344's rollback refuses over an accepted loss nobody booked, changes nothing, and runs once it is booked; a held
 *      contradiction and a chargeback reversed by hand are counted, not refused
 *   L6 4347's rollback refuses over a loss still owed and over a recorder it does not know, and runs once the recovery has
 *      booked it; held losses and one owed by an erased account are counted, and its recovery finds them again
 *
 * Runs on its own copy of the migrated database, dropped afterwards. Synthetic people, amounts in minor units. No
 * provider, target or shared database is touched. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { HAVE_DB, LOCAL_DB_URL, exec, jsonLiteral, psql, rows, scalar, seedUser, useDatabase } from "./localDb.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { LEDGER_NOT_AVAILABLE } from "../../services/payments/bookingPayments/ledgerPostings.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { recoverFareChargebacks } from "../../services/payments/trailFareAuthority.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import { trailFareDisputeClient } from "./trailFareDisputeClient.ts";
import { PER_CURRENCY, REPORT, UNRESOLVED, WAITING, at, chargebacks, disputeFixture, held, reversalSql, type Finding, type Report } from "../helpers/disputeFixture.ts";

const root = (p: string) => readFileSync(new URL(`../../../../../${p}`, import.meta.url), "utf8");
const DOWN_4344 = root("db/rollback/2026-12-16-4344-rab-payment-dispute-evidence-rollback.sql");
const DOWN_4347 = root("db/rollback/2026-12-16-4347-trail-fare-chargeback-recovery-rollback.sql");
const UP_4347 = root("artifacts/api-server/src/migrations/4347_trail_fare_chargeback_recovery.sql");
const WORKER = fileURLToPath(new URL("../helpers/disputeWorkerProcess.ts", import.meta.url));
const RUN = randomUUID().slice(0, 8);
const PROVIDER = `lst${RUN}`;
const CLONE = `rab_lost_reconcile_${process.pid}`;

describe("lost disputes reconciled at once, per currency, and what a rollback must refuse", { skip: !HAVE_DB }, () => {
  const f = disputeFixture(RUN, PROVIDER);
  const urlFor = (db: string): string => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
  const admin = (sql: string): void => { useDatabase(urlFor("postgres")); try { exec(sql); } finally { useDatabase(urlFor(CLONE)); } };
  let party = "", payer = "", n = 0;
  const report = (tag: string, state: Report["state"], minute: number, over: Partial<Report> = {}): Report => ({ id: `${tag}_${n++}`, tag, state, at: minute, ...over });

  /** The journal from its own rows: per currency the entries add up to nothing, and every stored balance is its entries. */
  function balanced(): void {
    assert.deepEqual(rows("SELECT currency, sum(amount_minor)::int AS sum FROM public.payment_ledger_entries GROUP BY 1 HAVING sum(amount_minor)<>0"), []);
    assert.deepEqual(rows(`SELECT b.account_id FROM public.payment_account_balances b LEFT JOIN (SELECT account_id, sum(amount_minor) AS minor, count(*) AS n
      FROM public.payment_ledger_entries GROUP BY 1) e USING (account_id) WHERE (b.balance_minor, b.entry_count) IS DISTINCT FROM (coalesce(e.minor,0), coalesce(e.n,0))`), []);
  }
  const payable = (currency: string) => Number(scalar(`SELECT coalesce(sum(e.amount_minor),0) FROM public.payment_ledger_entries e JOIN public.payment_accounts a ON a.id=e.account_id
    WHERE a.owner_id='${party}' AND a.account_type='user_payable' AND a.currency='${currency}'`));
  /** The report as its owner runs it, in psql, with its first result read back. */
  function unresolved(): Finding[] {
    const whole = psql(REPORT);
    assert.equal(whole.status, 0, whole.stderr);
    // This fixture books no capture, so every one of its payments differs from the journal by that much: rabLossShare.db.test.ts covers that line.
    return rows<Finding>(`SELECT area, finding, record, provider_ref, currency, minor FROM (${UNRESOLVED}) r WHERE finding<>'journal_differs_from_payment'`);
  }
  /** A lost fare as 4320's recorder leaves it. An erased payer has no profile any more. */
  function fare(name: string, reports: Array<[string, string, number]>, by = payer): string {
    const id = randomUUID(), trip = randomUUID(), booking = `b-${RUN}-${name}`;
    const material = { amount_minor: 60, currency: "USD", settlement: { processor: PROVIDER, chargeModel: "platform", recipientRef: null }, locator: { trip, line: 0, receipt: "receipt" } };
    exec(`INSERT INTO public.trail_fare_bookings VALUES ('museum','${booking}','{}','${randomUUID()}',0,'${trip}','{}',NULL);
      INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at)
        VALUES ('${id}','${randomUUID()}','${trip}','${randomUUID()}','${randomUUID()}',0,'${by}','museum','${booking}','receipt',${jsonLiteral(material)}::jsonb,4102444800,statement_timestamp());
      INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model,recipient) VALUES ('${id}','${PROVIDER}','pi_${RUN}_${name}','platform',NULL);
      ${reports.map(([dispute, state, minute]) => `INSERT INTO public.trail_fare_disputes VALUES ('${id}','${PROVIDER}','${dispute}','${at(minute)}',2,'${state}',60,'USD');`).join("\n")}`, { single: true });
    return id;
  }
  const everything = () => scalar(`SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (${["rent_buddy_booking_payments", "rent_buddy_monthly_payouts", "payment_webhook_events", "payment_transactions",
    "payment_ledger_entries", "payment_account_balances", "trail_fare_disputes", "schema_migration_ledger"].map((t) => `SELECT '${t}'||to_jsonb(q)::text AS x FROM public.${t} q`).join(" UNION ALL ")}) z`);
  const functions = () => scalar(`SELECT string_agg(proname||md5(prosrc), ',' ORDER BY proname, oid) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname LIKE 'rab\\_%' OR proname LIKE 'trail\\_%')`);

  const worker = (r: Report, start: number) => new Promise<{ httpStatus: number }>((done, failed) => {
    const child = spawn(process.execPath, ["--import", "tsx/esm", WORKER, "current", RUN, PROVIDER, String(start), JSON.stringify(r)],
      { env: { ...process.env, LOCAL_DB_URL: urlFor(CLONE) }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => code === 0 ? done(JSON.parse(out.trim().split("\n").at(-1)!)) : failed(new Error(err)));
  });
  const session = (sql: string) => new Promise<string>((done, failed) => {
    const child = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", urlFor(CLONE)], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => code === 0 ? done(out.trim()) : failed(new Error(err)));
    child.stdin.end(sql);
  });

  before(async () => {
    admin(`DROP DATABASE IF EXISTS "${CLONE}";`);
    _setTestServiceClient(trailFareDisputeClient as never);
    admin(`CREATE DATABASE "${CLONE}" TEMPLATE "${new URL(LOCAL_DB_URL.replace(/^postgres(ql)?:\/\/\//, "http://local/")).pathname.slice(1)}";`);
    // Whatever an earlier suite left in the shared database is not this one's to count.
    exec(`BEGIN; SET LOCAL session_replication_role=replica;
      DELETE FROM public.payment_ledger_entries; DELETE FROM public.payment_transactions; DELETE FROM public.payment_account_balances;
      DELETE FROM public.payment_webhook_events; DELETE FROM public.rent_buddy_payment_refunds; DELETE FROM public.rent_buddy_booking_payments; DELETE FROM public.rent_buddy_monthly_payouts; DELETE FROM public.trail_fare_disputes; COMMIT;`);
    const buddy = seedUser(`rab_lost_${RUN}`);
    payer = seedUser(`trail_lost_${RUN}`);
    for (const currency of ["USD", "EUR", "JPY"]) party = await f.account(buddy, currency);
    assert.deepEqual([unresolved(), rows(WAITING)], [[], []], "the copy starts with nothing unresolved");
  });
  after(() => { _setTestServiceClient(null); admin(`DROP DATABASE IF EXISTS "${CLONE}" WITH (FORCE);`); useDatabase(null); });

  it("L1 one loss per currency, heard twice and out of order in separate processes beside two replays: one chargeback each", async () => {
    const ids = ["USD", "EUR", "JPY"].map((currency) => [currency, f.seed(party, `cur${currency}`, { currency })] as const);
    const start = Date.now() + 4_000;
    const reports = ids.flatMap(([currency]) => {
      const loss = report(`cur${currency}`, "lost", 10, { currency });
      return [loss, loss, report(`cur${currency}`, "needs_response", 1, { currency })];
    });
    // Each replay says how many payments held evidence when it ran. They go on until the last delivery has answered.
    let delivering = true;
    const replaying = [0, 1].map(async () => {
      const saw: number[] = [];
      await session(`SELECT pg_sleep_until(to_timestamp(${start / 1000}))`);
      while (delivering) saw.push(Number((await session("SELECT count(*) FROM public.rent_buddy_booking_payments WHERE disputes<>'{}'; SELECT public.rab_replay_dispute_evidence();")).split("\n")[0]));
      return saw;
    });
    const replies = await Promise.all(reports.map((r) => worker(r, start))).finally(() => { delivering = false; });
    assert.ok((await Promise.all(replaying)).flat().some((seen) => seen > 0), "a replay ran between the first loss recorded and the last delivery's answer");
    assert.ok(replies.every((r) => r.httpStatus === 200 || r.httpStatus === 503), JSON.stringify(replies));
    // The provider sends again whatever it was not thanked for.
    for (const [i, r] of reports.entries()) if (replies[i]!.httpStatus !== 200) assert.equal((await f.current(r)).httpStatus, 200);
    for (const [currency, id] of ids) {
      assert.deepEqual(chargebacks(id), [{ ref: `dp_cur${currency}`, amount: 4400, entries: 2, sum: 0 }], currency);
      assert.equal(held(id).state, "reversed");
      assert.equal(payable(currency), -4000, `${currency} is taken back in ${currency} and nowhere else, less the 400 Portava bears`);
    }
    balanced();
    assert.deepEqual(unresolved().filter((x) => x.area !== "payout").map((x) => [x.finding, x.currency, x.minor]).sort(), ["EUR", "JPY", "USD"].map((currency) => ["loss_fee_not_returned", currency, 400]), "this provider cannot give the fee back");
    assert.deepEqual(unresolved().filter((x) => x.area === "payout").map((x) => [x.finding, x.currency, x.minor]).sort(), [["payee_owes_platform", "EUR", 4000], ["payee_owes_platform", "JPY", 4000], ["payee_owes_platform", "USD", 4000]],
      "no capture is booked in this fixture, so each loss is owed by the payee: an amount with nobody named to carry it");
    const table = rows<{ currency: string; account_type: string; entries_minor: number; balances_minor: number }>(PER_CURRENCY);
    assert.deepEqual(table.filter((x) => x.account_type === "user_payable").map((x) => [x.currency, x.entries_minor, x.balances_minor]), [["EUR", -4000, -4000], ["JPY", -4000, -4000], ["USD", -4000, -4000]]);
    for (const currency of ["EUR", "JPY", "USD"]) assert.equal(table.filter((x) => x.currency === currency).reduce((sum, x) => sum + x.balances_minor, 0), 0, currency);
  });

  it("L2 two disputes on one charge, each lost for a part: both are booked; one that would pass the charge is held", async () => {
    const id = f.seed(party, "parts"), was = payable("USD");
    for (const [ref, amountMinor, minute] of [["dp_a", 3000, 10], ["dp_b", 1400, 12], ["dp_c", 1, 14]] as const) {
      const r = report("parts", "lost", minute, { ref, amountMinor });
      for (let i = 0; i < 2; i++) assert.equal((await f.current(r)).httpStatus, 200);
    }
    assert.deepEqual(chargebacks(id).map((c) => [c.ref, c.amount, c.sum]), [["dp_a", 3000, 0], ["dp_b", 1400, 0]]);
    assert.equal(payable("USD") - was, -4000, "two losses for parts cost the Buddy what one for the whole does");
    assert.deepEqual(unresolved().filter((x) => x.area === "buddy_dispute").map((x) => [x.finding, x.record, x.provider_ref]), [["exceeds_charge", id, "dp_c"]]);
    balanced();
    // For the cases below: a person decides that the third report was not a dispute of this charge.
    exec(`UPDATE public.rent_buddy_booking_payments SET disputes=disputes-'dp_c' WHERE id='${id}';`);
  });

  it("L3 the journal is unreachable: the loss is not recorded without it. One an older worker left unbooked is named until a later delivery books it", async () => {
    const id = f.seed(party, "late"), r = report("late", "lost", 10), loss = f.delivery(r);
    for (let i = 0; i < 2; i++) assert.equal((await processPaymentWebhook({ ...f.deps, ledger: LEDGER_NOT_AVAILABLE }, loss)).httpStatus, 503);
    assert.deepEqual([held(id).state, chargebacks(id)], ["succeeded", []]);
    f.acceptOnly(id, r);
    assert.deepEqual(unresolved().filter((x) => x.area === "buddy_dispute").map((x) => [x.finding, x.record, x.minor]), [["loss_not_booked", id, 4400]]);
    assert.deepEqual(unresolved().filter((x) => x.record === id && x.area === "buddy_loss").map((x) => [x.finding, x.minor]), [["loss_share_not_booked", 400]]);
    assert.notEqual(psql("SELECT public.rab_require_settled_disputes();").status, 0, "the release step stops");
    assert.equal((await processPaymentWebhook(f.deps, loss)).httpStatus, 200);
    assert.equal(chargebacks(id).length, 1);
    assert.deepEqual(unresolved().filter((x) => x.area === "buddy_dispute"), []);
    assert.deepEqual(unresolved().filter((x) => x.record === id).map((x) => [x.finding, x.minor]), [["loss_fee_not_returned", 400]], "and its share with it");
    balanced();
  });

  it("L4 the report names each unresolved payout, fare, event and booking, says apart what is only waiting, and changes nothing", async () => {
    const payouts: Record<string, string> = {};
    const add = (name: string, state: string, set: { ref?: string; failure?: string; charges?: string[]; net?: number; asked?: string; post?: Array<"paid" | "returned"> } = {}) => {
      const id: string = randomUUID();
      payouts[name] = id;
      exec(`INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,payout_ref,recipient_ref,booking_payment_ids,failure_code,created_at,updated_at)
        VALUES ('${id}','${party}','${PROVIDER}','2026-11','EUR',${set.net ?? 100},'${state}','k-${id}',${set.ref ? `'${set.ref}'` : "NULL"},'acct_${RUN}','{${(set.charges ?? []).join(",")}}',${set.failure ? `'${set.failure}'` : "NULL"},now()-interval '9 days',now()-interval '${set.asked ?? "9 days"}');`);
      for (const kind of set.post ?? []) {
        const [clearing, own] = kind === "paid" ? [100, -100] : [-100, 100];
        // Booked by the owner, as a worker did before the row was written first. The floor is lifted for this insert only.
        exec(`BEGIN; UPDATE public.payment_balance_rules SET overdraft_kinds=overdraft_kinds||'payout'::text WHERE account_type='user_payable';
          SELECT public.payment_post_transaction(jsonb_build_object('scope','rab_payments','idempotency_key','rabpayout:${id}:${kind}','kind','payout','currency','EUR','original_currency','EUR',
            'original_amount_minor','100','cause_kind','adjustment','cause_id','rab_payout:${id}','subject_kind','experience','subject_id','rent_a_buddy','attribution_version','fixture',
            'beneficiary_account_id',(SELECT id FROM pg_temp.acc('${kind === "paid" ? "processor_clearing" : "user_payable"}')),'occurred_at','2026-12-01T00:00:00Z',
            'entries',jsonb_build_array(jsonb_build_object('account_id',(SELECT id FROM pg_temp.acc('processor_clearing')),'amount_minor','${clearing}','entry_reason','payout'),
              jsonb_build_object('account_id',(SELECT id FROM pg_temp.acc('user_payable')),'amount_minor','${own}','entry_reason','payout'))));
          UPDATE public.payment_balance_rules SET overdraft_kinds=ARRAY['chargeback'] WHERE account_type='user_payable'; COMMIT;`.replaceAll(/\(SELECT id FROM pg_temp\.acc\('(\w+)'\)\)/g,
          (_, type) => `(SELECT a.id FROM public.payment_accounts a JOIN public.payment_parties p ON p.id=a.owner_id WHERE a.account_type='${type}' AND a.currency='EUR' AND (p.id='${party}' OR p.label='${PROVIDER}'))`));
      }
      return id;
    };
    const lostCharge = scalar(`SELECT id FROM public.rent_buddy_booking_payments WHERE intent_ref='pi_curEUR_${RUN}'`)!;
    const before_ = unresolved();
    /** A charge of 44.00 of which 40.00 is the payee's, tied to the payout planned for it. */
    const planned = (name: string, set: Parameters<typeof add>[2] = {}, charge: { refunded?: number } = {}) => {
      const pid = f.seed(party, `l4${name}`, { currency: "EUR", ...charge }), id = add(name, "planned", { net: 4000, charges: [pid], ...set });
      exec(`UPDATE public.rent_buddy_booking_payments SET payout_id='${id}' WHERE id='${pid}';`);
      return id;
    };
    planned("unknown", { failure: "no_answer_recorded", asked: "8 days" });
    planned("refunded", {}, { refunded: 1100 });
    add("changed", "planned", { charges: [lostCharge] });
    add("notBooked", "paid", { ref: `po_${RUN}_1` });
    add("notReversed", "failed", { ref: `po_${RUN}_2`, post: ["paid"] });
    add("returnOnly", "returned", { ref: `po_${RUN}_11`, post: ["returned"] });
    add("notSaid", "in_transit", { ref: `po_${RUN}_3`, asked: "1 day", post: ["paid"] });
    add("afterReturn", "paid", { ref: `po_${RUN}_4`, post: ["paid", "returned"] });
    add("silent", "requested", { ref: `po_${RUN}_7`, asked: "8 days" });
    const taken = f.seed(party, "taken", { currency: "EUR" });
    add("taken", "paid", { ref: `po_${RUN}_8`, charges: [taken], post: ["paid"] });
    const fine = [add("settled", "paid", { ref: `po_${RUN}_5`, post: ["paid"] }), add("ended", "returned", { ref: `po_${RUN}_6`, post: ["paid", "returned"] }), planned("planned"),
      add("sent", "requested", { ref: `po_${RUN}_9`, asked: "1 day" })];
    // Booked, reported failed, and corrected in the journal by a person: that posting no longer stands.
    fine.push(add("corrected", "failed", { ref: `po_${RUN}_10`, post: ["paid"] }));
    exec(reversalSql(`'rabpayout:${payouts["corrected"]}:paid'`) + ";");
    const stuck = f.seed(party, "stuck", { currency: "EUR" });
    // A loss the recovery booked, and a person then reversed. The others come after that run.
    const undone = fare("undone", [["dp_u", "lost", 5]]);
    assert.equal((await recoverFareChargebacks(paymentLedgerAdapter(trailFareDisputeClient), true)).posted, 1);
    const last = `(SELECT idempotency_key FROM public.payment_transactions t WHERE scope='trail_fare' AND cause_id='${undone}' AND NOT EXISTS (SELECT FROM public.payment_transactions r WHERE r.reverses_transaction_id=t.id))`;
    for (const stands of [false, true, false]) { // reversed, that taken back, and reversed again
      exec(reversalSql(last, "trail_fare") + ";");
      assert.equal(unresolved().some((x) => x.record === undone), !stands);
    }
    const fares = { held: fare("held", [["dp_h", "won", 3], ["dp_h", "lost", 5]]), owed: fare("owed", [["dp_o", "lost", 5]]), erased: fare("erased", [["dp_e", "lost", 5]], randomUUID()), open: fare("open", [["dp_w", "needs_response", 3]]) };
    const refunds = Object.fromEntries(([["unsent", "requested", null, "2 hours"], ["unknown", "pending", null, "2 hours"], ["askedAgain", "pending", null, "2 hours"], ["quiet", "pending", `re_${RUN}_1`, "8 days"], ["new", "pending", null, "1 minute"], ["taken", "pending", `re_${RUN}_2`, "1 day"], ["done", "succeeded", `re_${RUN}_3`, "8 days"]] as const)
      .map(([name, state, ref, age]) => {
        const id = randomUUID();
        exec(`INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,refund_ref,state,last_snapshot,reason,amount_minor,currency,refund_platform_fee,requested_by_role,created_at,updated_at)
          VALUES ('${id}','${stuck}','${PROVIDER}','r-${id}',${ref ? `'${ref}'` : "NULL"},'${state}',${state === "succeeded" ? `'{"refundRef":"${ref}","state":"succeeded"}'` : "NULL"},'support_decision',100,'EUR',false,'admin',now()-interval '${age}',now()-interval '${age}');`);
        return [name, id];
      }));
    exec(`UPDATE public.rent_buddy_payment_refunds SET updated_at=now() WHERE id='${refunds["askedAgain"]}';`); // each asking writes it
    const openDispute = f.seed(party, "openone", { currency: "EUR" });
    assert.equal((await f.current(report("openone", "needs_response", 3, { currency: "EUR" }))).httpStatus, 200);
    exec(`UPDATE public.rent_buddy_booking_payments SET payout_id='${payouts["ended"]}' WHERE id='${stuck}';
      INSERT INTO public.payment_webhook_events(provider,provider_event_id,endpoint,event_type,occurred_at,received_at,processed_at,outcome) VALUES
        ('${PROVIDER}','evt_${RUN}_open','connect','payout.paid','${at(0)}',now()-interval '2 hours',NULL,NULL),
        ('${PROVIDER}','evt_${RUN}_new','connect','payout.paid','${at(0)}',now(),NULL,NULL),
        ('${PROVIDER}','evt_${RUN}_bank','platform','payout.paid','${at(0)}',now(),now(),'ignored'),
        ('${PROVIDER}','evt_${RUN}_none','connect','dispute.updated','${at(0)}',now(),now(),'ignored');`);
    const state = everything(), found = unresolved();
    assert.equal(everything(), state, "read only");
    const fresh = found.filter((x) => !before_.some((y) => JSON.stringify(y) === JSON.stringify(x)));
    const by = (xs: Finding[]) => xs.reduce<Record<string, Array<string | null>>>((all, x) => ({ ...all, [x.finding]: [...(all[x.finding] ?? []), x.record].sort() }), {});
    assert.deepEqual(by(fresh.filter((x) => x.area === "payout" && !/payable|owes/.test(x.finding))), {
      charge_in_ended_payout: [stuck], charge_not_in_its_payout: [lostCharge, taken].sort(), payout_booked_not_paid: [payouts["notSaid"]],
      payout_ended_not_reversed: [payouts["notReversed"]], payout_no_final_report: [payouts["silent"]], payout_outcome_unknown: [payouts["unknown"]], payout_paid_after_return: [payouts["afterReturn"]],
      payout_paid_not_booked: [payouts["notBooked"]], payout_return_not_owed: [payouts["returnOnly"]], unsent_payout_changed: [payouts["changed"], payouts["refunded"]].sort() });
    assert.ok(!found.some((x) => fine.includes(String(x.record))), "a settled payout, one just sent and one ready to be sent are not named");
    assert.deepEqual(by(found.filter((x) => x.area === "trail_dispute")), { conflicting_reports: [fares.held], loss_booked_then_reversed: [undone], owed: [fares.owed], owed_by_erased_account: [fares.erased] });
    assert.deepEqual(by(found.filter((x) => x.area === "refund")), { refund_no_final_report: [refunds["quiet"]], refund_not_booked: [stuck], refund_not_sent: [refunds["unsent"]], refund_outcome_unknown: [refunds["unknown"], refunds["askedAgain"]].sort() });
    assert.deepEqual(found.filter((x) => x.area === "event").map((x) => [x.finding, x.provider_ref]), [["event_not_processed", `evt_${RUN}_open`]]);
    assert.deepEqual(rows<Finding>(`SELECT area, finding, record, provider_ref, currency, minor FROM (${WAITING}) r`).map((x) => [x.area, x.finding, x.record, x.provider_ref, x.minor]), [
      ["buddy_dispute", "dispute_open", openDispute, "dp_openone", 4400], ["event", "event_matched_nothing", "dispute.updated", `evt_${RUN}_none`, null], ["trail_dispute", "dispute_open", fares.open, "dp_w", 60]]);
    // 4000 of the loss is the Buddy's, 400 more was booked out than came back, and 100 came back for nothing: 4300 below zero. The live payouts nobody booked, and the paid one that was booked back, come to 12500.
    assert.deepEqual(found.filter((x) => x.currency === "EUR" && /payable|owes/.test(x.finding)).map((x) => [x.finding, x.minor]), [["payee_owes_platform", 4300], ["payouts_exceed_payable", 16800]]);
    assert.deepEqual(found.filter((x) => x.area === "journal"), []);
    // A balance that is not its entries is named, whichever side is wrong.
    const drift = psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.payment_account_balances SET balance_minor=balance_minor+7 WHERE account_id=(SELECT id FROM public.payment_accounts WHERE owner_id='${party}' AND currency='JPY' AND account_type='user_payable');
      ${REPORT.replace(/^BEGIN[^;]*;$/m, "").replace(/^COMMIT;$/m, "")} ROLLBACK;`);
    assert.match(drift.stdout, /journal\|balance_differs\|[0-9a-f-]{36}\|user_payable\|JPY\|7\|/, drift.stderr);
    exec(`DELETE FROM public.payment_webhook_events WHERE provider_event_id LIKE 'evt_${RUN}_%' AND provider_event_id ~ '_(open|new|none|bank)$';`);
  });

  it("L5 4344's rollback refuses over a loss nobody booked and changes nothing; booked, it runs and can be run again", async () => {
    const id = f.seed(party, "refuse"), r = report("refuse", "lost", 10), loss = f.delivery(r);
    f.acceptOnly(id, r);
    const heldId = f.seed(party, "contradicted");
    for (const [state, minute] of [["won", 10], ["lost", 12]] as const) assert.equal((await f.current(report("contradicted", state, minute))).httpStatus, 200);
    // Booked, then reversed in the journal by a person: both movements are on record, so it is not a loss nobody booked.
    const undone = f.seed(party, "undone");
    assert.equal((await f.current(report("undone", "lost", 10))).httpStatus, 200);
    exec(reversalSql(`'rabpay:${undone}:dispute:dp_undone:lost'`) + ";");
    const before_ = [everything(), functions()];
    const refused = psql(DOWN_4344);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /ROLLBACK REFUSED \(4344\): 1 accepted loss\(es\) not booked in the journal/);
    assert.deepEqual([everything(), functions()], before_, "no row and no function changed");
    assert.equal((await processPaymentWebhook(f.deps, loss)).httpStatus, 200);
    const blocked = psql(DOWN_4344);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /contradictory dispute reports/);
    exec(`UPDATE public.rent_buddy_booking_payments SET state='succeeded',
      disputes=jsonb_set(disputes,'{dp_contradicted,reconcile}','null') WHERE id='${heldId}'`);
    const kept = rows(`SELECT id, state, disputes FROM public.rent_buddy_booking_payments ORDER BY id`), booked = scalar("SELECT md5(string_agg(to_jsonb(t)::text, '|' ORDER BY id)) FROM public.payment_transactions t");
    const done = psql(DOWN_4344);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stderr, /WARNING:  4344 rollback: left for a person, and not listed again until 4344 is back: loss_booked_then_reversed=1/, "said, not hidden");
    assert.equal(psql(DOWN_4344).status, 0, "twice");
    assert.deepEqual([rows(`SELECT id, state, disputes FROM public.rent_buddy_booking_payments ORDER BY id`), scalar("SELECT md5(string_agg(to_jsonb(t)::text, '|' ORDER BY id)) FROM public.payment_transactions t")], [kept, booked]);
    assert.equal(scalar("SELECT to_regprocedure('public.rab_dispute_findings()')::text"), null);
    assert.deepEqual([chargebacks(id).length, chargebacks(heldId).length], [1, 0]);
  });

  it("L6 4347's rollback refuses over a loss still owed and over an unknown recorder; conflicts and erased debt still block after recovery", async () => {
    // The fares of L4: one contradicted, one owed, one owed by an erased account, one still open.
    const before_ = [everything(), functions()];
    const refused = psql(DOWN_4347);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /ROLLBACK REFUSED \(4347\): 1 lost fare dispute\(s\) owed and not booked/);
    assert.deepEqual([everything(), functions()], before_, "no row and no function changed");
    const recovered = await recoverFareChargebacks(paymentLedgerAdapter(trailFareDisputeClient), true);
    assert.deepEqual([recovered.found, recovered.posted, Object.values(recovered.refused), recovered.after.owed], [2, 1, [1], 1], "the one owed by an erased account is refused, now and on every run");
    balanced();
    // A later change redefined the recorder.
    const unknown = psql(`BEGIN;
      DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.trail_record_fare_dispute(text,jsonb)'::regprocedure), E'\\nBEGIN\\n', E'\\nBEGIN\\n -- a later change\\n'); END $x$;
      ${DOWN_4347.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "")} ROLLBACK;`);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /ROLLBACK REFUSED \(4347\): trail_record_fare_dispute is neither 4347's nor 4320's/);
    const reports = scalar("SELECT md5(string_agg(to_jsonb(d)::text, '|' ORDER BY d.dispute, d.state)) FROM public.trail_fare_disputes d");
    for (const filter of ["true", "dispute='dp_e'", "dispute='dp_h'"]) {
      const check = psql(`BEGIN; DELETE FROM public.trail_fare_disputes WHERE NOT (${filter});
        ${DOWN_4347.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "")} ROLLBACK;`);
      assert.notEqual(check.status, 0);
      assert.match(check.stderr, /conflicting reports or loss owed by erased account/);
    }
    assert.equal(scalar("SELECT md5(string_agg(to_jsonb(d)::text, '|' ORDER BY d.dispute, d.state)) FROM public.trail_fare_disputes d"), reports);
    assert.ok(scalar("SELECT to_regprocedure('public.trail_fare_losses(uuid)')::text"));
  });
});
