/**
 * 4347's rollback COMMITTED, with a worker still running, and the planned
 * forward recovery. A migration's receipt is the only thing the service client's
 * readiness check and the migration planner look at: a rollback that leaves it
 * behind lets the new worker keep calling functions that are gone, and makes the
 * planner skip the file that brings them back.
 *
 * The suite owns a clone of the harness database. Every statement is its own
 * connection, so each step sees only what the step before it committed. Receipts
 * are written by the real planner and read by the real readiness check.
 * Synthetic records, test provider, local PostgreSQL only.
 *
 *   B1 the rollback removes 4347's functions and receipt, and no money row
 *   B2 a running worker with a cached answer cannot acknowledge a loss, and is
 *      refused once its answer expires
 *   B3 a fresh worker is refused before it sends anything; calls 4347 does not
 *      own still go through
 *   B4 the planner offers 4347, alone, once; applied again, the recovery posts
 *      what was acknowledged in between exactly once
 */
import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { buildApplyStatement, checksumOf, classifyMigration, planApply, type LedgerRow } from "../../../../../scripts/src/apply-migrations.ts";
import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";
import { withV2SchemaCapability } from "../../lib/capability/v2SchemaCapability.ts";
import { _setTestServiceClient } from "../../lib/supabase.ts";
import type { PaymentProvider, PaymentWebhookEvent, WebhookDelivery } from "../../services/payments/PaymentProvider.ts";
import type { PaymentSliceDeps } from "../../services/payments/bookingPayments/deps.ts";
import { paymentLedgerAdapter } from "../../services/payments/bookingPayments/ledgerAdapter.ts";
import { supabaseBookingPaymentStore } from "../../services/payments/bookingPayments/supabaseStore.ts";
import { processPaymentWebhook } from "../../services/payments/bookingPayments/webhookProcessor.ts";
import { recoverFareChargebacks } from "../../services/payments/trailFareAuthority.ts";
import { HAVE_DB, LOCAL_DB_URL, exec, jsonLiteral, psql, rows, scalar, seedUser, useDatabase } from "./localDb.ts";
import { trailFareDisputeClient as database } from "./trailFareDisputeClient.ts";

const FILE = "4347_trail_fare_chargeback_recovery.sql";
const DOWN = readFileSync(new URL("../../../../../db/rollback/2026-12-16-4347-trail-fare-chargeback-recovery-rollback.sql", import.meta.url), "utf8");
const RUN = randomUUID().slice(0, 8);
const PROCESSOR = `t_rcpt_${RUN}`;
const CLONE = `trail_4347_receipt_${process.pid}`;
const OWNED = ["trail_post_fare_chargeback", "trail_unposted_fare_losses", "trail_fare_losses"];
const disk = migrationContracts.map(([filename]) => ({ filename, sql: readFileSync(new URL(`../../migrations/${filename}`, import.meta.url), "utf8") }));
const reviewed = disk.map((m) => `'${m.filename}'`).join(",");

