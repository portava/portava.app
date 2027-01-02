/**
 * One API worker in its own process, for paidChangeWorld.ts. Not a test file.
 *
 * It holds nothing the world could lose: the database is reached through the
 * real supabase-js client (postgrestSqlBridge), and the processor and the
 * carriers live in the parent, as separate companies would. Killing this
 * process is therefore a genuine restart: only committed rows and the
 * processor's own records survive it.
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";

import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";
import { withV2SchemaCapability } from "../../lib/capability/v2SchemaCapability.ts";
import { fakePaymentProviderPermitted } from "../../lib/paymentsMode.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import { createFakePaymentProvider, FAKE_CAPABILITIES } from "../../services/payments/FakePaymentProvider.ts";
import { guardPaymentProvider, type PaymentProvider, type WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import { enforcePaymentPolicy } from "../../services/payments/providerRegistry.ts";
import { createFakeTaxProvider } from "../../services/payments/TaxProvider.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { reconcilePayout, supabasePayoutFinance, type PayoutReconciliationRequest } from "../../services/payments/bookingPayments/payoutReconciliation.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { confirmBookingPayment, quoteBookingPayment, startBookingCheckout } from "../../services/payments/bookingPayments/checkout.ts";
import { confirmSupplementaryPayment, endSupersededAttempts, quoteSupplement, startSupplementaryCheckout } from "../../services/payments/bookingPayments/supplementaryCheckout.ts";
import { clearFirstCapture, readAgreedServiceMinor, supabaseSupplements } from "./fixtures/supplementStore.ts";
import { executePlannedPayouts, holdOrReleasePayout, planMonthlyPayouts } from "../../services/payments/bookingPayments/payouts.ts";
import { startRecipientOnboarding } from "../../services/payments/bookingPayments/recipients.ts";
import { requestBookingRefund, settleReviewedSegment } from "../../services/payments/bookingPayments/refunds.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import * as fares from "../../services/payments/trailFareAuthority.ts";
import { tellTripEnded } from "../../domain/trips/policies/trailPaymentNotice.ts";
import { runTrailFareReleaseTick } from "../../lib/trailFareReleaseSweep.ts";
import type { FareOwner, TrailFareOwners } from "../../services/payments/trailFareAuthority.ts";
import { lit, makeBridge, type BridgeEngine } from "./postgrestSqlBridge.ts";

const [databaseUrl, ...issuers] = process.argv.slice(2) as [string, ...string[]];
if (!process.send || !fakePaymentProviderPermitted()) throw new Error("paidChangeWorker runs only under the local test runner");

// ── the outside world, over IPC ──────────────────────────────────────────────
type Reply = { answer: number; value?: unknown; error?: string };
let asked = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const ask = (target: string, method: string, args: unknown[]) => new Promise<any>((resolve, reject) => {
  waiting.set(++asked, { resolve, reject });
  process.send!({ ask: asked, target, method, args });
});
const remote = (method: string) => (...args: unknown[]) => ask("processor", method, args);
// Which markets the processor serves is a table, not a record: it is the one answer read here.
const payments = new Proxy({ id: "fake", capabilities: () => FAKE_CAPABILITIES, marketSupport: createFakePaymentProvider().marketSupport } as Record<string, unknown>, {
  get: (known, key) => typeof key !== "string" || key in known ? known[key as string] : key === "then" ? undefined : remote(key),
}) as unknown as PaymentProvider;
// A worker from before 4395 leaves the hold of a withdrawn payment where it is.
if (process.env["PAID_CHANGE_CLAIMS_UNNAMED"]) Object.assign(payments, { cancelPaymentIntent: async (req: { reason: string }) => req.reason === "requested_by_payer"
  ? { status: "unavailable", provider: "fake", reason: "provider_unreachable", message: "an older worker does not ask", retryable: true } : remote("cancelPaymentIntent")(req) });
const owners: TrailFareOwners = {
  payments,
  checkout: (scope, instruction, invoice) => ask("carrier", "checkout", [scope, instruction, invoice]),
  carriers: new Map(issuers.map((issuer): [string, FareOwner] => [issuer, {
    lookup: (ref) => ask("carrier", "lookup", [issuer, ref]),
    readRefundCredit: (ref, payer) => ask("carrier", "readRefundCredit", [issuer, ref, payer]),
    readCancellation: (ref) => ask("carrier", "readCancellation", [issuer, ref]),
  }])),
};

// ── the database, as PostgREST serves it to the service key ──────────────────
const pool = new pg.Pool({ connectionString: databaseUrl, max: 8 });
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
// A person's bearer token is their own id.
const signedIn: Record<string, string> = {};
const bridge = makeBridge(engine, { url: "https://paid-change.invalid", tokens: () => signedIn });
// A worker from before 4385 claims without saying what for. PAID_CHANGE_OLDER_WORKER runs a real one.
if (process.env["PAID_CHANGE_CLAIMS_UNNAMED"]) {
  const send = bridge.client.rpc.bind(bridge.client);
  bridge.client.rpc = ((fn: string, args: any, ...rest: []) => {
    if (!/^trail_claim_/.test(fn) || !args?.p) return send(fn, args, ...rest);
    const { purpose: _, ...p } = args.p;
    return send(fn, { ...args, p }, ...rest);
  }) as typeof bridge.client.rpc;
}
// This revision's worker on a database whose ledger has no 4385: the real gate answers before the database does. With PAID_CHANGE_LEDGER it reads the ledger that is there.
if (process.env["PAID_CHANGE_LEDGER_WITHOUT_4385"] || process.env["PAID_CHANGE_LEDGER"]) {
  const base = "https://paid-change.invalid", send = bridge.client.rpc.bind(bridge.client);
  const gate = withV2SchemaCapability(base, async (input) => Response.json(String(input).includes("/schema_migration_ledger")
    ? process.env["PAID_CHANGE_LEDGER"] ? (await pool.query("SELECT filename, checksum FROM public.schema_migration_ledger")).rows : migrationContracts.filter(([name]) => !name.startsWith("4385_")).map(([filename, checksum]) => ({ filename, checksum })) : {}));
  bridge.client.rpc = (async (fn: string, args: unknown, ...rest: []) => {
    const r = await gate(`${base}/rest/v1/rpc/${fn}`, { method: "POST", body: JSON.stringify(args ?? {}) });
    return r.ok ? send(fn, args as never, ...rest) : { data: null, error: await r.json(), status: r.status };
  }) as unknown as typeof bridge.client.rpc;
}
_setTestServiceClient(bridge.client);

const ledger = paymentLedgerAdapter(bridge.client);
const deps = { provider: payments, store: supabaseBookingPaymentStore(bridge.client), ledger, now: () => new Date() } as unknown as PaymentSliceDeps;

// ── a Buddy booking's payment, as the routes run it ──────────────────────────
// Who the two people are is decided elsewhere and is not under test: everybody here is verified.
const tax = createFakeTaxProvider();
const buddyDeps: PaymentSliceDeps = {
  provider: enforcePaymentPolicy(guardPaymentProvider(payments, () => null), { enabledMarkets: () => ["US"], taxProvider: () => tax }),
  tax, store: deps.store, ledger, paymentsOperational: () => ({ operational: true, reason: "ok" }),
  // Only a database that has the proposal knows agreed prices.
  agreedServiceMinor: async (id) => (await pool.query("SELECT to_regclass('public.rab_material_change_price_state') IS NOT NULL AS there")).rows[0].there
    ? readAgreedServiceMinor(bridge.client, id) : { ok: true, value: null },
  bookingParties: async () => ({ allowed: true }), personVerified: async () => "verified", newId: randomUUID, now: () => new Date(),
};
/** With the last check before a first capture, in a database that has it. A checkout there answers without the client secret. */
const firstChecked = async (d: PaymentSliceDeps): Promise<PaymentSliceDeps> =>
  (await pool.query("SELECT to_regprocedure('public.rab_clear_first_capture(uuid,uuid)') IS NOT NULL AS there")).rows[0].there
    ? { ...d, clearFirstCapture: (id, actor) => clearFirstCapture(bridge.client, id, actor) } : d;
