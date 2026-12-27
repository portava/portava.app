/**
 * The way back of the event admission files on the whole chain, down to 3906, and their return through the planner
 * (roadmap 338). rollbackOrderGuards.db.test.ts reverses 4356 to 4418 and stops above 4337.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { MIGRATIONS_DIR, checksumOf, listMigrationFiles, runPlan } from "../../../../../scripts/src/apply-migrations.ts";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { rollback } from "./proposalFixtures.ts";

const STACK = [3906, 4337, 4356, 4357, 4358, 4359, 4364, 4418];
const PAUSED = "SET rumazi.event_writers_paused = 'on';\n";
const CATALOG = fileURLToPath(new URL("../../../../../docs/qualification/migration-crosswalk-dec18/catalog.sql", import.meta.url));
const fileOf = (n: number) => listMigrationFiles(MIGRATIONS_DIR).find((f) => f.startsWith(`${n}_`))!;
const text = (file: string) => readFileSync(join(MIGRATIONS_DIR, file), "utf8");

describe("3906 and everything above it: back and again", { skip: !HAVE_DB }, () => {
  let w: World, event: string;
  const host = randomUUID(), guest = randomUUID(), holder = randomUUID(), next = randomUUID();
  before(async () => {
    w = await bookingOwnerWorld("event_return");
    for (const id of [host, guest, holder, next]) {
      await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
      await w.root.all("INSERT INTO public.profiles(id,handle,name) VALUES ($1,$2,'Fixture') ON CONFLICT(id) DO NOTHING", [id, `evr_${id.slice(0, 8)}`]);
    }
    // The replayed chain has no receipts. The planner of a target wrote one for each file.
    for (const n of STACK) await w.root.all(`INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,$2,'ci')
      ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum,applied_by='ci'`, [fileOf(n), checksumOf(text(fileOf(n)))]);
    event = await scene();
  });
  after(async () => { await w?.close(); });

  /** Two seats: one taken, one offered, and somebody waiting. Earlier state, so it is written without the triggers. */
  async function scene() {
    await w.root.all("SET session_replication_role=replica");
    const id = await w.root.one<string>("INSERT INTO public.events(host_id,title,state,max_attendees) VALUES ($1,'Rehearsal','waitlist',2) RETURNING id", [host]);
    await w.root.all("INSERT INTO public.event_rsvps(event_id,user_id,status) VALUES ($1,$2,'going')", [id, guest]);
    await w.root.all("INSERT INTO public.event_waitlist(event_id,user_id,position,offer_expires_at) VALUES ($1,$2,1,now()+interval '1 day'),($1,$3,2,NULL)", [id, holder, next]);
    await w.root.all("INSERT INTO public.event_attendee_states(event_id,user_id,confirmed_by,confirmed_at) VALUES ($1,$2,$3,now())", [id, guest, host]);
    await w.root.all("RESET session_replication_role");
    return id;
  }
  const history = () => Promise.all(["event_rsvps", "event_waitlist", "event_attendee_states"].map((t) => w.root.all(`SELECT to_jsonb(t) kept FROM public.${t} t WHERE event_id=$1 ORDER BY user_id`, [event])));
  const receipts = () => w.root.all("SELECT filename,checksum FROM public.schema_migration_ledger ORDER BY filename");
  const catalog = () => {
    const r = spawnSync("psql", ["-X", "-q", "-At", "-v", "full=true", "-f", CATALOG, w.url], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split("\n");
  };
  const same = (was: string[]) => {
    const now = catalog(), old = new Set(was), at = new Set(now);
    assert.deepEqual([was.filter((l) => !at.has(l)).slice(0, 5), now.filter((l) => !old.has(l)).slice(0, 5)], [[], []]);
    assert.equal(now.length, was.length);
  };
  const installed = () => w.root.one("SELECT to_regprocedure('public.claim_waitlist_seat(uuid,uuid,timestamptz)') IS NOT NULL AND to_regprocedure('public.accept_waitlist_seat(uuid,uuid)') IS NOT NULL");
  const refuses = async (sql: string, why: RegExp) => { await assert.rejects(w.script(sql), why); await w.script("ROLLBACK"); };
  async function again(ids: number[]) {
    const done = await runPlan(ids.map(fileOf), text, async (_file, statement) => { await w.script(statement); }, { appliedBy: "ci", notes: "event rehearsal" });
    assert.deepEqual(done.map((d) => [d.filename, d.status]), ids.map((n) => [fileOf(n), "applied"]), JSON.stringify(done));
  }
  /** The reviewed owners on a new event: the holder takes the last seat, and there is none left to offer. */
  async function works() {
    const id = await scene(), api = await w.session();
    assert.equal(await api.rpc("claim_waitlist_seat", { p_event_id: id, p_user_id: next, p_offer_expires_at: new Date(Date.now() + 86_400_000).toISOString() }), "no_seat");
    assert.equal(await api.rpc("accept_waitlist_seat", { p_event_id: id, p_user_id: holder }), "seated");
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.event_rsvps WHERE event_id=$1 AND status='going'", [id]), 2);
    await api.end();
  }

  it("3906 alone comes off and goes back; the guards of 4337 keep the last seat meanwhile", async () => {
    await works();
    const was = catalog(), rows = await history(), ledger = await receipts();
    await w.script(rollback(3906));
    assert.equal(await installed(), false);
    assert.deepEqual(await history(), rows);
    assert.deepEqual(await receipts(), ledger.filter((r: any) => r.filename !== fileOf(3906)));
    // Without 3906 the server writes the offer itself, and 4337 refuses it.
    const api = await w.session();
    await assert.rejects(api.all("UPDATE public.event_waitlist SET offer_expires_at=now()+interval '1 day' WHERE event_id=$1 AND user_id=$2", [event, next]), /Seat unavailable/);
    await again([3906]);
    assert.deepEqual([await history(), await receipts()], [rows, ledger]);
    same(was);
    await works();
  });

  it("all eight come off in reverse and return in order: rows, receipts and catalog are the same, and the seat still has one taker", async () => {
    const was = catalog(), rows = await history(), ledger = await receipts();
    await refuses(rollback(4337), /Pause event writers/);
    await refuses(PAUSED + rollback(4337), /Roll back 4364 and 4359 through 4356/);
    for (const n of [...STACK].reverse()) {
      await w.script(PAUSED + rollback(n));
      assert.deepEqual(await history(), rows, `after reversing ${n}`);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename=$1", [fileOf(n)]), 0, `the receipt of ${n}`);
    }
    assert.equal(await installed(), false);
    await again(STACK);
    assert.deepEqual([await history(), await receipts()], [rows, ledger]);
    same(was);
    await works();
  });
});
