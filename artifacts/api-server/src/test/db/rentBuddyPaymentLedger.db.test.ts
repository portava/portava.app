/**
 * The Rent-a-Buddy payment slice's postings EXECUTED against PR #598's real
 * `payment_post_transaction` (3821-3823) on a throwaway PostgreSQL — CI's
 * `api-server-local-db` job (baseline restore + full chain replay). The real
 * adapter (services/payments/bookingPayments/ledgerAdapter.ts) runs over
 * `creatorLedgerPsqlClient`, i.e. as service_role through the SQL functions,
 * exactly as the API does.
 *
 * NEVER EXECUTED BY ITS AUTHOR: written on a machine with no PostgreSQL. It
 * skips without LOCAL_DB_URL and is picked up by scripts/local-db/run-tests.sh
 * (every src/test/db/*.db.test.ts), which refuses a run that skips anything.
 *
 *   P1  quote -> capture: the planned capture posts, balances, and the buddy's
 *       payable holds service - commission + tip
 *   P2  the same posting again REPLAYS (same key, same content) — webhooks re-deliver
 *   P3  a partial refund posts and the payable falls by refund - fee refunded
 *   P4  the provider's fee posts as its own `fee` transaction
 *   P5  the monthly payout posts and clears exactly the payable
 *   P6  a payout larger than what is payable is REFUSED by the balance floor
 *       (3822 PL402) and books nothing — #598 owner question 2, not decided here
 *   P7  no text the ledger stored names the buddy's profile
 *   P8  after the buddy's identity is removed (retain), a refund still posts to
 *       the pseudonymous party's existing account
 *
 * SYNTHETIC DATA ONLY: one seeded buddy, scope `test-rabpay-<run>`, platform and
 * processor labels `t_…_<run>`; after() removes every row this suite wrote.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { HAVE_DB, exec, scalar, seedUser } from "./localDb.js";
import { creatorPsqlClient } from "./creatorLedgerPsqlClient.js";
import { paymentLedgerPurgeSql } from "./paymentLedgerFixture.js";
import { ensurePaymentAccount, removePaymentIdentity } from "../../services/payments/PaymentLedger.js";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.js";
import { planPaymentPostings, planPayoutPaidPosting, planProviderFeePosting } from "../../services/payments/bookingPayments/ledgerPostings.js";
import { commissionMinor } from "../../services/payments/bookingPayments/commissionPolicy.js";

const RUN = randomUUID().slice(0, 8);
const SCOPE = `test-rabpay-${RUN}`;
const PLATFORM = `t_rabplat_${RUN}`;
const PROCESSOR = `t_rabproc_${RUN}`;
const sc = creatorPsqlClient();
const port = paymentLedgerAdapter(sc, { scope: SCOPE, platformLabel: PLATFORM });

let buddy = "";
let party = "";
let payable = "";
const users: string[] = [];
const accounts: string[] = [];

const BOOKING = randomUUID();
const PAYMENT = randomUUID();
// 4000 service + 1000 tip + 400 platform-remitted tax; commission 10% of the service.
const COMMISSION = commissionMinor(4000, 1000);
const payment = () => ({
  id: PAYMENT, bookingId: BOOKING, provider: PROCESSOR, intentRef: `fake_pi_${RUN}`,
  recipientPartyId: party, amount: { amountMinor: 5400, currency: "USD" },
  components: { serviceMinor: 4000, payerFeeMinor: 0, tipMinor: 1000, taxMinor: 400 },
  platformFee: { commissionMinor: COMMISSION, payerFeeMinor: 0, taxMinor: 400 },
});
const zero = { capturedMinor: 0, refundedMinor: 0, feeCollectedMinor: 0, feeRefundedMinor: 0 };
const captured = { ...zero, capturedMinor: 5400, feeCollectedMinor: COMMISSION + 400 };

const balanceOf = (accountId: string): number =>
  Number(scalar(`SELECT coalesce((SELECT balance_minor FROM public.payment_account_balances WHERE account_id = '${accountId}'), 0)`));

describe("Rent-a-Buddy payment postings on the real ledger (3821-3823 via ledgerAdapter.ts)", { skip: !HAVE_DB }, () => {
  before(async () => {
    buddy = seedUser("rabpaybuddy");
    users.push(buddy);
    const r = await ensurePaymentAccount(sc, { owner: { kind: "user", profileId: buddy }, accountType: "user_payable", currency: "USD" });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (!r.ok) return;
    party = r.partyId;
    payable = r.accountId;
    accounts.push(payable);
  });

  after(() => {
    const extra = scalar(`SELECT string_agg(a.id::text, ',') FROM public.payment_accounts a JOIN public.payment_parties p ON p.id = a.owner_id WHERE p.label IN ('${PLATFORM}', '${PROCESSOR}')`);
    exec(paymentLedgerPurgeSql({
      accountIds: [...accounts, ...(extra ? extra.split(",") : [])],
      profileIds: users,
      partyLabels: [PLATFORM, PROCESSOR],
      scope: SCOPE,
    }));
  });

  test("4061 bounds a reserved payout retry, preserves original terms and admits one version", () => {
    const id = randomUUID();
    const oldId = randomUUID();
    const cols = "id,recipient_party_id,provider,recipient_ref,period,currency,amount_minor,state,idempotency_key,created_at,updated_at,first_dispatch_attempted_at";
    const old = "now()-interval '3 days'";
    // The old row has the conservative marker populated by the upgrade. The new
    // row is deliberately just as old but has never been submitted.
    try {
      exec(`INSERT INTO public.rent_buddy_monthly_payouts(${cols}) VALUES
        ('${id}','${party}','${PROCESSOR}','t_recipient','2026-08','USD',500,'planned','${id}',${old},${old},NULL),
        ('${oldId}','${party}','${PROCESSOR}','t_recipient','2026-08','USD',500,'planned','${oldId}',${old},${old},${old});`);
      const version = scalar(`SELECT updated_at FROM public.rent_buddy_monthly_payouts WHERE id='${id}'`);
      const claim = (row: string, stamp: string | null) => scalar(`SELECT public.claim_rent_buddy_payout_dispatch('${row}','${stamp}')`);
      assert.equal(claim(oldId, scalar(`SELECT updated_at FROM public.rent_buddy_monthly_payouts WHERE id='${oldId}'`)), "dispatch_window_expired");
      assert.equal(claim(id, version), "first");
      assert.equal(claim(id, version), "changed_concurrently");
      const marker = scalar(`SELECT first_dispatch_attempted_at FROM public.rent_buddy_monthly_payouts WHERE id='${id}'`);
      assert.equal(claim(id, scalar(`SELECT updated_at FROM public.rent_buddy_monthly_payouts WHERE id='${id}'`)), "retry");
      assert.equal(scalar(`SELECT first_dispatch_attempted_at FROM public.rent_buddy_monthly_payouts WHERE id='${id}'`), marker);
      assert.throws(() => exec(`UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at=NULL WHERE id='${id}'`), /immutable/);
      assert.throws(() => exec(`UPDATE public.rent_buddy_monthly_payouts SET amount_minor=600 WHERE id='${id}'`), /immutable/);
      assert.equal(scalar("SELECT has_function_privilege('authenticated','public.claim_rent_buddy_payout_dispatch(uuid,timestamptz)','execute')"), "f");
      assert.equal(scalar("SELECT has_function_privilege('service_role','public.claim_rent_buddy_payout_dispatch(uuid,timestamptz)','execute')"), "t");
    } finally {
      exec(`DELETE FROM public.rent_buddy_monthly_payouts WHERE id IN ('${id}','${oldId}')`);
    }
  });

  test("P1 capture posts, balances, and credits the buddy service - commission + tip", async () => {
    const [p] = planPaymentPostings(payment(), zero, captured, new Date().toISOString());
    const r = await port.post(p!);
    assert.deepEqual(r, { ok: true, replayed: false });
    assert.equal(balanceOf(payable), 4000 - COMMISSION + 1000);
    const sums = scalar(`SELECT count(*) FROM (SELECT t.id FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id = t.id WHERE t.scope = '${SCOPE}' GROUP BY t.id HAVING sum(e.amount_minor) <> 0) x`);
    assert.equal(sums, "0", "every transaction sums to zero");
  });

  test("P2 the same capture again REPLAYS and books nothing more", async () => {
    const [p] = planPaymentPostings(payment(), zero, captured, new Date().toISOString());
    const r = await port.post(p!);
    assert.deepEqual(r, { ok: true, replayed: true });
    assert.equal(balanceOf(payable), 4000 - COMMISSION + 1000);
  });

  test("P3 a partial refund (1100, fee refunded 100) lowers the payable by 1000", async () => {
    const [p] = planPaymentPostings(payment(), captured, { ...captured, refundedMinor: 1100, feeRefundedMinor: 100 }, new Date().toISOString());
    const r = await port.post(p!);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(balanceOf(payable), 4000 - COMMISSION + 1000 - 1000);
  });

  test("P4 the provider's fee is its own `fee` transaction", async () => {
    const r = await port.post(planProviderFeePosting(payment(), 0, 160, new Date().toISOString())!);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(scalar(`SELECT kind FROM public.payment_transactions WHERE scope = '${SCOPE}' AND idempotency_key LIKE '%:providerfee:160'`), "fee");
    assert.equal(balanceOf(payable), 4000 - COMMISSION + 1000 - 1000 - 160);
  });

  test("P6 a payout LARGER than what is payable is refused by the floor and books nothing", async () => {
    const before = balanceOf(payable);
    const r = await port.post(planPayoutPaidPosting({ id: randomUUID(), recipientPartyId: party, provider: PROCESSOR, payoutRef: `fake_po_${RUN}x`, currency: "USD", amountMinor: before + 1 }, new Date().toISOString()));
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.detail, /insufficient_balance/);
    assert.equal(balanceOf(payable), before);
  });

  test("P5 the monthly payout clears exactly the payable", async () => {
    const amount = balanceOf(payable);
    const r = await port.post(planPayoutPaidPosting({ id: randomUUID(), recipientPartyId: party, provider: PROCESSOR, payoutRef: `fake_po_${RUN}`, currency: "USD", amountMinor: amount }, new Date().toISOString()));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(balanceOf(payable), 0);
  });

  test("P7 no text the ledger stored names the buddy's profile", () => {
    const hits = scalar(
      `SELECT count(*) FROM public.payment_transactions WHERE scope = '${SCOPE}' AND ` +
      `(idempotency_key || cause_id || subject_id || coalesce(external_ref, '')) LIKE '%${buddy}%'`,
    );
    assert.equal(hits, "0");
  });

  test("P8 after the identity is removed (retained), a posting to the pseudonymous party's existing account still books", async () => {
    const rm = await removePaymentIdentity(sc, buddy, { onOpenBalance: "retain" });
    assert.equal(rm.ok, true, JSON.stringify(rm));
    assert.ok(!scalar(`SELECT profile_id FROM public.payment_parties WHERE id = '${party}'`), "the identity link is gone");
    const [p] = planPaymentPostings({ ...payment(), id: randomUUID() }, zero, captured, new Date().toISOString());
    const r = await port.post(p!);
    assert.equal(r.ok, true, JSON.stringify(r));
  });
});

test("booking allocation version is locked at reservation and its cursor is private", { skip: !HAVE_DB }, () => {
  const traveler = randomUUID();
  const host = randomUUID();
  const profile = randomUUID();
  const old = randomUUID();
  const optedIn = randomUUID();
  const offAgain = randomUUID();
  const reserve = (id: string, requestedVersion: number) => `
    INSERT INTO public.rent_buddy_bookings
      (id, buddy_id, traveler_id, booking_date, duration_h, group_size, city, category, payment_mode,
       total_usd, deposit_usd, cash_balance_usd, status, country_code, ledger_allocation_version)
    VALUES ('${id}', '${profile}', '${traveler}', current_date + 14, 1, 1, 'Miami', 'local_tour',
            'full_in_app', 40, 40, 0, 'confirmed', 'US', ${requestedVersion});`;
  const statements = `
    BEGIN;
    INSERT INTO auth.users(id) VALUES ('${traveler}'), ('${host}');
    INSERT INTO public.profiles(id, handle, name) VALUES
      ('${traveler}', 'alloc_t_${RUN}', 'Traveler'), ('${host}', 'alloc_b_${RUN}', 'Host') ON CONFLICT(id) DO NOTHING;
    INSERT INTO public.rent_buddy_profiles(id, user_id, city) VALUES ('${profile}', '${host}', 'Miami');
    UPDATE public.feature_flags SET enabled=false WHERE flag='rab_cumulative_booking_allocation';
    ${reserve(old, 2)}
    UPDATE public.feature_flags SET enabled=true WHERE flag='rab_cumulative_booking_allocation';
    ${reserve(optedIn, 1)}
    UPDATE public.feature_flags SET enabled=false WHERE flag='rab_cumulative_booking_allocation';
    ${reserve(offAgain, 2)}
    DO $$
    BEGIN
      BEGIN
        UPDATE public.rent_buddy_bookings SET ledger_allocation_version=2 WHERE id='${old}';
        RAISE EXCEPTION 'Booking allocation changed after reservation';
      EXCEPTION WHEN check_violation THEN NULL;
      END;
    END $$;
    SELECT ledger_allocation_version FROM public.rent_buddy_bookings
      WHERE id IN ('${old}','${optedIn}','${offAgain}')
      ORDER BY array_position(ARRAY['${old}','${optedIn}','${offAgain}']::uuid[], id);
    SELECT has_table_privilege('authenticated','public.rent_buddy_ledger_allocation_cursors','SELECT');
    SELECT has_table_privilege('service_role','public.rent_buddy_ledger_allocation_cursors','UPDATE');
    ROLLBACK;
  `;
  assert.deepEqual(exec(statements), ["1", "2", "1", "f", "f"]);
});

test("verified commission is a booking-time choice with no public proof writes or unpaid release", { skip: !HAVE_DB }, () => {
  const traveler = randomUUID();
  const host = randomUUID();
  const buddyProfile = randomUUID();
  const historical = randomUUID();
  const optedIn = randomUUID();
  const reserve = (id: string, requested: boolean) => `
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,group_size,city,category,
      payment_mode,total_usd,deposit_usd,cash_balance_usd,status,country_code,hold_booking_commission)
    VALUES ('${id}','${buddyProfile}','${traveler}',current_date+14,1,1,'Miami','local_tour',
      'full_in_app',40,40,0,'confirmed','US',${requested});`;
  const result = exec(`BEGIN;
    INSERT INTO auth.users(id) VALUES ('${traveler}'),('${host}');
    INSERT INTO public.profiles(id,handle,name) VALUES ('${traveler}','held_t_${RUN}','Traveler'),
       ('${host}','held_b_${RUN}','Host') ON CONFLICT(id) DO NOTHING;
    INSERT INTO public.rent_buddy_profiles(id,user_id,city) VALUES ('${buddyProfile}','${host}','Miami');
    UPDATE public.feature_flags SET enabled=false WHERE flag='rab_verified_booking_commission';
    ${reserve(historical,true)}
    UPDATE public.feature_flags SET enabled=true WHERE flag IN
      ('rab_verified_booking_commission','rab_cumulative_booking_allocation','creator_booking_rate_publication');
    ${reserve(optedIn,false)}
    UPDATE public.feature_flags SET enabled=false WHERE flag='rab_verified_booking_commission';
    SELECT hold_booking_commission FROM public.rent_buddy_bookings WHERE id='${historical}';
    SELECT hold_booking_commission FROM public.rent_buddy_bookings WHERE id='${optedIn}';
    DO $$ BEGIN
      BEGIN
        UPDATE public.rent_buddy_bookings SET hold_booking_commission=false WHERE id='${optedIn}';
        RAISE EXCEPTION 'Held booking terms changed';
      EXCEPTION WHEN check_violation THEN NULL;
      END;
    END $$;
    UPDATE public.rent_buddy_bookings SET status='completed' WHERE id='${optedIn}';
    INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,metadata)
      VALUES ('${optedIn}','${traveler}','traveler_confirmed','completed_pending_traveler_confirmation','completed','{}');
    SELECT EXISTS(SELECT FROM public.traveler_confirmed_booking_services WHERE booking_id='${optedIn}');
    SELECT count(*) FROM public.rent_buddy_commission_entries WHERE booking_id='${optedIn}';
    SELECT has_table_privilege('service_role','public.rent_buddy_commission_entries','INSERT,UPDATE,DELETE');
    SELECT has_table_privilege('authenticated','public.rent_buddy_commission_proofs','SELECT,INSERT');
    SELECT has_function_privilege('service_role','public.reconcile_verified_booking_commission(uuid)','EXECUTE');
    SELECT has_function_privilege('authenticated','public.record_verified_booking_commission(jsonb)','EXECUTE');
    ROLLBACK;`);
  assert.deepEqual(result, ["f","t","t","0","f","f","f","f"]);
});

test("traveler confirmation preserves the source booking when recording the service fails", { skip: !HAVE_DB }, () => {
  const [traveler, host, buddy, booking] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const confirm = "public.confirm_traveler_booking_service";
  const checks = exec(`BEGIN;
    INSERT INTO auth.users(id) VALUES ('${traveler}'),('${host}');
    INSERT INTO public.profiles(id,handle,name) VALUES ('${traveler}','t_${RUN}','Traveler'),('${host}','h_${RUN}','Host') ON CONFLICT(id) DO NOTHING;
    INSERT INTO public.rent_buddy_profiles(id,user_id,city) VALUES ('${buddy}','${host}','Test');
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status)
      VALUES ('${booking}','${buddy}','${traveler}',current_date,1,'Test','local_tour','in_progress');
    ALTER TABLE public.buddy_booking_events ADD CONSTRAINT qa_refuse_one_confirmation CHECK (booking_id <> '${booking}'::uuid) NOT VALID;
    SET LOCAL ROLE service_role;
    SELECT count(*) FROM ${confirm}('${booking}','${host}','in_progress');
    SELECT count(*) FROM ${confirm}('${booking}','${traveler}','disputed');
    DO $$ BEGIN
      PERFORM * FROM ${confirm}('${booking}','${traveler}','in_progress');
      RAISE EXCEPTION 'Expected confirmation to roll back';
    EXCEPTION WHEN check_violation THEN NULL;
    END $$;
    SELECT status FROM public.rent_buddy_bookings WHERE id='${booking}';
    SELECT count(*) FROM public.buddy_booking_events WHERE booking_id='${booking}';
    RESET ROLE;
    ALTER TABLE public.buddy_booking_events DROP CONSTRAINT qa_refuse_one_confirmation;
    SET LOCAL ROLE service_role;
    SELECT count(*) FROM ${confirm}('${booking}','${traveler}','in_progress');
    SELECT count(*) FROM ${confirm}('${booking}','${traveler}','in_progress');
    SELECT count(*) FROM public.traveler_confirmed_booking_services WHERE booking_id='${booking}';
    SELECT event FROM public.buddy_booking_events WHERE booking_id='${booking}';
    SELECT completed_at IS NOT NULL FROM public.rent_buddy_bookings WHERE id='${booking}';
    SELECT has_function_privilege('anon','${confirm}(uuid,uuid,text)','EXECUTE');
    SELECT has_function_privilege('authenticated','${confirm}(uuid,uuid,text)','EXECUTE');
    ROLLBACK;`);
  assert.deepEqual(checks, ["0", "0", "in_progress", "0", "1", "0", "1", "completed", "t", "f", "f"]);
});

test("individual payout changes require an administrator and a committed audit event", { skip: !HAVE_DB }, () => {
  const [traveler, admin, buddy, booking, payout] = Array.from({ length: 5 }, () => randomUUID());
  const transition = "public.transition_audited_booking_payout";
  const checks = exec(`BEGIN;
    INSERT INTO auth.users(id) VALUES ('${traveler}'),('${admin}');
    INSERT INTO public.profiles(id,handle,name) VALUES ('${traveler}','pt_${RUN}','Traveler'),('${admin}','pa_${RUN}','Admin') ON CONFLICT(id) DO NOTHING;
    UPDATE public.profiles SET role='admin' WHERE id='${admin}';
    INSERT INTO public.rent_buddy_profiles(id,user_id,city) VALUES ('${buddy}','${admin}','Test');
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,status)
      VALUES ('${booking}','${buddy}','${traveler}',current_date,1,'Test','local_tour','completed');
    INSERT INTO public.rent_buddy_payouts(id,booking_id,buddy_id) VALUES ('${payout}','${booking}','${buddy}');
    ALTER TABLE public.rent_buddy_admin_actions ADD CONSTRAINT qa_payout_audit_unavailable
      CHECK (target_id <> '${payout}') NOT VALID;
    SET LOCAL ROLE service_role;
    SELECT ${transition}('${payout}','${traveler}','hold',null)->>'outcome';
    DO $$ BEGIN
      PERFORM ${transition}('${payout}','${admin}','hold','review');
      RAISE EXCEPTION 'Expected audit failure';
    EXCEPTION WHEN check_violation THEN NULL;
    END $$;
    SELECT status FROM public.rent_buddy_payouts WHERE id='${payout}';
    RESET ROLE;
    ALTER TABLE public.rent_buddy_admin_actions DROP CONSTRAINT qa_payout_audit_unavailable;
    SET LOCAL ROLE service_role;
    SELECT ${transition}('${payout}','${admin}','hold','review')->>'outcome';
    SELECT ${transition}('${payout}','${admin}','hold','duplicate')->>'outcome';
    SELECT ${transition}('${payout}','${admin}','release','cleared')->>'outcome';
    SELECT status FROM public.rent_buddy_payouts WHERE id='${payout}';
    SELECT count(*) FROM public.rent_buddy_admin_actions WHERE target_id='${payout}' AND admin_id='${admin}';
    SELECT has_function_privilege('anon','${transition}(uuid,uuid,text,text)','EXECUTE');
    SELECT has_function_privilege('authenticated','${transition}(uuid,uuid,text,text)','EXECUTE');
    ROLLBACK;`);
  assert.deepEqual(checks, ["forbidden", "pending", "applied", "conflict", "applied", "released", "2", "f", "f"]);
});
