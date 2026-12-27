/**
 * Safe Return: recovering a timer interrupted between creation and start, on the
 * full migrated schema (0102 single open session per user). No remote service.
 *
 * Creation and starting have separate receipts. A start whose reply was lost
 * is retried by the client: it must get the ORIGINAL receipt, never a 404 and
 * never a second `session_started`, and the deadline never moves.
 * From the exact end on no timer is started, with or without a review, and a
 * running one counts as missed: it cannot be cancelled any more.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { PRESSED_SKIP_REASON, applyPress, openForPress, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp } from "./pressedLayoverApp.js";

const PRESS = { migrations: [], flags: { safe_return_enabled: true } } as const;
let db: PressedDb, app: PressedApp, server: Server, base: string;

async function call(path: string, user: PressedUser, body?: unknown) {
  const r = await fetch(`${base}/api/me/safe-return${path}`, { method: "POST", headers: { authorization: `Bearer ${user.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() as any };
}
async function rows(userId: string) {
  return db.query<{ id: string; status: string; timer_start_at: string | null; timer_end_at: string | null }>(
    `SELECT id, status, timer_start_at::text, timer_end_at::text FROM public.safe_return_sessions WHERE user_id='${userId}' ORDER BY created_at, id`);
}
async function events(sessionId: string) {
  return (await db.query<{ event_type: string }>(`SELECT event_type FROM public.safe_return_events WHERE session_id='${sessionId}' ORDER BY created_at, id`)).map(e => e.event_type);
}
const user = (label: string) => db.seedUser(`${label}${Math.random().toString(16).slice(2, 8)}`);

describe("Safe Return interrupted timer recovery", { skip: PRESSED_SKIP_REASON }, () => {
  before(async () => {
    db = await openForPress(PRESS); await productionBaseFlags(db); await applyPress(db, PRESS); app = await startPressedLayoverApp(db);
    const api = express(); api.use(express.json()); api.use((r: any, _s, next) => { r.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    api.use("/api", (await import("../../routes/safeReturn.js")).default);
    server = await new Promise<Server>((resolve) => { const s = api.listen(0, "127.0.0.1", () => resolve(s)); }); base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(async () => { if (server) await new Promise<void>((resolve) => server.close(() => resolve())); await app?.close(); await db?.close(); });

  it("a retried start of a running timer returns its original receipt and records one start", async () => {
    const owner = await user("srretry");
    const created = await call("/sessions", owner, { timerMinutes: 30 });
    assert.equal(created.status, 201);
    const id = created.body.session.id;
    const first = await call(`/sessions/${id}/start`, owner);
    assert.equal(first.status, 200);
    const retried = await call(`/sessions/${id}/start`, owner);
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.replayed, true);
    assert.equal(retried.body.session.id, id);
    assert.equal(retried.body.session.timerStartAt, first.body.session.timerStartAt);
    assert.equal(retried.body.session.timerEndAt, created.body.session.timerEndAt);
    assert.deepEqual(await events(id), ["session_created", "session_started"]);
  });

  it("two simultaneous starts of one pending timer both receive the same receipt", async () => {
    const owner = await user("srdup");
    const id = (await call("/sessions", owner, { timerMinutes: 30 })).body.session.id;
    const [a, b] = await Promise.all([call(`/sessions/${id}/start`, owner), call(`/sessions/${id}/start`, owner)]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal(a.body.session.timerStartAt, b.body.session.timerStartAt);
    assert.equal([a, b].filter(r => r.body.replayed).length, 1);
    assert.deepEqual(await events(id), ["session_created", "session_started"]);
    assert.equal((await rows(owner.id)).filter(r => ["pending", "active"].includes(r.status)).length, 1);
  });

  it("a delayed start for a replaced timer never touches the newer one or another account", async () => {
    const owner = await user("srnewer");
    const other = await user("srother");
    const old = (await call("/sessions", owner, { timerMinutes: 30 })).body.session.id;
    assert.equal((await call(`/sessions/${old}/cancel`, owner)).status, 200);
    const newer = (await call("/sessions", owner, { timerMinutes: 60 })).body.session;
    assert.equal((await call(`/sessions/${old}/start`, owner)).status, 404);
    assert.equal((await call(`/sessions/${newer.id}/start`, other)).status, 404);
    const after = await rows(owner.id);
    assert.deepEqual(after.map(r => [r.id, r.status]), [[old, "cancelled"], [newer.id, "pending"]]);
    assert.deepEqual(await events(newer.id), ["session_created"]);
  });

  function review(session: any) {
    const { updatedAt, timerEndAt, tripId, planItemId, escalationLevel, trustedCircleEnabled,
      liveShareEnabled, notifyHostEnabled, notifyTripCrewEnabled } = session;
    return { updatedAt, timerEndAt, tripId, planItemId, escalationLevel, trustedCircleEnabled,
      liveShareEnabled, notifyHostEnabled, notifyTripCrewEnabled, contacts: [] };
  }

  it("reviewed recovery requires the same settings, contacts and completed setup", async () => {
    const owner = await user("srreview");
    const { session } = (await call("/sessions", owner, { timerMinutes: 30 })).body;
    const url = `/sessions/${session.id}/start`;
    const reviewedSetup = review(session);
    for (const stale of [
      { liveShareEnabled: !session.liveShareEnabled },
      { timerEndAt: null },
      { updatedAt: "2020-01-01T00:00:00.000Z" },
      { planItemId: owner.id },
      { contacts: [{ id: owner.id, canReceiveLiveLocation: false }] },
    ]) {
      assert.equal((await call(url, owner, { reviewedSetup: { ...reviewedSetup, ...stale } })).status, 409);
    }
    assert.equal((await call(url, owner, { reviewedSetup: {} })).status, 400);
    assert.deepEqual(await events(session.id), ["session_created"]);
    const first = await call(url, owner, { reviewedSetup });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.session.timerEndAt, session.timerEndAt);
    const again = await call(url, owner, { reviewedSetup });
    assert.equal(again.body.replayed, true);
    assert.equal(again.body.session.timerStartAt, first.body.session.timerStartAt);
    assert.deepEqual(await events(session.id), ["session_created", "session_started"]);
  });

  it("a recovered timer rechecks the saved contact and its sharing permission", async () => {
    const owner = await user("srcontact");
    const target = await user("srcontacttarget");
    const created = await call("/sessions", owner, { timerMinutes: 30, escalationLevel: 1, trustedCircleEnabled: true,
      contacts: [{ contactMethod: "in_app", contactUserId: target.id, canReceiveLiveLocation: false }] });
    assert.equal(created.status, 201);
    assert.equal(created.body.contacts.saved, 1);
    const { session } = created.body;
    const [saved] = await db.query<{ id: string }>(`SELECT id FROM public.safe_return_contacts WHERE session_id='${session.id}'`);
    const start = (allowed: boolean) => call(`/sessions/${session.id}/start`, owner, {
      reviewedSetup: { ...review(session), contacts: [{ id: saved!.id, canReceiveLiveLocation: allowed }] },
    });
    assert.equal((await start(true)).status, 409);
    for (const method of ["sms", "email", "in_app"]) {
      await db.exec(`UPDATE public.safe_return_contacts SET contact_method='${method}', contact_user_id=NULL WHERE id='${saved!.id}'`);
      assert.equal((await start(false)).status, 409);
      assert.equal((await call(`/sessions/${session.id}/start`, owner, {})).status, 404);
      assert.deepEqual(await events(session.id), ["session_created"]);
    }
    await db.exec(`UPDATE public.safe_return_contacts SET contact_method='in_app', contact_user_id='${target.id}' WHERE id='${saved!.id}'`);
    assert.equal((await start(false)).status, 200);
    assert.deepEqual(await events(session.id), ["session_created", "session_started"]);
  });

  it("a plan-only timer cannot be resumed after the traveler leaves the source trip", async () => {
    const source = await user("srsource");
    const owner = await user("srmember");
    const [trip] = await db.query<{ id: string }>(`INSERT INTO public.trips (owner_id,title,destination_city)
      VALUES ('${source.id}','Timer review','Fixture') RETURNING id`);
    await db.exec(`INSERT INTO public.trip_members (trip_id,user_id,role,status)
      VALUES ('${trip!.id}','${owner.id}','member','accepted')`);
    const [plan] = await db.query<{ id: string }>(`INSERT INTO public.trip_plan_items
      (trip_id,creator_id,title,privacy_scope,visibility)
      VALUES ('${trip!.id}','${source.id}','Timer review','crew','members') RETURNING id`);
    const created = await call("/sessions", owner, { timerMinutes: 30, planItemId: plan!.id });
    assert.equal(created.status, 201);
    const { session } = created.body;
    await db.exec(`DELETE FROM public.trip_members WHERE trip_id='${trip!.id}' AND user_id='${owner.id}'`);
    const result = await call(`/sessions/${session.id}/start`, owner, { reviewedSetup: review(session) });
    assert.ok([403, 404].includes(result.status), JSON.stringify(result));
    assert.equal((await rows(owner.id))[0]?.status, "pending");
    assert.deepEqual(await events(session.id), ["session_created"]);
    await db.exec(`INSERT INTO public.trip_members (trip_id,user_id,role,status)
      VALUES ('${trip!.id}','${owner.id}','member','accepted');
      UPDATE public.trip_plan_items SET privacy_scope='private' WHERE id='${plan!.id}'`);
    const resume = () => call(`/sessions/${session.id}/start`, owner, { reviewedSetup: review(session) });
    assert.equal((await resume()).status, 404);
    await db.exec(`UPDATE public.trip_plan_items SET privacy_scope='crew' WHERE id='${plan!.id}'`);
    const allowed = await resume();
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.deepEqual(await events(session.id), ["session_created", "session_started"]);
  });

  it("an interrupted create without its completion record cannot be resumed", async () => {
    const owner = await user("srpartial");
    const { session } = (await call("/sessions", owner, { timerMinutes: 30 })).body;
    await db.exec(`DELETE FROM public.safe_return_events WHERE session_id='${session.id}'`);
    const result = await call(`/sessions/${session.id}/start`, owner, { reviewedSetup: review(session) });
    assert.equal(result.status, 409);
    assert.equal((await rows(owner.id))[0]?.status, "pending");
    assert.deepEqual(await events(session.id), []);
    assert.equal((await call(`/sessions/${session.id}/cancel`, owner, { reviewedStatus: "pending" })).status, 200);
  });

  it("a pending-only cancellation never closes an already running timer", async () => {
    const owner = await user("srcancel");
    const { session } = (await call("/sessions", owner, { timerMinutes: 30 })).body;
    const url = `/sessions/${session.id}`;
    assert.equal((await call(url + "/start", owner)).status, 200);
    assert.equal((await call(url + "/cancel", owner, { reviewedStatus: "pending" })).status, 409);
    assert.equal((await rows(owner.id))[0]?.status, "active");
    assert.deepEqual(await events(session.id), ["session_created", "session_started"]);
  });

  it("reviewed recovery is closed exactly at the end and afterward", async () => {
    for (const delta of [0, 1000, -1000]) {
      const owner = await user("srtime");
      const { session } = (await call("/sessions", owner, { timerMinutes: 30 })).body;
      const realNow = Date.now;
      let result;
      try {
        Date.now = () => Date.parse(session.timerEndAt) + delta;
        result = await call(`/sessions/${session.id}/start`, owner, { reviewedSetup: review(session) });
      } finally { Date.now = realNow; }
      assert.equal(result.status, delta < 0 ? 200 : 409, JSON.stringify(result.body));
      assert.equal((await rows(owner.id))[0]?.status, delta < 0 ? "active" : "pending");
    }
  });

  it("a start without a review is closed exactly at the end and afterward too", async () => {
    for (const delta of [0, 1000, -1000]) {
      const owner = await user("srplain");
      const { session } = (await call("/sessions", owner, { timerMinutes: 30 })).body;
      const realNow = Date.now;
      let result;
      try {
        Date.now = () => Date.parse(session.timerEndAt) + delta;
        result = await call(`/sessions/${session.id}/start`, owner);
      } finally { Date.now = realNow; }
      assert.equal(result.status, delta < 0 ? 200 : 404, JSON.stringify(result.body));
      assert.equal((await rows(owner.id))[0]?.status, delta < 0 ? "active" : "pending");
      assert.deepEqual(await events(session.id), delta < 0 ? ["session_created", "session_started"] : ["session_created"]);
    }
  });

  it("a cancellation after the end is refused and the next scan records the miss", async () => {
    const owner = await user("srlatecancel");
    const id = (await call("/sessions", owner, { timerMinutes: 30 })).body.session.id;
    assert.equal((await call(`/sessions/${id}/start`, owner)).status, 200);
    await db.exec(`UPDATE public.safe_return_sessions SET timer_end_at=now()-interval '1 second' WHERE id='${id}'`);
    assert.equal((await call(`/sessions/${id}/cancel`, owner)).status, 404);
    const { processExpiredSessions } = await import("../../lib/safeReturnScheduler.js"); await processExpiredSessions(db.client);
    assert.equal((await rows(owner.id))[0]?.status, "missed");
    assert.deepEqual(await events(id), ["session_created", "session_started", "check_in_missed"]);
  });

  for (const [answer, body, left] of [["confirm", {}, "safe_confirmed"], ["extend", { minutes: 15 }, "timer_extended"]] as const) {
    it(`a process that ended between the miss and its history: ${answer} writes the miss, once`, async () => {
      const owner = await user("srlostmiss");
      const id = (await call("/sessions", owner, { timerMinutes: 30 })).body.session.id;
      assert.equal((await call(`/sessions/${id}/start`, owner)).status, 200);
      const miss = () => db.exec(`UPDATE public.safe_return_sessions SET status='missed', last_prompt_at=clock_timestamp(), timer_end_at=now()-interval '1 second' WHERE id='${id}'`);
      await miss();
      assert.deepEqual(await events(id), ["session_created", "session_started"]);
      assert.equal((await call(`/sessions/${id}/${answer}`, owner, body)).status, 200);
      assert.equal((await db.query(`SELECT 1 FROM public.safe_return_pending_alerts WHERE session_id='${id}'`)).length, 0, "the alert that would write it is taken back");
      assert.deepEqual(await events(id), ["session_created", "session_started", "check_in_missed", left]);
      if (answer === "extend") { // the miss of before stays on the row, and is not written again
        assert.equal((await call(`/sessions/${id}/confirm`, owner, {})).status, 200);
        assert.equal((await events(id)).filter((e) => e === "check_in_missed").length, 1);
      }
    });
  }

  it("start and cancellation in either order end closed, with no reopened timer", async () => {
    for (const order of ["start-first", "cancel-first"] as const) {
      const owner = await user("srrace");
      const id = (await call("/sessions", owner, { timerMinutes: 30 })).body.session.id;
      const start = () => call(`/sessions/${id}/start`, owner), cancel = () => call(`/sessions/${id}/cancel`, owner);
      const [first, second] = order === "start-first" ? [await start(), await cancel()] : [await cancel(), await start()];
      const statuses = order === "start-first" ? [first.status, second.status] : [second.status, first.status];
      assert.deepEqual(statuses, order === "start-first" ? [200, 200] : [404, 200], order);
      const [row] = await rows(owner.id);
      assert.equal(row!.status, "cancelled", order);
      assert.equal((await rows(owner.id)).filter(r => ["pending", "active"].includes(r.status)).length, 0);
      assert.deepEqual(await events(id), order === "start-first"
        ? ["session_created", "session_started", "session_cancelled"] : ["session_created", "session_cancelled"]);
    }
  });

  it("commits the start fact with the timer and publishes it once even after cancellation", async () => {
    const owner = await user("sraudit");
    const { session } = (await call("/sessions", owner, { timerMinutes: 30 })).body;
    const id = session.id;
    // Simulate losing the API worker just after its conditional UPDATE.
    await db.exec(`UPDATE public.safe_return_sessions SET status='active',timer_start_at=clock_timestamp()
      WHERE id='${id}' AND status='pending'`);
    const state = () => db.query(`SELECT r.session_id,r.started_at=s.timer_start_at AS original_start,
      r.deadline=s.timer_end_at AS original_deadline,r.published_event_id=e.id AS linked
      FROM public.safe_return_start_receipts r JOIN public.safe_return_sessions s ON s.id=r.session_id
      LEFT JOIN public.safe_return_events e ON e.id=r.published_event_id AND e.event_type='session_started'
      AND e.session_id=r.session_id AND e.user_id=r.user_id WHERE r.session_id='${id}'`);
    const receipt = { session_id: id, original_start: true, original_deadline: true, linked: null };
    assert.deepEqual(await state(), [receipt]);
    const retry = await call(`/sessions/${id}/start`, owner);
    assert.equal(retry.body.replayed, true);
    assert.deepEqual(await events(id), ["session_created"]);
    assert.equal((await call(`/sessions/${id}/cancel`, owner)).status, 200);
    const publish = () => db.query("SELECT public.publish_safe_return_starts() AS batch");
    assert.deepEqual(await publish(), [{ batch: { published: 1, failed: 0 } }]);
    assert.deepEqual(await state(), [{ ...receipt, linked: true }]);
    // A delayed original writer and a repeated job must preserve the event id.
    const original = await db.query(`SELECT id FROM public.safe_return_events WHERE session_id='${id}' ORDER BY id`);
    await db.exec(`INSERT INTO public.safe_return_events(session_id,user_id,event_type)
      VALUES ('${id}','${owner.id}','session_started')`);
    assert.deepEqual(await publish(), [{ batch: { published: 0, failed: 0 } }]);
    assert.deepEqual(await db.query(`SELECT id FROM public.safe_return_events WHERE session_id='${id}' ORDER BY id`), original);
    assert.deepEqual(await events(id), ["session_created","session_started","session_cancelled"]);
    assert.equal((await rows(owner.id))[0]?.status, "cancelled");
  });

  it("continues after a failed audit insert without blocking check-in or another timer", async () => {
    const owner = await user("srfault");
    const { session } = (await call("/sessions", owner, { timerMinutes: 30 })).body;
    const id = session.id;
    await db.exec(`CREATE FUNCTION public.sr_fixture_error() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture event failure'; END $$;
      CREATE TRIGGER sr_fixture_error BEFORE INSERT ON public.safe_return_events
      FOR EACH ROW WHEN (NEW.event_type='session_started' AND NEW.session_id='${id}')
      EXECUTE FUNCTION public.sr_fixture_error()`);
    try {
      const started = await call(`/sessions/${id}/start`, owner, { reviewedSetup: review(session) });
      assert.equal(started.status, 200);
      assert.equal((await call(`/sessions/${id}/confirm`, owner, {})).status, 200);
      const second = await user("srsecond");
      const { session: other } = (await call("/sessions", second, { timerMinutes: 30 })).body;
      await db.exec(`UPDATE public.safe_return_sessions SET status='active',timer_start_at=now() WHERE id='${other.id}'`);
      assert.deepEqual(await db.query("SELECT public.publish_safe_return_starts() AS batch"),
        [{ batch: { published: 1, failed: 1 } }]);
      assert.deepEqual(await events(other.id), ["session_created","session_started"]);
      assert.deepEqual(await events(id), ["session_created","safe_confirmed"]);
    } finally {
      await db.exec("DROP TRIGGER sr_fixture_error ON public.safe_return_events; DROP FUNCTION public.sr_fixture_error()");
    }
    assert.deepEqual(await db.query("SELECT public.publish_safe_return_starts() AS batch"),
      [{ batch: { published: 1, failed: 0 } }]);
    assert.deepEqual(await events(id), ["session_created","session_started","safe_confirmed"]);
    assert.equal((await rows(owner.id))[0]?.status,"safe");
  });

  it("never infers a start from an active row or a cancelled pending timer and restricts publishing", async () => {
    const owner = await user("srlegacy");
    const { session } = (await call("/sessions", owner, { timerMinutes: 30 })).body;
    assert.equal((await call(`/sessions/${session.id}/cancel`, owner)).status, 200);
    await db.exec(`INSERT INTO public.safe_return_sessions(user_id,status,timer_start_at)
      VALUES ('${owner.id}','active',now())`);
    assert.deepEqual(await db.query(`SELECT session_id FROM public.safe_return_start_receipts WHERE user_id='${owner.id}'`), []);
    assert.deepEqual(await db.query("SELECT public.publish_safe_return_starts() AS batch"),
      [{ batch: { published: 0, failed: 0 } }]);
    assert.deepEqual(await db.query(`SELECT id FROM public.safe_return_events WHERE user_id='${owner.id}' AND event_type='session_started'`), []);
    assert.deepEqual(await db.query(`SELECT rolname AS role,
      has_function_privilege(rolname,'public.publish_safe_return_starts()','EXECUTE') AS publish,
      has_table_privilege(rolname,'public.safe_return_start_receipts','SELECT,UPDATE,INSERT,DELETE') AS direct
      FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') ORDER BY rolname`), [
      { role: "anon", publish: false, direct: false },
      { role: "authenticated", publish: false, direct: false },
      { role: "service_role", publish: true, direct: false },
    ]);
  });

  it("rechecks the reviewed membership, plan audience and contact at the final write", async () => {
    const creator = await user("srgrant");
    const traveler = await user("sractor");
    const [trip] = await db.query<{id:string}>(`INSERT INTO public.trips(owner_id,title,destination_city)
      VALUES ('${creator.id}','Reviewed start','Fixture') RETURNING id`);
    const add = `INSERT INTO public.trip_members(trip_id,user_id,role,status)
      VALUES ('${trip!.id}','${traveler.id}','member','accepted')`;
    await db.exec(add);
    const [item] = await db.query<{id:string}>(`INSERT INTO public.trip_plan_items
      (trip_id,creator_id,title,privacy_scope,visibility)
      VALUES ('${trip!.id}','${creator.id}','Review','crew','members') RETURNING id`);
    const { session } = (await call("/sessions", traveler, {
      timerMinutes: 30, planItemId: item!.id, escalationLevel: 1, trustedCircleEnabled: true,
      contacts: [{ contactMethod: "in_app", contactUserId: creator.id, canReceiveLiveLocation: false }],
    })).body;
    const [contact] = await db.query<{id:string}>(`SELECT id FROM public.safe_return_contacts WHERE session_id='${session.id}'`);
    const reviewed = { ...review(session), contacts: [{ id: contact!.id, canReceiveLiveLocation: false }] };
    const scope = { tripId: trip!.id, creatorId: creator.id, privacy: "crew", subgroupId: null };
    // The route has already admitted this exact scope. Exercise the database
    // decision directly so the earlier API checks cannot hide a stale write.
    const start = async () => {
      const { data, error } = await db.client.rpc("start_reviewed_safe_return", {
        p_session: session.id, p_user: traveler.id, p_review: reviewed, p_scope: scope, p_now: new Date().toISOString(),
      });
      assert.ifError(error);
      return data;
    };
    await db.exec(`DELETE FROM public.trip_members WHERE trip_id='${trip!.id}' AND user_id='${traveler.id}'`);
    assert.equal(await start(), null);
    await db.exec(add);
    await db.exec(`UPDATE public.trip_plan_items SET privacy_scope='private' WHERE id='${item!.id}'`);
    assert.equal(await start(), null);
    await db.exec(`UPDATE public.trip_plan_items SET privacy_scope='crew' WHERE id='${item!.id}';
      UPDATE public.safe_return_contacts SET can_receive_live_location=true WHERE id='${contact!.id}'`);
    assert.equal(await start(), null);
    assert.deepEqual(await events(session.id), ["session_created"]);
    assert.deepEqual(await db.query(`SELECT session_id FROM public.safe_return_start_receipts WHERE session_id='${session.id}'`), []);
    await db.exec(`UPDATE public.safe_return_contacts SET can_receive_live_location=false WHERE id='${contact!.id}'`);
    const current = await call(`/sessions/${session.id}/start`, traveler, { reviewedSetup: reviewed });
    assert.equal(current.status, 200, JSON.stringify(current.body));
    assert.equal(current.body.session.timerEndAt, session.timerEndAt);
    assert.deepEqual(await events(session.id), ["session_created","session_started"]);
  });

  it("retains the older trip owner fallback and allows a single reviewed start on simultaneous retries", async () => {
    const owner = await user("srtripowner");
    const [trip] = await db.query<{id:string}>(`INSERT INTO public.trips(owner_id,title,destination_city)
      VALUES ('${owner.id}','Old trip','Fixture') RETURNING id`);
    await db.exec(`DELETE FROM public.trip_members WHERE trip_id='${trip!.id}' AND user_id='${owner.id}'`);
    const { session } = (await call("/sessions", owner, { timerMinutes: 30, tripId: trip!.id })).body;
    const start = () => call(`/sessions/${session.id}/start`, owner, { reviewedSetup: review(session) });
    const results = await Promise.all([start(), start()]);
    assert.deepEqual(results.map(result => result.status), [200, 200]);
    assert.equal(results.filter(r => r.body.replayed === true).length, 1);
    assert.equal(results[0]!.body.session.timerStartAt, results[1]!.body.session.timerStartAt);
    assert.deepEqual(await events(session.id), ["session_created","session_started"]);
    const signature = "public.start_reviewed_safe_return(uuid,uuid,jsonb,jsonb,timestamptz)";
    assert.deepEqual(await db.query(`SELECT rolname AS role, has_function_privilege(rolname,'${signature}','EXECUTE') AS can_start
      FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') ORDER BY rolname`), [
      { role: "anon", can_start: false }, { role: "authenticated", can_start: false }, { role: "service_role", can_start: true },
    ]);
  });
});
