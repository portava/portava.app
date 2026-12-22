/**
 * rabDisputeReconciliation.db.test.ts: Finance settles dispute reports that contradict each other, and gives up what
 * nobody can pay any more (migration 4393, services/payments/bookingPayments/disputeReconciliation.ts).
 *
 *   Ana pays a Buddy USD 44.00 = 40.00 service + 4.00 tax. Portava's fee is 8.00 (4.00 commission + 4.00 tax), so 36.00 is
 *   the Buddy's. A dispute lost for all of it costs the Buddy 36.00 and Portava 8.00; one lost for half, 18.00 and 4.00.
 *
 * The production store, journal, worker and routes, on the migrated schema in a database of this suite's own. The provider
 * is the local FakePaymentProvider, held here. A false report is one of its own events, changed and signed again. What is
 * asserted is read back from the database, never from an answer alone. After every case the journal still adds up, every
 * balance is its entries, and every payment agrees with the journal.
 *
 * Synthetic people and integer minor units. Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";

import { _setTestServiceClient } from "../../lib/supabase.ts";
import { createRentABuddyPaymentsRouter } from "../../routes/rentABuddyPayments.ts";
import { confirmBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { readDebt, settleDispute, supabaseDisputeFinance, writeOffDebt, writeOffFareLoss, type DisputeFinance } from "../../services/payments/bookingPayments/disputeReconciliation.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { executePlannedPayouts, planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { removePaymentIdentity } from "../../services/payments/PaymentLedger.ts";
import { guardPaymentProvider, type DisputeReading, type WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.ts";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
import { recoverFareChargebacks } from "../../services/payments/trailFareAuthority.ts";
import { pause } from "../helpers/disputeFixture.ts";
import { HAVE_DB, currentDatabaseUrl } from "./localDb.ts";
import { paidChangeWorld, type World } from "./paidChangeWorld.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

type Json = Record<string, any>;
type Closed = "won" | "lost";
const ROLLBACK = readFileSync(new URL("../../../../../db/rollback/2026-12-18-4393-rab-loss-share-rollback.sql", import.meta.url), "utf8");
const WHY = "Provider record checked, case 4393";
const WHOLE = 4400, HALF = 2200, NET = 3600;
/** What Portava bears of a loss, and what the Buddy does. */
const SHARE: Json = { [WHOLE]: [800, 3600], [HALF]: [400, 1800] };

