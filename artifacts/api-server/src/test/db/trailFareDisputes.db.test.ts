/**
 * trailFareDisputes.db.test.ts — 4320 trail_record_fare_dispute and the
 * dispute field of trail_fare_instruction, EXECUTED against PostgreSQL with the
 * chain replayed through 4320.
 *
 * Before 4320 the payment webhook looked for disputes among Buddy payments only,
 * so a chargeback on a trail fare charge was ignored: the fare stayed creditable
 * to a Trips visit and refundable to its payer.
 *
 *   D1 a dispute on a linked, claimed fare is recorded and appears on that
 *      payer's history and budget rows, and on no other fare
 *   D2 redelivery is idempotent; a closed state is final and lost outranks won,
 *      whatever order the deliveries arrive in
 *   D3 no linked fare is NULL (the event belongs to another owner); an unclaimed
 *      fare, another currency, more than the fare or a reference already bound to
 *      another fare is a mismatch; a malformed snapshot is invalid; none writes
 *   D4 only service_role may record; no API role can read the table; the
 *      function is SECURITY DEFINER with a pinned search_path
 *   D5 recording holds the trip's funding lock, the lock funded claims take
 *      before they recheck each payer's budget snapshot
 *   D6 through Payments' recorder and the real journal adapter: a lost dispute
 *      posts one trail_fare chargeback, debiting the payer's receivable and
 *      crediting processor clearing; redelivery and a late opening replay it,
 *      and a later report of different money is refused, not posted
 *
 * Controlled data on the harness only: no production claim. Every write runs in
 * a transaction this suite rolls back.
 *
 * Skips without LOCAL_DB_URL exactly as the other db tests do.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB, exec, jsonLiteral, rows, scalar, seedUser, deleteUser } from "./localDb.ts";
import { creatorPsqlClient } from "./creatorLedgerPsqlClient.ts";
import { paymentLedgerPurgeSql } from "./paymentLedgerFixture.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import { rankingDigest } from "../../lib/masterRanking/rank.ts";
import { recordFareDispute } from "../../services/payments/trailFareAuthority.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import type { DisputeSnapshot, PaymentProvider } from "../../services/payments/PaymentProvider.ts";

const SKIP = HAVE_DB ? false : "LOCAL_DB_URL not set — scripts/local-db/up.sh provides one";
const FN = "public.trail_record_fare_dispute(text,jsonb)";

interface Fare { id: string; payer: string; booking: string; line: number; claimed: boolean; intent: string | null; currency?: string; amount?: number }

/** Bookings, instructions and processor links for one trip, as superuser. */
function seed(trip: string, fares: Fare[]): string {
  const request = randomUUID(), version = randomUUID(), quote = randomUUID();
  return fares.map(f => {
    const currency = f.currency ?? "USD", amount = f.amount ?? 60;
    const settlement = { processor: "fake", chargeModel: "platform", recipientRef: null };
    const material = { amount_minor: amount, currency, settlement, locator: { trip, line: f.line, receipt: "receipt-" + f.line } };
    return [
      `INSERT INTO public.trail_fare_bookings VALUES ('museum','${f.booking}',${jsonLiteral({})}::jsonb,'${quote}',${f.line},'${trip}',${jsonLiteral({})}::jsonb,NULL);`,
      `INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at)
         VALUES ('${f.id}','${request}','${trip}','${version}','${quote}',${f.line},'${f.payer}','museum','${f.booking}','receipt-${f.line}',
         ${jsonLiteral(material)}::jsonb,4102444800,${f.claimed ? "statement_timestamp()" : "NULL"});`,
      f.intent ? `INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model,recipient) VALUES ('${f.id}','fake','${f.intent}','platform',NULL);` : "",
    ].join("\n");
  }).join("\n");
}

/** Seed as superuser, then run `body` as service_role in UTC (as PostgREST sessions run), inside one rolled-back transaction. */
function rolledBack(trip: string, fares: Fare[], body: string): string[] {
  return exec(`BEGIN;\nSET LOCAL TimeZone TO 'UTC';\n${seed(trip, fares)}\nSET LOCAL ROLE service_role;\n${body}\nROLLBACK;`);
}
/** service_role cannot read the table, by design: count its rows as superuser. */
const rowsFor = (where: string) => `RESET ROLE;\nSELECT count(*) FROM public.trail_fare_disputes WHERE ${where};\nSET LOCAL ROLE service_role;`;

