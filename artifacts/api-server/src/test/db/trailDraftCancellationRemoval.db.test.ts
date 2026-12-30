/**
 * A database that has the 4395 of 19 December (commit 874efd6442) gets the one of this tree: the draft is taken off with
 * the rollback of its own commit, and the present file goes on. docs/qualification/rc-capture-withdrawal/DRAIN.md tells
 * the result in "If the target has the draft of 19 December".
 *
 * Both files of that commit are kept beside this one, byte for byte, because a checkout in CI may not have the commit.
 * The start is the schema through 4394. The shared harness has every migration, so there the later ones come off first,
 * and so does what the present rollback of 4395 keeps; rc-capture-withdrawal.yml runs this on a chain that stops there.
 *
 * Payments are made by the real commands, with the local processor. The processes are of this tree: nobody kept one of
 * that commit. `REAL` reads the receipts, as a deployed process does. Without it a process does not ask for them, and
 * so stands for one of the time. Synthetic people, minor units.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

import { buildApplyStatement, checksumOf, classifyMigration, planApply } from "../../../../../scripts/src/apply-migrations.ts";
import { migrationContracts } from "../../lib/capability/v2MigrationContracts.ts";
import { currentDatabaseUrl, exec, HAVE_DB, psql, rows, scalar, useDatabase } from "./localDb.ts";
import { paidChangeWorld, WorkerGone, type Person, type World } from "./paidChangeWorld.ts";
import { fixture, migration, noticesOff, rollback } from "./proposalFixtures.ts";
import { approvedPayment, heldPayment, payment, type Payment } from "./withdrawalSchedules.ts";
import { everyStep } from "../helpers/endOfSuite.ts";

type Worker = Awaited<ReturnType<World["worker"]>>;
const DOCS = new URL("../../../../../docs/qualification/rc-capture-withdrawal/", import.meta.url), MIGRATIONS = new URL("../../migrations/", import.meta.url);
const page = readFileSync(new URL("DRAIN.md", DOCS), "utf8"), PREFLIGHT = readFileSync(new URL("preflight.sql", DOCS), "utf8");
const FILE = "4395_trail_payment_cancellation.sql", REAL = { PAID_CHANGE_LEDGER: "1" };
const DRAFT = HAVE_DB ? fixture("trailPaymentCancellationDraft") : "", DRAFT_OFF = HAVE_DB ? fixture("trailPaymentCancellationDraftRollback") : "", TODAY = migration(4395);
const DRAFT_SUM = "4548f1d1db2dd2244cc39663c0cddcee422f1cdd0844b5737aa9c69e2652a4c4";
const DRAFT_OFF_SUM = "11b755839fa0e1b622edd6fa88edb7d8a88690ac3327e9a4251e5edb0d94fa1b";
/** Whether a function (with its arguments) or a table is there. */
const has = (what: string) => scalar(`SELECT ${what.includes("(") ? "to_regprocedure" : "to_regclass"}('public.${what}')`) !== null;

/** As `db:apply-migrations` does it: the file and its receipt in one transaction. */
function apply(filename: string, sql: string) {
  const c = classifyMigration(sql, filename) as { kind: string; body: string; postconditions?: string };
  assert.notEqual(c.kind, "refuse", filename);
  exec(buildApplyStatement({ filename, body: c.body, checksum: checksumOf(sql), appliedBy: "ci", notes: "synthetic" }));
  if (c.postconditions) exec(c.postconditions);
}
const install = (n: number) => apply(readdirSync(MIGRATIONS).find((f) => f.startsWith(`${n}_`))!, migration(n));
const receipt = () => scalar(`SELECT checksum FROM public.schema_migration_ledger WHERE filename='${FILE}'`);
/** The whole schema as pg_dump writes it. */
const schema = (url: string) => execFileSync("pg_dump", ["--schema-only", url], { encoding: "utf8", maxBuffer: 1 << 28 }).replace(/^\\(un)?restrict .*$/gm, "");
/** Every table of the schema with its number of rows and a digest of every value. The receipts are compared by themselves, and `asked_at` of an older refund is the time of the installation. */
const contents = () => exec(`SELECT format('SELECT %L||'' ''||count(*)||'' ''||coalesce(md5(string_agg(r,E''\\n'' ORDER BY r)),'''') FROM (SELECT (to_jsonb(t)-''asked_at'')::text AS r FROM %s t) x', oid::regclass, oid::regclass)
  FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') AND NOT relispartition AND relname<>'schema_migration_ledger' ORDER BY relname \\gexec`);
