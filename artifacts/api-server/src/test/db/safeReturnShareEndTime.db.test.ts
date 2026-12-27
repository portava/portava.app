/**
 * Every location share has an end time: 4450, on top of 0167. This suite takes it off in a throwaway clone, where the
 * control stores an open share without an end, and installs it again. 4451 and 4452 do not need it: the suite takes
 * them off first, because the control stores two shares to one contact, and puts them back in the last case.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Pool, types } from "pg";

import { HAVE_DB, exec, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";
import { lit, makeBridge } from "./postgrestSqlBridge.ts";
import { getRecipientView, startShare } from "../../services/safeReturn/SafeReturnLiveShareService.ts";

types.setTypeParser(1184, (v) => v);

const LAYER = migration(4450), UNDO = rollback(4450);
const CHECKS = `SELECT coalesce(jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(oid),convalidated) ORDER BY conname),'[]') v
  FROM pg_constraint WHERE conrelid='public.safe_return_live_shares'::regclass AND contype='c'`;
const RECEIPT = "SELECT count(*)::int FROM public.schema_migration_ledger WHERE filename='4450_safe_return_share_end_time.sql'";

describe("4450: a location share has an end time", { skip: !HAVE_DB }, () => {
  let w: World, pool: Pool;
  before(async () => {
    w = await bookingOwnerWorld("share_end");
    pool = new Pool({ connectionString: w.url, max: 2 });
    await w.root.all("INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by) VALUES ('4450_safe_return_share_end_time.sql','synthetic','manual') ON CONFLICT (filename) DO NOTHING");
    for (const undo of [rollback(4452), rollback(4451), UNDO]) await w.root.all(undo);
    assert.equal(await w.root.one(RECEIPT), 0, "the rollback takes the receipt back");
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await pool?.end(); await w?.close(); });

  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); };
  function open() {
    const traveler = seedUser("end_traveler"), friend = seedUser("end_friend");
    const session = scalar(`INSERT INTO public.safe_return_sessions(user_id,status,timer_start_at,timer_end_at,live_share_enabled)
      VALUES ('${traveler}','active',now(),now()+interval '2 hours',true) RETURNING id`)!;
    const contact = scalar(`INSERT INTO public.safe_return_contacts(session_id,contact_user_id,contact_name,can_receive_live_location)
      VALUES ('${session}','${friend}','Friend',true) RETURNING id`)!;
    return { traveler, friend, session, contact };
  }
  const share = (s: ReturnType<typeof open>, ends: string, status = "active") => scalar(`INSERT INTO public.safe_return_live_shares(session_id,user_id,recipient_user_id,recipient_contact_id,status,expires_at)
    VALUES ('${s.session}','${s.traveler}','${s.friend}','${s.contact}','${status}',${ends}) RETURNING id`)!;
  const row = (id: string) => JSON.parse(scalar(`SELECT to_jsonb(s) FROM public.safe_return_live_shares s WHERE id='${id}'`)!);
  const events = (session: string) => JSON.parse(scalar(`SELECT coalesce(jsonb_agg(jsonb_build_array(user_id,event_type,metadata)),'[]') FROM public.safe_return_events WHERE session_id='${session}'`)!);
  const bridge = () => makeBridge({
    async request(statements: string[], role: string, claims: Record<string, unknown>): Promise<string> {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query(`SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims',${lit(JSON.stringify(claims))},true)`);
        let last: any;
        for (const s of statements) last = await c.query(s);
        await c.query("COMMIT");
        const r = (Array.isArray(last) ? last.at(-1) : last)?.rows?.[0], v = r ? Object.values(r)[0] : null;
        return typeof v === "string" ? v : JSON.stringify(v ?? null);
      } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    query: async (text: string) => (await pool.query(text)).rows,
  } as any, { url: "http://safe-return-end.invalid", tokens: () => ({}) }).client;

  it("CONTROL: before 4450 an open share without an end is stored; the server alone refuses to show it", async () => {
    const s = open(), id = share(s, "NULL");
    assert.equal(row(id).status, "active");
    assert.deepEqual(await getRecipientView(bridge(), id, s.friend), { error: "expired" });
    exec(`DELETE FROM public.safe_return_sessions WHERE id='${s.session}'`);
  });

  it("installs once: open shares without an end stop, with their row and the reason kept, and no other share changes", async () => {
    const s = open(), other = open(), prior = await w.root.one<any[]>(CHECKS);
    const endless = share(s, "NULL"), timed = share(s, "clock_timestamp()+interval '1 hour'"), late = share(other, "clock_timestamp()-interval '1 hour'");
    const closed = share(other, "NULL", "stopped"), lapsed = share(other, "NULL", "expired");
    const before = new Map([endless, timed, late, closed, lapsed].map((id) => [id, row(id)]));
    await w.root.all(LAYER);
    const { status, stopped_at, ...rest } = row(endless), { status: _s, stopped_at: _t, ...was } = before.get(endless);
    assert.equal(status, "stopped");
    assert.ok(Date.parse(stopped_at) >= Date.parse(was.created_at));
    assert.deepEqual(rest, was, "nothing else changes: no end time is made up");
    assert.equal(rest.expires_at, null);
    for (const id of [timed, late, closed, lapsed]) assert.deepEqual(row(id), before.get(id));
    assert.deepEqual(events(s.session), [[s.traveler, "live_share_stopped", { shareId: endless, reason: "no_end_time" }]]);
    assert.deepEqual(events(other.session), []);
    assert.deepEqual((await w.root.one<any[]>(CHECKS)).filter((c) => !prior.some((p) => p[0] === c[0])),
      [["safe_return_live_shares_active_has_end", "CHECK (((status <> 'active'::text) OR (expires_at IS NOT NULL)))", true]]);
    await refused(LAYER, /already required/);
    assert.deepEqual(events(s.session).length, 1);
  });

  it("no open share can lose its end or start without one, for the service as for anybody", async () => {
    const s = open(), id = share(s, "clock_timestamp()+interval '1 hour'"), db = await w.session();
    const broken = (e: any) => e.code === "23514" && e.constraint === "safe_return_live_shares_active_has_end";
    await assert.rejects(db.all(`UPDATE public.safe_return_live_shares SET expires_at=NULL WHERE id='${id}'`), broken);
    await assert.rejects(db.all(`INSERT INTO public.safe_return_live_shares(session_id,user_id,recipient_contact_id) VALUES ('${s.session}','${s.traveler}','${s.contact}')`), broken);
    share(s, "NULL", "stopped");
  });

  it("the server's own start goes on as before", async () => {
    const s = open(), made = await startShare(bridge(), s.session, s.traveler, s.friend, s.contact, 30);
    assert.ok(made && made !== "refused");
    assert.equal(Date.parse(made.expiresAt!) > Date.now(), true);
    assert.ok("view" in await getRecipientView(bridge(), made.id, s.friend));
  });

  it("the rollback refuses another check of that name, runs once, opens nothing again, and 4450 installs again", async () => {
    const full = await w.root.one(CHECKS), s = open();
    const name = "safe_return_live_shares_active_has_end";
    await w.root.all(`BEGIN; ALTER TABLE public.safe_return_live_shares DROP CONSTRAINT ${name}, ADD CONSTRAINT ${name} CHECK (status IS NOT NULL)`);
    await refused(UNDO.replace(/^BEGIN;$/m, ""), /not the 4450 one/);
    const stopped = scalar("SELECT count(*) FROM public.safe_return_events WHERE metadata->>'reason'='no_end_time'");
    assert.notEqual(stopped, "0");
    await w.root.all(UNDO);
    await refused(UNDO, /not the 4450 one/);
    assert.equal(scalar("SELECT count(*) FROM public.safe_return_events WHERE metadata->>'reason'='no_end_time'"), stopped);
    assert.equal(scalar("SELECT count(*) FROM public.safe_return_live_shares WHERE status='active' AND expires_at IS NULL"), "0");
    const between = share(s, "NULL");
    await w.root.all(LAYER);
    assert.equal(row(between).status, "stopped");
    assert.deepEqual(await w.root.one(CHECKS), full);
  });

  it("a stop that cannot be recorded leaves the share and the table as they were", async () => {
    await w.root.all(UNDO);
    const s = open(), id = share(s, "NULL"), prior = await w.root.one(CHECKS);
    exec(`CREATE FUNCTION public.rehearsal_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rehearsal'; END $$;
      CREATE TRIGGER rehearsal_refuse BEFORE INSERT ON public.safe_return_events FOR EACH ROW EXECUTE FUNCTION public.rehearsal_refuse()`);
    try { await refused(LAYER, /rehearsal/); } finally { exec("DROP TRIGGER rehearsal_refuse ON public.safe_return_events; DROP FUNCTION public.rehearsal_refuse()"); }
    assert.deepEqual([row(id).status, await w.root.one(CHECKS)], ["active", prior]);
    await w.root.all(LAYER);
    assert.equal(row(id).status, "stopped");
  });

  it("goes off and on under 4451 and 4452 as well", async () => {
    for (const later of [migration(4451), migration(4452), UNDO]) await w.root.all(later);
    const s = open(), id = share(s, "NULL");
    await w.root.all(LAYER);
    assert.equal(row(id).status, "stopped");
    assert.deepEqual(events(s.session), [[s.traveler, "live_share_stopped", { shareId: id, reason: "no_end_time" }]]);
  });
});
