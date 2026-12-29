/**
 * "Safety First" (safe_return_ready) belongs to a timer that runs, "Safe and Sound" (safe_return_completed) to one
 * that ran and was closed. Counted as stored rows on the full migrated schema: stamp_award_events, user_stamps and
 * notifications. Also what is left when a process stops in between, and what the scheduler makes of it.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import http, { type Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { finishSafeReturnAwards } from "../../lib/safeReturnScheduler.js";
import { finishSafeReturnStartAwards } from "../../services/safeReturn/SafeReturnStartAward.js";
import { NotificationService } from "../../services/notifications/NotificationService.js";
import { awardStamp } from "../../services/passport/StampAwardEngine.js";
import { PRESSED_SKIP_REASON, applyPress, openForPress, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp } from "./pressedLayoverApp.js";

const PRESS = { migrations: [], flags: { safe_return_enabled: true, stamp_system_v2_enabled: true, passport_stamps_enabled: true, push_notifications_enabled: false } } as const;
let db: PressedDb, app: PressedApp, server: Server, base: string;

async function call(path: string, user: PressedUser, body?: unknown) {
  const r = await fetch(`${base}/api/me/safe-return${path}`, { method: "POST", headers: { authorization: `Bearer ${user.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() as any };
}
const user = (label: string) => db.seedUser(`${label}${Math.random().toString(16).slice(2, 8)}`);
const create = async (u: PressedUser, over: Record<string, unknown> = {}) => (await call("/sessions", u, { timerMinutes: 30, ...over }));

type Counts = { events: number; stamps: number; notices: number };
async function counts(u: PressedUser, slug = "safe_return_ready"): Promise<Counts> {
  const [row] = await db.query<Counts>(`SELECT
    (SELECT count(*)::int FROM public.stamp_award_events e JOIN public.stamp_definitions d ON d.id=e.stamp_definition_id WHERE e.user_id='${u.id}' AND d.slug='${slug}' AND e.status='awarded') AS events,
    (SELECT count(*)::int FROM public.user_stamps s JOIN public.stamp_definitions d ON d.id=s.stamp_definition_id WHERE s.user_id='${u.id}' AND d.slug='${slug}' AND NOT s.is_revoked) AS stamps,
    (SELECT count(*)::int FROM public.notifications WHERE user_id='${u.id}' AND event_type='passport.stamp_earned') AS notices`);
  return row!;
}
/** The award runs after the response: wait until the counts hold still. */
async function settled(u: PressedUser, slug?: string): Promise<Counts> {
  let last = "", same = 0, now = await counts(u, slug);
  for (let i = 0; i < 60 && same < 8; i++) {
    await delay(100); now = await counts(u, slug);
    const s = JSON.stringify(now); same = s === last ? same + 1 : 0; last = s;
  }
  return now;
}
const NONE = { events: 0, stamps: 0, notices: 0 }, ONE = { events: 1, stamps: 1, notices: 1 };
/** The scheduler, more than a minute later. */
const later = () => finishSafeReturnStartAwards(db.client, Date.now() + 61_000);
/** What a process that stops right after the activation leaves behind. */
const activateOnly = (id: string) => db.exec(`UPDATE public.safe_return_sessions SET status='active',timer_start_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id='${id}'`);
async function failing(table: string, work: () => Promise<void>) {
  await db.exec(`CREATE FUNCTION public.sf_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture'; END $$;
    CREATE TRIGGER sf_fail BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION public.sf_fail()`);
  try { await work(); } finally { await db.exec(`DROP TRIGGER sf_fail ON ${table}; DROP FUNCTION public.sf_fail()`); }
}
const status = async (id: string) => (await db.query<{ status: string }>(`SELECT status FROM public.safe_return_sessions WHERE id='${id}'`))[0]!.status;
const review = (s: any, contacts: any[] = []) => ({ updatedAt: s.updatedAt, timerEndAt: s.timerEndAt, tripId: s.tripId, planItemId: s.planItemId, escalationLevel: s.escalationLevel,
  trustedCircleEnabled: s.trustedCircleEnabled, liveShareEnabled: s.liveShareEnabled, notifyHostEnabled: s.notifyHostEnabled, notifyTripCrewEnabled: s.notifyTripCrewEnabled, contacts });

