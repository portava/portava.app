/**
 * trailFareChargebackRecovery.db.test.ts — 4347, EXECUTED against PostgreSQL
 * with the chain replayed through it.
 *
 * Under 4320 alone, a worker recorded a lost trail fare dispute, answered 200
 * and marked the event processed without posting its chargeback. A redelivery
 * is then a duplicate and changes nothing.
 *
 *   R1 a loss acknowledged without a posting: redelivery through the real
 *      webhook processor posts nothing (the control); the recovery posts one
 *      balanced chargeback with no webhook; a repeat finds nothing; the
 *      dispute rows and processed events are unchanged
 *   R2 won and open disputes and an already posted loss are never posted
 *   R3 contradictions are held and never posted: a loss also reported won or
 *      for another amount, losses that exceed the fare, a different journal
 *      entry under the same key, a loss that no longer fits its instruction
 *   R4 paging reaches every owed loss; a journal outage, a lost posting
 *      acknowledgement and a restart converge on one posting per loss
 *   R5 two worker processes recover the same losses at once: one posting each
 *   R6 a worker that does not post losses is refused one after it is recorded,
 *      so the event is not marked processed; the new worker's redelivery posts
 *   R7 the rollback restores 4320's recorder exactly; a loss acknowledged under
 *      it is found after 4347 is applied again (rolled back as one transaction)
 *   R9 deciding and posting are one transaction under the recorder's lock: a
 *      contradiction stored between the two holds the loss, one stored after
 *      the posting leaves it standing, and only the recorded loss can be booked
 *   R8 the SQL journal key is the worker's, for references with quotes, spaces
 *      and non-ASCII text; grants and search_path
 *
 * Historical rows are written as superuser, exactly as 4320's recorder writes
 * them. Controlled data on the harness only, removed in after(): no production
 * claim. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { HAVE_DB, exec, jsonLiteral, psql, rows, scalar, seedUser, deleteUser } from "./localDb.ts";
import { trailFareDisputeClient as client } from "./trailFareDisputeClient.ts";
import { paymentLedgerPurgeSql } from "./paymentLedgerFixture.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import type { PaymentLedgerPort } from "../../services/payments/bookingPayments/ledgerPostings.ts";
import { planFareChargeback, recoverFareChargebacks } from "../../services/payments/trailFareAuthority.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import type { PaymentProvider, PaymentWebhookEvent, WebhookDelivery } from "../../services/payments/PaymentProvider.ts";

const SKIP = HAVE_DB ? false : "LOCAL_DB_URL not set — scripts/local-db/up.sh provides one";
const RUN = randomUUID().replace(/-/g, "").slice(0, 8);
const PROCESSOR = `t_trrec_${RUN}`;
const MIGRATION = new URL("../../migrations/4347_trail_fare_chargeback_recovery.sql", import.meta.url);
const MIGRATION_4320 = new URL("../../migrations/4320_trail_fare_disputes.sql", import.meta.url);
const ROLLBACK = new URL("../../../../../db/rollback/2026-12-16-4347-trail-fare-chargeback-recovery-rollback.sql", import.meta.url);
const bodyOf = (file: URL) => readFileSync(file, "utf8").replace(/^BEGIN;$/m, "").replace(/^COMMIT;\s*$/m, "");
const at = (m: number) => new Date(Date.parse("2026-12-16T09:00:00.000Z") + m * 60_000).toISOString();

describe("4347 lost trail fare disputes reach the journal", { skip: SKIP }, () => {
  let payer = "", stranger = "";
  let seq = 0;
  const fares: string[] = [];
  const ledger = paymentLedgerAdapter(client);
  // The bridge models hinted embeds only; a trail fare has no Buddy payment, so the correction terms are never read.
  const store = supabaseBookingPaymentStore({ ...client, from(table: string) {
    const b = client.from(table);
    if (table !== "rent_buddy_booking_payments") return b;
    const select = b.select;
    b.select = (c?: string) => select(c?.replace(",rab_segment_correction_terms(tax_credit_minor,commission_credit_minor)", ""));
    return b;
  } });
  const deps = { store, ledger, now: () => new Date(), provider: { id: PROCESSOR,
    // Verification is the provider adapter's job, proven in its own suites; here a delivery IS its event.
    async verifyAndParseWebhook(d: WebhookDelivery) { return { status: "ok", value: JSON.parse(d.rawBody) as PaymentWebhookEvent }; },
  } as unknown as PaymentProvider } as unknown as PaymentSliceDeps;

  interface Fare { id: string; trip: string; intent: string; recipient: string | null }
  type Report = { dispute: string; state: string; minute?: number; amount?: number };
  /** A claimed, linked 60 USD fare, with `reports` already recorded as 4320's recorder stores them. */
  function seedFare(reports: Report[] = [], recipient: string | null = null): Fare {
    const n = seq++, f: Fare = { id: randomUUID(), trip: randomUUID(), intent: `pi_${RUN}_${n}`, recipient };
    const booking = `b-${RUN}-${n}`;
    fares.push(f.id);
    const material = { amount_minor: 60, currency: "USD", settlement: { processor: PROCESSOR, chargeModel: "platform", recipientRef: recipient },
      locator: { trip: f.trip, line: 0, receipt: "receipt" } };
    const rank = (s: string) => (s === "needs_response" ? 0 : s === "under_review" ? 1 : 2);
    exec([
      `INSERT INTO public.trail_fare_bookings VALUES ('museum','${booking}','{}','${randomUUID()}',0,'${f.trip}','{}',NULL);`,
      `INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at)
        VALUES ('${f.id}','${randomUUID()}','${f.trip}','${randomUUID()}','${randomUUID()}',0,'${payer}','museum','${booking}','receipt',${jsonLiteral(material)}::jsonb,4102444800,statement_timestamp());`,
      `INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model,recipient)
        VALUES ('${f.id}','${PROCESSOR}','${f.intent}','platform',${recipient === null ? "NULL" : `'${recipient}'`});`,
      ...reports.map((r) => `INSERT INTO public.trail_fare_disputes VALUES ('${f.id}','${PROCESSOR}',${jsonLiteral(r.dispute)}::jsonb#>>'{}','${at(r.minute ?? 0)}',
        ${rank(r.state)},'${r.state}',${r.amount ?? 60},'USD');`),
    ].join("\n"), { single: true });
    return f;
  }
  const delivery = (f: Fare, r: Report, eventId: string): WebhookDelivery => ({ headers: {}, endpoint: "platform",
    rawBody: JSON.stringify({ provider: PROCESSOR, providerEventId: eventId, endpoint: "platform", providerEventType: "dispute.updated", livemode: false,
      occurredAt: at(r.minute ?? 0), accountRef: null, body: { kind: "dispute", dispute: { disputeRef: r.dispute, intentRef: f.intent, recipientRef: f.recipient,
        state: r.state, amount: { amountMinor: r.amount ?? 60, currency: "USD" }, reasonCode: "fraudulent", livemode: false, updatedAt: at(r.minute ?? 0) } } }) });
  const deliver = async (f: Fare, r: Report, eventId: string) => {
    const out = await processPaymentWebhook(deps, delivery(f, r, eventId));
    return [out.httpStatus, (out.body as Record<string, unknown>)["outcome"] ?? (out.body as Record<string, unknown>)["error"]];
  };
  /** What a previous worker left behind: its receipt, marked processed. */
  const acknowledged = (eventId: string) => exec(`INSERT INTO public.payment_webhook_events(provider,provider_event_id,endpoint,event_type,occurred_at,processed_at,outcome)
    VALUES ('${PROCESSOR}','${eventId}','platform','dispute.updated','${at(5)}',now(),'applied');`);
  const ids = (fs: Fare[]) => fs.map((f) => `'${f.id}'`).join(",");
  /** Each posted chargeback of these fares, with its entries and who they belong to. */
  const posted = (...fs: Fare[]) => rows<{ fare: string; trip: string; key: string; amount: string; entries: string }>(
    `SELECT t.cause_id fare, t.subject_id trip, t.idempotency_key key, t.original_amount_minor::text amount,
       (SELECT string_agg(a.account_type||':'||coalesce(p.label,p.profile_id::text)||':'||e.amount_minor,' ' ORDER BY a.account_type)
        FROM public.payment_ledger_entries e JOIN public.payment_accounts a ON a.id=e.account_id JOIN public.payment_parties p ON p.id=a.owner_id WHERE e.transaction_id=t.id) entries
     FROM public.payment_transactions t WHERE t.scope='trail_fare' AND t.kind='chargeback' AND t.cause_id IN (${ids(fs)}) ORDER BY t.cause_id, t.idempotency_key`);
  const statuses = (...fs: Fare[]) => rows<{ fare: string; status: string }>(
    `SELECT l.instruction fare, l.status FROM public.trail_fare_losses(NULL) l WHERE l.instruction IN (${ids(fs)}) ORDER BY l.instruction, l.journal_key`);
  const evidence = () => scalar(`SELECT md5(coalesce((SELECT string_agg(d::text,'|' ORDER BY d::text) FROM public.trail_fare_disputes d WHERE d.processor='${PROCESSOR}'),'')
    ||coalesce((SELECT string_agg(w::text,'|' ORDER BY w::text) FROM public.payment_webhook_events w WHERE w.provider='${PROCESSOR}'),''))`);
  const heldFor = (run: Awaited<ReturnType<typeof recoverFareChargebacks>>, f: Fare) => run.held.filter((h) => h.fare === f.id).map((h) => h.reason);
  const entriesOf = (amount: number) => `processor_clearing:${PROCESSOR}:${amount} user_receivable:${payer}:-${amount}`;

  before(async () => {
    assert.ok(scalar("SELECT to_regprocedure('public.trail_unposted_fare_losses(text,integer)')::text"), "4347 is applied to this database");
    payer = seedUser("trail_recovery_payer");
    stranger = seedUser("trail_recovery_stranger");
    _setTestServiceClient(client as never);
    assert.equal((await recoverFareChargebacks(ledger, false)).found, 0, "no other suite left a loss owed");
  });
  after(() => {
    _setTestServiceClient(null);
    const accounts = rows<{ id: string }>(`SELECT a.id FROM public.payment_accounts a JOIN public.payment_parties p ON p.id=a.owner_id
      WHERE p.profile_id::text IN ('${payer}','${stranger}') OR p.label='${PROCESSOR}'`).map((r) => r.id);
    exec(paymentLedgerPurgeSql({ accountIds: accounts, profileIds: [payer, stranger].filter(Boolean), partyLabels: [PROCESSOR], scope: `test-trrec-${RUN}` }));
    exec(`DELETE FROM public.payment_webhook_events WHERE provider='${PROCESSOR}'; DELETE FROM public.trail_fare_disputes WHERE processor='${PROCESSOR}';
      DELETE FROM public.trail_fare_intent_links WHERE processor='${PROCESSOR}';
      DELETE FROM public.trail_fare_instructions WHERE booking LIKE 'b-${RUN}-%'; DELETE FROM public.trail_fare_bookings WHERE booking LIKE 'b-${RUN}-%';`, { single: true });
    for (const user of [payer, stranger]) if (user) deleteUser(user);
    assert.equal(scalar(`SELECT count(*) FROM public.trail_fare_disputes WHERE processor='${PROCESSOR}'`), "0");
  });

  it("R7 the rollback restores 4320's recorder exactly, and a loss acknowledged under it is found once 4347 is back", () => {
    const f = seedFare();
    const p = { disputeRef: `dp_${RUN}_r7`, intentRef: f.intent, recipientRef: null, state: "lost", amount: { amountMinor: 60, currency: "USD" }, updatedAt: at(5) };
    const source = `SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trail_record_fare_dispute(text,jsonb)'::regprocedure;`;
    const recorder4320 = /CREATE FUNCTION public\.trail_record_fare_dispute\([\s\S]*?AS \$\$([\s\S]*?)\$\$;/.exec(readFileSync(MIGRATION_4320, "utf8"))![1]!;
    const out = exec(["BEGIN;", source, bodyOf(ROLLBACK), source,
      `SELECT count(*) FROM pg_proc WHERE proname IN ('trail_fare_losses','trail_unposted_fare_losses','trail_post_fare_chargeback');`,
      "SET LOCAL ROLE service_role;", `SELECT public.trail_record_fare_dispute('${PROCESSOR}',${jsonLiteral(p)}::jsonb)->>'state';`, "RESET ROLE;",
      bodyOf(MIGRATION), source,
      `SELECT status FROM public.trail_fare_losses('${f.id}');`, "ROLLBACK;"].join("\n"));
    const want = scalar(`SELECT md5(${jsonLiteral(recorder4320)}::jsonb#>>'{}')`);
    assert.notEqual(out[0], want);
    assert.deepEqual(out.slice(1), [want, "0", "lost", out[0], "owed"]);
    assert.ok(scalar("SELECT to_regprocedure('public.trail_unposted_fare_losses(text,integer)')::text"), "rolled back: 4347 is still in force");
  });

  it("R1 recovers a loss the previous worker acknowledged, with no further webhook, and only once", async () => {
    const loss = { dispute: `dp_${RUN}_r1`, state: "lost", minute: 5 };
    const f = seedFare([{ ...loss, state: "needs_response", minute: 0 }, loss]);
    acknowledged(`evt_${RUN}_r1`);
    // The control: an ordinary redelivery to the new worker does not repair it.
    assert.deepEqual(await deliver(f, loss, `evt_${RUN}_r1`), [200, "duplicate"]);
    assert.deepEqual(posted(f), []);
    const before = evidence();
    const dry = await recoverFareChargebacks(ledger, false);
    assert.deepEqual([dry.found, dry.posted, dry.after.owed], [1, 0, 1]);
    assert.deepEqual(posted(f), [], "a dry run posts nothing");
    const run = await recoverFareChargebacks(ledger, true);
    assert.deepEqual([run.found, run.posted, run.replayed, run.refused, run.after.owed], [1, 1, 0, {}, 0]);
    const one = posted(f);
    assert.deepEqual(one, [{ fare: f.id, trip: f.trip, amount: "60", entries: entriesOf(60), key: one[0]!.key }]);
    assert.deepEqual(statuses(f), [{ fare: f.id, status: "posted" }]);
    const again = await recoverFareChargebacks(ledger, true);
    assert.deepEqual([again.found, again.posted, again.replayed], [0, 0, 0]);
    assert.equal(evidence(), before, "the recorded disputes and processed events are unchanged");
    // A later event of the same loss replays the recovered posting: the webhook uses the same key.
    assert.deepEqual(await deliver(f, loss, `evt_${RUN}_r1_late`), [200, "applied"]);
    assert.deepEqual(posted(f), one);
  });

  it("R2 posts nothing for won or open disputes, or for a loss already posted", async () => {
    const won = seedFare([{ dispute: `dp_${RUN}_won`, state: "won", minute: 5 }]);
    const open = seedFare([{ dispute: `dp_${RUN}_open`, state: "under_review" }]);
    const done = seedFare();
    assert.deepEqual(await deliver(done, { dispute: `dp_${RUN}_done`, state: "lost" }, `evt_${RUN}_done`), [200, "applied"]);
    // An opening that arrives after the loss does not make it uncertain.
    assert.deepEqual(await deliver(done, { dispute: `dp_${RUN}_done`, state: "needs_response", minute: 9 }, `evt_${RUN}_done_open`), [200, "applied"]);
    const prior = posted(won, open, done);
    assert.equal(prior.length, 1);
    const run = await recoverFareChargebacks(ledger, true);
    assert.deepEqual([run.found, run.posted, run.replayed], [0, 0, 0]);
    assert.deepEqual(posted(won, open, done), prior);
    assert.deepEqual(statuses(won, open, done), [{ fare: done.id, status: "posted" }]);
  });

  it("R3 holds a contradicted loss for a person and posts nothing for it, by recovery or by webhook", async () => {
    const both = seedFare([{ dispute: `dp_${RUN}_both`, state: "won", minute: 3 }, { dispute: `dp_${RUN}_both`, state: "lost", minute: 5 }]);
    const amounts = seedFare([{ dispute: `dp_${RUN}_amt`, state: "lost", minute: 3, amount: 50 }, { dispute: `dp_${RUN}_amt`, state: "lost", minute: 5 }]);
    const over = seedFare([{ dispute: `dp_${RUN}_o1`, state: "lost", amount: 40 }, { dispute: `dp_${RUN}_o2`, state: "lost", amount: 40 }]);
    const unfit = seedFare([{ dispute: `dp_${RUN}_fit`, state: "lost" }]);
    exec(`UPDATE public.trail_fare_instructions SET material=jsonb_set(material,'{amount_minor}','59') WHERE id='${unfit.id}';`);
    // Something else already stands in the journal under this dispute's own key.
    const taken = seedFare([{ dispute: `dp_${RUN}_tak`, state: "lost" }]);
    const other = planFareChargeback(PROCESSOR, null, `dp_${RUN}_tak`, { state: "lost", amount_minor: 55, currency: "USD", at: at(0),
      chargeback: { instruction: taken.id, payer, trip: taken.trip } });
    assert.deepEqual(await ledger.post(other), { ok: false, reason: "rejected", detail: "invalid_request: payment_invalid_request: not_the_recorded_loss" });
    const unchecked = paymentLedgerAdapter({ ...client, rpc: (fn: string, args: Record<string, unknown>) =>
      client.rpc(fn === "trail_post_fare_chargeback" ? "payment_post_transaction" : fn, args) });
    assert.ok((await unchecked.post(other)).ok);
    const all = [both, amounts, over, unfit, taken];
    const prior = posted(...all);
    assert.equal(prior.length, 1);
    const run = await recoverFareChargebacks(ledger, true);
    assert.deepEqual([run.found, run.posted, run.replayed, run.refused], [0, 0, 0, {}]);
    assert.deepEqual(all.map((f) => heldFor(run, f)), [["conflicting_reports"], ["conflicting_reports"], ["exceeds_fare", "exceeds_fare"], ["fare_differs"], ["journal_differs"]]);
    // Each is stored, so the webhook acknowledges it: a retry would not settle it.
    assert.deepEqual(await deliver(both, { dispute: `dp_${RUN}_both`, state: "lost", minute: 5 }, `evt_${RUN}_both`), [200, "applied"]);
    assert.deepEqual(await deliver(over, { dispute: `dp_${RUN}_o1`, state: "lost", amount: 40 }, `evt_${RUN}_o1`), [200, "applied"]);
    assert.deepEqual(await deliver(taken, { dispute: `dp_${RUN}_tak`, state: "lost" }, `evt_${RUN}_tak`), [200, "applied"]);
    assert.deepEqual(posted(...all), prior);
    // A posted loss later contradicted keeps its one chargeback and is surfaced.
    const late = seedFare();
    assert.deepEqual(await deliver(late, { dispute: `dp_${RUN}_late`, state: "lost", amount: 40 }, `evt_${RUN}_l1`), [200, "applied"]);
    assert.deepEqual(await deliver(late, { dispute: `dp_${RUN}_late`, state: "won", amount: 40, minute: 9 }, `evt_${RUN}_l2`), [200, "applied"]);
    // Nor does a second loss that would take the fare past what was paid.
    assert.deepEqual(await deliver(late, { dispute: `dp_${RUN}_lat2`, state: "lost", amount: 21 }, `evt_${RUN}_l3`), [200, "applied"]);
    assert.deepEqual(posted(late).map((p) => p.amount), ["40"]);
    assert.deepEqual(heldFor(await recoverFareChargebacks(ledger, true), late).sort(), ["conflicting_reports", "exceeds_fare"]);
    assert.deepEqual(posted(late).map((p) => p.amount), ["40"]);
  });

  it("R4 converges after a journal outage, a lost posting acknowledgement and a restart", async () => {
    const fs = [0, 1, 2].map((i) => seedFare([{ dispute: `dp_${RUN}_r4_${i}`, state: "lost", amount: 20 + i }], i === 1 ? `acct_${RUN}` : null));
    // One loss a page, none of them posted: the cursor must still reach every one, then end.
    const walked: string[] = [];
    for (let after: string | null = null; walked.length <= 3;) {
      const data: { owed: number; losses: { journal_key: string; chargeback: { instruction: string } }[] } =
        (await client.rpc("trail_unposted_fare_losses", { after_key: after, page: 1 })).data;
      assert.equal(data.owed, 3, "the totals cover every page");
      if (!data.losses.length) break;
      assert.equal(data.losses.length, 1);
      walked.push(data.losses[0]!.chargeback.instruction);
      after = data.losses[0]!.journal_key;
    }
    assert.deepEqual([...walked].sort(), fs.map((f) => f.id).sort());
    const down: PaymentLedgerPort = { post: async () => ({ ok: false, reason: "ledger_unavailable", detail: "fixture" }) };
    const stopped = await recoverFareChargebacks(down, true);
    assert.deepEqual([stopped.found, stopped.posted, stopped.refused, stopped.after.owed], [3, 0, { ledger_unavailable: 1 }, 3]);
    let n = 0;
    const dies: PaymentLedgerPort = { post: async (p) => { const r = await ledger.post(p); if (++n === 2) throw new Error("connection lost"); return r; } };
    await assert.rejects(recoverFareChargebacks(dies, true), /connection lost/);
    assert.equal(posted(...fs).length, 2, "both postings landed; the second answer was lost");
    const resumed = await recoverFareChargebacks(ledger, true);
    assert.deepEqual([resumed.found, resumed.posted, resumed.after.owed], [1, 1, 0]);
    assert.deepEqual(posted(...fs).map((p) => [p.fare, p.entries]).sort(), fs.map((f, i) => [f.id, entriesOf(20 + i)]).sort());
  });

  it("R5 two worker processes at once book each loss once", async () => {
    const fs = Array.from({ length: 8 }, (_, i) => seedFare([{ dispute: `dp_${RUN}_r5_${i}`, state: "lost", amount: 10 + i }]));
    const worker = fileURLToPath(new URL("./trailFareDisputeClient.ts", import.meta.url));
    const start = String(Date.now() + 4000);
    const run = promisify(execFile);
    const done = await Promise.all([0, 1].map(() => run(process.execPath, ["--import", "tsx/esm", worker, start], { env: process.env })));
    const results = done.map((d) => JSON.parse(d.stdout.trim().split("\n").at(-1)!) as Awaited<ReturnType<typeof recoverFareChargebacks>>);
    assert.equal(results.reduce((s, r) => s + r.posted, 0), 8, `new postings across both workers: ${JSON.stringify(results.map((r) => [r.found, r.posted, r.replayed, r.refused]))}`);
    assert.deepEqual(results.map((r) => r.refused), [{}, {}]);
    assert.deepEqual(posted(...fs).map((p) => [p.fare, p.entries]).sort(), fs.map((f, i) => [f.id, entriesOf(10 + i)]).sort());
    // The balance projection agrees with the entries for every account this suite touched.
    assert.equal(scalar(`SELECT count(*) FROM public.payment_account_balances b JOIN public.payment_accounts a ON a.id=b.account_id JOIN public.payment_parties p ON p.id=a.owner_id
      WHERE (p.profile_id='${payer}' OR p.label='${PROCESSOR}') AND b.balance_minor<>(SELECT sum(e.amount_minor) FROM public.payment_ledger_entries e WHERE e.account_id=b.account_id)`), "0");
  });

  it("R6 refuses a lost dispute to a worker that would not post it, after recording it, so the event comes back", async () => {
    const f = seedFare();
    const loss = { dispute: `dp_${RUN}_r6`, state: "lost", minute: 5 };
    const p = (state: string, over = {}) => ({ disputeRef: loss.dispute, intentRef: f.intent, recipientRef: null, state, amount: { amountMinor: 60, currency: "USD" }, updatedAt: at(5), ...over });
    const asPrevious = async (body: Record<string, unknown>) => (await client.rpc("trail_record_fare_dispute", { provider: PROCESSOR, p: body })).data;
    assert.equal((await asPrevious(p("needs_response", { updatedAt: at(0) }))).state, "needs_response", "an open dispute is answered as before");
    assert.deepEqual(await asPrevious(p("lost")), { error: "worker_outdated" });
    assert.deepEqual(await asPrevious(p("needs_response", { updatedAt: at(0) })), { error: "worker_outdated" }, "nor may it acknowledge a stale opening of a loss it cannot post");
    assert.deepEqual(await asPrevious(p("lost", { postsLoss: "true" })), { error: "worker_outdated" });
    assert.equal(scalar(`SELECT count(*) FROM public.trail_fare_disputes WHERE instruction='${f.id}'`), "2", "recorded, so credit is withheld at once");
    assert.deepEqual(posted(f), []);
    assert.deepEqual(await deliver(f, loss, `evt_${RUN}_r6`), [200, "applied"]);
    assert.equal(posted(f).length, 1);
  });

  it("R9 books nothing when a contradicting report lands between deciding and posting, by webhook or by recovery", async () => {
    const JOURNAL = ["payment_post_transaction", "trail_post_fare_chargeback"];
    const cases = { won: { state: "won", want: "conflicting_reports" }, amount: { state: "lost", amount: 40, want: "conflicting_reports" },
      second: { state: "lost", other: true, want: "exceeds_fare" } } as Record<string, { state: string; amount?: number; other?: boolean; want: string }>;
    const seen: unknown[] = [];
    for (const path of ["webhook", "recovery"]) for (const [name, c] of Object.entries(cases)) {
      const loss = { dispute: `dp_${RUN}_r9_${path}_${name}`, state: "lost", minute: 4 };
      const f = seedFare(path === "recovery" ? [loss] : []);
      const rival = { dispute: c.other ? `${loss.dispute}_b` : loss.dispute, state: c.state, minute: 9, ...(c.amount ? { amount: c.amount } : {}) };
      // The worker has decided to post and is about to: the rival report is received, stored and acknowledged first.
      const rpc = client.rpc;
      let between: unknown = null;
      client.rpc = async (fn: string, args: Record<string, unknown>) => {
        if (JOURNAL.includes(fn) && between === null) {
          between = "delivering";
          between = [await deliver(f, rival, `evt_${loss.dispute}_rival`), statuses(f)[0]!.status, posted(f).length];
        }
        return rpc.call(client, fn, args);
      };
      let answer: unknown;
      try { answer = path === "webhook" ? await deliver(f, loss, `evt_${loss.dispute}`) : (await recoverFareChargebacks(ledger, true)).posted; }
      finally { client.rpc = rpc; }
      assert.deepEqual(between, [[200, "applied"], c.want, 0], `${path}/${name}: the rival committed before the posting`);
      const again = await recoverFareChargebacks(ledger, true);
      seen.push([path, name, answer, posted(f).map((p) => p.amount), [...new Set(heldFor(again, f))]]);
    }
    assert.deepEqual(seen, ["webhook", "recovery"].flatMap((path) => Object.entries(cases).map(([name, c]) =>
      [path, name, path === "webhook" ? [200, "applied"] : 0, [], [c.want]])));
  });

  /** What the worker would send to book this fare's loss, taken from a delivery whose posting is made to fail. */
  async function payloadOf(f: Fare, loss: Report): Promise<Record<string, any>> {
    const rpc = client.rpc;
    let p: Record<string, any> | null = null;
    client.rpc = async (fn: string, args: Record<string, any>) => {
      if (fn !== "trail_post_fare_chargeback") return rpc.call(client, fn, args);
      p = args["p"];
      return { data: null, error: { code: "40001", message: "fixture: not sent" } } as never;
    };
    try { assert.deepEqual(await deliver(f, loss, `evt_${loss.dispute}`), [503, "retry_later"]); } finally { client.rpc = rpc; }
    return p!;
  }
  const post = (p: unknown) => `SELECT public.trail_post_fare_chargeback(${jsonLiteral(p)}::jsonb);`;

  it("R9 makes a report wait for a posting in progress, then leaves that posting standing", async () => {
    const f = seedFare(), loss = { dispute: `dp_${RUN}_r9w`, state: "lost", minute: 4 };
    const p = await payloadOf(f, loss);
    const held = `SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted AND ((classid::bigint<<32)|objid::bigint)=hashtextextended('${f.trip}',4104)`;
    // One session posts and stays open; another tries to record that the dispute was won.
    const poster = promisify(execFile)("psql", [process.env["LOCAL_DB_URL"]!, "-v", "ON_ERROR_STOP=1", "-qtA",
      "-c", `BEGIN; SET LOCAL ROLE service_role; ${post(p)}`, "-c", "SELECT pg_sleep(2);", "-c", "COMMIT;"]);
    for (let i = 0; scalar(held) !== "1"; i++) { assert.ok(i < 60, "the posting takes the trip's funding lock"); await new Promise((r) => setTimeout(r, 25)); }
    const won = { disputeRef: loss.dispute, intentRef: f.intent, recipientRef: null, state: "won", amount: { amountMinor: 60, currency: "USD" }, updatedAt: at(9), postsLoss: true };
    const blocked = psql(`SET lock_timeout='200ms';\nSELECT public.trail_record_fare_dispute('${PROCESSOR}',${jsonLiteral(won)}::jsonb);`);
    assert.match(blocked.stderr, /lock timeout/, "the report cannot be stored while the loss is being posted");
    await poster;
    const booked = posted(f);
    assert.deepEqual(booked.map((b) => b.entries), [entriesOf(60)]);
    assert.deepEqual(await deliver(f, { ...loss, state: "won", minute: 9 }, `evt_${loss.dispute}_won`), [200, "applied"]);
    const run = await recoverFareChargebacks(ledger, true);
    assert.deepEqual([run.posted, heldFor(run, f)], [0, ["conflicting_reports"]], "the later contradiction is surfaced");
    assert.deepEqual(posted(f), booked, "and the earlier posting is not undone or repeated");
  });

  it("R9 books only the recorded loss: any other fare, key, amount or payer rolls back", async () => {
    const f = seedFare(), g = seedFare(), loss = { dispute: `dp_${RUN}_r9o`, state: "lost", amount: 40 };
    const p = await payloadOf(f, loss);
    const { data } = await client.rpc("payment_account_ensure", { p: { owner_kind: "user", account_type: "user_receivable", currency: "USD", livemode: false, profile_id: stranger } });
    const money = (n: number) => ({ original_amount_minor: String(n), entries: p["entries"].map((e: any) => ({ ...e, amount_minor: String(Number(e.amount_minor) < 0 ? -n : n) })) });
    const wrong: Record<string, [unknown, RegExp]> = {
      "no such fare": [{ ...p, cause_id: randomUUID() }, /no_such_fare/],
      "a cause that is not an id": [{ ...p, cause_id: "x" }, /no_such_fare/],
      "another fare": [{ ...p, cause_id: g.id }, /no_recorded_loss/],
      "another key": [{ ...p, idempotency_key: "0".repeat(64) }, /no_recorded_loss/],
      "more money": [{ ...p, ...money(41) }, /not_the_recorded_loss/],
      "less money": [{ ...p, ...money(39) }, /not_the_recorded_loss/],
      "another trip": [{ ...p, subject_id: g.trip }, /not_the_recorded_loss/],
      "another scope": [{ ...p, scope: `test-trrec-${RUN}` }, /not_the_recorded_loss/],
      "another payer": [{ ...p, entries: p["entries"].map((e: any) => (Number(e.amount_minor) < 0 ? { ...e, account_id: data.account_id } : e)) }, /not_the_recorded_loss/],
    };
    const journal = () => scalar(`SELECT (SELECT count(*) FROM public.payment_transactions)||'/'||(SELECT count(*) FROM public.payment_ledger_entries)||'/'||(SELECT coalesce(sum(entry_count),0) FROM public.payment_account_balances)`);
    const before = journal();
    for (const [what, [bad, why]] of Object.entries(wrong)) assert.match(psql(`SET ROLE service_role;\n${post(bad)}`).stderr, why, what);
    assert.equal(journal(), before, "nothing was written");
    // The genuine payload books it once, and again is a replay.
    assert.deepEqual(exec(`SET ROLE service_role;\nSELECT (public.trail_post_fare_chargeback(${jsonLiteral(p)}::jsonb))->>'replayed';\nSELECT (public.trail_post_fare_chargeback(${jsonLiteral(p)}::jsonb))->>'replayed';`), ["false", "true"]);
    assert.deepEqual(posted(f).map((b) => b.entries), [entriesOf(40)]);
  });

  it("R8 computes the worker's own journal key, and keeps payers from every API role", async () => {
    const refs = [`dp_${RUN}_k0`, `dp "q" \\ ${RUN}`, `dp é 東京 / ${RUN}`];
    const fs = refs.map((dispute, i) => seedFare([{ dispute, state: "lost", amount: 30 + i }], i === 2 ? `acct "x" ${RUN}` : null));
    const keys = rows<{ instruction: string; key: string }>(`SELECT instruction, journal_key key FROM public.trail_fare_losses(NULL) WHERE instruction IN (${ids(fs)})`);
    fs.forEach((f, i) => assert.equal(keys.find((k) => k.instruction === f.id)!.key, planFareChargeback(PROCESSOR, f.recipient, refs[i]!,
      { state: "lost", amount_minor: 30 + i, currency: "USD", at: at(0), chargeback: { instruction: f.id, payer, trip: f.trip } }).key, refs[i]));
    const run = await recoverFareChargebacks(ledger, true);
    assert.deepEqual([run.found, run.posted, run.refused, run.after.owed], [3, 3, {}, 0]);
    const grants = exec(`SELECT r, has_function_privilege(r,'public.trail_fare_losses(uuid)','EXECUTE'), has_function_privilege(r,'public.trail_unposted_fare_losses(text,integer)','EXECUTE'),
      has_function_privilege(r,'public.trail_record_fare_dispute(text,jsonb)','EXECUTE'), has_function_privilege(r,'public.trail_post_fare_chargeback(jsonb)','EXECUTE') FROM unnest(ARRAY['anon','authenticated','service_role']) r ORDER BY r;`);
    assert.deepEqual(grants, ["anon|f|f|f|f", "authenticated|f|f|f|f", "service_role|f|t|t|t"]);
    for (const role of ["anon", "authenticated"]) {
      const r = psql(`SET ROLE ${role};\nSELECT public.trail_unposted_fare_losses(NULL,1);`);
      assert.match(r.stderr, /permission denied/, role);
    }
    assert.deepEqual(exec(`SELECT proname, prosecdef, array_to_string(proconfig,',') FROM pg_proc WHERE proname IN ('trail_fare_losses','trail_unposted_fare_losses','trail_record_fare_dispute','trail_post_fare_chargeback') ORDER BY 1;`),
      ["trail_fare_losses", "trail_post_fare_chargeback", "trail_record_fare_dispute", "trail_unposted_fare_losses"].map((f) => `${f}|t|search_path=pg_catalog, public`));
  });
});