describe("4347 committed rollback, running workers and planned recovery", { skip: !HAVE_DB }, () => {
  const urlFor = (db: string): string => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
  const admin = (sql: string): void => { useDatabase(urlFor("postgres")); try { exec(sql); } finally { useDatabase(urlFor(CLONE)); } };
  const receipts = () => rows<LedgerRow>(`SELECT filename, checksum, applied_by FROM public.schema_migration_ledger WHERE filename IN (${reviewed}) ORDER BY filename`);
  const plan = () => planApply(disk, receipts());
  const present = () => Number(scalar(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (${OWNED.map((f) => `'${f}'`).join(",")})`));
  /** The journal, its balances, the recorded disputes and the webhook receipts: every row, complete. */
  const books = () => JSON.stringify(["payment_transactions", "payment_ledger_entries", "payment_account_balances", "trail_fare_disputes", "payment_webhook_events"]
    .map((t) => rows(`SELECT to_jsonb(x) AS r FROM public.${t} x ORDER BY to_jsonb(x)::text`)));
  function apply(filename: string): void {
    const { sql } = disk.find((m) => m.filename === filename)!;
    const c = classifyMigration(sql, filename) as { kind: string; body: string; postconditions?: string };
    assert.notEqual(c.kind, "refuse");
    exec(buildApplyStatement({ filename, body: c.body, checksum: checksumOf(sql), appliedBy: "ci", notes: "synthetic" }));
    if (c.postconditions) exec(c.postconditions);
  }

  /** A worker: its service client asks the real readiness check, which keeps its own cached answer. */
  function worker() {
    const sent: string[] = [];
    const guarded = withV2SchemaCapability("https://local.invalid", async (input, init) => {
      const url = new URL(String(input)), path = url.pathname.split("/").at(-1)!;
      if (path === "schema_migration_ledger") return Response.json(receipts());
      sent.push(path);
      const { data, error } = await database.rpc(path, JSON.parse(String(init!.body)));
      return Response.json(error ?? data, { status: error ? 400 : 200 });
    });
    const client = { ...database,
      from(table: string) {
        const b = database.from(table);
        if (table !== "rent_buddy_booking_payments") return b;
        const select = b.select; // the bridge models hinted embeds only; a trail fare never reads the Buddy terms
        b.select = (c?: string) => select(c?.replace(",rab_segment_correction_terms(tax_credit_minor,commission_credit_minor)", ""));
        return b;
      },
      async rpc(fn: string, args: Record<string, unknown>) {
        const r = await guarded(`https://local.invalid/rest/v1/rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
        const body = await r.json();
        return (r.ok ? { data: body, error: null } : { data: null, error: body }) as Awaited<ReturnType<typeof database.rpc>>;
      } };
    const ledger = paymentLedgerAdapter(client);
    const deps = { store: supabaseBookingPaymentStore(client), ledger, now: () => new Date(), provider: { id: PROCESSOR,
      async verifyAndParseWebhook(d: WebhookDelivery) { return { status: "ok", value: JSON.parse(d.rawBody) as PaymentWebhookEvent }; },
    } as unknown as PaymentProvider } as unknown as PaymentSliceDeps;
    const using = async <T>(run: () => Promise<T>): Promise<T> => { _setTestServiceClient(client as never); try { return await run(); } finally { _setTestServiceClient(null); } };
    return { sent, client,
      recover: () => using(() => recoverFareChargebacks(ledger, true)),
      deliver: (event: string, intent: string) => using(async () => {
        const at = "2026-12-16T09:00:00.000Z";
        const out = await processPaymentWebhook(deps, { headers: {}, endpoint: "platform", rawBody: JSON.stringify({ provider: PROCESSOR, providerEventId: event, endpoint: "platform",
          providerEventType: "dispute.updated", livemode: false, occurredAt: at, accountRef: null, body: { kind: "dispute", dispute: { disputeRef: `dp_${intent}`, intentRef: intent, recipientRef: null,
            state: "lost", amount: { amountMinor: 60, currency: "USD" }, reasonCode: "fraudulent", livemode: false, updatedAt: at } } }) });
        return out.httpStatus;
      }) };
  }
  type Worker = ReturnType<typeof worker>;

  let payer = "", seq = 0;
  /** A claimed 60 USD fare with its linked charge. Returns the charge's reference. */
  function fare(): string {
    const id = randomUUID(), trip = randomUUID(), n = seq++, intent = `pi_${RUN}_${n}`;
    const material = { amount_minor: 60, currency: "USD", settlement: { processor: PROCESSOR, chargeModel: "platform", recipientRef: null }, locator: { trip, line: 0, receipt: "receipt" } };
    exec(`INSERT INTO public.trail_fare_bookings VALUES ('museum','${intent}','{}','${randomUUID()}',0,'${trip}','{}',NULL);
      INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at)
        VALUES ('${id}','${randomUUID()}','${trip}','${randomUUID()}','${randomUUID()}',0,'${payer}','museum','${intent}','receipt',${jsonLiteral(material)},4102444800,statement_timestamp());
      INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model,recipient) VALUES ('${id}','${PROCESSOR}','${intent}','platform',NULL);`, { single: true });
    return intent;
  }
  /** Chargebacks posted for a charge, as [account, amount] entries. */
  const posted = (intent: string) => rows<{ entries: string }>(`SELECT (SELECT string_agg(a.account_type||' '||e.amount_minor, ', ' ORDER BY a.account_type) FROM public.payment_ledger_entries e
      JOIN public.payment_accounts a ON a.id=e.account_id WHERE e.transaction_id=t.id) AS entries
    FROM public.payment_transactions t JOIN public.trail_fare_intent_links l ON l.instruction::text=t.cause_id::text WHERE t.kind='chargeback' AND l.intent='${intent}'`).map((r) => r.entries);
  const ONE = ["processor_clearing 60, user_receivable -60"];
  const processed = (event: string) => scalar(`SELECT processed_at IS NOT NULL FROM public.payment_webhook_events WHERE provider='${PROCESSOR}' AND provider_event_id='${event}'`);

  let running: Worker, booked = "", atRollback = "";
  const gap = { refused: "", acknowledged: "" };

  before(async () => {
    admin(`DROP DATABASE IF EXISTS "${CLONE}";`);
    admin(`CREATE DATABASE "${CLONE}" TEMPLATE "${new URL(LOCAL_DB_URL.replace(/^postgres(ql)?:\/\/\//, "http://local/")).pathname.slice(1)}";`);
    // The harness replays files without receipts. Record the ones it ran; 4347's comes from the planner.
    exec(`DELETE FROM public.schema_migration_ledger WHERE filename IN (${reviewed});
      INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ${disk.filter((m) => m.filename !== FILE).map((m) => `('${m.filename}','${checksumOf(m.sql)}','ci')`).join(",")};`);
    exec(DOWN);
    assert.deepEqual(plan().pending, [FILE]);
    apply(FILE);
    payer = seedUser(`trail_receipt_${RUN}`);
    running = worker();
    booked = fare();
    assert.equal(await running.deliver("evt_before", booked), 200);
    assert.deepEqual(posted(booked), ONE);
  });
  after(() => { mock.timers.reset(); _setTestServiceClient(null); admin(`DROP DATABASE IF EXISTS "${CLONE}" WITH (FORCE);`); useDatabase(null); });

  it("B1 removes 4347's functions and its receipt, keeps every other receipt and every money row", () => {
    const books0 = books(), others = receipts().filter((r) => r.filename !== FILE);
    for (const run of ["first", "again"]) {
      const r = psql(DOWN);
      assert.equal(r.status, 0, `${run}: ${r.stderr}`);
      assert.equal(present(), 0);
      assert.deepEqual(receipts(), others, `${run}: 4347's receipt is gone, and no other`);
      assert.equal(books(), books0);
    }
    assert.deepEqual(plan().pending, [FILE], "so the planner offers it again");
    atRollback = books0;
  });

  it("B2 a running worker with a cached answer acknowledges no loss, and is refused once the answer expires", async () => {
    gap.refused = fare();
    const before_ = running.sent.length;
    assert.equal(await running.deliver("evt_cached", gap.refused), 503);
    assert.deepEqual(running.sent.slice(before_), ["trail_record_fare_dispute"], "its cached answer still let the call through, to 4320's recorder");
    assert.equal(processed("evt_cached"), "f", "the provider sends it again");
    assert.deepEqual(posted(gap.refused), []);
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 30_000 });
    try {
      const sent = running.sent.length;
      assert.equal(await running.deliver("evt_cached", gap.refused), 503);
      assert.equal(running.sent.length, sent, "nothing more reaches the database");
    } finally { mock.timers.reset(); }
  });

  it("B3 a fresh worker is refused before it sends anything, while calls 4347 does not own go through", async () => {
    const fresh = worker();
    assert.equal(await fresh.deliver("evt_fresh", gap.refused), 503);
    assert.equal(processed("evt_fresh"), "f");
    await assert.rejects(fresh.recover());
    const post = await fresh.client.rpc("trail_post_fare_chargeback", { p: {} });
    assert.equal((post.error as { code?: string }).code, "SCHEMA_MISSING");
    assert.deepEqual(fresh.sent, []);
    await fresh.client.rpc("trail_fare_instruction", { p: {} });
    assert.deepEqual(fresh.sent, ["trail_fare_instruction"]);
  });

  it("B4 the planner applies 4347 once; the recovery then posts each loss of the gap once and changes nothing older", async () => {
    // 4320's worker, put back by the rollback, records a loss, answers 200 and posts nothing.
    gap.acknowledged = fare();
    const p = { disputeRef: `dp_${gap.acknowledged}`, intentRef: gap.acknowledged, recipientRef: null, state: "lost", amount: { amountMinor: 60, currency: "USD" }, updatedAt: "2026-12-16T09:00:00.000Z" };
    assert.equal((await database.rpc("trail_record_fare_dispute", { provider: PROCESSOR, p })).data.state, "lost");
    exec(`INSERT INTO public.payment_webhook_events(provider,provider_event_id,endpoint,event_type,occurred_at,processed_at,outcome) VALUES ('${PROCESSOR}','evt_gap','platform','dispute.updated',now(),now(),'applied');`);
    const refused = worker();
    assert.equal(await refused.deliver("evt_wait", gap.refused), 503);

    const applied: string[] = [];
    for (let n = 0; plan().pending.length && n < 3; n++) for (const f of plan().pending) { apply(f); applied.push(f); }
    assert.deepEqual(applied, [FILE], "one planned apply, and nothing is pending after it");
    assert.deepEqual(plan().drifted, []);
    assert.equal(present(), OWNED.length);

    // A worker refused just before the apply keeps that answer for at most 30 seconds.
    assert.equal(await refused.deliver("evt_wait", gap.refused), 503);
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 30_000 });
    try { assert.equal(await refused.deliver("evt_wait", gap.refused), 200); } finally { mock.timers.reset(); }
    assert.deepEqual(posted(gap.refused), ONE);

    const fresh = worker();
    assert.equal(await fresh.deliver("evt_gap", gap.acknowledged), 200, "already processed, so a redelivery repairs nothing");
    assert.deepEqual(posted(gap.acknowledged), []);
    const run = await fresh.recover();
    assert.deepEqual([run.found, run.posted, run.refused, run.after.owed], [1, 1, {}, 0]);
    const once = books();
    const again = await worker().recover();
    assert.deepEqual([again.found, again.posted], [0, 0]);
    assert.equal(books(), once);
    for (const intent of [booked, gap.refused, gap.acknowledged]) assert.deepEqual(posted(intent), ONE, intent);
    // Every journal row that stood at the rollback still stands, unchanged.
    const [txs, entries] = (JSON.parse(once) as Array<Array<{ r: unknown }>>).map((t) => new Set(t.map((x) => JSON.stringify(x.r))));
    const [txs0, entries0] = JSON.parse(atRollback) as Array<Array<{ r: unknown }>>;
    for (const { r } of txs0!) assert.ok(txs!.has(JSON.stringify(r)));
    for (const { r } of entries0!) assert.ok(entries!.has(JSON.stringify(r)));
    assert.equal(scalar(`SELECT count(*) FROM (SELECT transaction_id, currency FROM public.payment_ledger_entries GROUP BY 1,2 HAVING sum(amount_minor)<>0) x`), "0");
  });
});
