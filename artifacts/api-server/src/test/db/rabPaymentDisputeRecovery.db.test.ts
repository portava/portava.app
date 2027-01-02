/**
 * 4344's rollback COMMITTED, the previous worker deciding disputes in the gap,
 * and the forward recovery: applying 4344's own file again.
 *
 * The suite owns a clone of the harness database (CREATE DATABASE … TEMPLATE),
 * so the migration, the rollback and the worker's writes are all really
 * committed. Every step is its own connection, and the races run in separate
 * processes. Synthetic records, test provider, local PostgreSQL only.
 *
 *   R1 the rollback keeps every accepted fact and removes the fence and its receipt
 *   R2 recovery with nothing changed in the gap changes no row
 *   R3 the gap: what the previous worker does with twelve histories, all answered 200
 *   R4 a kept column or leftover object that is not 4344's aborts the recovery whole
 *   R5 recovery accepts each booked loss once, restores what an accepted loss settles,
 *      holds every contradiction, books nothing and deletes nothing
 *   R6 running it again, or rolling back and recovering again, changes nothing
 *   R7 4344 installed while the previous worker is between two steps of one delivery:
 *      nothing it does afterwards takes effect, and nothing it already booked is missed
 *   R8 after recovery: late and repeated deliveries, and races between two workers,
 *      leave one balanced chargeback per accepted loss and none for a win
 *   R9 a person settles what was held; the release step then passes
 *   R10 the access rules are back
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { HAVE_DB, LOCAL_DB_URL, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.ts";
import { postPaymentTransaction } from "../../services/payments/PaymentLedger.ts";
import { at, chargebacks, disputeFixture, held, type Report } from "../helpers/disputeFixture.ts";

const FILE = "4344_rab_payment_dispute_evidence.sql";
const migration = (name: string) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8");
/** 4344's file, and after it the one block of 4393 that the rollback's header names. */
const UP = `${migration(FILE)}\n${/DO \$lost\$[\s\S]*END \$lost\$;/.exec(migration("4393_rab_loss_share.sql"))![0]}\n`;
const DOWN = readFileSync(new URL("../../../../../db/rollback/2026-12-16-4344-rab-payment-dispute-evidence-rollback.sql", import.meta.url), "utf8");
const WORKER = fileURLToPath(new URL("../helpers/disputeWorkerProcess.ts", import.meta.url));
const RUN = randomUUID().slice(0, 8);
const PROVIDER = `rec${RUN}`;
const CLONE = `rab_4344_recovery_${process.pid}`;