const receipts = () => rows("SELECT filename,checksum,applied_by,notes FROM public.schema_migration_ledger ORDER BY filename");
const PAYMENT_TABLES = ["trail_fare_instructions", "trail_fare_bookings", "trail_fare_intent_links", "trail_fare_observations", "trail_fare_credit_requests", "trail_fare_disputes", "trail_posted_fare_movements", "payment_transactions", "payment_ledger_entries"];
/** What is on record about payments, with only the columns that `like` had. */
const onRecord = (like?: Record<string, any[]>) => Object.fromEntries(PAYMENT_TABLES.map((t) => {
  const known = like?.[t]?.[0], all = rows<{ r: Record<string, unknown> }>(`SELECT to_jsonb(x) AS r FROM public.${t} x ORDER BY to_jsonb(x)::text`).map((x) => x.r);
  return [t, (known ? all.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k in known))) : all).map((r) => JSON.stringify(r, Object.keys(r).sort())).sort().map((r) => JSON.parse(r))];
}));
const undoDraft = () => psql(DRAFT_OFF);
const refusedBy = (r: { status: number; stderr: string }, why: RegExp) => { assert.notEqual(r.status, 0); assert.match(r.stderr, why); };

describe("the 4395 of 19 December comes off and the present one goes on", { skip: !HAVE_DB }, () => {
  let w: World, then: Worker, now: Worker, made = 0;
  let allowed: Payment, waiting: Payment, taken: Payment, back: Payment, both: { booking: Payment["booking"]; ids: Record<"ana" | "ben", string> };
  let own = "", never: Awaited<ReturnType<World["copy"]>>, idle: typeof never, late: typeof never;
  const title = () => `Draft ${++made}`;
  const shared = async () => {
    const day = await w.day(title(), { currency: "USD", hour: 1, budget: 5000, crew: ["ana", "ben"], trip: await w.newTrip() });
    const booking = await day.offer({ shares: { ana: 600, ben: 600 } });
    await booking.share(); await booking.agree(); booking.confirm(`draft-${made}`);
    return { booking, ids: { ana: await w.hold(then, booking, "ana"), ben: await w.hold(then, booking, "ben") } };
  };
  const decide = (by: Worker, who: Person, p: { booking: Payment["booking"] }, body: Record<string, unknown>) =>
    by.call("http", w.id[who], "POST", `/trips/${p.booking.locator.trip}/plan/whole-trails/${p.booking.request}/fare-payments`, body) as Promise<{ status: number; body: any }>;
  const of = (id: string) => rows<Record<string, any>>(`SELECT * FROM public.trail_fare_instructions WHERE id='${id}'`)[0]!;
  const open = async (by: Worker) => (await by.call("open")).payments.map((p: { instruction: string }) => p.instruction);
  const preflight = () => { const r = psql(PREFLIGHT); return { status: r.status, stderr: r.stdout + r.stderr }; };

  before(async () => {
    assert.deepEqual([checksumOf(DRAFT), checksumOf(DRAFT_OFF)], [DRAFT_SUM, DRAFT_OFF_SUM], "the files of 874efd6442, byte for byte");
    w = await paidChangeWorld(); own = currentDatabaseUrl();
    if (has("trail_fare_due_releases(integer,uuid)")) {
      for (const n of [4411, 4403, 4441, 4440, 4395]) exec(n === 4441 ? noticesOff() : rollback(n));
      const kept = [...TODAY.matchAll(/^ {2}ADD COLUMN IF NOT EXISTS (\w+)/gm)].map((m) => m[1]!);
      assert.equal(kept.length, 26);
      exec(`DROP TRIGGER refuse_refund_after_operator ON public.trail_fare_credit_requests; DROP FUNCTION public.trail_fare_refuse_refund_after_operator(); DROP TABLE public.trail_fare_outside_returns;`
        + ["instructions", "credit_requests"].map((t) => `ALTER TABLE public.trail_fare_${t} ${kept.map((c) => `DROP COLUMN IF EXISTS ${c}`).join(", ")};`).join("\n"));
    }
    for (const [file, checksum] of migrationContracts) if (file !== FILE) await w.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by,notes) VALUES($1,$2,'ci','synthetic') ON CONFLICT(filename) DO UPDATE SET checksum=EXCLUDED.checksum", [file, checksum]);
    assert.equal(receipt(), null, "no 4395 yet");

    then = await w.worker();
    allowed = await approvedPayment(w, then, title());
    waiting = await heldPayment(w, then, title());
    [taken, back] = [await heldPayment(w, then, title()), await heldPayment(w, then, title())];
    for (const p of [taken, back]) assert.deepEqual(await p.act("capture", then), { state: "captured" });
    await w.deliver(then);
    await w.refund(then, back.booking, "ben", back.instruction, 500);
    both = await shared();
    await then.stop();
    [never, idle, late] = [await w.copy("never"), await w.copy("idle"), await w.copy("late")];
  });
  after(() => everyStep(...[never, idle, late].map((c) => () => c?.drop()), () => w?.close()));

  it("a database where the draft was only installed ends as one that never had it: schema, receipts and every row", () => {
    useDatabase(idle.url);
    const start = { schema: schema(idle.url), rows: onRecord() };
    assert.deepEqual(start.rows["trail_fare_instructions"]!.length, 6, "a permission, three holds, a charge and a charge with 5.00 refunded");
    apply(FILE, DRAFT);
    assert.equal(receipt(), DRAFT_SUM);

    // What refuses while it is there, and changes nothing.
    const drafted = { schema: schema(idle.url), rows: contents() };
    assert.throws(() => install(4395), /PRECONDITION FAILED \(4395\): payment cancellation is already installed/);
    refusedBy(psql(rollback(4395)), /relation "public\.trail_fare_outside_returns" does not exist/);
    refusedBy(preflight(), /POSTCONDITION FAILED \(4385\): public\.trail_fare_instruction_internal\(uuid,uuid,uuid,text,jsonb\) is not the reviewed definition/);
    const ledger = rows<any>("SELECT filename,checksum,applied_by FROM public.schema_migration_ledger");
    assert.deepEqual(planApply([{ filename: FILE, sql: TODAY }], ledger).drifted, [{ filename: FILE, ledger: DRAFT_SUM, disk: checksumOf(TODAY) }], "the applier stops the whole run");
    assert.deepEqual({ schema: schema(idle.url), rows: contents() }, drafted);

    // Off again. Nine columns stay, and nothing else does. No payment stands in the way.
    const off = undoDraft();
    assert.equal(off.status, 0, off.stderr);
    assert.equal(receipt(), null);
    const columns = [...DRAFT.matchAll(/^ {2}ADD COLUMN IF NOT EXISTS (\w+)/gm)].map((m) => m[1]!), left = schema(idle.url).split("\n"), first = new Set(start.schema.split("\n"));
    const extra = left.filter((l) => l.trim() && !first.has(l)).filter((l) => !l.startsWith("--"));
    assert.deepEqual(extra.filter((l) => !l.startsWith("COMMENT ON COLUMN public.trail_fare_instructions.")).map((l) => l.trim().split(" ")[0]), columns, "the columns of the draft");
    assert.equal(columns.length, 9);
    assert.equal(extra.length, 9 + 5, "and five comments on them");
    assert.deepEqual(onRecord(start.rows), start.rows, "every payment is as it was");

    install(4395);
    const cameFromDraft = { schema: schema(idle.url), rows: contents(), receipts: receipts() };
    useDatabase(never.url);
    install(4395);
    assert.deepEqual(cameFromDraft.receipts, receipts());
    assert.deepEqual(cameFromDraft.rows, contents());
    assert.ok(cameFromDraft.rows.length > 100 && cameFromDraft.rows.some((r) => /^trail_fare_instructions 6 /.test(r)), "the comparison saw the payments");
    assert.equal(cameFromDraft.schema, schema(never.url));
    // The control: one value and one comment are enough to be seen.
    exec("UPDATE public.trail_fare_instructions SET operator_case='control' WHERE id=(SELECT min(id::text)::uuid FROM public.trail_fare_instructions)");
    assert.equal(contents().filter((r, i) => r !== cameFromDraft.rows[i]).length, 1);
    const same = schema(never.url);
    exec("COMMENT ON COLUMN public.trail_fare_instructions.operator_case IS 'control'");
    assert.notEqual(schema(never.url), same);
    exec("COMMENT ON COLUMN public.trail_fare_instructions.operator_case IS 'The operator''s opaque case reference. Never a name, a message or card details.'");
    assert.equal(schema(never.url), same);
  });

  it("payments that move while the draft is there: its rollback waits for them, and the present file takes over what is left", async () => {
    useDatabase(own);
    // Before the draft: a charge whose answer was lost, and two withdrawals in the review that left the hold.
    then = await w.worker();
    const taking = await heldPayment(w, then, title()), given = await heldPayment(w, then, title()), left = await heldPayment(w, then, title()), split = await shared();
    const state = async (p: Payment) => (await w.standing(p.instruction))!.state;
    w.loseReply("capturePaymentIntent", "after");
    await assert.rejects(taking.act("capture", then), WorkerGone);
    then = await w.worker();
    for (const p of [given, left]) {
      assert.equal((await p.ask("withdraw_payment", then)).confirmed, true);
      assert.deepEqual([of(p.instruction)["withdrawn_at"], await state(p)], [null, "requires_capture"]);
    }
    apply(FILE, DRAFT);
    for (const p of [given, left]) assert.ok(of(p.instruction)["withdrawn_at"], "the draft ends that permission when it is installed");

    // A process of this tree reads the receipt of another file. It opens and takes nothing, and its sweep releases nothing.
    now = await w.worker(undefined, REAL);
    for (const [p, action] of [[allowed, "place_hold"], [waiting, "capture"]] as const) assert.equal((await decide(now, "ben", p, { action, instruction: p.instruction })).status, 503, action);
    await now.call("tick");
    assert.deepEqual([await state(given), await state(left)], ["requires_capture", "requires_capture"]);

    // The payers go on with the draft: one asks to cancel a charge that never left, and one share is taken while the other is withdrawn.
    const asked = await heldPayment(w, then, title());
    w.loseReply("capturePaymentIntent", "before");
    await assert.rejects(asked.act("capture", then), WorkerGone);
    then = await w.worker();
    assert.equal((await decide(then, "ben", asked, { action: "request_cancel", instruction: asked.instruction })).status, 200);
    assert.deepEqual((await decide(then, "ana", split, { action: "capture", instruction: split.ids.ana })).body, { state: "captured" });
    assert.equal((await payment(w, split.booking, split.ids.ben, split.booking.locator.trip).ask("fare withdraw", then)).confirmed, true, "the draft has no pause for this");

    const before = { schema: schema(own), rows: contents() };
    refusedBy(undoDraft(), /4395 rollback: Unresolved Trail fare captures: 1 payment\(s\) may have a capture on its way/);
    assert.deepEqual({ schema: schema(own), rows: contents() }, before, "a refusal changes nothing");
    await w.deliver(now);
    const held = (n: number) => refusedBy(undoDraft(), new RegExp(`4395 rollback: Unreleased Trail fare holds: ${n} payment\\(s\\) whose permission ended have no outcome on record`));
    held(2);
    // The carrier's word ends a hold with a process of this tree. The sweep needs one that knows the draft.
    assert.deepEqual(await given.release(now), { state: "canceled" });
    held(1);
    await then.call("tick");
    assert.equal(await state(left), "canceled");
    await then.stop(); await now.stop();

    const marks = (id: string) => { const g = of(id); return [g["withdrawn_at"], g["cancel_requested_at"], g["release_tried_at"], g["release_tries"], g["carrier_terms"], g["carrier_until"]]; };
    const ids = [allowed, waiting, taken, back, taking, given, left, asked].map((p) => p.instruction).concat(Object.values(both.ids), Object.values(split.ids));
    const settled = onRecord(), said = ids.map(marks);
    assert.ok(of(asked.instruction)["cancel_requested_at"]);
    const off = undoDraft();
    assert.equal(off.status, 0, off.stderr);
    assert.deepEqual(onRecord(), settled, "its rollback leaves every payment and every mark");
    install(4395);
    assert.deepEqual([onRecord(settled), ids.map(marks)], [settled, said], "and so does the present file");
    assert.equal(schema(own), schema(never.url), "the same schema as without the draft");

    // The present rules find what the draft let happen: a share was taken, and the other one is gone.
    now = await w.worker(undefined, REAL);
    assert.deepEqual(await open(now), [split.ids.ana]);
    refusedBy(preflight(), /Not ready: 1 payment\(s\) were taken and wait to be settled/);
    split.booking.credit("draft-split", "ana", 600);
    const row = (await now.call("history", w.id.ana, split.booking.locator.trip)).find((r: { id: string }) => r.id === split.ids.ana);
    assert.equal((await decide(now, "ana", split, { action: "request_refund", instruction: split.ids.ana, token: row.refund_offer.token })).status, 200);

    // Everybody else goes on where they were.
    assert.deepEqual((await decide(now, "ben", waiting, { action: "capture", instruction: waiting.instruction })).body, { state: "captured" });
    for (const action of ["place_hold", "capture"]) assert.equal((await decide(now, "ben", allowed, { action, instruction: allowed.instruction })).status, 200, action);
    for (const who of ["ana", "ben"] as const) assert.deepEqual((await decide(now, who, both, { action: "capture", instruction: both.ids[who] })).body, { state: "captured" });
    await w.deliver(now); await now.call("tick"); await w.deliver(now);
    assert.deepEqual(await open(now), []);
    const kept = { "ana USD": 600, "ben USD": 1200 * 4 + 1200 - 500 + 600 };
    assert.deepEqual(await w.balances(), kept, "taken, back, taking, waiting and allowed, and both shares; nothing for the ones that ended");
    const atProcessor = Object.fromEntries(Object.entries(await w.processed()).map(([k, v]) => [k, v.captured - v.refunded]));
    assert.deepEqual(atProcessor, kept, "the processor says the same");
    assert.equal(preflight().status, 0, preflight().stderr);
    assert.deepEqual(await now.call("bridge"), { unmodelled: [], failed: [] });
    await now.stop();
  });

  it("the rollback of the draft does not ask for 4403: above it, the question before an account deletion fails until 4395 is back", () => {
    useDatabase(late.url);
    apply(FILE, DRAFT);
    if (!has("identity_copies_unconfirmed")) for (const n of [4396, 4397, 4399, 4400, 4402]) install(n);
    install(4403);
    const question = "SELECT public.account_trail_payment_open('00000000-0000-4000-8000-000000000001')";
    assert.equal(scalar(question), "f");
    const off = undoDraft();
    assert.equal(off.status, 0, "it goes through, which the present rollback refuses");
    refusedBy(psql(question), /function public\.trail_fare_settled\(uuid\) does not exist/);
    install(4395);
    assert.equal(scalar(question), "f");
  });

  it("DRAIN.md says what was rehearsed here", () => {
    for (const said of [DRAFT_SUM, DRAFT_OFF_SUM, "trailDraftCancellationRemoval.db.test.ts"]) assert.ok(page.includes(said), said);
  });
});
