/**
 * rabPaymentDisputeEvidence.db.test.ts — 4344 Buddy payment dispute evidence,
 * EXECUTED against PostgreSQL with the chain replayed through 4344.
 *
 * Before 4344 the dispute event that arrived LAST set a Buddy payment's state,
 * so a closure delivered before its opening ended `disputed`.
 *
 *   E1 through the real webhook processor, store and journal adapter: a closure
 *      delivered first, then its older opening, ends reversed (lost, one
 *      chargeback) or succeeded (won, none); every receipt is marked processed
 *   E2 the evidence write is a compare-and-set: a stale key writes nothing
 *   E3 rbbp_dispute_state refuses ANY writer's state that contradicts the
 *      evidence, and rbbp_dispute_evidence_shape refuses a malformed or wider column
 *   E4 the pending-work replay seeds a loss booked before 4344 from the journal,
 *      sets its payment reversed, is idempotent, and counts (names nobody) a
 *      disputed payment it cannot decide
 *   E5 no client role reads the column; only the owner runs the replay
 *   E6 the rollback script runs and removes the checks and functions (rolled back)
 *
 * Seeding: each payment row is inserted in ONE superuser transaction with
 * session_replication_role = replica, which skips the six insert guards and the
 * booking foreign key for that insert only. Every CHECK (4344's included), grant
 * and statement the store sends stays real. The psql bridge models hinted embeds
 * only, so findPaymentByIntent's rab_segment_correction_terms embed is dropped
 * for that one select; the dispute path never reads it. Controlled data on the
 * harness only, removed in after(): no production claim.
 *
 * Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { HAVE_DB, exec, psql, rows, scalar, seedUser, deleteUser } from "./localDb.ts";
import { creatorPsqlClient } from "./creatorLedgerPsqlClient.ts";
import { paymentLedgerPurgeSql } from "./paymentLedgerFixture.ts";
import { ensurePaymentAccount } from "../../services/payments/PaymentLedger.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { planChargebackPosting } from "../../services/payments/bookingPayments/ledgerPostings.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import type { DisputeSnapshot, PaymentProvider, PaymentWebhookEvent, WebhookDelivery } from "../../services/payments/PaymentProvider.ts";

const SKIP = HAVE_DB ? false : "LOCAL_DB_URL not set — scripts/local-db/up.sh provides one";
const RUN = randomUUID().replace(/-/g, "").slice(0, 8);
const PROVIDER = `t_rabdisp_${RUN}`;
const ROLLBACK = new URL("../../../../../db/rollback/2026-12-16-4344-rab-payment-dispute-evidence-rollback.sql", import.meta.url);

describe("4344 Buddy payment dispute evidence", { skip: SKIP }, () => {
  let buddy = "";
  let party = "";
  const payments: string[] = [];
  const base = creatorPsqlClient();
  // The bridge models hinted embeds only; the dispute path does not read the correction terms.
  const client = {
    ...base,
    from(table: string) {
      const b = base.from(table);
      if (table !== "rent_buddy_booking_payments") return b;
      const select = b.select;
      b.select = (c?: string) => select(c?.replace(",rab_segment_correction_terms(tax_credit_minor,commission_credit_minor)", ""));
      return b;
    },
  };
  const store = supabaseBookingPaymentStore(client);
  const ledger = paymentLedgerAdapter(client);
  let clock = Date.parse("2026-12-16T10:00:00.000Z");
  const provider = {
    id: PROVIDER,
    // Verification is the provider adapter's job and is proven in its own suites; here a delivery IS its event.
    async verifyAndParseWebhook(d: WebhookDelivery) { return { status: "ok", value: JSON.parse(d.rawBody) as PaymentWebhookEvent }; },
  } as unknown as PaymentProvider;
  const deps = { provider, store, ledger, now: () => new Date(clock += 1000) } as unknown as PaymentSliceDeps;
  const at = (m: number) => new Date(Date.parse("2026-12-16T09:00:00.000Z") + m * 60_000).toISOString();
  const delivery = (id: string, dispute: DisputeSnapshot): WebhookDelivery => ({
    rawBody: JSON.stringify({ provider: PROVIDER, providerEventId: id, endpoint: "connect", providerEventType: "dispute.updated",
      livemode: false, occurredAt: dispute.updatedAt, accountRef: `acct_${RUN}`, body: { kind: "dispute", dispute } }),
    headers: {}, endpoint: "connect",
  });
  const snap = (tag: string, over: Partial<DisputeSnapshot>): DisputeSnapshot => ({
    disputeRef: `dp_${tag}`, intentRef: `pi_${tag}`, recipientRef: `acct_${RUN}`, state: "needs_response",
    amount: { amountMinor: 4400, currency: "USD" }, reasonCode: "fraudulent", livemode: false, updatedAt: at(0), ...over,
  } as DisputeSnapshot);

  /** One captured 44.00 USD payment for `tag` (see the header for how it is seeded). */
  function seedPayment(tag: string, state = "succeeded"): string {
    const id = randomUUID();
    payments.push(id);
    exec(`SET session_replication_role = replica;
      INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,recipient_ref,recipient_party_id,
        charge_model,state,intent_state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,
        platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,
        amount_captured_minor,platform_fee_collected_minor,updated_at)
      VALUES ('${id}','${randomUUID()}',1,'${PROVIDER}','k-${id}','pi_${tag}','acct_${RUN}','${party}','direct','${state}','succeeded','USD',
        4400,4000,0,0,400,400,0,0,1000,'fixture','fake','US','US',4400,400,'2026-12-16T08:00:00Z');
      SET session_replication_role = origin;`, { single: true });
    return id;
  }
  const row = (id: string) => rows<{ state: string; disputes: Record<string, { accepted: { state: string; amountMinor: number; currency: string } | null; reconcile: unknown }> }>(
    `SELECT state, disputes FROM public.rent_buddy_booking_payments WHERE id='${id}'`)[0]!;
  const chargebacks = (id: string) => rows<{ key: string; n: string }>(
    `SELECT t.idempotency_key key, (SELECT count(*) FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id)::text n
       FROM public.payment_transactions t WHERE t.scope='rab_payments' AND t.kind='chargeback' AND t.idempotency_key LIKE 'rabpay:${id}:%'`);
  /** A statement as service_role, as the worker sends it; its error text when refused. */
  const asWorker = (sql: string): string => {
    const r = psql(`SET ROLE service_role;\n${sql}`, { single: true });
    return r.status === 0 ? "ok" : r.stderr;
  };

  before(async () => {
    buddy = seedUser("rab_dispute_buddy");
    const acct = await ensurePaymentAccount(client, { owner: { kind: "user", profileId: buddy }, accountType: "user_payable", currency: "USD" });
    assert.ok(acct.ok, "the buddy's payable account");
    party = scalar(`SELECT owner_id FROM public.payment_accounts WHERE id='${acct.ok ? acct.accountId : ""}'`)!;
    assert.ok(party);
  });

  after(() => {
    const accounts = rows<{ id: string }>(`SELECT a.id FROM public.payment_accounts a JOIN public.payment_parties p ON p.id=a.owner_id
      WHERE p.profile_id='${buddy}' OR p.label='${PROVIDER}'`).map((r) => r.id);
    exec(`DELETE FROM public.payment_webhook_events WHERE provider='${PROVIDER}';
      DELETE FROM public.rent_buddy_booking_payments WHERE provider='${PROVIDER}';`, { single: true });
    exec(paymentLedgerPurgeSql({ accountIds: accounts, profileIds: buddy ? [buddy] : [], partyLabels: [PROVIDER], scope: `test-rabdisp-${RUN}` }));
    if (buddy) deleteUser(buddy);
    assert.equal(scalar(`SELECT count(*) FROM public.rent_buddy_booking_payments WHERE provider='${PROVIDER}'`), "0");
  });

  it("E1 closure first, then its older opening: lost ends reversed with one chargeback, won ends succeeded with none", async () => {
    for (const outcome of ["lost", "won"] as const) {
      const tag = `${outcome}_${RUN}`;
      const id = seedPayment(tag);
      const closure = delivery(`evt_close_${tag}`, snap(tag, { state: outcome, updatedAt: at(5) }));
      const opening = delivery(`evt_open_${tag}`, snap(tag, {}));
      for (const d of [closure, opening, closure]) {
        const r = await processPaymentWebhook(deps, d);
        assert.equal(r.httpStatus, 200, `${outcome}: ${JSON.stringify(r.body)}`);
      }
      const held = row(id);
      assert.equal(held.state, outcome === "lost" ? "reversed" : "succeeded");
      assert.deepEqual(Object.keys(held.disputes), [`dp_${tag}`]);
      assert.equal(held.disputes[`dp_${tag}`]!.accepted?.state, outcome);
      assert.deepEqual(chargebacks(id), outcome === "lost" ? [{ key: `rabpay:${id}:dispute:dp_${tag}:lost`, n: "2" }] : []);
      assert.equal(scalar(`SELECT count(*) FROM public.payment_webhook_events WHERE provider='${PROVIDER}' AND provider_event_id LIKE 'evt_%_${tag}' AND processed_at IS NOT NULL`), "2");
    }
  });

  it("E2 the evidence write is a compare-and-set: a key read before another write changes nothing", async () => {
    const tag = `cas_${RUN}`;
    const id = seedPayment(tag);
    const found = await store.findPaymentByIntent(PROVIDER, `pi_${tag}`);
    assert.ok(found.ok && found.value);
    assert.equal((await processPaymentWebhook(deps, delivery(`evt_open_${tag}`, snap(tag, {})))).httpStatus, 200);
    const late = await store.recordDisputeEvidence(id, found.value, { state: "succeeded", disputes: {}, updatedAt: new Date(clock += 1000).toISOString() });
    assert.deepEqual(late, { ok: false, conflict: true, detail: "write matched no row" });
    assert.equal(row(id).state, "disputed");
  });

  it("E3 every writer is bound by the evidence, and the column admits only its own shape", () => {
    const tag = `check_${RUN}`;
    const id = seedPayment(tag);
    const lost = { [`dp_${tag}`]: { accepted: { state: "lost", amountMinor: 4400, currency: "USD", updatedAt: at(5) }, reconcile: null } };
    assert.equal(asWorker(`UPDATE public.rent_buddy_booking_payments SET disputes='${JSON.stringify(lost)}', state='reversed' WHERE id='${id}';`), "ok");
    for (const state of ["disputed", "succeeded", "partially_refunded"]) {
      assert.match(asWorker(`UPDATE public.rent_buddy_booking_payments SET state='${state}' WHERE id='${id}';`), /rbbp_dispute_state/, state);
    }
    const open = { [`dp_${tag}`]: { accepted: { state: "under_review", amountMinor: 4400, currency: "USD", updatedAt: at(5) }, reconcile: null } };
    assert.match(asWorker(`UPDATE public.rent_buddy_booking_payments SET disputes='${JSON.stringify(open)}', state='succeeded' WHERE id='${id}';`), /rbbp_dispute_state/);
    for (const bad of ['[]', '{"d":1}', '{"d":{"accepted":null,"reconcile":null}}',
      JSON.stringify({ d: { accepted: { state: "lost", amountMinor: 4400, currency: "USD", updatedAt: at(5), reasonCode: "fraudulent" }, reconcile: null } }),
      JSON.stringify({ d: { accepted: { state: "lost", amountMinor: -1, currency: "USD", updatedAt: at(5) }, reconcile: null } }),
      JSON.stringify({ d: { accepted: null, reconcile: { state: "won", amountMinor: 1, currency: "USD", updatedAt: at(5) } } })]) {
      assert.match(asWorker(`UPDATE public.rent_buddy_booking_payments SET disputes='${bad}' WHERE id='${id}';`), /rbbp_dispute_evidence_shape/, bad);
    }
    assert.equal(row(id).state, "reversed");
  });

  it("E4 the replay seeds a loss booked before 4344, once, and counts what it cannot decide", async () => {
    const tag = `legacy_${RUN}`;
    const id = seedPayment(tag, "disputed"); // the closure-first defect: lost, booked, but left disputed with no evidence
    const legacy = (await store.findPaymentByIntent(PROVIDER, `pi_${tag}`));
    assert.ok(legacy.ok && legacy.value);
    const posted = await ledger.post(planChargebackPosting(legacy.value, `dp_${tag}`, 4400, at(5)));
    assert.equal(posted.ok, true, JSON.stringify(posted));
    const undecided = seedPayment(`undecided_${RUN}`, "disputed");
    const first = JSON.parse(scalar("SELECT public.rab_replay_dispute_evidence()::text")!) as { lossesSeeded: number; disputedWithoutEvidence: number };
    assert.ok(first.lossesSeeded >= 1);
    assert.ok(first.disputedWithoutEvidence >= 1, "the undecidable payment is counted");
    assert.deepEqual(Object.keys(first).sort(), ["disputedWithoutEvidence", "lossesSeeded"], "counts only: no payment, party or dispute is named");
    const seeded = row(id);
    assert.equal(seeded.state, "reversed");
    assert.deepEqual(seeded.disputes[`dp_${tag}`]?.accepted && { ...seeded.disputes[`dp_${tag}`]!.accepted, updatedAt: undefined },
      { state: "lost", amountMinor: 4400, currency: "USD", updatedAt: undefined });
    assert.equal(row(undecided).state, "disputed", "left for a person");
    const again = JSON.parse(scalar("SELECT public.rab_replay_dispute_evidence()::text")!) as { lossesSeeded: number };
    assert.equal(again.lossesSeeded, 0, "idempotent");
    // The seeded evidence is what the worker reads: a late opening of that dispute is stale and replays the same chargeback.
    const r = await processPaymentWebhook(deps, delivery(`evt_open_${tag}`, snap(tag, {})));
    assert.equal(r.httpStatus, 200, JSON.stringify(r.body));
    assert.equal(r.body["outcome"], "stale");
    assert.deepEqual(chargebacks(id), [{ key: `rabpay:${id}:dispute:dp_${tag}:lost`, n: "2" }]);
  });

  it("E5 no client role reads the evidence; only the owner runs the replay", () => {
    for (const role of ["anon", "authenticated"]) {
      assert.equal(scalar(`SELECT has_column_privilege('${role}','public.rent_buddy_booking_payments','disputes','SELECT')::text`), "false", role);
    }
    assert.equal(scalar(`SELECT has_column_privilege('service_role','public.rent_buddy_booking_payments','disputes','UPDATE')::text`), "true");
    for (const role of ["anon", "authenticated", "service_role"]) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}','public.rab_replay_dispute_evidence()','EXECUTE')::text`), "false", role);
    }
    assert.match(asWorker("SELECT public.rab_replay_dispute_evidence();"), /permission denied/);
  });

  it("E6 the rollback script runs and removes the checks, the replay and the check functions (then rolled back)", () => {
    const body = readFileSync(ROLLBACK, "utf8").replace(/^BEGIN;\s*$/m, "").replace(/^COMMIT;\s*$/m, "");
    const out = exec(`${body}
      SELECT count(*) FROM pg_constraint WHERE conname IN ('rbbp_dispute_state','rbbp_dispute_evidence_shape');
      SELECT count(*) FROM pg_proc WHERE proname IN ('rab_replay_dispute_evidence','rab_dispute_state_ok','rab_dispute_evidence_ok','rab_dispute_facts_ok');
      SELECT count(*) FROM information_schema.columns WHERE table_name='rent_buddy_booking_payments' AND column_name='disputes';
      ROLLBACK;`, { single: true });
    assert.deepEqual(out.slice(-3), ["0", "0", "1"], "checks and functions gone, the evidence column kept");
    assert.equal(scalar("SELECT count(*) FROM pg_constraint WHERE conname IN ('rbbp_dispute_state','rbbp_dispute_evidence_shape')"), "2", "the ROLLBACK restored them");
  });
});