const dispute = (over: Record<string, unknown> = {}) => ({
  disputeRef: "dp_1", intentRef: "pi_1", recipientRef: null, state: "needs_response",
  amount: { amountMinor: 60, currency: "USD" }, updatedAt: "2026-12-16T10:00:00.000Z", ...over,
});
const record = (p: Record<string, unknown>) => `SELECT coalesce(public.trail_record_fare_dispute('fake',${jsonLiteral(p)}::jsonb)::text,'NULL');`;
/** The disputes field of every history row of one payer, by instruction id. */
const disputesOf = (payer: string, trip: string, op = "history") =>
  `SELECT coalesce(jsonb_object_agg(r->>'id',r->'disputes'),'{}')::text FROM jsonb_array_elements(
     public.trail_fare_instruction('${payer}','${trip}',NULL,'${op}','{}'::jsonb)->'instructions') r;`;

describe("4320 trail fare disputes on a real database", { skip: SKIP }, () => {
  before(() => {
    assert.ok(scalar(`SELECT to_regprocedure('${FN}')::text`), "4320 is applied to this database");
  });

  it("D1 records a dispute on the fare it names and shows it on that payer's history and budget rows only", () => {
    const trip = randomUUID(), payer = randomUUID(), other = randomUUID();
    const disputed = randomUUID(), clean = randomUUID(), foreign = randomUUID();
    const out = rolledBack(trip, [
      { id: disputed, payer, booking: "b-1", line: 0, claimed: true, intent: "pi_1" },
      { id: clean, payer, booking: "b-2", line: 1, claimed: true, intent: "pi_2" },
      { id: foreign, payer: other, booking: "b-3", line: 2, claimed: true, intent: "pi_3" },
    ], [record(dispute()), disputesOf(payer, trip), disputesOf(payer, trip, "budget"), disputesOf(other, trip)].join("\n"));
    const [recorded, history, budget, theirs] = out.map(l => JSON.parse(l));
    const at = "2026-12-16T10:00:00+00:00";
    assert.deepEqual(recorded, { state: "needs_response", amount_minor: 60, currency: "USD", at });
    const expected = { [disputed]: [{ state: "needs_response", amount_minor: 60, currency: "USD", at }], [clean]: [] };
    assert.deepEqual(history, expected);
    assert.deepEqual(budget, expected, "the budget snapshot a funded claim rechecks carries the dispute");
    assert.deepEqual(theirs, { [foreign]: [] });
  });

  it("D2 is idempotent on redelivery; a closed state is final and lost outranks won in any order", () => {
    const trip = randomUUID(), payer = randomUUID(), fare = randomUUID();
    const t = (h: number) => `2026-12-16T${String(h).padStart(2, "0")}:00:00.000Z`;
    const out = rolledBack(trip, [{ id: fare, payer, booking: "b-1", line: 0, claimed: true, intent: "pi_1" }], [
      record(dispute({ state: "lost", updatedAt: t(12) })),
      record(dispute({ state: "lost", updatedAt: t(12) })),
      // A late delivery of the opening event, newer by its clock, does not reopen it.
      record(dispute({ state: "needs_response", updatedAt: t(13) })),
      record(dispute({ state: "under_review", updatedAt: t(11) })),
      // Conflicting closed states: lost wins.
      record(dispute({ state: "won", updatedAt: t(14) })),
      rowsFor(`instruction='${fare}'`),
      // A second dispute on the same charge is reported separately.
      record(dispute({ disputeRef: "dp_2", state: "won", amount: { amountMinor: 20, currency: "USD" } })),
      disputesOf(payer, trip),
    ].join("\n"));
    const states = out.slice(0, 5).map(l => JSON.parse(l).state);
    assert.deepEqual(states, ["lost", "lost", "lost", "lost", "lost"]);
    // Every answer about the lost dispute names the fare to charge back; the won one does not.
    for (const l of out.slice(0, 5)) assert.deepEqual(JSON.parse(l).chargeback, { instruction: fare, payer, trip });
    assert.equal(JSON.parse(out[6]!).chargeback, undefined);
    assert.equal(out[5], "4", "the duplicate delivery added no row");
    assert.deepEqual(JSON.parse(out[7]!)[fare].map((d: { state: string; amount_minor: number }) => [d.state, d.amount_minor]), [["lost", 60], ["won", 20]]);
  });

  it("D3 returns NULL for an intent no fare holds and refuses a mismatched or malformed dispute without writing", () => {
    const trip = randomUUID(), payer = randomUUID();
    const fares: Fare[] = [
      { id: randomUUID(), payer, booking: "b-1", line: 0, claimed: true, intent: "pi_1" },
      { id: randomUUID(), payer, booking: "b-2", line: 1, claimed: false, intent: "pi_unclaimed" },
      { id: randomUUID(), payer, booking: "b-3", line: 2, claimed: true, intent: "pi_3" },
    ];
    const out = rolledBack(trip, fares, [
      record(dispute({ intentRef: "pi_unknown" })),
      record(dispute({ intentRef: "pi_1", recipientRef: "acct_other" })),
      record(dispute({ intentRef: "pi_unclaimed" })),
      record(dispute({ amount: { amountMinor: 60, currency: "EUR" } })),
      record(dispute({ amount: { amountMinor: 61, currency: "USD" } })),
      record(dispute({ state: "warning_closed" })),
      record(dispute({ amount: { amountMinor: 0, currency: "USD" } })),
      record(dispute({ amount: { amountMinor: 1.5, currency: "USD" } })),
      record(dispute({ updatedAt: "not a time" })),
      record(dispute({ disputeRef: " " })),
      rowsFor(`instruction IN ('${fares.map(f => f.id).join("','")}')`),
      // The same reference cannot move to another fare once recorded.
      record(dispute()),
      record(dispute({ intentRef: "pi_3" })),
      rowsFor(`instruction='${fares[2]!.id}'`),
    ].join("\n"));
    assert.deepEqual(out.slice(0, 10), ["NULL", "NULL", ...Array(3).fill('{"error": "mismatch"}'), ...Array(5).fill('{"error": "invalid"}')]);
    assert.equal(out[10], "0");
    assert.equal(JSON.parse(out[11]!).state, "needs_response");
    assert.deepEqual(out.slice(12), ['{"error": "mismatch"}', "0"]);
  });

  it("D4 lets only service_role record, hides the table from every API role, and pins its search_path", () => {
    const grants = exec(`SELECT r, has_function_privilege(r,'${FN}','EXECUTE'), has_table_privilege(r,'public.trail_fare_disputes','SELECT,INSERT,UPDATE,DELETE')
      FROM unnest(ARRAY['anon','authenticated','service_role']) r ORDER BY r;`);
    assert.deepEqual(grants, ["anon|f|f", "authenticated|f|f", "service_role|t|f"]);
    assert.equal(scalar(`SELECT has_function_privilege('public','${FN}','EXECUTE')`), "f");
    assert.equal(scalar(`SELECT prosecdef::text||'|'||array_to_string(proconfig,',') FROM pg_proc WHERE oid='${FN}'::regprocedure`),
      "true|search_path=pg_catalog, public");
    assert.equal(scalar(`SELECT relrowsecurity FROM pg_class WHERE oid='public.trail_fare_disputes'::regclass`), "t");
  });

  it("D5 holds the trip's funding lock while it records", () => {
    const trip = randomUUID(), payer = randomUUID();
    const out = rolledBack(trip, [{ id: randomUUID(), payer, booking: "b-1", line: 0, claimed: true, intent: "pi_1" }], [
      `SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid();`,
      record(dispute()),
      `SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted
         AND ((classid::bigint<<32)|objid::bigint)=hashtextextended('${trip}',4104);`,
    ].join("\n"));
    assert.equal(out[0], "0");
    assert.equal(out[2], "1", "the same advisory lock trail_claim_funded_fare takes on this trip");
  });

  describe("D6 a lost dispute's chargeback, posted through the real journal", () => {
    const RUN = randomUUID().slice(0, 8);
    const PROCESSOR = `t_trproc_${RUN}`;
    const trip = randomUUID(), fare = randomUUID(), booking = `b-${RUN}`;
    let payer = "";
    const base = creatorPsqlClient();
    // The psql client casts every argument to jsonb; the recorder takes (text, jsonb).
    const client = {
      ...base,
      async rpc(fn: string, args: Record<string, unknown>) {
        if (fn !== "trail_record_fare_dispute") return base.rpc(fn, args);
        try {
          const out = exec(`SET LOCAL ROLE service_role;\nSELECT coalesce(public.trail_record_fare_dispute(${jsonLiteral(args.provider)}::jsonb#>>'{}',` +
            `${jsonLiteral(args.p)}::jsonb)::text,'null');`, { single: true });
          return { data: JSON.parse(out.at(-1)!), error: null };
        } catch (e) { return { data: null, error: { message: String(e) } }; }
      },
    };
    const port = paymentLedgerAdapter(client);
    const provider = { id: PROCESSOR } as PaymentProvider;
    const at = (h: number) => `2026-12-16T${String(h).padStart(2, "0")}:00:00.000Z`;
    const snap = (over: Partial<DisputeSnapshot>): DisputeSnapshot => ({ disputeRef: `dp_${RUN}`, intentRef: `pi_${RUN}`,
      recipientRef: null, state: "needs_response", amount: { amountMinor: 60, currency: "USD" }, reasonCode: "fraudulent",
      livemode: false, updatedAt: at(10), ...over } as DisputeSnapshot);
    const KEY = rankingDigest([PROCESSOR, null, `dp_${RUN}`, "chargeback"]);
    const posted = () => rows<{ kind: string; scope: string; amount: string; cause: string; subject: string; ref: string; n: string }>(
      `SELECT t.kind, t.scope, t.original_amount_minor::text amount, t.cause_kind||':'||t.cause_id cause,
         t.subject_kind||':'||t.subject_id subject, t.external_ref ref, (SELECT count(*) FROM public.payment_ledger_entries e WHERE e.transaction_id=t.id)::text n
       FROM public.payment_transactions t WHERE t.idempotency_key='${KEY}'`);
    const entries = () => rows<{ account: string; owner: string; amount: string }>(
      `SELECT a.account_type account, CASE a.owner_kind WHEN 'user' THEN p.profile_id::text ELSE p.label END owner, e.amount_minor::text amount
       FROM public.payment_transactions t JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
       JOIN public.payment_accounts a ON a.id=e.account_id JOIN public.payment_parties p ON p.id=a.owner_id
       WHERE t.idempotency_key='${KEY}' ORDER BY a.account_type`);

    before(() => {
      payer = seedUser("trail_chargeback_payer");
      exec(`${seed(trip, [{ id: fare, payer, booking, line: 0, claimed: true, intent: null }])}
        INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model,recipient) VALUES ('${fare}','${PROCESSOR}','pi_${RUN}','platform',NULL);`,
        { single: true });
      _setTestServiceClient(client as never);
    });
    after(() => {
      _setTestServiceClient(null);
      const accounts = rows<{ id: string }>(`SELECT e.account_id id FROM public.payment_transactions t
        JOIN public.payment_ledger_entries e ON e.transaction_id=t.id WHERE t.idempotency_key='${KEY}'`).map(r => r.id);
      exec(paymentLedgerPurgeSql({ accountIds: accounts, profileIds: payer ? [payer] : [], partyLabels: [PROCESSOR], scope: `test-trfare-${RUN}` }));
      exec(`DELETE FROM public.trail_fare_disputes WHERE instruction='${fare}'; DELETE FROM public.trail_fare_intent_links WHERE instruction='${fare}';
        DELETE FROM public.trail_fare_instructions WHERE id='${fare}'; DELETE FROM public.trail_fare_bookings WHERE booking='${booking}';`, { single: true });
      if (payer) deleteUser(payer);
    });

    it("posts nothing while the dispute is open, then one chargeback once it is lost, whatever arrives after", async () => {
      assert.equal(await recordFareDispute(provider, snap({}), port), "recorded");
      assert.deepEqual(posted(), []);
      assert.equal(await recordFareDispute(provider, snap({ state: "lost", updatedAt: at(12) }), port), "recorded");
      const expected = [{ kind: "chargeback", scope: "trail_fare", amount: "60", cause: `booking:${fare}`, subject: `trip:${trip}`, ref: `dp_${RUN}`, n: "2" }];
      assert.deepEqual(posted(), expected);
      // 3822 stores credits as positive: processor clearing gave the money up, the payer's receivable took the debit.
      assert.deepEqual(entries(), [
        { account: "processor_clearing", owner: PROCESSOR, amount: "60" },
        { account: "user_receivable", owner: payer, amount: "-60" },
      ]);
      // Redelivery, a late opening and a stale review all replay the same posting.
      for (const late of [snap({ state: "lost", updatedAt: at(12) }), snap({}), snap({ state: "under_review", updatedAt: at(11) })]) {
        assert.equal(await recordFareDispute(provider, late, port), "recorded", late.state);
      }
      assert.deepEqual(posted(), expected);
      // A later report of the same loss for different money is refused by the journal and stays to reconcile.
      assert.equal(await recordFareDispute(provider, snap({ state: "lost", updatedAt: at(13), amount: { amountMinor: 50, currency: "USD" } }), port), "unposted");
      assert.deepEqual(posted(), expected);
    });
  });
});