describe("Finance settles a contradictory dispute and writes a debt off", { skip: !HAVE_DB }, () => {
  let w: World, pool: pg.Pool, deps: PaymentSliceDeps, finance: DisputeFinance, bridge: ReturnType<typeof makeBridge>, server: import("node:http").Server, base: string;
  let fin: string, fin2: string, days = 2;
  /** What the provider answers about a dispute, when a case changes it, and whether it can give a stated fee back. */
  let reading: ((r: DisputeReading) => Json) | null = null, feeReturns = true;
  const signedIn: Record<string, string> = {};

  async function person(handle: string, role = "user") {
    const id = randomUUID(), tag = `${handle}_${id.slice(0, 8)}`;
    await w.db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [id, `${tag}@local.test`]);
    await w.db.query("INSERT INTO public.profiles(id,handle,name,role) VALUES($1,$2,$3,$4)", [id, tag, handle, role]);
    return id;
  }
  async function operator(handle: string) {
    const id = await person(handle, "admin");
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [id]);
    return id;
  }

  before(async () => {
    w = await paidChangeWorld();
    await w.db.query("INSERT INTO public.feature_flags(flag,enabled) VALUES('rent_buddy_enabled',true),('payment_ledger_reads_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
    pool = new pg.Pool({ connectionString: currentDatabaseUrl(), max: 16 });
    const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
    const engine: BridgeEngine = {
      query: async (sql) => last(await pool.query(sql)).rows,
      async request(statements, role, claims) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let out: pg.QueryResult | undefined;
          for (const s of statements) out = last(await c.query(s));
          await c.query("COMMIT");
          const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
          return typeof v === "string" ? v : JSON.stringify(v ?? null);
        } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
    };
    bridge = makeBridge(engine, { url: "https://dispute-reconciliation.invalid", tokens: () => signedIn });
    _setTestServiceClient(bridge.client);
    fin = await operator("fin_one");
    fin2 = await operator("fin_two");
    for (const id of [fin, fin2, w.id.admin, w.id.ana]) signedIn[id] = id;
    const app = express();
    app.use(express.json());
    app.use("/api", createRentABuddyPaymentsRouter(() => deps));
    await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", () => up()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin`;
  });
  after(async () => { server?.close(); _setTestServiceClient(null as never); await pool?.end(); await w?.close(); });

  beforeEach(() => {
    reading = null;
    feeReturns = true;
    const tax = createFakeTaxProvider();
    const provider = { ...w.processor, capabilities: () => ({ ...w.processor.capabilities(), exactPlatformFeeReturn: feeReturns }), findDispute: async (q: never) => {
      const r = await w.processor.findDispute!(q);
      return r.status === "ok" && reading ? { ...r, value: reading(r.value) } : r;
    } };
    deps = {
      provider: enforcePaymentPolicy(guardPaymentProvider(provider as never, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
      tax, store: supabaseBookingPaymentStore(bridge.client), ledger: paymentLedgerAdapter(bridge.client), paymentsOperational: () => ({ operational: true, reason: "ok" }),
      bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(),
    } as unknown as PaymentSliceDeps;
    finance = supabaseDisputeFinance(bridge.client);
  });
  afterEach(async () => {
    assert.deepEqual(bridge.unmodelled.splice(0), []);
    assert.deepEqual(await w.all("SELECT currency, sum(amount_minor)::int AS sum FROM public.payment_ledger_entries GROUP BY 1 HAVING sum(amount_minor)<>0"), [], "the journal adds up");
    assert.deepEqual(await w.all(`SELECT b.account_id FROM public.payment_account_balances b LEFT JOIN (SELECT account_id, sum(amount_minor) AS minor FROM public.payment_ledger_entries GROUP BY 1) e USING (account_id)
      WHERE b.balance_minor IS DISTINCT FROM coalesce(e.minor,0)`), [], "every balance is its entries");
    assert.deepEqual(await w.all("SELECT * FROM public.rab_loss_findings() WHERE finding='journal_differs_from_payment'"), [], "every payment agrees with the journal");
  });

  // ── the world ──────────────────────────────────────────────────────────────

  const hear = async (events = w.processor.control.webhooks.deliver() as WebhookDelivery[]) => {
    for (const d of events) assert.equal((await processPaymentWebhook(deps, d)).httpStatus, 200);
    return events;
  };
  /** Events the provider sent and nobody heard yet. */
  const unheard = () => w.processor.control.webhooks.deliver() as WebhookDelivery[];
  async function buddy(name: string) {
    const user = await person(name);
    const profile = await w.one<string>("INSERT INTO public.rent_buddy_profiles(user_id,city,status,buddy_level) VALUES($1,'Lisbon','active','standard') RETURNING id", [user]);
    const onboarded = await startRecipientOnboarding(deps, { userId: user, country: "US", settlementCurrency: "USD", returnUrl: "app://ok", refreshUrl: "app://again" });
    assert.equal(onboarded.httpStatus, 200, JSON.stringify(onboarded));
    const recipient = String(onboarded.body["recipientRef"]);
    w.processor.control.setRecipientOnboarding(recipient, "verified");
    await hear();
    return { user, profile, recipient, party: await w.one<string>("SELECT id FROM public.payment_parties WHERE profile_id=$1", [user]) };
  }
  type Buddy = Awaited<ReturnType<typeof buddy>>;
  /** One booking with this Buddy, paid, completed and past its dispute window. */
  async function booking(b: Buddy) {
    const id = await w.one<string>(`INSERT INTO public.rent_buddy_bookings(buddy_id,traveler_id,trip_id,city,country_code,category,booking_date,start_time,duration_h,total_usd,deposit_usd,status,payment_mode)
      VALUES($1,$2,$3,'Lisbon','US','synthetic-service',(now()+make_interval(days=>$4))::date,'10:00',2,40,40,'confirmed','full_in_app') RETURNING id`, [b.profile, w.id.ana, w.trip, days++]);
    const as = { bookingId: id, actorUserId: w.id.ana };
    const checkout = await startBookingCheckout(deps, { ...as, expectedTotalMinor: WHOLE });
    assert.equal(checkout.httpStatus, 201, JSON.stringify(checkout));
    await confirmBookingPayment(deps, { ...as, paymentMethodRef: "fake_pm_card", returnUrl: null, requestKey: "pay" } as never);
    await hear();
    await w.db.query("UPDATE public.rent_buddy_bookings SET status='completed', completed_at=now(), dispute_window_expires_at=now() WHERE id=$1", [id]);
    const [p] = await w.all<Json>("SELECT id, intent_ref, state FROM public.rent_buddy_booking_payments WHERE booking_id=$1", [id]);
    assert.equal(p!["state"], "succeeded");
    return { ...b, booking: id, payment: p!["id"] as string, intent: p!["intent_ref"] as string };
  }
  const paid = async (name: string) => booking(await buddy(name));
  type Paid = Awaited<ReturnType<typeof paid>>;

  /** The event `d` with another state, signed by the provider under an id of its own. */
  function restated(d: WebhookDelivery, state: string, over: Json = {}): WebhookDelivery {
    const e = JSON.parse(d.rawBody);
    e.id = `evt_${randomUUID().replaceAll("-", "")}`;
    Object.assign(e.data.dispute, { state, updatedAt: new Date(Date.parse(e.data.dispute.updatedAt) + 400).toISOString(), ...over });
    return w.processor.control.webhooks.signRawBody(JSON.stringify(e), "connect") as WebhookDelivery;
  }
  async function opened(b: Paid, amount = WHOLE) {
    const dispute = w.processor.control.openDispute(b.intent, "fraudulent", amount).disputeRef;
    const [opening] = await hear();
    return { ...b, dispute, opening: opening! };
  }
  type Disputed = Awaited<ReturnType<typeof opened>>;
  /** Two closing reports of one dispute. `first` is the one that was acted on, `truth` what the provider itself holds. */
  async function contradicted(b: Paid, first: Closed, truth: Closed, amount = WHOLE): Promise<Disputed & { told: WebhookDelivery[] }> {
    const c = await opened(b, amount), told = [c.opening], wrong = restated(c.opening, truth === "won" ? "lost" : "won");
    const real = async () => { w.processor.control.resolveDispute(c.dispute, truth); told.push(...await hear()); };
    if (first === truth) await real();
    await hear([wrong]); told.push(wrong);
    if (first !== truth) await real();
    const held = (await row(c))["disputes"][c.dispute];
    assert.deepEqual([held.accepted.state, held.reconcile.state, held.reconcile.reason], [first, first === "won" ? "lost" : "won", "outcome_changed"], "premise: the two reports contradict each other");
    return { ...c, told };
  }
  const settle = (c: Pick<Disputed, "payment" | "dispute">, over: Json = {}) =>
    settleDispute(deps, finance, { paymentId: c.payment, disputeRef: c.dispute, operatorUserId: fin, reason: WHY, ...over });

  // ── what is on record ──────────────────────────────────────────────────────

  const row = async (b: Pick<Paid, "payment">) => (await w.all<Json>(`SELECT p.state, p.disputes, p.loss_adjustment_minor::int AS adjustment, p.platform_fee_refunded_minor::int AS fee_back, c.net_minor::int AS net, c.held_minor::int AS held
    FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c WHERE p.id=$1`, [b.payment]))[0]!;
  const decisions = (b: Pick<Paid, "payment" | "party">) => w.all<Json>("SELECT *, amount_minor::int AS amount FROM public.rab_finance_decisions WHERE payment_id=$1 OR party_id=$2 ORDER BY recorded_at", [b.payment, b.party]);
  /** Every transaction that names this booking, payment or one of Finance's decisions about this party, with its entries. */
  const journal = (b: Paid) => w.all<Json>(`SELECT t.id, t.kind, t.idempotency_key AS key, t.reverses_transaction_id AS reverses,
      (SELECT jsonb_object_agg(a.account_type, e.amount_minor) FROM public.payment_ledger_entries e JOIN public.payment_accounts a ON a.id=e.account_id WHERE e.transaction_id=t.id) AS entries
    FROM public.payment_transactions t WHERE t.cause_id=$1 OR t.idempotency_key LIKE 'rabpay:'||$2||':%'
      OR t.id IN (SELECT e.transaction_id FROM public.payment_ledger_entries e JOIN public.payment_accounts a ON a.id=e.account_id WHERE a.owner_id=$3) ORDER BY t.created_at, t.id`, [b.booking, b.payment, b.party]);
  /** What the Buddy is owed by the journal; below zero is what the Buddy owes. */
  const payable = async (b: Pick<Paid, "party">) => Number(await w.one("SELECT b.balance_minor FROM public.payment_accounts a JOIN public.payment_account_balances b ON b.account_id=a.id WHERE a.owner_id=$1 AND a.account_type='user_payable' AND a.currency='USD'", [b.party]));
  const standing = async (b: Paid) => (await w.all<Json>("SELECT amount_minor::int AS amount FROM public.rab_booked_losses() WHERE payment_id=$1", [b.payment])).map((x) => x["amount"]);
  /** What this Buddy's transactions leave in all: what the provider holds (below zero), what is payable, Portava's revenue, and the tax. */
  const accounts = async (b: Paid) => {
    const sum: Json = {};
    for (const t of await journal(b)) for (const [account, minor] of Object.entries(t["entries"])) sum[account] = (sum[account] ?? 0) + Number(minor);
    return ["processor_clearing", "user_payable", "platform_revenue", "tax_withheld"].map((a) => sum[a] ?? 0);
  };
  const reversals = async (b: Paid) => (await journal(b)).filter((t) => t["kind"] === "reversal").length;
  const findings = async (record: string) => (await w.all<Json>("SELECT finding, minor::int AS minor FROM public.rab_loss_findings() WHERE record=$1 ORDER BY 1", [record])).map((f) => [f["finding"], f["minor"]]);
  /** Everything a refusal must leave as it was. The payment's own timestamp is left out: reading the provider may move it. */
  const everything = async (b: Paid) => ({ row: await row(b), decisions: await decisions(b), journal: await journal(b) });

  // ── payouts ────────────────────────────────────────────────────────────────

  /** Plan a month `n` months from now for everybody, and name this Buddy's planned payout. */
  async function plan(b: Buddy, n = 0) {
    const d = new Date(), month = (x: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + x, 15));
    const then = { ...deps, now: () => month(n + 1) }, period = month(n).toISOString().slice(0, 7);
    assert.equal((await planMonthlyPayouts(then, { minimumByCurrency: { USD: 100 } }, period)).httpStatus, 200);
    const [p] = await w.all<Json>("SELECT id, amount_minor::int AS amount FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1 AND state='planned'", [b.recipient]);
    return p ? { id: p["id"] as string, amount: p["amount"] as number, send: async () => {
      const r = await executePlannedPayouts(then, [p["id"]]);
      assert.equal((r.body["results"] as Json[])[0]!["result"], "requested", JSON.stringify(r));
      await hear();
      return String(await w.one("SELECT payout_ref FROM public.rent_buddy_monthly_payouts WHERE id=$1", [p["id"]]));
    } } : null;
  }
  const advance = async (ref: string, times: number) => { for (let i = 0; i < times; i++) { w.processor.control.advancePayout(ref); await hear(); } };
  /** A Buddy who was paid out 36.00 and then lost the dispute about it: 36.00 is owed and nothing is there to take it from. */
  async function owing(name: string, o: { returned?: boolean } = {}) {
    const b = await paid(name);
    if (o.returned) w.processor.control.script.returnNextPayout();
    const p = await plan(b);
    assert.equal(p?.amount, NET);
    const ref = await p!.send();
    await advance(ref, 2);
    const c = await opened(b);
    w.processor.control.resolveDispute(c.dispute, "lost");
    await hear();
    assert.deepEqual([await debt(b), await payable(b)], [[NET, NET, 0, 0], -NET], "premise: the Buddy owes 36.00");
    return { ...c, ref };
  }
  const figures = (a: Json) => [a["debtMinor"], a["journalDebtMinor"], a["writtenOffMinor"], a["unusedWriteOffMinor"]];
  const debt = async (b: Pick<Paid, "party">) => {
    const r = await readDebt(finance, { partyId: b.party, currency: "USD", operatorUserId: fin });
    assert.equal(r.httpStatus, 200, JSON.stringify(r));
    return figures(r.body);
  };
  const writeOff = (b: Pick<Paid, "party" | "payment">, amountMinor: number | null, seenMinor: number, over: Json = {}) =>
    writeOffDebt(finance, { partyId: b.party, currency: "USD", operatorUserId: fin, reason: WHY, amountMinor, seenMinor, ...(amountMinor === null ? { takeBack: true } : { paymentId: b.payment }), ...over });

  // ── e) taking 4393 back ────────────────────────────────────────────────────

  const shape = async (c: pg.Client) => (await c.query(`SELECT md5(string_agg(x, E'\\n' ORDER BY x)) AS s FROM (
    SELECT 'f '||p.oid::regprocedure||md5(pg_get_functiondef(p.oid))||coalesce(p.proacl,acldefault('f',p.proowner))::text AS x FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f'
    UNION ALL SELECT 't '||c.relname||coalesce(c.relacl,acldefault('r',c.relowner))::text FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','i')
    UNION ALL SELECT 'a '||attrelid::regclass||attname FROM pg_attribute WHERE attrelid='public.rent_buddy_booking_payments'::regclass AND NOT attisdropped
    UNION ALL SELECT 'g '||tgname||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'm '||to_jsonb(l)::text FROM public.schema_migration_ledger l
    UNION ALL SELECT 'p '||to_jsonb(p)::text FROM public.rent_buddy_booking_payments p UNION ALL SELECT 'd '||to_jsonb(d)::text FROM public.rab_finance_decisions d) q`)).rows[0].s as string;
  async function rollbackRefused(why: RegExp) {
    const c = await w.session();
    try {
      const was = await shape(c);
      await assert.rejects(c.query(ROLLBACK), why);
      await c.query("ROLLBACK");
      assert.equal(await shape(c), was, "a refused rollback changes nothing");
    } finally { await c.end(); }
  }

  // First of all, while nothing is booked or decided: either would be named before this. 4394's payout switch and guard call what goes here.
  it("the rollback refuses while 4394 is in place", async () => {
    assert.deepEqual([await w.one("SELECT count(*)::int FROM public.rab_finance_decisions"), await w.one("SELECT count(*)::int FROM public.rent_buddy_booking_payments WHERE loss_adjustment_minor<>0")], [0, 0], "premise");
    await rollbackRefused(/ROLLBACK REFUSED \(4393\): 4394 is in place and goes back first/);
  });

  /** The event `d` as the API reads it when Stripe leaves out, or words in a new way, what `known` does not give. */
  function unread(d: WebhookDelivery, known: Json = {}, after = 400): WebhookDelivery {
    const e = JSON.parse(d.rawBody), { disputeRef, intentRef, recipientRef, livemode, updatedAt } = e.data.dispute;
    e.id = `evt_${randomUUID().replaceAll("-", "")}`;
    e.data = { kind: "dispute_unreadable", dispute: { unreadable: true, disputeRef, intentRef, recipientRef, livemode, state: null, amountMinor: null, currency: null, updatedAt: new Date(Date.parse(updatedAt) + after).toISOString(), ...known } };
    return w.processor.control.webhooks.signRawBody(JSON.stringify(e), "connect") as WebhookDelivery;
  }
  const disputeFindings = async (b: Pick<Paid, "payment">) => (await w.all<Json>("SELECT finding FROM public.rab_dispute_findings() WHERE payment_id=$1 ORDER BY 1", [b.payment])).map((f) => f["finding"]);

  // Also before any share or decision.
  it("a dispute that cannot be read in full is never dropped: its whole charge is held, the Buddy's other one is paid, and the rollback refuses", async () => {
    const b = await buddy("unreadable"), c = await booking(b), other = await booking(b);
    const dispute = w.processor.control.openDispute(c.intent, "fraudulent", HALF).disputeRef;
    const event = unread(unheard()[0]!);
    await hear([event, event]);
    const was = await everything(c), { updatedAt, ...held } = was.row["disputes"][dispute].reconcile;
    assert.deepEqual([was.row["state"], was.row["held"], was.row["net"], was.row["disputes"][dispute].accepted, held], ["disputed", NET, NET, null, { state: null, amountMinor: null, currency: null, reason: "unreadable" }]);
    assert.ok(Date.parse(updatedAt) > 0);
    assert.deepEqual([await disputeFindings(c), await standing(c), await payable(c)], [["unreadable"], [], 2 * NET], "it is listed, and no loss is made up");
    assert.equal((await plan(b))?.amount, NET);
    assert.equal(await w.one("SELECT payout_id IS NOT NULL FROM public.rent_buddy_booking_payments WHERE id=$1", [other.payment]), true);
    await rollbackRefused(/ROLLBACK REFUSED \(4393\): a dispute that could not be read in full is held/);
    // 4344's own rollback asks the same before it goes: its recovery could not read such a report.
    await assert.rejects(w.db.query("SELECT public.rab_require_settled_disputes()"), /unreadable=1/);
  });

  // Next, while no decision is on record: the decision would be named before the share.
  it("the rollback refuses while Portava's share of a loss is booked", async () => {
    const c = await opened(await paid("share_only"), HALF);
    w.processor.control.resolveDispute(c.dispute, "lost");
    await hear();
    assert.deepEqual([await w.one("SELECT count(*)::int FROM public.rab_finance_decisions"), await standing(c), (await row(c))["fee_back"]], [0, [HALF], 400], "premise: a share is booked and nobody decided anything");
    await rollbackRefused(/ROLLBACK REFUSED \(4393\): a share of a lost dispute is booked/);
  });

  // ── a) the provider's own answer settles it ────────────────────────────────

  for (const amount of [WHOLE, HALF]) for (const first of ["lost", "won"] as const) for (const truth of ["lost", "won"] as const) {
    it(`${first} then ${first === "won" ? "lost" : "won"}, ${amount === WHOLE ? "the whole charge" : "half of it"}, and the provider says ${truth}: settled once, with its history kept`, async () => {
      const c = await contradicted(await paid(`${first}_${truth}_${amount}`), first, truth, amount), was = await everything(c);
      const [portava, theirs] = SHARE[amount], cost = first === "lost" && truth === "won" ? portava : 0;
      assert.equal(was.row["held"], first === "won" ? Math.min(amount, NET) : 0, "only the disputed amount that is not booked as lost is held");
      const entry = was.row["disputes"][c.dispute];

      // The fee that was given back for a loss that is none has to be named, to the cent.
      for (const wrong of cost ? [{}, { acceptFeeLossMinor: cost - 1 }, { acceptFeeLossMinor: cost + 1 }] : [{ acceptFeeLossMinor: 1 }]) {
        const no = await settle(c, wrong);
        assert.deepEqual([no.httpStatus, no.body["error"], no.body["feeGivenUpMinor"], no.body["currency"]], [409, "fee_given_up", cost, "USD"], JSON.stringify(wrong));
      }
      assert.deepEqual(await everything(c), was, "a refusal writes nothing");

      const answer = await settle(c, { acceptFeeLossMinor: cost });
      const [made, ...more] = await decisions(c), now = await row(c), books = await journal(c);
      const state = truth === "lost" ? "reversed" : "succeeded";
      assert.deepEqual([answer.httpStatus, answer.body], [200, { paymentId: c.payment, disputeRef: c.dispute, outcome: truth, state, decisionId: made!["id"], feeGivenUpMinor: cost, writeOffTakenBackMinor: 0 }]);
      assert.deepEqual([now["state"], now["held"], now["adjustment"], now["fee_back"], now["disputes"][c.dispute].reconcile], [state, 0, 0, truth === "lost" ? portava : cost, null]);
      assert.deepEqual([now["disputes"][c.dispute].accepted.state, now["disputes"][c.dispute].accepted.amountMinor], [truth, amount]);

      // The decision: who, when, why, what the provider said, and both reports as they stood before it.
      assert.deepEqual([more, made!["kind"], made!["payment_id"], made!["dispute_ref"], made!["party_id"], made!["currency"], made!["amount"], made!["operator_id"], made!["reason"]],
        [[], "dispute_settled", c.payment, c.dispute, null, "USD", cost, fin, WHY]);
      const { requestIds, checkedAt, ...said } = made!["evidence"];
      assert.deepEqual(said, { provider: "fake", account: c.recipient, intentRef: c.intent, disputeRef: c.dispute, currency: "USD", livemode: false, state: truth, amountMinor: amount });
      assert.ok(requestIds.length === 1 && [checkedAt, made!["recorded_at"]].every((t) => Math.abs(Date.parse(t) - Date.now()) < 60_000));
      assert.deepEqual([made!["previous"].dispute, made!["previous"].state, made!["previous"].lossAdjustmentMinor], [entry, was.row["state"], 0]);

      // The books: nothing that was there is gone or changed, and the loss counts exactly when the provider says it does.
      assert.deepEqual(books.filter((t) => was.journal.some((x) => x["id"] === t["id"])), was.journal);
      assert.deepEqual([await standing(c), await reversals(c), await payable(c)], [truth === "lost" ? [amount] : [], cost ? 1 : 0, truth === "lost" ? NET - theirs : NET + cost]);
      // Portava bears its part out of its own revenue of 4.00. The 4.00 of tax stay withheld: no tax went back to anybody.
      assert.deepEqual(await accounts(c), truth === "lost" ? [amount - WHOLE, NET - theirs, 400 - portava, 400] : [-WHOLE, NET + cost, 400 - cost, 400]);

      // Pressed again, and every report heard again: nothing is added.
      const again = await settle(c, { acceptFeeLossMinor: cost });
      assert.deepEqual([again.httpStatus, again.body["outcome"], again.body["state"]], [200, truth, state]);
      await hear([...c.told, ...c.told.slice(1), restated(c.opening, truth)]);
      const left = await everything(c);
      assert.deepEqual([left.decisions.length, left.journal, left.row["state"], left.row["held"]], [1, books, state, 0]);
      assert.equal((await plan(c))?.amount ?? 0, truth === "lost" ? NET - theirs : NET + cost, "what is left is paid out, and no more");
    });
  }

  it("a fee that a refund returned is not part of what a loss that is none cost", async () => {
    const b = await paid("refund_first");
    const { requestBookingRefund } = await import("../../services/payments/bookingPayments/refunds.ts");
    assert.equal((await requestBookingRefund(deps, { bookingId: b.booking, actorUserId: w.id.admin, actorIsAdmin: true, trigger: "support_decision", amountMinor: 1100, requestKey: "refund" })).httpStatus, 202);
    await hear();
    // 11.00 of 44.00 went back, and with it 2.00 of the fee. The other 33.00 are disputed: the remaining 6.00 of the fee are Portava's part.
    const c = await contradicted(b, "lost", "won", 3300);
    assert.equal((await row(c))["fee_back"], 800);
    assert.equal((await settle(c, { acceptFeeLossMinor: 800 })).body["feeGivenUpMinor"], 600);
    const answer = await settle(c, { acceptFeeLossMinor: 600 });
    assert.deepEqual([answer.body["state"], (await decisions(c))[0]!["amount"], await payable(c)], ["partially_refunded", 600, 2700 + 600]);
  });

  it("a refund made at the provider that nobody heard of yet is taken in first: the fee that went with it is not given up", async () => {
    const c = await contradicted(await paid("refund_unheard"), "lost", "won"), intent = { intentRef: c.intent, chargeModel: "direct", recipientRef: c.recipient } as const;
    assert.equal((await w.processor.refundPayment({ idempotencyKey: `by_hand_${c.payment}`, intent, amountMinor: 1100, reason: "service_unavailable", refundPlatformFee: true, reverseTransfer: false })).status, "ok");
    const late = unheard();
    const no = await settle(c, { acceptFeeLossMinor: 800 });
    assert.deepEqual([no.body["error"], no.body["feeGivenUpMinor"], await decisions(c)], ["fee_given_up", 600, []], "2.00 of the 8.00 belong to the refund");
    const answer = await settle(c, { acceptFeeLossMinor: 600 }), books = await journal(c);
    assert.deepEqual([answer.body["outcome"], answer.body["state"], (await decisions(c))[0]!["amount"], await payable(c)], ["won", "partially_refunded", 600, 2700 + 600]);
    await hear(late);
    assert.deepEqual([await journal(c), (await row(c))["state"]], [books, "partially_refunded"], "its event adds nothing");
  });

  it("a false loss whose fee never went back: nothing is given up, and Portava's share leaves the books with the loss", async () => {
    feeReturns = false;
    const c = await contradicted(await paid("fee_not_back"), "lost", "won"), was = await everything(c);
    assert.deepEqual([was.row["adjustment"], was.row["fee_back"], await findings(c.payment)], [800, 0, []], "premise: Portava's share is in the books alone, and nobody is told to return a fee for a loss that is in doubt");
    const no = await settle(c, { acceptFeeLossMinor: 800 });
    assert.deepEqual([no.httpStatus, no.body["error"], no.body["feeGivenUpMinor"], await everything(c)], [409, "fee_given_up", 0, was], "there is no fee to give up");
    const answer = await settle(c), [made, ...more] = await decisions(c);
    assert.deepEqual([answer.body["outcome"], answer.body["feeGivenUpMinor"], made!["amount"], made!["previous"].lossAdjustmentMinor, more], ["won", 0, 0, 800, []]);
    assert.deepEqual([await standing(c), await reversals(c), await accounts(c)], [[], 1, [-WHOLE, NET, 400, 400]], "as if it had never been lost");
    feeReturns = true;
    await settle(c);
    const now = await row(c);
    assert.deepEqual([now["adjustment"], now["fee_back"], await findings(c.payment)], [0, 0, []], "and no fee goes back for it later");
  });

  it("two disputes on one charge: one is settled, and the other stays lost, or open and held", async () => {
    const one = await opened(await paid("second_lost"), HALF);
    w.processor.control.resolveDispute(one.dispute, "lost");
    await hear();
    await hear(); // the fee that went back for it
    const two = await contradicted(one, "lost", "won", HALF), kept = (await row(two))["disputes"][one.dispute];
    assert.deepEqual([(await row(two))["fee_back"], await payable(two)], [800, 0], "premise: both halves are booked as lost");
    // 22.00 are still lost, and 4.00 of the fee are Portava's part of them. The other 4.00 went back for nothing.
    assert.equal((await settle(two, { acceptFeeLossMinor: 800 })).body["feeGivenUpMinor"], 400);
    const answer = await settle(two, { acceptFeeLossMinor: 400 }), now = await row(two);
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["state"], now["disputes"][one.dispute]], [200, "won", "reversed", kept]);
    assert.deepEqual(await w.all("SELECT dispute_ref FROM public.rab_booked_losses() WHERE payment_id=$1", [two.payment]), [{ dispute_ref: one.dispute }], "the loss that was true is the one that stays booked");
    assert.deepEqual([await standing(two), await reversals(two), await accounts(two)], [[HALF], 1, [HALF - WHOLE, NET - 1800 + 400, 400 - 400 - 400, 400]]);

    const open = await opened(await paid("second_open"), HALF), other = await contradicted(open, "won", "won", HALF);
    const settled = await settle(other), left = await row(other);
    assert.deepEqual([settled.body["outcome"], settled.body["state"], left["held"], left["disputes"][open.dispute].accepted.state], ["won", "disputed", HALF, "needs_response"]);
    assert.equal((await plan(other))?.amount, NET - HALF);
  });

  it("still open at the provider: refused, and the disputed amount stays held", async () => {
    const c = await opened(await paid("still_open"), HALF);
    await hear([restated(c.opening, "won"), restated(c.opening, "lost")]);
    const was = await everything(c);
    assert.deepEqual([was.row["state"], was.row["held"], was.row["net"]], ["disputed", HALF, NET], "premise: won and lost were both reported");
    for (const over of [{}, { operatorUserId: fin2 }]) {
      const no = await settle(c, over);
      assert.deepEqual([no.httpStatus, no.body["error"], no.body["why"]], [409, "not_conclusive", "still_open"]);
    }
    assert.deepEqual(await everything(c), was);
    assert.equal((await plan(c))?.amount, NET - HALF, "the rest of the charge is still paid out");
    w.processor.control.resolveDispute(c.dispute, "won");
    assert.deepEqual([(await settle(c)).body["outcome"], (await row(c))["held"]], ["won", 0], "once the provider has closed it, it is settled");
  });

  for (const truth of ["lost", "won"] as const) it(`reported in a way nobody can read, and ${truth} at the provider: held until Finance settles it, with what the report did say on record`, async () => {
    const c = await opened(await paid(`unread_${truth}`), HALF);
    assert.equal((await row(c))["held"], HALF, "premise");
    await hear([unread(c.opening, { state: "lost", currency: "USD" })]);
    const held = await row(c);
    assert.deepEqual([held["state"], held["held"], await standing(c)], ["disputed", NET, []], "a loss of nobody knows how much: all of the charge is held, and nothing is booked");
    assert.deepEqual([(await settle(c)).body["why"], (await row(c))["disputes"]], ["still_open", held["disputes"]]);
    // The provider closes it and says so in full. That is taken in, and what nobody could read still waits for Finance.
    w.processor.control.resolveDispute(c.dispute, truth);
    await hear();
    const entry = (await row(c))["disputes"][c.dispute];
    assert.deepEqual([entry.accepted.state, entry.reconcile.reason, (await row(c))["fee_back"], await plan(c), await disputeFindings(c)], [truth, "unreadable", 0, null, ["unreadable"]]);
    await hear([restated(c.opening, truth === "won" ? "lost" : "won", { updatedAt: new Date(Date.now() + 1000).toISOString() })]);
    assert.equal((await row(c))["disputes"][c.dispute].reconcile.reason, "unreadable", "a contradiction does not narrow what is held");

    assert.deepEqual([(await settle(c, { operatorUserId: w.id.admin })).httpStatus, (await settle(c)).httpStatus], [403, 200]);
    const [made, ...more] = await decisions(c), now = await row(c);
    assert.deepEqual([more, made!["kind"], made!["evidence"].state, made!["evidence"].amountMinor, made!["previous"].dispute], [[], "dispute_settled", truth, HALF, entry]);
    assert.deepEqual([now["state"], now["held"], now["fee_back"], await standing(c), await payable(c), await disputeFindings(c)],
      truth === "lost" ? ["reversed", 0, 400, [HALF], 1800, []] : ["succeeded", 0, 0, [], NET, []]);
    assert.equal((await plan(c))?.amount, truth === "lost" ? 1800 : NET);
    // Heard late: it is from before the decision, and holds nothing again.
    await hear([unread(c.opening)]);
    assert.deepEqual([(await row(c))["held"], (await decisions(c)).length], [0, 1]);
  });

  it("an unreadable report from before one that was read says nothing new; one from after a win holds the charge again", async () => {
    const c = await opened(await paid("unread_order"));
    w.processor.control.resolveDispute(c.dispute, "won");
    const [closing] = await hear(), was = await row(c);
    assert.equal(was["state"], "succeeded", "premise");
    await hear([unread(c.opening, {}, 0)]);
    assert.deepEqual(await row(c), was);
    await hear([unread(closing!, { amountMinor: WHOLE, currency: "USD" })]);
    const held = await row(c);
    assert.deepEqual([held["state"], held["held"], held["disputes"][c.dispute].accepted.state, held["disputes"][c.dispute].reconcile.amountMinor, held["disputes"][c.dispute].reconcile.state], ["disputed", NET, "won", WHOLE, null]);
  });

  it("of two unreadable reports the later one stands in either order, and a closing that comes after them does not clear it", async () => {
    for (const late of [false, true]) {
      const c = await opened(await paid(`unread_twice_${late}`), HALF);
      const first = unread(c.opening, { amountMinor: 1 }, 400), second = unread(c.opening, { amountMinor: 2 }, 800);
      await hear(late ? [second, first] : [first, second]);
      const kept = async () => (await row(c))["disputes"][c.dispute].reconcile;
      assert.deepEqual([(await kept()).amountMinor, (await kept()).reason], [2, "unreadable"], `late: ${late}`);
      // The closing carries an earlier time than the opening that was taken in: the two contradict each other, and more than that is unknown.
      const updatedAt = new Date(Date.parse(JSON.parse(c.opening.rawBody).data.dispute.updatedAt) - 400).toISOString();
      await hear([restated(c.opening, "won", { updatedAt })]);
      const now = await row(c);
      assert.deepEqual([now["disputes"][c.dispute].accepted.state, (await kept()).amountMinor, (await kept()).reason, now["state"], now["held"]], ["won", 2, "unreadable", "disputed", NET], `late: ${late}`);
    }
  });

  it("a dispute on another Buddy's account is not this payment's: refused, kept open and listed, and nothing is written", async () => {
    const c = await paid("own_account"), other = await paid("other_account"), was = await everything(c);
    const dispute = w.processor.control.openDispute(c.intent, "fraudulent").disputeRef, [event] = unheard();
    for (const recipientRef of [other.recipient, null]) for (const wrong of [restated(event!, "lost", { recipientRef }), unread(event!, { recipientRef })]) {
      assert.equal((await processPaymentWebhook(deps, wrong)).httpStatus, 503);
      assert.deepEqual(await everything(c), was);
      assert.equal(await w.one("SELECT count(*)::int FROM public.payment_webhook_events WHERE provider_event_id=$1 AND processed_at IS NULL", [JSON.parse(wrong.rawBody).id]), 1, "the report names it as not processed");
    }
    await hear([event!]);
    assert.deepEqual(Object.keys((await row(c))["disputes"]), [dispute], "the true one is taken in");
  });

  it("the database takes an unknown part only in a report that is held as unreadable", async () => {
    const full = { state: "won", amountMinor: 1, currency: "USD", updatedAt: "2026-08-10T12:00:00.000Z" };
    const fits = (f: Json, held: boolean) => w.one<boolean>("SELECT public.rab_dispute_facts_ok($1,$2)", [JSON.stringify(f), held]);
    for (const part of ["state", "amountMinor", "currency"]) {
      const { [part]: _gone, ...without } = full as Json, unknown = { ...full, [part]: null };
      assert.deepEqual([part, await fits(unknown, false), await fits({ ...unknown, reason: "outcome_changed" }, true), await fits({ ...unknown, reason: "unreadable" }, true), await fits({ ...without, reason: "unreadable" }, true)], [part, false, false, true, false]);
    }
    for (const wrong of [{ updatedAt: null }, { amountMinor: -1 }, { amountMinor: "1" }, { state: "prevented" }, { currency: "usd" }, { reasonCode: "x" }]) assert.equal(await fits({ ...full, reason: "unreadable", ...wrong }, true), false, JSON.stringify(wrong));
  });

  it("another account, payment, dispute, currency, mode or amount, or an old reading: refused, and nothing is written", async () => {
    const lost = await contradicted(await paid("wrong_lost"), "lost", "won"), won = await contradicted(await paid("wrong_won"), "won", "lost", HALF), other = await paid("somebody_else");
    const was = [await everything(lost), await everything(won), await everything(other)];
    const says = (dispute: Json) => (r: DisputeReading) => ({ ...r, dispute: { ...r.dispute, ...dispute } });
    const answers = async (c: Disputed, change: Json) => { reading = says(change); const r = await settle(c, c === lost ? { acceptFeeLossMinor: 800 } : {}); reading = null; return [r.httpStatus, r.body["error"], r.body["why"]]; };
    const usd = (amountMinor: number) => ({ amount: { amountMinor, currency: "USD" } });
    for (const [what, c, change, refused] of [
      ["another account", lost, { recipientRef: other.recipient }, "evidence_does_not_match"],
      ["no account", lost, { recipientRef: null }, "evidence_does_not_match"],
      ["another payment", won, { intentRef: other.intent }, "evidence_does_not_match"],
      ["another dispute", won, { disputeRef: lost.dispute }, "evidence_does_not_match"],
      ["another currency", won, { amount: { amountMinor: HALF, currency: "EUR" } }, "evidence_does_not_match"],
      ["live mode", won, { livemode: true }, "evidence_does_not_match"],
      ["more than the charge", won, usd(WHOLE + 1), "exceeds_charge"],
    ] as Array<[string, Disputed, Json, string]>) assert.deepEqual(await answers(c, change), [409, refused, undefined], what);
    deps = { ...deps, now: () => new Date(Date.now() - 11 * 60_000) };
    assert.deepEqual(await answers(won, {}), [409, "not_conclusive", "old_reading"]);
    deps = { ...deps, now: () => new Date() };
    assert.equal((await settle({ payment: other.payment, dispute: won.dispute })).body["error"], "not_found", "a dispute of somebody else's charge");
    assert.equal((await settle({ payment: randomUUID(), dispute: won.dispute })).httpStatus, 404);
    assert.equal((await settle({ ...won, dispute: "dp_unknown" })).httpStatus, 404);
    assert.deepEqual([await everything(lost), await everything(won), await everything(other)], was);
  });

  it("the database refuses the same by itself: one wrong part of what it is handed and nothing is written", async () => {
    const c = await contradicted(await paid("database"), "lost", "won"), other = await paid("other_payment");
    let good: Parameters<DisputeFinance["settleDispute"]>[0] | undefined;
    const real = finance;
    finance = { ...real, settleDispute: async (d) => { good = d; return { ok: true, value: { refused: "payment_changed" } }; } };
    assert.equal((await settle(c, { acceptFeeLossMinor: 800 })).body["error"], "payment_changed", "refused twice, it gives up and says so");
    finance = real;
    assert.ok(good);
    const was = await everything(c), otherHeld = await real.load(other.payment), entry = (good.row["disputes"] as Json)[c.dispute];
    assert.ok(otherHeld.ok && otherHeld.value);
    const said = (over: Json) => ({ evidence: { ...good!.evidence, ...over } }), rowed = (over: Json) => ({ row: { ...good!.row, ...over } });
    const bad: Array<[string, Json, string, string?]> = [
      ["another provider", said({ provider: "stripe" }), "evidence_does_not_match"],
      ["another account", said({ account: other.recipient }), "evidence_does_not_match"],
      ["another payment", said({ intentRef: other.intent }), "evidence_does_not_match"],
      ["another dispute", said({ disputeRef: "dp_other" }), "evidence_does_not_match"],
      ["another currency", said({ currency: "EUR" }), "evidence_does_not_match"],
      ["live mode", said({ livemode: true }), "evidence_does_not_match"],
      ["no mode", said({ livemode: null }), "evidence_does_not_match"],
      ["no amount", said({ amountMinor: 0 }), "evidence_does_not_match"],
      ["no request of the provider", said({ requestIds: [] }), "evidence_does_not_match"],
      ["no time", said({ checkedAt: "today" }), "evidence_does_not_match"],
      ["no reading at all", { evidence: {} }, "evidence_does_not_match"],
      ["an old reading", said({ checkedAt: new Date(Date.now() - 601_000).toISOString() }), "not_conclusive", "old_reading"],
      ["a reading from later", said({ checkedAt: new Date(Date.now() + 660_000).toISOString() }), "not_conclusive", "old_reading"],
      ["still open", said({ state: "under_review" }), "not_conclusive", "still_open"],
      ["a loss of another amount than the row says", said({ state: "lost", amountMinor: HALF }), "evidence_does_not_match"],
      ["the outcome of the row is not the provider's", rowed({ disputes: { [c.dispute]: { ...entry, accepted: { ...entry.accepted, state: "lost" } } } }), "evidence_does_not_match"],
      ["another state than follows", rowed({ state: "refunded" }), "evidence_does_not_match"],
      ["more than the dispute is changed", rowed({ amount_refunded_minor: 4400 }), "evidence_does_not_match"],
      ["another share", rowed({ loss_adjustment_minor: 1 }), "share_differs"],
      ["another fee given up", { feeGivenUpMinor: 799 }, "fee_given_up"],
      ["another payment's row", { payment: otherHeld.value.payment }, "not_found"],
      ["an older reading of the charge", rowed({ last_snapshot: { ...good.payment.lastSnapshot, updatedAt: "2026-01-01T00:00:00.000Z" } }), "payment_changed"],
      ["a reading of the charge without its time", rowed({ last_snapshot: { ...good.payment.lastSnapshot, updatedAt: null } }), "payment_changed"],
      ["a payment that changed since", { payment: { ...good.payment, updatedAt: "2026-01-01T00:00:00.000Z" } }, "payment_changed"],
      ["an administrator who is no operator", { operatorUserId: w.id.admin }, "not_a_finance_operator"],
      ["no reason", { reason: "    ok   " }, "invalid_request"],
    ];
    for (const [what, over, refused, why] of bad) {
      const r = await real.settleDispute({ ...good, ...over });
      assert.ok(r.ok, what);
      assert.deepEqual([r.value["refused"], r.value["why"]], [refused, why], what);
    }
    assert.deepEqual(await everything(c), was);
    const done = await real.settleDispute(good);
    assert.ok(done.ok && done.value["outcome"] === "won", `premise: without a wrong part it is settled: ${JSON.stringify(done)}`);
    const now = await real.load(c.payment);
    assert.ok(now.ok && now.value);
    const twice = await real.settleDispute({ ...good, payment: now.value.payment });
    assert.deepEqual([twice.ok && twice.value["refused"], (await decisions(c)).length], ["nothing_to_settle", 1], "no decision where no reports contradict each other any more");
  });

  it("a settlement that does not book what it says is taken back whole", async () => {
    const c = await contradicted(await paid("not_booked_whole"), "won", "lost"), was = await everything(c), real = finance;
    for (const keep of [0, 1]) {
      finance = { ...real, settleDispute: (d) => { assert.equal(d.postings.length, 2, "premise: the loss, and Portava's share of it"); return real.settleDispute({ ...d, postings: d.postings.slice(0, keep) }); } };
      const no = await settle(c);
      assert.deepEqual([no.httpStatus, no.body["error"]], [409, "journal_differs"], `${keep} of 2 postings`);
    }
    assert.deepEqual(await everything(c), was);
    finance = real;
    assert.equal((await settle(c)).httpStatus, 200);
  });

  it("no contradiction: the provider's answer is taken in without a decision, also when its event never came", async () => {
    const heard = await opened(await paid("closing_missed"), HALF);
    w.processor.control.resolveDispute(heard.dispute, "lost");
    const missed = unheard();
    const b = await paid("never_heard"), dispute = w.processor.control.openDispute(b.intent, "fraudulent", WHOLE).disputeRef;
    missed.push(...unheard());
    assert.deepEqual((await row(b))["disputes"], {}, "premise: nobody here knows of it");
    const open = await settle({ payment: b.payment, dispute });
    assert.deepEqual([open.httpStatus, open.body["outcome"], open.body["state"], open.body["decisionId"], (await row(b))["held"]], [200, "needs_response", "disputed", null, NET], "an open one is brought in and held");
    w.processor.control.resolveDispute(dispute, "lost");
    missed.push(...unheard());
    for (const [c, amount] of [[heard, HALF], [{ ...b, dispute }, WHOLE]] as Array<[Disputed, number]>) {
      const answer = await settle(c), [portava, theirs] = SHARE[amount];
      assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["state"], answer.body["decisionId"], answer.body["feeGivenUpMinor"]], [200, "lost", "reversed", null, 0]);
      assert.deepEqual([await standing(c), await payable(c), (await row(c))["fee_back"], await decisions(c)], [[amount], NET - theirs, portava, []]);
    }
    const was = [await journal(heard), await journal(b)];
    await hear(missed);
    assert.deepEqual([await journal(heard), await journal(b), await standing(b)], [...was, [WHOLE]], "the events that come at last add nothing");
  });

  it("the provider's record contradicts ours and no event says so: one run finds it and settles it, as a decision", async () => {
    const c = await opened(await paid("found_out"));
    await hear([restated(c.opening, "lost")]);
    w.processor.control.resolveDispute(c.dispute, "won");
    const late = unheard();
    assert.deepEqual([(await row(c))["disputes"][c.dispute].reconcile, await payable(c)], [null, 0], "premise: here it is lost, and nothing contradicts that");
    const answer = await settle(c, { acceptFeeLossMinor: 800 });
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["feeGivenUpMinor"], (await decisions(c)).map((d) => d["id"])], [200, "won", 800, [answer.body["decisionId"]]]);
    await hear(late);
    assert.deepEqual([(await decisions(c)).length, await standing(c), await reversals(c), await payable(c)], [1, [], 1, WHOLE]);
  });

  it("an older report that arrives only after the decision changes nothing that is booked", async () => {
    const c = await contradicted(await paid("delayed"), "lost", "won");
    assert.equal((await settle(c, { acceptFeeLossMinor: 800 })).httpStatus, 200);
    const books = await journal(c);
    await hear([restated(c.opening, "lost"), restated(c.opening, "under_review")]);
    assert.deepEqual([await journal(c), await payable(c), (await decisions(c)).length], [books, WHOLE, 1]);
    // It does not hold the payment again. Running the settlement again only names the decision that was made.
    const again = await settle(c);
    assert.deepEqual([again.httpStatus, again.body["outcome"], again.body["feeGivenUpMinor"], again.body["decisionId"], (await decisions(c)).length], [200, "won", 800, (await decisions(c))[0]!["id"], 1]);
    assert.deepEqual([await journal(c), (await row(c))["held"], (await row(c))["state"]], [books, 0, "succeeded"]);
  });

  it("settled as won, and lost at the provider after all: it can be settled again, and the loss is booked again", async () => {
    const c = await contradicted(await paid("lost_after_all"), "lost", "won");
    assert.equal((await settle(c, { acceptFeeLossMinor: 800 })).httpStatus, 200);
    reading = (r) => ({ ...r, dispute: { ...r.dispute, state: "lost" } });
    await hear([restated(c.opening, "lost", { updatedAt: new Date().toISOString() })]);
    const again = await settle(c);
    assert.deepEqual([again.httpStatus, again.body["error"] ?? again.body["outcome"]], [200, "lost"]);
    assert.deepEqual([(await decisions(c)).length, await standing(c), await payable(c), (await row(c))["held"]], [2, [WHOLE], 0, 0]);
  });

  // ── b) nobody states the outcome ───────────────────────────────────────────

  const call = async (as: string | null, path: string, body?: Json) => {
    const r = await fetch(`${base}/${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${as}` } : {}) }, ...(body && { body: JSON.stringify(body) }) });
    return { status: r.status, body: await r.json().catch(() => null) as Json };
  };

  it("no field of the request says how a dispute ended: only the provider does", async () => {
    const c = await contradicted(await paid("stated"), "won", "lost"), path = `rent-a-buddy/payments/${c.payment}/disputes/${c.dispute}/settle`;
    const claims = { outcome: "won", state: "won", amountMinor: 1, currency: "EUR", operatorUserId: fin2, evidence: { state: "won", amountMinor: 1 }, row: { state: "succeeded" }, postings: [], feeGivenUpMinor: 800, lossAdjustmentMinor: 5 };
    const answer = await call(fin, path, { reason: WHY, ...claims });
    const [made] = await decisions(c);
    assert.deepEqual([answer.status, answer.body["outcome"], answer.body["state"]], [200, "lost", "reversed"]);
    assert.deepEqual([made!["evidence"].state, made!["evidence"].amountMinor, made!["operator_id"], made!["amount"], await standing(c)], ["lost", WHOLE, fin, 0, [WHOLE]]);
  });

  it("only an administrator who is a Finance operator now: anyone else is refused, and the provider is not asked", async () => {
    const c = await contradicted(await paid("who"), "won", "lost"), was = await everything(c), path = `rent-a-buddy/payments/${c.payment}/disputes/${c.dispute}/settle`;
    const paths: Array<[string, Json?]> = [[path, { reason: WHY, operatorUserId: fin }], [`rent-a-buddy/debts/${c.party}/USD`], [`rent-a-buddy/debts/${c.party}/USD/write-off`, { reason: WHY, paymentId: c.payment, amountMinor: 1, seenMinor: 1 }],
      [`trail-fares/${randomUUID()}/disputes/${c.dispute}/write-off`, { reason: WHY, amountMinor: 60 }]];
    let asked = 0;
    reading = (r) => { asked++; return r as never; };
    const outsider = await person("listed_no_admin");
    signedIn[outsider] = outsider;
    await w.db.query("INSERT INTO public.rab_finance_operators(user_id,granted_by) VALUES($1,'database owner')", [outsider]);
    const gone = await operator("fin_gone");
    signedIn[gone] = gone;
    await w.db.query("UPDATE public.rab_finance_operators SET revoked_at=now() WHERE user_id=$1", [gone]);
    for (const [p, body] of paths) {
      assert.deepEqual([(await call(null, p, body)).status, (await call("not-a-token", p, body)).status], [401, 401], p);
      for (const [who, error] of [[w.id.ana, "forbidden"], [outsider, "forbidden"], [w.id.admin, "not_a_finance_operator"], [gone, "not_a_finance_operator"]] as const) {
        const r = await call(who, p, body);
        assert.deepEqual([r.status, r.body["error"]], [403, error], p);
      }
    }
    assert.deepEqual([asked, await everything(c)], [0, was]);
    assert.equal((await call(fin, path, { reason: WHY })).status, 200, "premise: an operator may");
  });

  it("no role of the API writes, changes, deletes or empties a decision; the owner of the database only adds one", async () => {
    const c = await contradicted(await paid("append_only"), "won", "won");
    assert.equal((await settle(c)).httpStatus, 200);
    const as = async (role: string, sql: string) => {
      const s = await pool.connect();
      try { await s.query("BEGIN"); if (role) await s.query(`SET LOCAL ROLE ${role}`); await s.query(sql); return "allowed"; }
      catch (e) { return (e as Json)["code"]; } finally { await s.query("ROLLBACK"); s.release(); }
    };
    const insert = `INSERT INTO public.rab_finance_decisions(kind,payment_id,charge_net_minor,party_id,currency,amount_minor,operator_id,reason,evidence,previous) VALUES('debt_written_off','${c.payment}',0,'${c.party}','USD',1,'${fin}','typed by hand','{}','{}')`;
    const change = "UPDATE public.rab_finance_decisions SET reason='changed afterwards'", remove = "DELETE FROM public.rab_finance_decisions", empty = "TRUNCATE public.rab_finance_decisions CASCADE";
    for (const role of ["anon", "authenticated", "service_role"]) for (const sql of [insert, change, remove, empty, "ALTER TABLE public.rab_finance_decisions DISABLE TRIGGER ALL"]) assert.equal(await as(role, sql), "42501", `${role}: ${sql}`);
    for (const role of ["anon", "authenticated"]) for (const sql of ["SELECT 1 FROM public.rab_finance_decisions", `SELECT public.rab_buddy_debt('${c.party}','USD')`, `SELECT public.rab_write_off_debt('${fin}','${c.party}','USD','${c.payment}',1,1,'${WHY}')`,
      `SELECT public.rab_settle_dispute('${fin}','${c.payment}','${c.dispute}','${WHY}','{}','{}',0,'{}','[]')`, `SELECT public.rab_write_off_fare_loss('${fin}','${randomUUID()}','dp',1,'${WHY}')`]) assert.equal(await as(role, sql), "42501", `${role}: ${sql}`);
    for (const sql of [`SELECT public.rab_take_back('${fin}','${c.party}','USD','${c.payment}','${WHY}','{}')`, `SELECT public.rab_write_payment('${c.payment}','{}','{}',NULL,'[]')`]) assert.equal(await as("service_role", sql), "42501", sql);
    for (const sql of [change, remove, empty]) assert.equal(await as("", sql), "RB409", sql);
    assert.equal((await decisions(c)).length, 1);
  });

  // ── c) twice, and at the same moment ───────────────────────────────────────

  it("two operators at the same moment: one decision and one reversal, and both are told the same outcome", async () => {
    const c = await contradicted(await paid("two_operators"), "lost", "won"), real = finance;
    // The second operator has read everything and is about to decide. The first then stands still inside its own decision, and the second runs into it.
    let handed = 0, ready = () => {}, go = () => {};
    const isReady = new Promise<void>((r) => { ready = r; }), mayGo = new Promise<void>((r) => { go = r; });
    finance = { ...real, settleDispute: async (d) => { handed++; ready(); await mayGo; return real.settleDispute(d); } };
    const second = settle(c, { acceptFeeLossMinor: 800, operatorUserId: fin2 });
    finance = real;
    await Promise.race([isReady, second]);
    const gate = await pause(w.db, "rab_finance_decisions"), first = settle(c, { acceptFeeLossMinor: 800 });
    await gate.waiting(1).then(() => { go(); return gate.waiting(2); }).finally(() => { go(); return gate.resume(); });
    const answers = await Promise.all([first, second]), [made, ...more] = await decisions(c);
    assert.deepEqual(answers.map((a) => [a.httpStatus, a.body["outcome"], a.body["state"]]), [[200, "won", "succeeded"], [200, "won", "succeeded"]], JSON.stringify(answers));
    assert.deepEqual([more, made!["operator_id"], answers[0].body["decisionId"], handed], [[], fin, made!["id"], 1], "the second looks again and decides nothing");
    assert.ok([null, made!["id"]].includes(answers[1].body["decisionId"]), "and claims no decision of its own");
    assert.deepEqual([await reversals(c), await standing(c), await payable(c)], [1, [], WHOLE]);
  });

  it("pressed twice at once with nobody standing still: one decision, and whoever is not served is asked to run it again", async () => {
    const c = await contradicted(await paid("pressed_twice"), "lost", "won");
    const answers = await Promise.all([settle(c, { acceptFeeLossMinor: 800 }), settle(c, { acceptFeeLossMinor: 800 })]);
    const told = answers.map((a) => a.body["error"] ?? a.body["outcome"]);
    assert.ok(told.includes("won") && told.every((t) => t === "won" || t === "payment_changed"), JSON.stringify(answers));
    assert.equal((await settle(c, { acceptFeeLossMinor: 800 })).body["outcome"], "won");
    assert.deepEqual([(await decisions(c)).length, await reversals(c), await standing(c), await payable(c)], [1, 1, [], WHOLE]);
  });

  for (const [often, how] of [[1, "once"], [Infinity, "every time"]] as const) it(`the payment is written ${how} between the command's two reads of it: ${often === 1 ? "it reads again and decides" : "it decides nothing and says so"}`, async () => {
    const c = await contradicted(await paid(`between_reads_${often === 1 ? "once" : "always"}`), "lost", "won");
    let writes = 0;
    const client = bridge.client as unknown as { from: (t: string) => { select: (columns: string) => unknown } };
    finance = supabaseDisputeFinance(new Proxy(client, { get: (t, k) => k !== "from" ? Reflect.get(t, k) : (table: string) => ({ select: (columns: string) => {
      const asked = t.from(table).select(columns) as { eq: (k: string, v: string) => { maybeSingle: () => PromiseLike<unknown> } };
      if (columns !== "disputes, updated_at" || writes >= often) return asked;
      return { eq: (col: string, v: string) => ({ maybeSingle: async () => {
        writes++;
        await w.db.query("UPDATE public.rent_buddy_booking_payments SET updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond') WHERE id=$1", [c.payment]);
        return asked.eq(col, v).maybeSingle();
      } }) };
    } }) }));
    const answer = await settle(c, { acceptFeeLossMinor: 800 });
    assert.ok(writes >= 1, "the premise");
    if (often === 1) assert.deepEqual([answer.httpStatus, answer.body["outcome"], (await decisions(c)).length, await reversals(c), await payable(c)], [200, "won", 1, 1, WHOLE]);
    else assert.deepEqual([answer.httpStatus, answer.body["error"], (await decisions(c)).length, await reversals(c)], [503, "degraded_unavailable", 0, 0]);
  });

  it("one reading handed to the database by two sessions at once: the second finds the payment changed", async () => {
    const c = await contradicted(await paid("one_reading"), "lost", "won"), real = finance;
    finance = { ...real, settleDispute: async (d) => {
      const gate = await pause(w.db, "rab_finance_decisions"), both = [real.settleDispute(d), real.settleDispute({ ...d, operatorUserId: fin2 })];
      await gate.waiting(2).finally(gate.resume);
      const answers = await Promise.all(both);
      assert.deepEqual(answers.map((a) => a.ok && (a.value["refused"] ?? "settled")).sort(), ["payment_changed", "settled"]);
      return answers.find((a) => a.ok && !a.value["refused"])!;
    } };
    assert.equal((await settle(c, { acceptFeeLossMinor: 800 })).httpStatus, 200);
    assert.deepEqual([(await decisions(c)).length, await reversals(c), await payable(c)], [1, 1, WHOLE]);
  });

  for (const truth of ["won", "lost"] as const) it(`a settlement beside the provider's own events for the same dispute, which it ${truth === "won" ? "won" : "lost"}: one decision, one booking`, async () => {
    const first = truth === "won" ? "lost" : "won", c = await opened(await paid(`beside_${truth}`)), cost = truth === "won" ? 800 : 0;
    await hear([restated(c.opening, first)]);
    w.processor.control.resolveDispute(c.dispute, truth);
    const events = unheard(), closing = events.filter((d) => d.rawBody.includes('"dispute.closed"'));
    assert.equal(closing.length, 1);
    // The first settlement stands still inside its decision. The event, heard twice, and a second operator read the payment as it was before it.
    const gate = await pause(w.db, "rab_finance_decisions"), runs = [settle(c, { acceptFeeLossMinor: cost })];
    await gate.waiting(1).then(() => {
      runs.push(...[...closing, ...closing].map((d) => processPaymentWebhook(deps, d)), settle(c, { acceptFeeLossMinor: cost, operatorUserId: fin2 }));
      return gate.waiting(runs.length);
    }).finally(gate.resume);
    const answers = await Promise.all(runs);
    assert.ok(answers[0]!.body["decisionId"], JSON.stringify(answers[0]));
    assert.ok(answers.every((a) => [200, 409, 503].includes(a.httpStatus)), JSON.stringify(answers));
    // Whoever was not served asks again, as the provider and an operator do.
    await hear(events);
    assert.deepEqual([(await settle(c, { acceptFeeLossMinor: cost })).body["outcome"], (await decisions(c)).length], [truth, 1]);
    assert.deepEqual([await standing(c), await reversals(c), await payable(c)], truth === "won" ? [[], 1, WHOLE] : [[WHOLE], 0, 0]);
  });

  for (const truth of ["won", "lost"] as const) it(`the answer is lost after it was decided as ${truth}: running it again says how it ended, does what was left, and books nothing twice`, async () => {
    const won = truth === "won", cost = won ? 800 : 0, c = await contradicted(await paid(`answer_${truth}`), won ? "lost" : "won", truth), real = finance;
    finance = { ...real, settleDispute: async (d) => { assert.ok((await real.settleDispute(d)).ok); return { ok: false, detail: "connection reset" }; } };
    const lostAnswer = await settle(c, { acceptFeeLossMinor: cost });
    assert.deepEqual([lostAnswer.httpStatus, lostAnswer.body["error"]], [503, "outcome_unknown"]);
    finance = real;
    const made = await decisions(c), was = await row(c), before = await journal(c);
    assert.deepEqual([made.length, was["state"], was["adjustment"], was["fee_back"]], won ? [1, "succeeded", 0, 800] : [1, "reversed", 800, 0], "premise: it was decided, and the fee Portava owes for a loss is not back yet");
    for (const over of [{ acceptFeeLossMinor: cost }, {}, { operatorUserId: fin2 }]) {
      const again = await settle(c, over);
      assert.deepEqual([again.httpStatus, again.body["outcome"], again.body["state"]], [200, truth, was["state"]]);
    }
    const now = await row(c);
    assert.deepEqual([await decisions(c), await journal(c)], [made, before], "Portava's share was booked with the decision, so its fee going back books nothing more");
    assert.deepEqual([now["adjustment"], now["fee_back"], await standing(c), await accounts(c)], won ? [0, 800, [], [-WHOLE, WHOLE, -400, 400]] : [0, 800, [WHOLE], [0, 0, -400, 400]]);
  });

  it("run again, it names the decision that was made and the fee that it gave up", async () => {
    const c = await contradicted(await paid("says_what"), "lost", "won");
    const first = await settle(c, { acceptFeeLossMinor: 800 }), again = await settle(c, { acceptFeeLossMinor: 800 });
    assert.deepEqual([again.body["decisionId"], again.body["feeGivenUpMinor"]], [first.body["decisionId"], 800]);
  });

  // ── d) what nobody can pay ─────────────────────────────────────────────────

  it("a debt is written off in parts, only as it was seen, and never for more than is owed", async () => {
    const b = await owing("parts"), was = await everything(b);
    for (const [amount, seen, error, over] of [[NET, NET - 1, "debt_changed"], [NET, NET + 1, "debt_changed"], [1, 0, "debt_changed"], [NET + 1, NET, "more_than_owed"], [0, NET, "invalid_request"], [1.5, NET, "invalid_request"], [-1, NET, "invalid_request"],
      [NET, NET, "invalid_request", { reason: "no" }], [NET, NET, "not_found", { currency: "EUR" }], [NET, NET, "not_found", { partyId: randomUUID() }], [NET, NET, "not_a_finance_operator", { operatorUserId: w.id.admin }]] as Array<[number, number, string, Json?]>) {
      assert.equal((await writeOff(b, amount, seen, over)).body["error"], error, `${amount} of ${seen} ${JSON.stringify(over ?? {})}`);
    }
    assert.deepEqual(await everything(b), was);
    const part = await writeOff(b, 1000, NET);
    assert.deepEqual([part.httpStatus, part.body["writtenOffNowMinor"], figures(part.body)], [200, 1000, [2600, 2600, 1000, 0]]);
    const twice = await writeOff(b, 1000, NET);
    assert.deepEqual([twice.httpStatus, twice.body["error"], figures(twice.body)], [409, "debt_changed", [2600, 2600, 1000, 0]], "the same press again is shown what is owed now");
    const rest = await writeOff(b, 2600, 2600, { operatorUserId: fin2, reason: "The Buddy cannot be reached" });
    assert.deepEqual([rest.httpStatus, figures(rest.body)], [200, [0, 0, NET, 0]]);
    const made = await decisions(b);
    assert.deepEqual(made.map((d) => [d["id"], d["kind"], d["party_id"], d["payment_id"], d["amount"], d["operator_id"], d["reason"], d["evidence"], figures(d["previous"])]), [
      [part.body["decisionId"], "debt_written_off", b.party, b.payment, 1000, fin, WHY, { debtSeenMinor: NET }, [NET, NET, 0, 0]],
      [rest.body["decisionId"], "debt_written_off", b.party, b.payment, 2600, fin2, "The Buddy cannot be reached", { debtSeenMinor: 2600 }, [2600, 2600, 1000, 0]]]);
    const books = await journal(b);
    assert.deepEqual(books.slice(0, was.journal.length), was.journal, "the loss and the payout stay booked as they were");
    assert.deepEqual(books.slice(was.journal.length).map((t) => [t["key"], t["entries"]]), [[`decision:${made[0]!["id"]}`, { platform_revenue: -1000, user_payable: 1000 }], [`decision:${made[1]!["id"]}`, { platform_revenue: -2600, user_payable: 2600 }]]);
    assert.deepEqual([await payable(b), await plan(b), await findings(b.party)], [0, null, []]);
  });

  it("a debt that went away after it was read is shown again, not written off", async () => {
    const b = await owing("changed", { returned: true }), [seen] = await debt(b);
    await advance(b.ref, 1);
    const no = await writeOff(b, seen, seen);
    assert.deepEqual([seen, no.httpStatus, no.body["error"], figures(no.body), await decisions(b)], [NET, 409, "debt_changed", [0, 0, 0, 0], []], "the bank sent the payout back meanwhile");
  });

  it("earnings that are waiting already cover the debt: they are not paid out, and it is not written off", async () => {
    const b = await owing("covered");
    await booking(b);
    assert.deepEqual([await payable(b), await plan(b, 1)], [0, null], "36.00 earned against 36.00 owed");
    const no = await writeOff(b, NET, NET);
    assert.deepEqual([no.httpStatus, no.body["error"], await decisions(b), await payable(b)], [409, "journal_differs", [], 0]);
  });

  it("two write-offs of one debt at once: one is made, and the other is shown what is left", async () => {
    const b = await owing("at_once");
    const gate = await pause(w.db, "rab_finance_decisions");
    const both = [writeOff(b, NET, NET), writeOff(b, NET, NET, { operatorUserId: fin2 })];
    await gate.waiting(2).finally(gate.resume);
    const answers = await Promise.all(both);
    assert.deepEqual(answers.map((a) => a.httpStatus).sort(), [200, 409]);
    assert.deepEqual([answers.find((a) => a.httpStatus === 409)!.body["error"], (await decisions(b)).length, await payable(b), await debt(b)], ["debt_changed", 1, 0, [0, 0, NET, 0]]);
  });

  it("a payout that was sent and is not booked yet: the journal holds no such debt, so it is not written off", async () => {
    const b = await paid("not_booked"), p = await plan(b);
    const c = { ...b, ref: await p!.send() }, d = await opened(b);
    w.processor.control.resolveDispute(d.dispute, "lost");
    await hear();
    assert.deepEqual(await debt(c), [NET, 0, 0, 0], "premise: 36.00 left, and the provider has not said so yet");
    const no = await writeOff(c, NET, NET);
    assert.deepEqual([no.httpStatus, no.body["error"], await decisions(c)], [409, "journal_differs", []]);
    await advance(c.ref, 2);
    assert.equal((await writeOff(c, NET, NET)).httpStatus, 200);
  });

  it("an erased Buddy's debt is found by its party, written off, and names nobody", async () => {
    const b = await owing("erased");
    const gone = await removePaymentIdentity(bridge.client, b.user, { onOpenBalance: "retain" });
    assert.ok(gone.ok && gone.removed, JSON.stringify(gone));
    assert.equal(await w.one("SELECT count(*)::int FROM public.payment_parties WHERE profile_id=$1", [b.user]), 0, "premise: no account is linked to it any more");
    const books = await journal(b);
    assert.deepEqual(await debt(b), [NET, NET, 0, 0]);
    const done = await call(fin, `rent-a-buddy/debts/${b.party}/USD/write-off`, { reason: "The account was erased", paymentId: b.payment, amountMinor: NET, seenMinor: NET });
    assert.deepEqual([done.status, figures(done.body), await payable(b)], [200, [0, 0, NET, 0], 0]);
    assert.deepEqual((await journal(b)).slice(0, books.length), books);
    const [made] = await decisions(b);
    assert.ok(!JSON.stringify([made, done.body]).includes(b.user));
  });

  it("the payout comes back after the write-off: nothing is paid out of it, it is named, and taken back once", async () => {
    const b = await owing("returned", { returned: true });
    assert.equal((await writeOff(b, NET, NET)).httpStatus, 200);
    await advance(b.ref, 1);
    assert.equal(await w.one("SELECT state FROM public.rent_buddy_monthly_payouts WHERE recipient_ref=$1", [b.recipient]), "returned");
    assert.deepEqual([await payable(b), await debt(b), await findings(b.party)], [NET, [0, 0, NET, NET], [["write_off_exceeds_debt", NET]]], "the journal holds 36.00 that are nobody's");
    assert.equal(await plan(b, 1), null, "and they are not paid out");
    await booking(b);
    const p = await plan(b, 1);
    assert.equal(p?.amount, NET, "nor together with 36.00 that were earned since");
    assert.equal((await writeOff(b, null, NET - 1)).body["error"], "debt_changed");
    const gate = await pause(w.db, "rab_finance_decisions");
    const both = [writeOff(b, null, NET), writeOff(b, null, NET, { operatorUserId: fin2 })];
    await gate.waiting(2).finally(gate.resume);
    const answers = await Promise.all(both), [done] = answers.filter((a) => a.httpStatus === 200), [no] = answers.filter((a) => a.httpStatus !== 200);
    assert.deepEqual([done!.body["takenBackMinor"], figures(done!.body), no!.body["error"]], [NET, [0, 0, 0, 0], "debt_changed"]);
    assert.deepEqual([(await decisions(b)).map((d) => [d["kind"], d["amount"]]), await payable(b), await findings(b.party)], [[["debt_written_off", NET], ["write_off_taken_back", -NET]], NET, []]);
    await advance(await p!.send(), 2);
    assert.deepEqual([await payable(b), await debt(b), await plan(b, 2)], [0, [0, 0, 0, 0], null]);
  });

  it("won was the false report: settled as lost, and the write-off stands", async () => {
    const b = await owing("false_win");
    assert.equal((await writeOff(b, NET, NET)).httpStatus, 200);
    await hear([restated(b.opening, "won")]);
    assert.deepEqual([await plan(b, 1), await findings(b.party)], [null, []], "a report that contradicts the loss pays nothing out");
    const answer = await settle(b);
    assert.deepEqual([answer.body["outcome"], answer.body["writeOffTakenBackMinor"], (await decisions(b)).map((d) => d["kind"])], ["lost", 0, ["debt_written_off", "dispute_settled"]]);
    assert.deepEqual([await payable(b), await debt(b)], [0, [0, 0, NET, 0]]);
  });

  it("lost was the false report: settled as won, what was written off is taken back once, and only the fee given up is owed", async () => {
    const a = await paid("false_loss"), p = await plan(a), ref = await p!.send();
    await advance(ref, 2);
    const b = await opened(a);
    await hear([restated(b.opening, "lost")]);
    assert.equal((await writeOff(b, NET, NET)).httpStatus, 200);
    w.processor.control.resolveDispute(b.dispute, "won");
    await hear();
    assert.equal(await plan(b, 1), null, "while the reports contradict each other nothing more is paid out");
    const answer = await settle(b, { acceptFeeLossMinor: 800 });
    assert.deepEqual([answer.httpStatus, answer.body["outcome"], answer.body["writeOffTakenBackMinor"]], [200, "won", NET]);
    const made = await decisions(b);
    assert.deepEqual(made.map((d) => [d["kind"], d["amount"]]), [["debt_written_off", NET], ["dispute_settled", 800], ["write_off_taken_back", -NET]]);
    assert.deepEqual([made[2]!["evidence"], await debt(b), await payable(b), await findings(b.party)], [{ decision: made[1]!["id"] }, [0, 0, 0, 0], 800, []]);
    assert.equal((await settle(b, { acceptFeeLossMinor: 800 })).httpStatus, 200);
    assert.deepEqual([(await decisions(b)).length, (await plan(b, 1))?.amount], [3, 800]);
  });

  it("new earnings after a write-off pay what is still owed first, and the write-off itself is never paid out", async () => {
    const part = await owing("earns_part"), all = await owing("earns_all");
    assert.equal((await writeOff(part, 1000, NET)).httpStatus, 200);
    assert.equal((await writeOff(all, NET, NET)).httpStatus, 200);
    await booking(part);
    await booking(all);
    const first = await plan(part, 1), second = await plan(all, 1);
    assert.deepEqual([first?.amount, second?.amount], [NET - 2600, NET], "36.00 earned, less what is still owed");
    for (const p of [first!, second!]) await advance(await p.send(), 2);
    assert.deepEqual([await debt(part), await debt(all)], [[0, 0, 1000, 0], [0, 0, NET, 0]]);
    assert.deepEqual([await payable(part), await payable(all), await findings(part.party), await findings(all.party)], [0, 0, [], []]);
    assert.deepEqual([await plan(part, 2), await plan(all, 2)], [null, null]);
  });

  // ── d) an erased payer's lost fare ─────────────────────────────────────────

  const at = (m: number) => new Date(Date.parse("2026-12-16T09:00:00.000Z") + m * 60_000).toISOString();
  /** A disputed trail fare of 0.60 as 4320's recorder leaves it: [dispute, state, minute, amount]. */
  async function fare(payer: string, name: string, reports: Array<[string, Closed, number, number?]>) {
    const id = randomUUID(), trip = randomUUID(), tag = `${name}_${id.slice(0, 8)}`;
    const material = { amount_minor: 60, currency: "USD", settlement: { processor: "fake", chargeModel: "platform", recipientRef: null }, locator: { trip, line: 0, receipt: "receipt" } };
    await w.db.query("INSERT INTO public.trail_fare_bookings VALUES('museum',$1,'{}',gen_random_uuid(),0,$2,'{}',NULL)", [tag, trip]);
    await w.db.query(`INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at)
      VALUES($1,gen_random_uuid(),$2,gen_random_uuid(),gen_random_uuid(),0,$3,'museum',$4,'receipt',$5,4102444800,statement_timestamp())`, [id, trip, payer, tag, JSON.stringify(material)]);
    await w.db.query("INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model,recipient) VALUES($1,'fake',$2,'platform',NULL)", [id, `pi_${tag}`]);
    for (const [dispute, state, minute, amount] of reports) await w.db.query("INSERT INTO public.trail_fare_disputes VALUES($1,'fake',$2,$3,2,$4,$5,'USD')", [id, `${dispute}_${tag}`, at(minute), state, amount ?? 60]);
    return { id, dispute: (d: string) => `${d}_${tag}` };
  }
  type Fare = Awaited<ReturnType<typeof fare>>;
  const giveUp = (f: Fare, amountMinor = 60, over: Json = {}) => writeOffFareLoss(finance, { fareId: f.id, disputeRef: f.dispute("dp"), operatorUserId: fin, reason: WHY, amountMinor, ...over });
  const fareDecisions = (f: Fare) => w.all<Json>("SELECT *, amount_minor::int AS amount FROM public.rab_finance_decisions WHERE evidence->>'fare'=$1", [f.id]);
  const losses = (f: Fare) => w.all<Json>("SELECT dispute, status FROM public.trail_fare_losses($1) ORDER BY at", [f.id]);
  const erase = (id: string) => w.db.query("DELETE FROM public.profiles WHERE id=$1", [id]);

  it("an erased payer's lost fare is written off once, also when it is pressed twice at once, and the recovery leaves it alone", async () => {
    const payer = await person("fare_payer"), f = await fare(payer, "erased", [["dp", "lost", 10]]);
    const early = await giveUp(f);
    assert.deepEqual([early.httpStatus, early.body["error"]], [409, "payer_still_has_an_account"]);
    await erase(payer);
    const blocked = await recoverFareChargebacks(deps.ledger, true);
    assert.deepEqual([blocked.posted, Object.values(blocked.refused).reduce((a, b) => a + b, 0), (await losses(f))[0]!["status"]], [0, 1, "owed"], "premise: nobody is left to book it against");
    for (const [amount, error, over] of [[59, "amount_differs"], [61, "amount_differs"], [0, "invalid_request"], [60, "invalid_request", { reason: "no" }], [60, "not_a_finance_operator", { operatorUserId: w.id.admin }], [60, "not_found", { fareId: randomUUID() }], [60, "not_found", { disputeRef: "dp_other" }]] as Array<[number, string, Json?]>) {
      assert.equal((await giveUp(f, amount, over)).body["error"], error, `${amount} ${JSON.stringify(over ?? {})}`);
    }
    assert.deepEqual(await fareDecisions(f), []);

    const gate = await pause(w.db, "rab_finance_decisions");
    const both = [giveUp(f), giveUp(f, 60, { operatorUserId: fin2 })];
    await gate.waiting(2).finally(gate.resume);
    const answers = await Promise.all(both), [made, ...more] = await fareDecisions(f);
    assert.deepEqual([answers.map((a) => [a.httpStatus, a.body["decisionId"], a.body["writtenOffNowMinor"]]), answers.map((a) => a.body["replayed"]).sort(), more], [[[200, made!["id"], 60], [200, made!["id"], 60]], [false, true], []]);
    assert.equal((await giveUp(f)).body["decisionId"], made!["id"], "pressed once more, it is the same decision");
    assert.deepEqual([made!["kind"], made!["amount"], made!["currency"], made!["evidence"].dispute, made!["previous"]], ["fare_loss_written_off", 60, "USD", f.dispute("dp"), { status: "owed" }]);
    assert.ok(!JSON.stringify(made).includes(payer), "the decision does not name the payer");
    const booked = async () => w.all<Json>("SELECT a.account_type AS account, e.amount_minor::int AS minor FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.idempotency_key=$1 ORDER BY 1", [`decision:${made!["id"]}`]);
    assert.deepEqual(await booked(), [{ account: "platform_revenue", minor: -60 }, { account: "processor_clearing", minor: 60 }], "Portava bears it");

    const run = await recoverFareChargebacks(deps.ledger, true);
    assert.deepEqual([run.found, run.posted, run.refused, run.after.owed, run.held.filter((h) => h.fare === f.id)], [0, 0, {}, 0, []]);
    assert.deepEqual([(await losses(f)).map((l) => l["status"]), await w.one("SELECT count(*)::int FROM public.payment_transactions WHERE cause_id=$1", [f.id])], [["written_off"], 0]);
  });

  it("a fare that was not lost, one with contradictory reports and one lost twice over are not written off. One booked before its payer's account was erased is", async () => {
    const payer = await person("fare_other"), won = await fare(payer, "won", [["dp", "won", 10]]), both = await fare(payer, "both", [["dp", "won", 10], ["dp", "lost", 12]]);
    const over = await fare(payer, "over", [["dp", "lost", 10], ["dp2", "lost", 12]]), booked = await fare(payer, "booked", [["dp", "lost", 10]]);
    assert.equal((await recoverFareChargebacks(deps.ledger, true)).posted, 1, "premise: this payer's one clear loss is booked against the payer");
    await erase(payer);
    for (const [f, error, status] of [[won, "not_found", undefined], [both, "not_owed", "conflicting_reports"], [over, "not_owed", "exceeds_fare"]] as Array<[Fare, string, string?]>) {
      const no = await giveUp(f);
      assert.deepEqual([no.body["error"], no.body["status"], await fareDecisions(f)], [error, status, []]);
    }
    // What that loss took stands on an account that nobody will ever pay into again: Portava bears it, there and not twice.
    const done = [await giveUp(booked), await giveUp(booked)], made = await fareDecisions(booked);
    assert.deepEqual([done.map((r) => [r.httpStatus, r.body["writtenOffNowMinor"], r.body["replayed"]]), made.map((d) => [d["amount"], d["previous"]])], [[[200, 60, false], [200, 60, true]], [[60, { status: "posted" }]]]);
    assert.deepEqual(await w.all(`SELECT a.account_type AS account, e.amount_minor::int AS minor FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id JOIN public.payment_accounts a ON a.id=e.account_id
      WHERE t.idempotency_key=$1 ORDER BY 1`, [`decision:${made[0]!["id"]}`]), [{ account: "platform_revenue", minor: -60 }, { account: "user_receivable", minor: 60 }]);
  });

  it("an update suppressed by a trigger cannot report a successful payment write or reach the journal", async () => {
    const b = await paid("suppressed_update");
    const session = await w.session();
    const proposal = readFileSync(new URL("./fixtures/bookingPaymentWriteGuardProposal.sql", import.meta.url), "utf8");
    const attempt = `SELECT public.rab_commit_payment(p.id, to_jsonb(p),
      -- A timestamp-only change on a succeeded payment is correctly refused
      -- by 4344. Supply a new intent snapshot on each control write.
      jsonb_build_object('updated_at', p.updated_at + interval '1 second',
        'last_snapshot', coalesce(p.last_snapshot, '{}'::jsonb) || jsonb_build_object('probe_with_state', $2::boolean)) ||
      CASE WHEN $2::boolean THEN jsonb_build_object('state', p.state) ELSE '{}'::jsonb END,
      CASE WHEN $3::boolean THEN jsonb_build_array(jsonb_build_object(
        'idempotency_key', 'rabpay:' || p.id || ':probe', 'entries', '{}'::jsonb))
      ELSE '[]'::jsonb END) AS result FROM public.rent_buddy_booking_payments p WHERE p.id=$1`;
    const read = async () => (await session.query("SELECT to_jsonb(p) AS payment FROM public.rent_buddy_booking_payments p WHERE id=$1", [b.payment])).rows[0].payment;
    try {
      await session.query("BEGIN");
      await session.query(proposal);
      const before = await read();
      await session.query(`CREATE FUNCTION public.test_suppress_payment_write() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
        CREATE TRIGGER aaa_test_suppress_payment BEFORE UPDATE ON public.rent_buddy_booking_payments
        FOR EACH ROW EXECUTE FUNCTION public.test_suppress_payment_write()`);
      for (const state of [false, true]) {
        await session.query("SAVEPOINT denied");
        // Malformed entries would fail at the journal account lookup if it were reached.
        await assert.rejects(session.query(attempt, [b.payment, state, true]), /payment_update_not_applied/);
        await session.query("ROLLBACK TO SAVEPOINT denied");
        assert.deepEqual(await read(), before);
      }
      await session.query("DROP TRIGGER aaa_test_suppress_payment ON public.rent_buddy_booking_payments");
      for (const state of [false, true]) {
        const previous = await read();
        const result = await session.query(attempt, [b.payment, state, false]);
        assert.deepEqual(result.rows[0].result, { postings: [] });
        assert.notEqual((await read()).updated_at, previous.updated_at);
      }
    } finally {
      try { await session.query("ROLLBACK"); } finally { await session.end(); }
    }
  });

  // Last: every decision above is on record.
  it("the rollback refuses while a decision is on record", async () => {
    const c = await contradicted(await paid("decided"), "won", "won", HALF);
    assert.equal((await settle(c)).httpStatus, 200);
    await rollbackRefused(/ROLLBACK REFUSED \(4393\): a Finance decision is on record/);
  });
});
