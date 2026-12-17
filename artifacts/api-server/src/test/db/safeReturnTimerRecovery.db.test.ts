/**
 * Safe Return: recovering a timer interrupted between creation and start, on the
 * full migrated schema (0102 single open session per user). No remote service.
 *
 * Creation and starting have separate receipts. A start whose reply was lost
 * is retried by the client: it must get the ORIGINAL receipt, never a 404 and
 * never a second `session_started`, and the deadline never moves.
 * Recovery closes at the reviewed end. Legacy unreviewed airport starts
 * retain the existing overdue behavior.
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
});