describe("Safety First for a timer that runs, as stored", { skip: PRESSED_SKIP_REASON }, () => {
  before(async () => {
    db = await openForPress(PRESS); await productionBaseFlags(db); await applyPress(db, PRESS); app = await startPressedLayoverApp(db);
    _setTestServiceClient(db.client);
    const api = express(); api.use(express.json()); api.use((r: any, _s, next) => { r.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    api.use("/api", (await import("../../routes/safeReturn.js")).default);
    server = await new Promise<Server>((resolve) => { const s = api.listen(0, "127.0.0.1", () => resolve(s)); }); base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(async () => { if (server) await new Promise<void>((r) => server.close(() => r())); await app?.close(); await db?.close(); });

  it("setup without contacts awards nothing; the start awards one of each; a replay adds nothing", async () => {
    const u = await user("sfplain"); const c = await create(u); assert.equal(c.status, 201);
    assert.deepEqual(await settled(u), NONE);
    assert.equal((await call(`/sessions/${c.body.session.id}/start`, u)).status, 200);
    assert.deepEqual(await settled(u), ONE);
    assert.equal((await call(`/sessions/${c.body.session.id}/start`, u)).body.replayed, true);
    assert.deepEqual(await settled(u), ONE);
  });

  it("a wrong owner gets 404 and nobody is awarded", async () => {
    const u = await user("sfowner"), other = await user("sfother"); const id = (await create(u)).body.session.id;
    assert.equal((await call(`/sessions/${id}/start`, other)).status, 404);
    assert.deepEqual([await settled(u), await settled(other), await status(id)], [NONE, NONE, "pending"]);
  });

  it("six concurrent starts, then a duplicate, persist one of each", async () => {
    const u = await user("sfrace"); const id = (await create(u)).body.session.id;
    const all = await Promise.all(Array.from({ length: 6 }, () => call(`/sessions/${id}/start`, u)));
    assert.ok(all.every(r => r.status === 200)); assert.equal(all.filter(r => !r.body.replayed).length, 1);
    await call(`/sessions/${id}/start`, u);
    assert.deepEqual(await settled(u), ONE);
  });

  it("a client that hangs up before the reply, then retries, ends with one of each", async () => {
    const u = await user("sfdrop"); const id = (await create(u)).body.session.id;
    await new Promise<void>((resolve) => {
      const r = http.request(`${base}/api/me/safe-return/sessions/${id}/start`, { method: "POST", headers: { authorization: `Bearer ${u.token}`, "content-type": "application/json" } });
      r.on("error", () => resolve()); r.on("close", () => resolve());
      r.end("{}", () => setTimeout(() => r.destroy(), 1));
    });
    for (let i = 0; i < 50 && await status(id) !== "active"; i++) await delay(50);
    assert.equal(await status(id), "active");
    assert.equal((await call(`/sessions/${id}/start`, u)).body.replayed, true);
    assert.deepEqual(await settled(u), ONE);
  });

  it("a later timer from the same person does not award or notify again", async () => {
    const u = await user("sfagain");
    for (let i = 0; i < 2; i++) { const id = (await create(u)).body.session.id; await call(`/sessions/${id}/start`, u); await settled(u); await call(`/sessions/${id}/cancel`, u); }
    assert.deepEqual(await settled(u), ONE);
  });

  it("refused starts award nothing: undeliverable contact, stale review, expired reviewed timer", async () => {
    const u = await user("sfrefuse");
    const c = await create(u, { trustedCircleEnabled: true, contacts: [{ contactMethod: "in_app", contactUserId: (await user("sfcontact")).id }] });
    const id = c.body.session.id; assert.equal(c.body.contacts.saved, 1);
    await db.exec(`UPDATE public.safe_return_contacts SET contact_user_id=NULL WHERE session_id='${id}'`);
    assert.equal((await call(`/sessions/${id}/start`, u)).status, 404);
    const contacts = await db.query<any>(`SELECT id, can_receive_live_location AS "canReceiveLiveLocation" FROM public.safe_return_contacts WHERE session_id='${id}'`);
    assert.equal((await call(`/sessions/${id}/start`, u, { reviewedSetup: review(c.body.session, contacts) })).status, 409);
    assert.deepEqual([await counts(u), await status(id)], [NONE, "pending"]);
    await call(`/sessions/${id}/cancel`, u);
    const s = (await create(u)).body.session;
    assert.equal((await call(`/sessions/${s.id}/start`, u, { reviewedSetup: { ...review(s), liveShareEnabled: true } })).status, 409);
    await db.exec(`UPDATE public.safe_return_sessions SET timer_end_at=now()-interval '1 minute' WHERE id='${s.id}'`);
    const [row] = await db.query<any>(`SELECT to_json(timer_end_at)#>>'{}' AS e, to_json(updated_at)#>>'{}' AS u FROM public.safe_return_sessions WHERE id='${s.id}'`);
    const expired = await call(`/sessions/${s.id}/start`, u, { reviewedSetup: { ...review(s), timerEndAt: new Date(row.e).toISOString(), updatedAt: row.u } });
    assert.equal(expired.status, 409, JSON.stringify(expired));
    assert.equal(expired.body.error, "setup_review_required");
    assert.deepEqual([await settled(u), await status(s.id)], [NONE, "pending"]);
  });

  it("confirming a started timer awards the separate completion stamp once", async () => {
    const u = await user("sfdone"); const id = (await create(u)).body.session.id;
    await call(`/sessions/${id}/start`, u); await settled(u);
    assert.equal((await call(`/sessions/${id}/confirm`, u, {})).status, 200);
    await call(`/sessions/${id}/confirm`, u, {});
    const done = await settled(u, "safe_return_completed");
    assert.deepEqual([done.events, done.stamps], [1, 1]);
    assert.equal((await counts(u)).stamps, 1);
  });

  it("contacts lost at setup: a reviewed start refuses; an older app, told that none was saved, still gets its timer", async () => {
    const u = await user("sfpartial"), contact = await user("sfpartialc");
    await failing("public.safe_return_contacts", async () => {
      const c = await create(u, { trustedCircleEnabled: true, contacts: [{ contactMethod: "in_app", contactUserId: contact.id }] });
      assert.equal(c.status, 201); assert.deepEqual(c.body.contacts, { requested: 1, saved: 0 });
      assert.equal((await call(`/sessions/${c.body.session.id}/start`, u, { reviewedSetup: review(c.body.session) })).status, 409);
      assert.deepEqual(await settled(u), NONE);
      assert.equal((await call(`/sessions/${c.body.session.id}/start`, u)).status, 200);
    });
    assert.deepEqual(await settled(u), ONE);
  });

  it("a saved timer whose end has passed is not started and earns nothing, also when it was late from the beginning", async () => {
    for (const end of ["now()-interval '1 hour'", "created_at-interval '1 minute'"]) {
      const u = await user("sfexpired"); const id = (await create(u)).body.session.id;
      await db.exec(`UPDATE public.safe_return_sessions SET timer_end_at=${end} WHERE id='${id}'`);
      assert.equal((await call(`/sessions/${id}/start`, u)).body.ok, undefined);
      await later(); assert.deepEqual([await settled(u), await status(id)], [NONE, "pending"]);
    }
  });

  it("a timer that an earlier server stamped when it was saved gets no second stamp and no second notice", async () => {
    const u = await user("sfearlier"); const id = (await create(u)).body.session.id;
    // What the earlier server left: the award, and a notice with an id of its own, older than the 30 minutes in which the same notice is not repeated.
    assert.equal((await awardStamp(db.client, { userId: u.id, definitionSlug: "safe_return_ready", sourceType: "safe_return", sourceId: id })).awarded, true);
    assert.ok(await new NotificationService(db.client).create({ userId: u.id, eventType: "passport.stamp_earned", sourceType: "safe_return", sourceId: id, params: { location: "Safe Return" } }));
    await db.exec(`UPDATE public.notifications SET created_at=created_at-interval '2 hours' WHERE user_id='${u.id}'`);
    assert.deepEqual(await counts(u), ONE);
    assert.equal((await call(`/sessions/${id}/start`, u)).status, 200);
    assert.deepEqual(await settled(u), ONE);
    await later(); assert.deepEqual(await counts(u), ONE);
  });

  it("the process stops after the timer started: a retry only replays, the scheduler awards one of each", async () => {
    const u = await user("sfcrash"); const id = (await create(u)).body.session.id;
    await activateOnly(id);
    assert.equal((await call(`/sessions/${id}/start`, u)).body.replayed, true);
    assert.deepEqual(await settled(u), NONE);
    // Within the first minute the start is still left to finish by itself.
    await finishSafeReturnStartAwards(db.client); assert.deepEqual(await counts(u), NONE);
    await later(); assert.deepEqual(await counts(u), ONE);
    await later(); assert.deepEqual(await counts(u), ONE);
  });

  it("the scheduler entry point recovers a committed activation only once", async () => {
    const u = await user("sfworker");
    const id = (await create(u)).body.session.id;
    await db.exec(`UPDATE public.safe_return_sessions SET status='active',timer_start_at=clock_timestamp()-interval '2 minutes' WHERE id='${id}'`);
    assert.deepEqual(await counts(u), NONE);
    assert.deepEqual(await finishSafeReturnAwards(db.client), { settled: 1, waiting: 0 });
    assert.deepEqual(await counts(u), ONE);
    assert.deepEqual(await finishSafeReturnAwards(db.client), { settled: 0, waiting: 0 });
    assert.deepEqual(await counts(u), ONE);
  });

  it("the timer was closed before the scheduler came by: it did start, so the award is still owed", async () => {
    const u = await user("sfclosed"); const id = (await create(u)).body.session.id;
    await activateOnly(id); await call(`/sessions/${id}/cancel`, u);
    await later(); assert.deepEqual(await counts(u), ONE);
  });

  it("the stamp could not be written: the scheduler writes it behind the recorded award", async () => {
    const u = await user("sftransient"); const id = (await create(u)).body.session.id;
    await failing("public.user_stamps", async () => { await call(`/sessions/${id}/start`, u); await settled(u); await delay(500); await later(); });
    assert.deepEqual(await counts(u), { events: 1, stamps: 0, notices: 0 });
    await later(); assert.deepEqual(await counts(u), ONE);
  });

  it("the notice could not be written: the scheduler sends that one notice", async () => {
    const u = await user("sfnotice"); const id = (await create(u)).body.session.id;
    await failing("public.notifications", async () => { await call(`/sessions/${id}/start`, u); await settled(u); });
    assert.deepEqual(await counts(u), { events: 1, stamps: 1, notices: 0 });
    await later(); assert.deepEqual(await counts(u), ONE);
    await db.exec(`UPDATE public.notifications SET created_at=created_at-interval '2 hours' WHERE user_id='${u.id}'`);
    await later(); assert.deepEqual(await counts(u), ONE);
  });

  it("three schedulers and a replay at once end with one of each", async () => {
    const u = await user("sfmany"); const id = (await create(u)).body.session.id;
    await activateOnly(id);
    await Promise.all([later(), later(), later(), call(`/sessions/${id}/start`, u)]);
    await later(); assert.deepEqual(await settled(u), ONE);
  });

  it("nothing is handed out for a setup, an older start, an earned stamp or a withdrawn one", async () => {
    const setup = await user("sfsetup"); await create(setup);
    const old = await user("sfold"); const oldId = (await create(old)).body.session.id;
    await activateOnly(oldId); await db.exec(`UPDATE public.safe_return_sessions SET timer_start_at=now()-interval '25 hours' WHERE id='${oldId}'`);
    const has = await user("sfhas"); const first = (await create(has)).body.session.id;
    await call(`/sessions/${first}/start`, has); await settled(has); await call(`/sessions/${first}/cancel`, has);
    await activateOnly((await create(has)).body.session.id);
    const withdrawn = await user("sfrevoked"); const w = (await create(withdrawn)).body.session.id;
    await call(`/sessions/${w}/start`, withdrawn); await settled(withdrawn);
    await db.exec(`UPDATE public.user_stamps SET is_revoked=true WHERE user_id='${withdrawn.id}'`);
    await later();
    assert.deepEqual([await counts(setup), await counts(old), await counts(has), await counts(withdrawn)],
      [NONE, NONE, ONE, { events: 1, stamps: 0, notices: 1 }]);
  });

  it("stamps switched off: nothing is awarded, and the pass says that it waits", async () => {
    const u = await user("sfoff"); await activateOnly((await create(u)).body.session.id);
    await db.exec("UPDATE public.feature_flags SET enabled=false WHERE flag='stamp_system_v2_enabled'");
    try { assert.deepEqual(await later(), { settled: 0, waiting: 1 }); }
    finally { await db.exec("UPDATE public.feature_flags SET enabled=true WHERE flag='stamp_system_v2_enabled'"); }
    assert.deepEqual(await counts(u), NONE);
    await later(); assert.deepEqual(await counts(u), ONE);
  });

  it("closing a timer that was only saved, never started, earns nothing", async () => {
    const u = await user("sfnever"); const id = (await create(u)).body.session.id;
    await db.exec("UPDATE public.feature_flags SET enabled=true WHERE flag LIKE 'trust%'");
    assert.equal((await call(`/sessions/${id}/confirm`, u, {})).status, 200);
    assert.deepEqual([await settled(u, "safe_return_completed"), await counts(u), await status(id)], [NONE, NONE, "safe"]);
    await later(); assert.deepEqual(await counts(u), NONE);
    const trusted = async (who: PressedUser) => (await db.query(`SELECT id FROM public.trust_events WHERE user_id='${who.id}' AND event_type='safe_return_completed'`)).length;
    assert.equal(await trusted(u), 0);
    // The same confirmation after a timer that ran does count.
    const ran = await user("sfran"); const ranId = (await create(ran)).body.session.id;
    await call(`/sessions/${ranId}/start`, ran); await call(`/sessions/${ranId}/confirm`, ran, {}); await settled(ran, "safe_return_completed");
    assert.equal(await trusted(ran), 1);
  });

  it("looking for a notice names the owners, so that it does not read everybody's notices", async () => {
    const u = await user("sfowners"); await activateOnly((await create(u)).body.session.id);
    const owners: Array<string | null> = [];
    const watch = (r: { method: string; target: string; params: URLSearchParams }) => { if (r.method === "GET" && r.target === "notifications" && r.params.get("source_type") === "eq.safe_return") owners.push(r.params.get("user_id")); return null; };
    db.bridge.faults.push(watch);
    try {
      await later(); assert.deepEqual(await counts(u), ONE);
      await db.exec(`DELETE FROM public.notifications WHERE user_id='${u.id}'`);
      await later(); assert.deepEqual(await counts(u), ONE); // asks for the page, and once more for this person
    } finally { db.bridge.faults.splice(db.bridge.faults.indexOf(watch), 1); }
    assert.ok(owners.length >= 3, String(owners.length));
    assert.ok(owners.every((named) => named?.includes(u.id)), JSON.stringify(owners));
  });

  it("a pass that runs out of time stops, and the next one goes on behind it: a start that always fails holds up nobody", async () => {
    await later();
    const people: PressedUser[] = [];
    for (const hours of [3, 2, 1]) {
      const u = await user(`sflong${hours}`), id = (await create(u)).body.session.id; people.push(u);
      await activateOnly(id); await db.exec(`UPDATE public.safe_return_sessions SET timer_start_at=now()-interval '${hours} hours' WHERE id='${id}'`);
    }
    const [stuck, second, third] = people as [PressedUser, PressedUser, PressedUser];
    const short = () => finishSafeReturnStartAwards(db.client, Date.now() + 61_000, 0); // time for one person
    await db.exec(`CREATE FUNCTION public.sf_stuck() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id='${stuck.id}' THEN RAISE EXCEPTION 'fixture'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER sf_stuck BEFORE INSERT ON public.user_stamps FOR EACH ROW EXECUTE FUNCTION public.sf_stuck()`);
    try {
      assert.deepEqual(await short(), { settled: 0, waiting: 1 });
      assert.deepEqual(await short(), { settled: 1, waiting: 0 });
      assert.deepEqual([await counts(second), await counts(third)], [ONE, NONE]);
      assert.deepEqual(await short(), { settled: 1, waiting: 0 });
      assert.deepEqual([(await counts(stuck)).stamps, await counts(second), await counts(third)], [0, ONE, ONE]);
      assert.deepEqual(await short(), { settled: 0, waiting: 1 }, "after the last one it begins again with the first");
    } finally { await db.exec("DROP TRIGGER sf_stuck ON public.user_stamps; DROP FUNCTION public.sf_stuck()"); }
    assert.deepEqual(await later(), { settled: 1, waiting: 0 });
    assert.deepEqual(await counts(stuck), ONE);
  });

  it("an account that is closed or being deleted gets no stamp and no notice; everybody else in that pass does, and so does somebody who comes back", async () => {
    const noStamp = await user("sfleaving"), noNotice = await user("sfleft"), staying = await user("sfstays");
    const left = (await create(noNotice)).body.session.id;
    await call(`/sessions/${left}/start`, noNotice); assert.deepEqual(await settled(noNotice), ONE);
    await db.exec(`DELETE FROM public.notifications WHERE user_id='${noNotice.id}'`); // an early step of the deletion
    for (const u of [noStamp, staying]) await activateOnly((await create(u)).body.session.id);
    const set = (to: string) => db.exec(`UPDATE public.profiles SET account_status='${to}' WHERE id IN ('${noStamp.id}','${noNotice.id}')`);
    for (const state of ["deactivated", "pending_deletion"]) {
      await set(state); await later();
      assert.deepEqual([await counts(noStamp), await counts(noNotice), await counts(staying)], [NONE, { events: 1, stamps: 1, notices: 0 }, ONE], state);
    }
    await set("active"); await later();
    assert.deepEqual([await counts(noStamp), await counts(noNotice)], [ONE, ONE]);
  });

  it("the state of an account cannot be read: nothing is given, and the next pass gives it", async () => {
    const u = await user("sfstate"); await activateOnly((await create(u)).body.session.id);
    const blind = (r: { method: string; target: string; params: URLSearchParams }) => r.method === "GET" && r.target === "profiles" && r.params.get("select") === "account_status" ? { status: 500, body: { code: "57014", message: "fixture" } } : null;
    db.bridge.faults.push(blind);
    try { assert.equal(await later(), null); } finally { db.bridge.faults.splice(db.bridge.faults.indexOf(blind), 1); }
    assert.deepEqual(await counts(u), NONE);
    await later(); assert.deepEqual(await counts(u), ONE);
  });
});
