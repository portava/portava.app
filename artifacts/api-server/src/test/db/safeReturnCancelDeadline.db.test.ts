/**
 * 4505: from its end on a running timer cannot be cancelled, also not by a request that was sent before the end and had
 * to wait for the row. The server compares the end with its own clock when it writes the request, and PostgreSQL compares
 * again only when the row has changed. So the last word is a trigger that reads the clock after the lock.
 *
 * Nobody has approved 4505, so it is in no chain. The suite installs it in a throwaway clone, and takes it off for the control.
 */
import { after, afterEach, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

import { HAVE_DB, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type Session, type World } from "./bookingOwnerWorld.ts";
import { held as unapproved, heldRollback } from "./proposalFixtures.ts";
import { lit, makeBridge } from "./postgrestSqlBridge.ts";
import { checksumOf } from "../../../../../scripts/src/apply-migrations.ts";
import { cancelSession, confirmSafe, extendTimer, markMissed, startSession } from "../../services/safeReturn/SafeReturnService.ts";

const LAYER = unapproved(4505), UNDO = heldRollback(4505), FILE = "4505_safe_return_cancel_deadline.sql";
const RECEIPT = `SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename='${FILE}'`;
const GUARD = "SELECT to_regprocedure('public.guard_safe_return_cancellation()') IS NOT NULL";

describe("4505: no cancel after the end of a Safe Return timer", { skip: !HAVE_DB }, () => {
  let w: World;
  const record = (checksum: string) => w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ($1,$2,'manual') ON CONFLICT (filename) DO UPDATE SET checksum=EXCLUDED.checksum", [FILE, checksum]);
  before(async () => { w = await bookingOwnerWorld("cancel_deadline"); await w.script(LAYER); await record(checksumOf(LAYER)); });
  afterEach(async () => { mock.timers.reset(); await w?.sweep(); });
  after(async () => { await w?.close(); });

  /** The service's own client, one request one transaction, on a connection whose waits the suite can see. */
  const clientOn = (s: Session) => makeBridge({
    async request(statements: string[], role: string, claims: Record<string, unknown>): Promise<string> {
      await s.all("BEGIN");
      try {
        await s.client.query(`SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims',${lit(JSON.stringify(claims))},true)`);
        let last: any;
        for (const sql of statements) last = await s.client.query(sql);
        await s.all("COMMIT");
        const r = (Array.isArray(last) ? last.at(-1) : last)?.rows?.[0], v = r ? Object.values(r)[0] : null;
        return typeof v === "string" ? v : JSON.stringify(v ?? null);
      } catch (e) { await s.all("ROLLBACK"); throw e; }
    },
    query: (text: string) => w.root.all(text),
  } as any, { url: "http://safe-return-cancel.invalid", tokens: () => ({}) }).client;

  /** A timer that ends `ends` from now by the clock of the database; null: it has no end. */
  function timer(ends: string | null, status = "active") {
    const user = seedUser("cancel_end");
    const id = scalar(`INSERT INTO public.safe_return_sessions(user_id,status,timer_start_at,timer_end_at)
      VALUES ('${user}','${status}',clock_timestamp()-interval '30 minutes',${ends === null ? "NULL" : `clock_timestamp()+interval '${ends}'`}) RETURNING id`)!;
    return { id, user };
  }
  const row = (id: string) => w.root.one<any>("SELECT to_jsonb(s) FROM public.safe_return_sessions s WHERE id=$1", [id]);
  const events = async (id: string) => (await w.root.all<{ t: string }>("SELECT event_type t FROM public.safe_return_events WHERE session_id=$1 ORDER BY created_at,id", [id])).map((e) => e.t);
  /** The clock of the server stands one millisecond before the end: this request was written in time. */
  const writtenInTime = async (id: string) => mock.timers.enable({ apis: ["Date"], now: Date.parse((await row(id)).timer_end_at) - 1 });

  /** A cancel that is written in time and then waits for the row until the end is past. */
  async function overtaken() {
    const t = timer("1 second");
    const s = await w.session("owner"), held = await w.hold("SELECT id FROM public.safe_return_sessions WHERE id=$1 FOR UPDATE", [t.id]);
    await writtenInTime(t.id);
    const answer = cancelSession(clientOn(s), t.id, t.user);
    await w.waitingOnLock(s.pid);
    await w.root.all("SELECT pg_sleep(greatest(0,extract(epoch FROM timer_end_at-clock_timestamp()))+0.01) FROM public.safe_return_sessions WHERE id=$1", [t.id]);
    await held.release();
    return { ...t, answer: await answer };
  }

  it("CONTROL: without 4505 a cancel that waited past the end is accepted, whatever the server compares", async () => {
    await w.script(UNDO);
    assert.deepEqual([await w.root.one(GUARD), await w.root.one(RECEIPT)], [false, 0], "its rollback takes the guard and the receipt");
    const { id, answer } = await overtaken();
    assert.equal(answer.outcome, "ok");
    const after = await row(id);
    assert.equal(after.status, "cancelled");
    assert.ok(await w.root.one("SELECT clock_timestamp()>=timer_end_at FROM public.safe_return_sessions WHERE id=$1", [id]));
    await w.script(LAYER);
    await record(checksumOf(LAYER));
  });

  it("a cancel that waited past the end changes nothing, and the timer is then missed once", async () => {
    const { id, user, answer } = await overtaken();
    assert.deepEqual(answer, { outcome: "no_match" });
    assert.equal((await row(id)).status, "active");
    assert.deepEqual(await events(id), [], "nothing says that it was cancelled");
    mock.timers.reset();
    const db = clientOn(await w.session("owner"));
    assert.equal((await markMissed(db, id, user)).outcome, "ok");
    assert.equal((await markMissed(db, id, user)).outcome, "no_match");
    assert.deepEqual(await events(id), ["check_in_missed"]);
  });

  it("a server that does not compare at all is refused as well, without an error", async () => {
    const s = await w.session();
    for (const ends of ["-1 minute", "0 seconds"]) {
      const { id } = timer(ends), was = await row(id);
      assert.deepEqual(await s.all("UPDATE public.safe_return_sessions SET status='cancelled',closed_at=now(),updated_at=now() WHERE id=$1 RETURNING id", [id]), []);
      assert.deepEqual(await row(id), was, ends);
    }
    // A new end in the same statement does not help: the stored one counts.
    const { id } = timer("-1 minute");
    await s.all("UPDATE public.safe_return_sessions SET status='cancelled',timer_end_at=now()+interval '1 hour' WHERE id=$1", [id]);
    assert.equal((await row(id)).status, "active");
  });

  it("a timer with time left, without an end or never started is cancelled as before", async () => {
    for (const [ends, status] of [["1 hour", "active"], [null, "active"], ["-1 hour", "pending"], ["1 hour", "pending"]] as const) {
      const { id, user } = timer(ends, status);
      const answer = await cancelSession(clientOn(await w.session("owner")), id, user);
      assert.equal(answer.outcome, "ok", JSON.stringify({ ends, status }));
      assert.equal((await row(id)).status, "cancelled");
      assert.deepEqual(await events(id), ["session_cancelled"]);
    }
  });

  it("\"I'm safe\" and more time stay open after the end", async () => {
    const safe = timer("-1 minute"), longer = timer("-1 minute");
    const db = clientOn(await w.session("owner"));
    assert.equal((await confirmSafe(db, safe.id, safe.user)).outcome, "ok");
    assert.equal((await row(safe.id)).status, "safe");
    assert.equal((await extendTimer(db, longer.id, longer.user, 15)).outcome, "ok");
    assert.equal((await cancelSession(db, longer.id, longer.user)).outcome, "ok", "and with the new end it can be cancelled again");
  });

  it("nobody may call the guard, and it runs with the rights of the writer", async () => {
    assert.deepEqual(await w.root.all(`SELECT r.rolname,has_function_privilege(r.oid,'public.guard_safe_return_cancellation()','EXECUTE') may
      FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role') ORDER BY 1`),
    ["anon", "authenticated", "service_role"].map((rolname) => ({ rolname, may: false })));
    assert.deepEqual(await w.root.all("SELECT prosecdef,proconfig FROM pg_proc WHERE oid='public.guard_safe_return_cancellation()'::regprocedure"),
      [{ prosecdef: false, proconfig: ["search_path=pg_catalog"] }]);
  });

  it("its rollback refuses without the receipt of exactly this file or with another guard, and then changes nothing", async () => {
    const refused = async () => {
      await assert.rejects(w.script(UNDO), /Refusing rollback, expected 4505 receipt or function missing or changed/);
      await w.root.all("ROLLBACK");
      assert.equal(await w.root.one(GUARD), true);
    };
    await record("0".repeat(64));
    await refused();
    await w.root.all("DELETE FROM public.schema_migration_ledger WHERE filename=$1", [FILE]);
    await refused();
    await record(checksumOf(LAYER));
    const text = await w.root.one<string>("SELECT pg_get_functiondef('public.guard_safe_return_cancellation()'::regprocedure)");
    await w.script(text.replace(">=", ">"));
    await refused();
    await w.script(text);

    const { id, user } = timer("-1 minute"), was = await row(id);
    await w.script(UNDO);
    assert.deepEqual([await w.root.one(GUARD), await w.root.one(RECEIPT), await row(id)], [false, 0, was]);
    await w.script(LAYER);
    await writtenInTime(id);
    assert.deepEqual(await cancelSession(clientOn(await w.session("owner")), id, user), { outcome: "no_match" }, "installed again, it guards again");
  });

  /** The rollback on a connection of its own, as an operator runs it, and how it ended. */
  async function undoBeside() {
    await record(checksumOf(LAYER));
    const s = await w.session("owner");
    const end = s.client.query(UNDO).then(() => "ran", async (e) => { await s.all("ROLLBACK"); return String(e.message); });
    await w.waitingOnLock(s.pid);
    return { end, locks: await w.root.all("SELECT mode FROM pg_locks WHERE pid=$1 AND relation='public.safe_return_sessions'::regclass AND granted", [s.pid]) };
  }

  it("its rollback waits for a start that has locked its timer, and the start goes through", async () => {
    await w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('safe_return_enabled',true) ON CONFLICT (flag) DO UPDATE SET enabled=true");
    const { id, user } = timer("1 hour", "pending"), r = await row(id);
    await w.root.all("INSERT INTO public.safe_return_events(session_id,user_id,event_type,metadata) VALUES ($1,$2,'session_created','{\"contactsSaved\":0,\"contactsRequested\":0}')", [id, user]);
    const review = { updatedAt: r.updated_at, timerEndAt: r.timer_end_at, tripId: null, planItemId: null, escalationLevel: r.escalation_level, trustedCircleEnabled: r.trusted_circle_enabled,
      liveShareEnabled: r.live_share_enabled, notifyHostEnabled: r.notify_host_enabled, notifyTripCrewEnabled: r.notify_trip_crew_enabled, contacts: [] };
    // start_reviewed_safe_return locks the timer first and reads the switch last, just before it changes the timer. It stops between the two.
    const held = await w.hold("SELECT flag FROM public.feature_flags WHERE flag='safe_return_enabled' FOR UPDATE"), s = await w.session("owner");
    const started = startSession(clientOn(s), id, user, review, { tripId: null, subgroupId: null });
    await w.waitingOnLock(s.pid);
    const undo = await undoBeside();
    // PostgreSQL looks for a deadlock once, a second after a session begins to wait. Past that the start would be the one it ends.
    await w.root.all("SELECT pg_sleep(1.3)");
    await held.release();
    const answer = await started;
    assert.equal(answer.outcome, "ok", JSON.stringify(answer));
    assert.deepEqual(undo.locks, [], "while it waits it holds nothing that a start could need");
    assert.equal(await undo.end, "ran");
    assert.deepEqual([await w.root.one(GUARD), await w.root.one(RECEIPT), (await row(id)).status], [false, 0, "active"]);
    await w.script(LAYER);
    await record(checksumOf(LAYER));
  });

  it("its rollback gives up after three seconds and has changed nothing", async () => {
    const { id } = timer("1 hour"), busy = await w.hold("SELECT id FROM public.safe_return_sessions WHERE id=$1 FOR UPDATE", [id]);
    const undo = await undoBeside();
    assert.match(await undo.end, /canceling statement due to lock timeout/);
    await busy.release();
    assert.deepEqual([await w.root.one(GUARD), await w.root.one(RECEIPT)], [true, 1]);
  });
});