describe("4344 committed rollback and forward recovery", { skip: !HAVE_DB }, () => {
  const f = disputeFixture(RUN, PROVIDER);
  const ids = new Map<string, string>();
  const id = (tag: string): string => ids.get(tag)!;
  const ref = (tag: string): string => `dp_${tag}`;
  let n = 0;
  /** A report under its own event id, as a provider sends each change of a dispute. */
  const report = (tag: string, state: Report["state"], minute: number, over: Partial<Report> = {}): Report => ({ id: `${tag}_${n++}`, tag, state, at: minute, ...over });
  const urlFor = (db: string): string => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
  const admin = (sql: string): void => { useDatabase(urlFor("postgres")); try { exec(sql); } finally { useDatabase(urlFor(CLONE)); } };
  const apply = (sql: string) => psql(sql);
  const ok = async (r: Promise<{ httpStatus: number; outcome: string | null }>, outcome = "applied"): Promise<void> => { assert.deepEqual(await r, { httpStatus: 200, outcome }); };

  /** Every payment row, complete. */
  const payments = () => JSON.stringify(rows("SELECT * FROM public.rent_buddy_booking_payments ORDER BY id"));
  /** The journal and the webhook receipts, complete: nothing here may be added, changed or deleted by 4344 or its rollback. */
  const books = () => JSON.stringify(["payment_transactions", "payment_ledger_entries", "payment_account_balances", "payment_webhook_events"]
    .map((t) => rows(`SELECT to_jsonb(x) AS r FROM public.${t} x ORDER BY to_jsonb(x)::text`)));
  /** The column, constraints, triggers and functions 4344 owns or sits beside. */
  const catalog = () => JSON.stringify(rows(`
    SELECT 'column' AS kind, attname::text AS name, concat_ws('|', format_type(atttypid, atttypmod), attnotnull, attacl::text, pg_get_expr(adbin, adrelid)) AS def
      FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid = attrelid AND adnum = attnum
     WHERE attrelid = 'public.rent_buddy_booking_payments'::regclass AND attnum > 0 AND NOT attisdropped
    UNION ALL SELECT 'constraint', conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.rent_buddy_booking_payments'::regclass
    UNION ALL SELECT 'trigger', tgname, pg_get_triggerdef(oid) || tgenabled::text FROM pg_trigger
      WHERE NOT tgisinternal AND tgrelid IN ('public.rent_buddy_booking_payments'::regclass, 'public.payment_transactions'::regclass)
    UNION ALL SELECT 'function', oid::regprocedure::text, concat_ws('|', prosecdef, proacl::text, proconfig::text, prosrc) FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace AND (proname LIKE 'rab\\_%' OR proname LIKE 'ptx\\_%') ORDER BY 1, 2`));
  const receipts = () => scalar(`SELECT count(*) FROM public.schema_migration_ledger WHERE filename='${FILE}'`);
  /** What the migration applier records beside the file it ran. */
  const recordReceipt = () => exec(`INSERT INTO public.schema_migration_ledger(filename, checksum, applied_by) VALUES ('${FILE}', 'fixture', 'manual') ON CONFLICT (filename) DO NOTHING;`);
  const findings = () => Object.fromEntries([...ids].map(([tag, payment]) => [tag,
    rows<{ f: string }>(`SELECT finding || coalesce(' ' || dispute_ref, '') AS f FROM public.rab_dispute_findings() WHERE payment_id='${payment}' ORDER BY 1`).map((r) => r.f)]).filter(([, v]) => v!.length));
  const recovered = (tag: string, r = ref(tag)) => {
    const x = held(id(tag));
    return [x.state, x.disputes[r]?.accepted?.state ?? null, x.disputes[r]?.reconcile?.reason ?? null, chargebacks(id(tag)).length];
  };

  let installed = "", books0 = "", evidence0: Record<string, unknown> = {};
  const gap = { from: "", to: "" };

  before(async () => {
    admin(`DROP DATABASE IF EXISTS "${CLONE}";`);
    admin(`CREATE DATABASE "${CLONE}" TEMPLATE "${new URL(LOCAL_DB_URL.replace(/^postgres(ql)?:\/\/\//, "http://local/")).pathname.slice(1)}";`);
    const party = await f.account(seedUser(`rab_recovery_${RUN}`));
    for (const [tag, o] of Object.entries({
      wonQuiet: {}, wonStale: {}, wonLost: {}, wonOther: {}, lostQuiet: {}, lostStale: {}, lostRepeat: {}, lostWon: {}, lostTwice: {},
      openQuiet: {}, openLost: {}, openWon: {}, heldLost: {}, plainLost: {}, plainOpen: {}, plainCrash: {}, plainLostWon: {}, plainWon: {}, plainRefunded: { state: "partially_refunded", refunded: 1000 },
      midRead: {}, midBooked: {}, midInstall: {}, midOpening: {},
    } as Record<string, { state?: string; refunded?: number }>)) ids.set(tag, f.seed(party, tag, o));
    // The 4344 worker's decisions before the rollback.
    for (const tag of ["wonQuiet", "wonStale", "wonLost", "wonOther", "heldLost", "midOpening"]) await ok(f.current(report(tag, "won", 10)));

    for (const tag of ["lostQuiet", "lostStale", "lostRepeat", "lostWon"]) await ok(f.current(report(tag, "lost", 10)));
    await ok(f.current(report("lostTwice", "lost", 10, { amountMinor: 3000 })));
    for (const tag of ["openQuiet", "openLost", "openWon"]) await ok(f.current(report(tag, "needs_response", 10)));
    recordReceipt();
    installed = catalog(); books0 = books();
    evidence0 = Object.fromEntries([...ids].map(([tag, p]) => [tag, held(p)]));
  });

  after(() => { admin(`DROP DATABASE IF EXISTS "${CLONE}" WITH (FORCE);`); useDatabase(null); });

  it("R1 the committed rollback keeps every accepted fact, and removes the fence, the functions and 4344's receipt", () => {
    const before_ = payments();
    const r = apply(DOWN);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(payments(), before_, "every payment row, evidence included");
    assert.equal(books(), books0);
    assert.equal(receipts(), "0", "the capability check now refuses the 4344 worker");
    assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname LIKE 'rab\\_dispute\\_%' OR proname IN ('rab_replay_dispute_evidence','rab_booked_losses','rab_require_settled_disputes','rab_chargeback_fence')"), "0");
    assert.equal(scalar("SELECT count(*) FROM pg_trigger WHERE tgname IN ('rbbp_dispute_fence','ptx_rab_chargeback_fence')"), "0");
    assert.equal(apply(DOWN).status, 0, "and it can be run twice");
  });

  it("R2 with nothing changed in the gap, recovery restores every object and changes no row", () => {
    const before_ = payments();
    const r = apply(UP);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(payments(), before_, "not one column of one payment, its timestamp included");
    assert.equal(books(), books0);
    assert.equal(catalog(), installed, "the same column, checks, triggers, functions and grants as a first install");
    assert.deepEqual(findings(), {});
    recordReceipt();
    assert.equal(apply(DOWN).status, 0);
  });

  it("R3 in the gap the previous worker applies every report it is sent, and marks each receipt processed", async () => {
    gap.from = new Date().toISOString();
    await ok(f.previous(report("wonStale", "needs_response", 2)));
    await ok(f.previous(report("wonLost", "lost", 12)));
    await ok(f.previous(report("wonOther", "lost", 12, { ref: "dp_second", amountMinor: 1500 })));
    await ok(f.previous(report("lostStale", "under_review", 2)));
    await ok(f.previous(report("lostRepeat", "lost", 10)));
    await ok(f.previous(report("lostWon", "won", 12)));
    await ok(f.previous(report("lostTwice", "lost", 12, { ref: "dp_second", amountMinor: 3000 })));
    await ok(f.previous(report("openLost", "lost", 12)));
    await ok(f.previous(report("openWon", "won", 12)));
    await ok(f.previous(report("heldLost", "lost", 13)));
    await ok(f.previous(report("plainOpen", "needs_response", 1)));
    await ok(f.previous(report("plainWon", "won", 12)));
    await ok(f.previous(report("plainLostWon", "lost", 10)));
    await ok(f.previous(report("plainLostWon", "won", 12)));
    await ok(f.previous(report("plainRefunded", "lost", 12, { amountMinor: 3400 })));
    // The receipt could not be marked: the provider sends the same event again.
    const unacknowledged = report("plainLost", "lost", 12);
    assert.equal((await f.previous(unacknowledged, { markWebhookEventProcessed: async () => ({ ok: false, conflict: false, detail: "lost acknowledgement" }) })).httpStatus, 503);
    await ok(f.previous(unacknowledged));
    // The worker stopped after it booked the chargeback and before it moved the state.
    await assert.rejects(f.previous(report("plainCrash", "lost", 12), { updatePayment: async () => { throw new Error("worker stopped"); } }).then((r) => { if (r.httpStatus === 503) throw new Error("worker stopped"); }));
    assert.deepEqual(Object.fromEntries(["wonStale", "wonLost", "lostStale", "lostWon", "openWon", "plainLost", "plainCrash", "plainLostWon"].map((t) => [t, held(id(t)).state])),
      { wonStale: "disputed", wonLost: "reversed", lostStale: "disputed", lostWon: "succeeded", openWon: "succeeded", plainLost: "reversed", plainCrash: "succeeded", plainLostWon: "succeeded" });
    for (const [tag, was] of Object.entries(evidence0)) assert.deepEqual(held(id(tag)).disputes, (was as { disputes: unknown }).disputes, `${tag}: it never writes the evidence`);
    books0 = books();
    gap.to = new Date().toISOString();
  });

  it("R4 a kept column or leftover object that is not 4344's aborts the recovery, and changes nothing", () => {
    const T = "ALTER TABLE public.rent_buddy_booking_payments";
    const bad = `SET session_replication_role = replica; UPDATE public.rent_buddy_booking_payments SET disputes='{"dp":{"accepted":{"state":"lost"},"reconcile":null}}' WHERE id='${id("plainOpen")}'; SET session_replication_role = origin;`;
    const undo = `SET session_replication_role = replica; UPDATE public.rent_buddy_booking_payments SET disputes='{}' WHERE id='${id("plainOpen")}'; SET session_replication_role = origin;`;
    // 4393's check reads the column, so another type is possible only without it.
    const share = scalar("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='rbbp_loss_adjustment'")!;
    for (const [name, drift, repair, says] of [
      ["another type", `${T} DROP CONSTRAINT rbbp_loss_adjustment; ${T} ALTER disputes DROP DEFAULT, ALTER disputes TYPE text USING disputes::text;`, `${T} ALTER disputes TYPE jsonb USING disputes::jsonb, ALTER disputes SET DEFAULT '{}'::jsonb; ${T} ADD CONSTRAINT rbbp_loss_adjustment ${share};`, /not the column this file defines/],
      ["nullable", `${T} ALTER disputes DROP NOT NULL;`, `${T} ALTER disputes SET NOT NULL;`, /not the column this file defines/],
      ["no default", `${T} ALTER disputes DROP DEFAULT;`, `${T} ALTER disputes SET DEFAULT '{}'::jsonb;`, /not the column this file defines/],
      ["another default", `${T} ALTER disputes SET DEFAULT '[]'::jsonb;`, `${T} ALTER disputes SET DEFAULT '{}'::jsonb;`, /not the column this file defines/],
      ["a client grant", "GRANT SELECT (disputes) ON public.rent_buddy_booking_payments TO authenticated;", "REVOKE SELECT (disputes) ON public.rent_buddy_booking_payments FROM authenticated;", /not the column this file defines/],
      ["a table-wide client grant", "GRANT SELECT ON public.rent_buddy_booking_payments TO authenticated;", "REVOKE SELECT ON public.rent_buddy_booking_payments FROM authenticated;", /client role can read or write/],
      ["malformed evidence", bad, undo, /1 payment\(s\) keep dispute evidence this file cannot read/],
      ["a leftover function", "CREATE FUNCTION public.rab_dispute_lost(e jsonb) RETURNS boolean LANGUAGE sql AS 'SELECT false';", "DROP FUNCTION public.rab_dispute_lost(jsonb);", /rab_dispute_lost.*already exists/],
      ["a leftover check", `${T} ADD CONSTRAINT rbbp_dispute_state CHECK (true);`, `${T} DROP CONSTRAINT rbbp_dispute_state;`, /rbbp_dispute_state.*already exists/],
      ["a leftover trigger", "CREATE FUNCTION public.rab_test_noop() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'; CREATE TRIGGER rbbp_dispute_fence BEFORE UPDATE ON public.rent_buddy_booking_payments FOR EACH ROW EXECUTE FUNCTION public.rab_test_noop();",
        "DROP TRIGGER rbbp_dispute_fence ON public.rent_buddy_booking_payments; DROP FUNCTION public.rab_test_noop();", /rbbp_dispute_fence.*already exists/],
    ] as Array<[string, string, string, RegExp]>) {
      const clean = [payments(), catalog()];
      exec(drift);
      const drifted = [payments(), catalog()];
      const r = apply(UP);
      assert.notEqual(r.status, 0, name);
      assert.match(r.stderr, says, name);
      assert.deepEqual([payments(), catalog()], drifted, `${name}: the refused recovery changed nothing`);
      exec(repair);
      assert.deepEqual([payments(), catalog()], clean, name);
    }
    assert.equal(books(), books0);
  });

  it("R5 recovery accepts each booked loss once, restores what it settles, holds every contradiction and books nothing", () => {
    const r = apply(UP);
    assert.equal(r.status, 0, r.stderr);
    recordReceipt();
    assert.equal(books(), books0, "no posting, entry, balance or receipt was added, changed or deleted");
    assert.equal(catalog(), installed);
    // [state, accepted, held reason, chargebacks]
    assert.deepEqual(Object.fromEntries([...ids.keys()].map((t) => [t, recovered(t)])), {
      wonQuiet: ["succeeded", "won", null, 0],
      wonStale: ["disputed", "won", "state_moved", 0], //       what it was told is not on record
      wonLost: ["reversed", "won", "outcome_changed", 1],
      wonOther: ["reversed", "won", null, 1], //                 the second dispute's loss is accepted on its own
      lostQuiet: ["reversed", "lost", null, 1],
      lostStale: ["reversed", "lost", null, 1], //               provable: the accepted loss settles it
      lostRepeat: ["reversed", "lost", null, 1],
      lostWon: ["reversed", "lost", "state_moved", 1],
      lostTwice: ["reversed", "lost", null, 2], //               dp_second is held, below
      openQuiet: ["disputed", "needs_response", null, 0],
      openLost: ["reversed", "lost", null, 1],
      openWon: ["disputed", "needs_response", "state_moved", 0],
      heldLost: ["reversed", "won", "outcome_changed", 1],
      plainLost: ["reversed", "lost", null, 1],
      plainOpen: ["disputed", null, null, 0],
      plainCrash: ["reversed", "lost", null, 1],
      plainLostWon: ["reversed", "lost", "state_moved", 1],
      plainRefunded: ["reversed", "lost", null, 1],
      plainWon: ["succeeded", null, null, 0], //                 it changed nothing: only its receipt shows it, below
      midRead: ["succeeded", null, null, 0],
      midBooked: ["succeeded", null, null, 0],
      midInstall: ["succeeded", null, null, 0],
      midOpening: ["succeeded", "won", null, 0],
    });
    assert.deepEqual(recovered("wonOther", "dp_second"), ["reversed", "lost", null, 1]);
    assert.deepEqual(recovered("lostTwice", "dp_second"), ["reversed", null, "exceeds_charge", 2]);
    assert.deepEqual(held(id("plainLost")).disputes[ref("plainLost")]!.accepted, { state: "lost", amountMinor: 4400, currency: "USD", updatedAt: at(12) }, "the booked facts, at the provider's time");
    for (const [tag, was] of Object.entries(evidence0)) {
      for (const [r_, entry] of Object.entries((was as ReturnType<typeof held>).disputes)) {
        const now = held(id(tag)).disputes[r_]!;
        if (entry.accepted && (entry.accepted.state === "won" || entry.accepted.state === "lost")) assert.deepEqual(now.accepted, entry.accepted, `${tag}: an accepted closure is never replaced`);
        if (entry.reconcile) assert.deepEqual(now.reconcile, entry.reconcile, `${tag}: a held report is never replaced`);
      }
    }
    for (const p of ids.values()) for (const c of chargebacks(p)) assert.deepEqual([c.entries, c.sum], [2, 0]);
    assert.deepEqual(findings(), {
      wonStale: [`state_moved ${ref("wonStale")}`],
      wonLost: [`booking_without_loss ${ref("wonLost")}`, `outcome_changed ${ref("wonLost")}`],
      lostWon: [`state_moved ${ref("lostWon")}`],
      lostTwice: ["booking_without_loss dp_second", "exceeds_charge dp_second"],
      openWon: [`state_moved ${ref("openWon")}`],
      heldLost: [`booking_without_loss ${ref("heldLost")}`, `outcome_changed ${ref("heldLost")}`],
      plainOpen: ["disputed_unexplained"],
      plainLostWon: [`state_moved ${ref("plainLostWon")}`],
    });
    // The rollback script's own query lists every report the gap processed, this one included.
    assert.ok(rows<{ e: string }>(`SELECT provider_event_id AS e FROM public.payment_webhook_events WHERE event_type LIKE '%dispute%' AND processed_at BETWEEN '${gap.from}' AND '${gap.to}'`).some((r) => r.e.startsWith("evt_plainWon_")));
    const gate = psql("SELECT public.rab_require_settled_disputes();");
    assert.match(gate.stderr, /not settled: booking_without_loss=3, disputed_unexplained=1, exceeds_charge=1, outcome_changed=2, state_moved=4/);
  });

  it("R6 the replay again, and a refused rollback, change nothing", () => {
    const settled = [payments(), books(), JSON.stringify(findings())];
    const again = JSON.parse(scalar("SELECT public.rab_replay_dispute_evidence()::text")!) as Record<string, number>;
    assert.deepEqual([again["lossesSeeded"], again["statesRestored"], again["contradictionsHeld"]], [0, 0, 0]);
    assert.notEqual(apply(UP).status, 0, "installed twice without a rollback, it refuses");
    const blocked = apply(DOWN);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /contradictory dispute reports/);
    assert.deepEqual([payments(), books(), JSON.stringify(findings())], settled);
    assert.equal(catalog(), installed);
  });

  /** Two workers, each its own process, released at the same instant. */
  async function race(...runs: Array<[worker: "current" | "previous", r: Report]>): Promise<number[]> {
    const start = Date.now() + 4_000;
    return Promise.all(runs.map(([worker, r]) => new Promise<number>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx/esm", WORKER, worker, RUN, PROVIDER, String(start), JSON.stringify(r)],
        { env: { ...process.env, LOCAL_DB_URL: urlFor(CLONE) }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      child.on("close", () => { try { resolve((JSON.parse(out.trim().split("\n").at(-1)!) as { httpStatus: number }).httpStatus); } catch { reject(new Error(err || out || "no reply")); } });
    })));
  }

  it("R8 late, repeated and simultaneous deliveries leave one balanced chargeback per accepted loss and none for a win", async () => {
    const state = () => JSON.stringify([...ids.values()].map((p) => [held(p), chargebacks(p)]));
    const before_ = state();
    // Each settled dispute's older opening, and its loss again, under new event ids; first at the 4344 worker…
    for (const tag of ["wonQuiet", "lostQuiet", "lostStale", "openLost", "plainLost", "plainCrash"]) await ok(f.current(report(tag, "needs_response", 1)), "stale");
    for (const tag of ["lostQuiet", "lostStale", "lostRepeat"]) await ok(f.current(report(tag, "lost", 10)), "stale");
    // …and at the previous one, which is fenced out again and leaves the event to be retried.
    for (const [tag, s] of [["wonQuiet", "needs_response"], ["wonQuiet", "lost"], ["lostQuiet", "won"], ["plainOpen", "lost"]] as const) {
      const r = report(tag, s, 14);
      assert.deepEqual(await f.previous(r), { httpStatus: 503, outcome: null }, `${tag} ${s}`);
    }
    assert.equal(state(), before_);

    // One open dispute is lost: the same event twice, and a second event with the same facts, all at once.
    const loss = report("openQuiet", "lost", 20);
    const replies = await race(["current", loss], ["current", loss], ["current", report("openQuiet", "lost", 20)], ["previous", report("openQuiet", "lost", 20)]);
    assert.ok(replies.every((s) => s === 200 || s === 503), JSON.stringify(replies));
    await f.current(loss);
    assert.deepEqual(recovered("openQuiet"), ["reversed", "lost", null, 1]);
    // A win at the 4344 worker against a loss at the previous one: the win stands, or the loss is held; nothing is booked.
    await race(["current", report("plainOpen", "won", 20)], ["previous", report("plainOpen", "lost", 20)]);
    const p = held(id("plainOpen"));
    assert.equal(p.disputes[ref("plainOpen")]!.accepted!.state, "won");
    for (const tag of ["wonQuiet", "wonStale", "openWon", "plainOpen"]) assert.deepEqual(chargebacks(id(tag)), [], tag);
    for (const payment of ids.values()) for (const c of chargebacks(payment)) assert.deepEqual([c.entries, c.sum], [2, 0]);
    assert.equal(scalar(`SELECT count(*) FROM (SELECT idempotency_key FROM public.payment_transactions WHERE scope='rab_payments' GROUP BY 1 HAVING count(*)>1) d`), "0");
  });

  it("R9 a person settles what was held, each in one statement, and the release step passes", async () => {
    const settle = (tag: string, state: string, disputes: Record<string, unknown>) => {
      const r = psql(`UPDATE public.rent_buddy_booking_payments SET state='${state}', disputes='${JSON.stringify(disputes)}', updated_at=clock_timestamp() WHERE id='${id(tag)}';`);
      assert.equal(r.status, 0, `${tag}: ${r.stderr}`);
    };
    const accepted = (tag: string, over: Record<string, unknown> = {}, r = ref(tag)) => {
      const d = held(id(tag)).disputes;
      return { ...d, [r]: { accepted: { ...(d[r]?.accepted ?? d[r]?.reconcile), reason: undefined, ...over }, reconcile: null } };
    };
    // The provider says the win stands.
    settle("wonStale", "succeeded", accepted("wonStale"));
    settle("openWon", "succeeded", accepted("openWon", { state: "won", updatedAt: at(12) }));
    // The provider says the loss stands.
    settle("lostWon", "reversed", accepted("lostWon"));
    settle("plainLostWon", "reversed", accepted("plainLostWon"));
    settle("wonLost", "reversed", accepted("wonLost", { state: "lost", updatedAt: at(12) }));
    // A win whose chargeback the previous worker booked: the journal's own reversal corrects it, then the win is settled.
    const tx = rows<{ id: string; currency: string; amount: number; cause_kind: never; cause_id: string; subject_kind: never; subject_id: string; version: string }>(
      `SELECT id, currency, original_amount_minor AS amount, cause_kind, cause_id, subject_kind, subject_id, attribution_version AS version
         FROM public.payment_transactions WHERE idempotency_key='rabpay:${id("heldLost")}:dispute:${ref("heldLost")}:lost'`)[0]!;
    const entries = rows<{ accountId: string; amountMinor: number; entryReason: never }>(`SELECT account_id AS "accountId", -amount_minor AS "amountMinor", entry_reason AS "entryReason" FROM public.payment_ledger_entries WHERE transaction_id='${tx.id}'`);
    const corrected = await postPaymentTransaction(f.client, {
      scope: "rab_payments", idempotencyKey: `fixture:${RUN}:correction`, kind: "reversal", currency: tx.currency, originalCurrency: tx.currency, originalAmountMinor: tx.amount, reversesTransactionId: tx.id,
      attribution: { causeKind: tx.cause_kind, causeId: tx.cause_id, subjectKind: tx.subject_kind, subjectId: tx.subject_id, beneficiaryAccountId: entries.find((e) => e.amountMinor > 0)!.accountId, attributionVersion: tx.version },
      occurredAt: at(30), entries,
    });
    assert.ok(corrected.ok, JSON.stringify(corrected));
    settle("heldLost", "succeeded", accepted("heldLost"));
    const left = findings();
    assert.deepEqual(Object.keys(left), left["plainOpen"] ? ["lostTwice", "plainOpen"] : ["lostTwice"]);
    if (left["plainOpen"]) settle("plainOpen", "succeeded", accepted("plainOpen"));
    assert.match(psql("SELECT public.rab_require_settled_disputes();").stderr, /booking_without_loss=1, exceeds_charge=1/);
    // Two losses that together exceed one charge stay an open policy question; a later replay keeps them held.
    exec("SELECT public.rab_replay_dispute_evidence();");
    assert.deepEqual(findings(), { lostTwice: ["booking_without_loss dp_second", "exceeds_charge dp_second"] });
    const d = held(id("lostTwice")).disputes;
    settle("lostTwice", "reversed", { ...d, dp_second: { accepted: { state: "lost", amountMinor: 3000, currency: "USD", updatedAt: at(12) }, reconcile: null } });
    assert.equal(psql("SELECT public.rab_require_settled_disputes();").status, 0, "nothing is left to settle");
    const last = payments();
    exec("SELECT public.rab_replay_dispute_evidence();");
    assert.equal(payments(), last, "and the replay keeps what a person settled, the corrected chargeback included");
  });

  it("R10 no client role reads or writes the evidence; the service role cannot run the owner's functions or pass the fence", () => {
    const as = (role: string, sql: string) => psql(`SET ROLE ${role}; ${sql}`).stderr;
    for (const role of ["anon", "authenticated"]) {
      assert.match(as(role, "SELECT disputes FROM public.rent_buddy_booking_payments;"), /permission denied/);
      assert.match(as(role, "UPDATE public.rent_buddy_booking_payments SET disputes='{}';"), /permission denied/);
      assert.match(as(role, "SELECT public.rab_dispute_state_ok('disputed','{}');"), /permission denied/);
    }
    for (const role of ["anon", "authenticated", "service_role"]) {
      for (const fn of ["rab_replay_dispute_evidence", "rab_dispute_findings", "rab_booked_losses", "rab_require_settled_disputes"]) assert.match(as(role, `SELECT public.${fn}();`), /permission denied/, `${role} ${fn}`);
    }
    assert.match(as("service_role", `UPDATE public.rent_buddy_booking_payments SET state='succeeded' WHERE id='${id("lostQuiet")}';`), /rbbp_dispute_fence/);
    assert.match(as("service_role", "ALTER TABLE public.rent_buddy_booking_payments DISABLE TRIGGER rbbp_dispute_fence;"), /must be owner|permission denied/);
  });
  it("R7 4344 installed while the previous worker is mid-delivery: no later step takes effect, no booked loss is missed", async () => {
    const down = () => assert.equal(apply(DOWN).status, 0);
    const up = () => { const r = apply(UP); assert.equal(r.status, 0, r.stderr); };
    const payment = async (tag: string) => { const r = await f.store.findPaymentByIntent(PROVIDER, `pi_${tag}_${RUN}`); assert.ok(r.ok && r.value); return r; };
    // Installed after it read the payment, before it books the chargeback.
    down();
    const read = report("midRead", "lost", 12);
    assert.equal((await f.previous(read, { findPaymentByIntent: async () => { const r = await payment("midRead"); up(); return r; } })).httpStatus, 503);
    assert.deepEqual(recovered("midRead"), ["succeeded", null, null, 0]);
    // Installed after it booked the chargeback, before it moves the state: the replay accepts the loss.
    down();
    const booked = report("midBooked", "lost", 12);
    assert.equal((await f.previous(booked, { updatePayment: async (p, patch) => { up(); return f.store.updatePayment(p, patch); } })).httpStatus, 503);
    assert.deepEqual(recovered("midBooked"), ["reversed", "lost", null, 1]);
    // Installed after it read a won payment, before it applies that dispute's older opening.
    down();
    const opening = report("midOpening", "needs_response", 2);
    assert.equal((await f.previous(opening, { findPaymentByIntent: async () => { const r = await payment("midOpening"); up(); return r; } })).httpStatus, 503);
    assert.deepEqual(recovered("midOpening"), ["succeeded", "won", null, 0]);
    // Installing: the replay has read the journal and the fence is not there yet. A posting waits for the commit, then is refused.
    down();
    const before_ = await payment("midInstall");
    const replayed = "SELECT public.rab_replay_dispute_evidence();\n";
    assert.equal(UP.split(replayed).length, 2);
    const installing = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", urlFor(CLONE)], { stdio: ["pipe", "ignore", "pipe"] });
    const installed_ = new Promise<number | null>((done) => installing.on("close", done));
    installing.stdin.end(UP.replace(replayed, `${replayed}SELECT pg_sleep(2);\n`));
    const paused = () => scalar("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'") === "1";
    for (let i = 0; !paused(); i++) { assert.ok(i < 200, "the install reached its pause"); await new Promise((r) => setTimeout(r, 25)); }
    const during = report("midInstall", "lost", 12);
    assert.equal((await f.previous(during, { findPaymentByIntent: async () => before_ })).httpStatus, 503);
    assert.equal(await installed_, 0);
    assert.deepEqual(recovered("midInstall"), ["succeeded", null, null, 0]);
    assert.equal(catalog(), installed);
    recordReceipt();
    // Each delivery the provider retries is then decided once by the 4344 worker.
    for (const [r, outcome] of [[read, "applied"], [booked, "stale"], [during, "applied"], [opening, "stale"]] as const) await ok(f.current(r), outcome);
    for (const tag of ["midRead", "midBooked", "midInstall"]) assert.deepEqual(recovered(tag), ["reversed", "lost", null, 1], tag);
    assert.deepEqual(recovered("midOpening"), ["succeeded", "won", null, 0]);
  });
});