const buddy: Record<string, (d: PaymentSliceDeps, ...args: any[]) => Promise<unknown>> = {
  onboard: startRecipientOnboarding, quote: quoteBookingPayment, checkout: async (d, req) => startBookingCheckout(await firstChecked(d), req), confirm: async (d, req) => confirmBookingPayment(await firstChecked(d), req),
  // A proposal, for a database that has it (bookingSupplementaryCapture.db.test.ts).
  endSuperseded: (d) => endSupersededAttempts(d, supabaseSupplements(bridge.client)),
  quoteSupplement: (d, req) => quoteSupplement(d, supabaseSupplements(bridge.client), req),
  supplement: (d, req) => startSupplementaryCheckout(d, supabaseSupplements(bridge.client), req), confirmSupplement: (d, req) => confirmSupplementaryPayment(d, supabaseSupplements(bridge.client), req),
  refund: requestBookingRefund, plan: planMonthlyPayouts, execute: executePlannedPayouts, hold: holdOrReleasePayout,
  reconcile: (d, req: PayoutReconciliationRequest) => reconcilePayout(d, supabasePayoutFinance(bridge.client), req),
};

/** The real routers on a loopback port, opened by the first request. */
let served: Promise<string> | undefined;
const serve = () => served ??= (async () => {
  const app = express();
  app.use(express.json());
  for (const name of ["payments", "rentABuddyMarketplace", "rentABuddy", "rentABuddySpec"]) app.use((await import(`../../routes/${name}.ts`)).default);
  const { createRentABuddyPaymentsRouter } = await import("../../routes/rentABuddyPayments.ts");
  const checkedDeps = await firstChecked(buddyDeps);
  app.use(createRentABuddyPaymentsRouter(() => checkedDeps)); app.use((await import("../../routes/rentABuddyRefundRequests.ts")).createRefundRequestsRouter(() => buddyDeps));
  // As routes/trips.ts mounts it.
  app.locals.trailFareOwners = owners;
  app.use("/trips/:tripId/plan/whole-trails", (await import("../../lib/masterRanking/wholeTrail.ts")).wholeTrailReviews);
  return new Promise<string>((open) => { const s = app.listen(0, "127.0.0.1", () => open(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)); });
})();

/** The same provider, when it cannot give back a stated part of the platform's fee. */
const withoutExactFee = <P extends object>(provider: P): P =>
  new Proxy({} as P, { get: (_, name) => (name === "capabilities" ? () => ({ ...FAKE_CAPABILITIES, exactPlatformFeeReturn: false }) : Reflect.get(provider, name)) });

const commands: Record<string, (...args: any[]) => Promise<unknown>> = {
  review: (scope) => fares.readFareReview(scope, owners),
  decide: (scope, command) => fares.decideFare(scope, fares.fareDecision.parse(command), owners),
  history: (actor, trip) => fares.fareHistory(actor, trip, null, owners),
  reserve: (scope, expected) => fares.reservePartyFunding(scope, expected, owners),
  snapshot: (request, visits) => fares.readTrailFundingSnapshot(request, visits, owners),
  /** The background release, as lib/trailFareReleaseSweep.ts runs it. */
  sweep: async (most?: number, limitMs?: number) => { const { since: _, ...run } = await fares.releaseDueHolds(owners, { most, limitMs }); return run; },
  /** The look at charged payments. What their payers did not take is asked for, and `tick` sends it. */
  credits: (most?: number, limitMs?: number) => fares.askDueCredits(owners, { most, limitMs }),
  open: (after: string | null = null) => fares.openFarePayments(after),
  operator: (who: string, instruction: string, reference: string) => fares.operatorCancelFare(who, instruction, reference, owners),
  /** Closes what is on the list now, unless `seen` says what the operator had before them. */
  closeCase: async (who: string, instruction: string, reference: string, seen?: string, byHand = 0) => {
    let after: string | null = null, row: any = null;
    if (!seen) do { const page = await fares.openFarePayments(after); row = page.payments.find((x) => x.instruction === instruction); after = page.next; } while (!row && after);
    return fares.closeFareCase(who, instruction, { case: reference, seen: seen ?? row?.seen ?? "0".repeat(64), by_hand_minor: byHand });
  },
  byHand: (who: string, instruction: string, said: Parameters<typeof fares.recordReturn>[2]) => fares.recordReturn(who, instruction, said),
  correct: (who: string, entry: string, reference: string) => fares.correctReturn(who, entry, reference),
  returns: (before: string | null) => fares.returnedByHand(before),
  find: (word: string) => fares.findFarePayments(word),
  replaced: (who: string, instruction: string, said: Parameters<typeof fares.recordReplaced>[2]) => fares.recordReplaced(who, instruction, said),
  takeOver: (who: string, instruction: string, said: Parameters<typeof fares.takeOverCredit>[2], limitMs?: number) => fares.takeOverCredit(who, instruction, said, owners, limitMs),
  pendingPayers: async (trip: string) => (await fares.pendingFarePayers(trip, "00000000-0000-4000-8000-000000000000"))!.payers.map((p) => p.payer),
  /** What the trip routes do once a trip has ended, and what the header tells the person acting. */
  tripEnded: async (trip: string, actor: string, repeated?: boolean) => {
    let header: string | null = null;
    await tellTripEnded({ setHeader: (_: string, v: string) => { header = v; }, appendHeader: () => {} } as any, bridge.client, trip, actor, repeated);
    return header;
  },
  /** One whole run of the background release, notices included. */
  tick: () => runTrailFareReleaseTick(owners),
  departure: (scope, version) => fares.trailDeparture(scope, version, true, owners),
  webhook: (delivery: WebhookDelivery, exactFee = true) => processPaymentWebhook(exactFee ? deps : { ...deps, provider: withoutExactFee(deps.provider) }, delivery),
  /** `at` is the time this worker believes it is, in ISO form. */
  buddy: (operation: string, args: any[], at?: string) => buddy[operation]!(at ? { ...buddyDeps, now: () => new Date(at) } : buddyDeps, ...args),
  /** A database function, as a route sends it once it has checked the caller. */
  rpc: async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await bridge.client.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data;
  },
  /** Finance's decision and the refund it leaves owed, in the order of POST /rent-a-buddy/admin/segment-settlements/:id. */
  settle: async (args: Record<string, unknown>, exactFee = true, at?: string) => {
    const own = at ? { ...buddyDeps, now: () => new Date(at) } : buddyDeps;
    const settling = exactFee ? own : { ...own, provider: withoutExactFee(buddyDeps.provider) };
    const decide = () => commands["rpc"]!("rab_review_segment_correction", args) as Promise<any>;
    const decision = await decide();
    const refund = await settleReviewedSegment(settling, { bookingId: String(args["p_booking"]), adminUserId: String(args["p_admin"]) }, decision);
    if (!refund) return decision;
    return refund.httpStatus >= 400 ? refund : decide();
  },
  // The three neighbours of the payment ledger that are not payments: a readiness check, an estimate and a reward correction.
  specialists: async (rows) => (await import("../../services/airport/LayoverBuddyBooking.ts")).verifiedLayoverSpecialists(bridge.client, rows),
  estimate: async (booking, profile) => (await import("../../lib/rentBuddyEarningsLedger.ts")).createEarningsLedgerEntry(bridge.client, booking, profile),
  reverseReward: async (input) => (await import("../../services/ledger/RewardReversal.ts")).reverseEarnedReward(bridge.client, input),
  http: async (person: string, method: string, path: string, body?: unknown) => {
    signedIn[person] = person;
    const r = await fetch(`${await serve()}${path}`, { method, headers: { authorization: `Bearer ${person}`, "content-type": "application/json", "idempotency-key": randomUUID() }, ...(body == null ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  },
  recover: (apply: boolean) => fares.recoverFareChargebacks(ledger, apply), refundRequests: async () => (await import("../../lib/rentBuddyRequestSweeper.ts")).retryTravellerRefundRequests(bridge.client as never, buddyDeps),
  /** From here on a cancellation reaches the fake processor at once. Without it payments are not configured, as in production today. */
  stopAtOnce: async () => (await import("../../services/payments/bookingPayments/cancelledBookingPayment.ts"))._setTestStopDeps(() => buddyDeps),
  stopCancelled: async () => (await import("../../lib/rentBuddyRequestSweeper.ts")).stopPaymentsOfCancelledBookings(bridge.client as never, buddyDeps),
  // A webhook delivered twice meets its own receipt (pwe_pk); every other refused statement is a surprise.
  bridge: async () => ({ unmodelled: bridge.unmodelled, failed: bridge.failed.filter((f) => !/23505 .*"pwe_pk"/.test(f)) }),
};

process.on("message", async (m: { call?: number; command?: string; args?: unknown[]; lose?: boolean } & Partial<Reply>) => {
  if (m.answer !== undefined) {
    const w = waiting.get(m.answer);
    waiting.delete(m.answer);
    if (m.error !== undefined) w?.reject(new Error(m.error)); else w?.resolve(m.value);
    return;
  }
  try {
    const value = await commands[m.command!]!(...m.args!);
    if (m.lose) process.kill(process.pid, "SIGKILL"); // everything is committed; the caller never hears
    process.send!({ result: m.call, value: value ?? null });
  } catch (e) { process.send!({ result: m.call, error: String((e as Error)?.stack ?? e) }); }
});
process.on("disconnect", () => process.exit(0));
process.send({ ready: true });
