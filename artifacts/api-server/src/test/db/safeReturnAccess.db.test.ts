/**
 * Safe Return: who may still see an area, and what simultaneous requests leave
 * behind, through the mounted routes on the migrated schema.
 *
 * The store is PostgreSQL through the real supabase-js client. Every request
 * runs in its own transaction on its OWN pooled connection, so requests sent
 * together really overlap. `hold` stops one named statement before it reaches
 * the database, which puts a change exactly between a check and a later read.
 *
 * Run: LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/safeReturnAccess.db.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { Pool, types } from "pg";
import { _setTestClient } from "../../lib/http.js";
import { processExpiredLiveShares, processExpiredSessions } from "../../lib/safeReturnScheduler.js";
import { markMissed } from "../../services/safeReturn/SafeReturnService.js";
import { acknowledgeAlert, deliverAudience } from "../../services/safeReturn/MissedAlertRecovery.js";
import { HAVE_DB, LOCAL_DB_URL } from "./localDb.js";
import { lit, makeBridge, type Bridge } from "./postgrestSqlBridge.js";

types.setTypeParser(1184, (v) => v);
types.setTypeParser(1114, (v) => v);

interface Reply { status: number; body: any; raw: string; cache: string | null }
const FLAGS = ["safe_return_enabled", "safe_return_live_share_enabled", "safe_return_trusted_circle_alerts_enabled"];
const AREA = "Newtown";
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe("Safe Return access and races", { skip: HAVE_DB ? false : "LOCAL_DB_URL is not set" }, () => {
  let pool: Pool, bridge: Bridge, server: Server, base: string;
  const tokens: Record<string, string> = {};
  const users: string[] = [];
  const holds: Array<{ match: RegExp; arrive(): void; released: Promise<void> }> = [];
  let savedFlags: Array<{ flag: string; enabled: boolean }> = [];

  const sql = async <T = any>(text: string): Promise<T[]> => (await pool.query(text)).rows as T[];
  const prelude = (role: string, claims: Record<string, unknown>) =>
    `SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true), ` +
    `set_config('request.jwt.claim.role', ${lit(String(claims.role ?? ""))}, true), set_config('request.jwt.claim.sub', ${lit(String(claims.sub ?? ""))}, true);`;
  const engine = {
    async request(statements: string[], role: string, claims: Record<string, unknown>): Promise<string> {
      const text = statements.join("\n");
      const i = holds.findIndex((h) => h.match.test(text));
      if (i >= 0) { const [h] = holds.splice(i, 1); h!.arrive(); await h!.released; }
      const c = await pool.connect();
      try {
        await c.query("BEGIN"); await c.query(prelude(role, claims));
        let last: any;
        for (const s of statements) last = await c.query(s);
        await c.query("COMMIT");
        const row = (Array.isArray(last) ? last.at(-1) : last)?.rows?.[0];
        const v = row ? Object.values(row)[0] : null;
        return typeof v === "string" ? v : JSON.stringify(v ?? null);
      } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    query: (text: string) => sql(text),
  };
  function hold(match: RegExp) {
    let arrive!: () => void, release!: () => void;
    const reached = new Promise<void>((r) => { arrive = r; });
    const released = new Promise<void>((r) => { release = r; });
    holds.push({ match, arrive, released });
    return { reached, release };
  }
  async function call(method: string, path: string, as: string, body?: unknown): Promise<Reply> {
    const r = await fetch(`${base}/api${path}`, {
      method, headers: { authorization: `Bearer t-${as}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const raw = await r.text();
    return { status: r.status, raw, body: raw ? JSON.parse(raw) : null, cache: r.headers.get("cache-control") };
  }
  async function user(label: string): Promise<string> {
    const id = randomUUID(), handle = `${label}_${id.slice(0, 8)}`;
    await sql(`INSERT INTO auth.users (id,email) VALUES ('${id}','${handle}@local.test');
      INSERT INTO public.profiles (id,handle,name) VALUES ('${id}','${handle}','${label}') ON CONFLICT (id) DO NOTHING;`);
    tokens[`t-${id}`] = id; users.push(id);
    return id;
  }
  const here = (id: string, over: { city?: string; at?: number } = {}) =>
    sql(`INSERT INTO public.user_location_state (user_id,lat,lng,city,country,source,last_known_at)
      VALUES ('${id}',10,10,'${over.city ?? AREA}','Fixtureland','gps_fresh','${iso(over.at ?? Date.now())}')`);
  const fix = (city: string, at: number) => ({ source: "gps_fresh", coords: { lat: 11, lng: 11, accuracyMeters: 5, observedAt: iso(at) }, place: { city, country: "Fixtureland" } });
  const eventsOf = async (session: string, type: string) =>
    (await sql(`SELECT 1 FROM public.safe_return_events WHERE session_id='${session}' AND event_type='${type}'`)).length;
  const block = (a: string, b: string) => sql(`INSERT INTO public.blocks (blocker_id,blocked_id) VALUES ('${a}','${b}')`);

  async function timer(owner: string, over: Record<string, unknown> = {}): Promise<string> {
    const r = await call("POST", "/me/safe-return/sessions", owner, { timerMinutes: 30, ...over });
    assert.equal(r.status, 201, r.raw);
    const id = r.body.session.id as string;
    assert.equal((await call("POST", `/me/safe-return/sessions/${id}/start`, owner)).status, 200);
    return id;
  }
  /** A traveler with a running timer, one contact, and one open share to that contact. */
  async function shared() {
    const owner = await user("srowner"), friend = await user("srfriend");
    await here(owner);
    const session = await timer(owner, { liveShareEnabled: true, contacts: [{ contactMethod: "in_app", contactUserId: friend, canReceiveLiveLocation: true }] });
    const [contact] = await sql<{ id: string }>(`SELECT id FROM public.safe_return_contacts WHERE session_id='${session}'`);
    const start = () => call("POST", `/me/safe-return/sessions/${session}/live-share/start`, owner, { recipientContactId: contact!.id });
    const s = await start();
    assert.equal(s.status, 201, s.raw);
    const share = s.body.share.id as string;
    return {
      owner, friend, session, contact: contact!.id, share, start,
      view: (id = share) => call("GET", `/safe-return/live-share/${id}`, friend),
      stop: (id = share) => call("POST", `/me/safe-return/sessions/${session}/live-share/stop`, owner, { shareId: id }),
      confirm: () => call("POST", `/me/safe-return/sessions/${session}/confirm`, owner),
    };
  }
  type Shared = Awaited<ReturnType<typeof shared>>;
  function withheld(r: Reply, label: string) {
    assert.ok(r.status >= 400 && r.status < 500, `${label}: ${r.status} ${r.raw}`);
    assert.ok(!r.raw.includes(AREA) && !r.raw.includes("Fixtureland"), `${label} carried the area: ${r.raw}`);
  }

  before(async () => {
    pool = new Pool({ connectionString: LOCAL_DB_URL, max: 16, options: "-c search_path=public,extensions" });
    bridge = makeBridge(engine as any, { url: "http://safe-return-access.invalid", tokens: () => tokens });
    _setTestClient(bridge.client, true);
    savedFlags = await sql(`SELECT flag, enabled FROM public.feature_flags WHERE flag = ANY(ARRAY[${FLAGS.map(lit)}])`);
    await sql(FLAGS.map((f) => `INSERT INTO public.feature_flags (flag,enabled) VALUES ('${f}',true) ON CONFLICT (flag) DO UPDATE SET enabled=true`).join(";"));
    const app = express();
    app.use(express.json());
    app.use((r: any, _s, next) => { r.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    for (const m of [import("../../routes/safeReturn.js"), import("../../routes/location.js"), import("../../routes/notifications.js"),
      import("../../routes/trips.js"), import("../../routes/trips-expansion.js"),
      import("../../server/trips/readRoutes/tripMapProjection.js")]) app.use("/api", ((await m) as any).default);
    server = createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  after(async () => {
    if (server) await new Promise<void>((r) => server.close(() => r()));
    _setTestClient(null as any, false);
    if (!pool) return;
    if (users.length) {
      const ids = users.map((u) => `'${u}'`).join(",");
      await sql(`DELETE FROM public.message_threads WHERE trip_id IN (SELECT id FROM public.trips WHERE owner_id IN (${ids}))`); // a removal starts the crew chat
      await sql(`DELETE FROM public.trips WHERE owner_id IN (${ids})`);
      await sql(`DELETE FROM public.profiles WHERE id IN (${ids})`);
      await sql(`DELETE FROM auth.users WHERE id IN (${ids})`);
    }
    for (const f of FLAGS) {
      const was = savedFlags.find((s) => s.flag === f);
      await sql(was ? `UPDATE public.feature_flags SET enabled=${was.enabled} WHERE flag='${f}'` : `DELETE FROM public.feature_flags WHERE flag='${f}'`);
    }
    await pool.end();
  });

  // ── withdrawal ───────────────────────────────────────────────────────────

  const WITHDRAWALS: Record<string, (s: Shared) => Promise<unknown>> = {
    "a stop": (s) => s.stop(),
    "an expiry": (s) => sql(`UPDATE public.safe_return_live_shares SET expires_at=now()-interval '1 second' WHERE id='${s.share}'`),
    "a safe confirmation": (s) => s.confirm(),
    "a cancellation": (s) => call("POST", `/me/safe-return/sessions/${s.session}/cancel`, s.owner),
    "removing the contact": (s) => sql(`DELETE FROM public.safe_return_contacts WHERE id='${s.contact}'`),
    "withdrawing the contact's permission": (s) => sql(`UPDATE public.safe_return_contacts SET can_receive_live_location=false WHERE id='${s.contact}'`),
    "turning off sharing for the session": (s) => sql(`UPDATE public.safe_return_sessions SET live_share_enabled=false WHERE id='${s.session}'`),
    "the traveler blocking the contact": (s) => block(s.owner, s.friend),
    "the contact blocking the traveler": (s) => block(s.friend, s.owner),
    "deletion of the traveler's account": (s) => sql(`DELETE FROM auth.users WHERE id='${s.owner}'`),
  };

  for (const [what, withdraw] of Object.entries(WITHDRAWALS)) {
    it(`${what} ends the view at the next read, and when it lands between the check and the last read`, async () => {
      const s = await shared();
      const open = await s.view();
      assert.equal(open.status, 200, open.raw);
      assert.equal(open.body.share.approximateArea, `${AREA}, Fixtureland`);

      const gate = hold(/FROM public\."?user_location_state/);
      const late = s.view();
      await gate.reached;
      await withdraw(s);
      gate.release();
      withheld(await late, `${what}, mid-read`);
      withheld(await s.view(), what);
    });
  }

  it("an account that is deleted while its sign-in record still exists shows nothing", async () => {
    const s = await shared();
    await sql(`UPDATE public.profiles SET account_status='deleted' WHERE id='${s.owner}'`);
    withheld(await s.view(), "deleted account");
  });

  it("a suspended contact is refused, and reads nothing", async () => {
    const s = await shared();
    await sql(`INSERT INTO public.user_account_states (user_id,state) VALUES ('${s.friend}','suspended')`);
    withheld(await s.view(), "suspended contact");
  });

  it("unreadable block state is unavailable, never an area", async () => {
    const s = await shared();
    bridge.faults.push(({ target }) => target === "blocks" ? { status: 500, body: { code: "57P01", message: "outage" } } : null);
    try {
      const r = await s.view();
      assert.equal(r.status, 503, r.raw);
      assert.ok(!r.raw.includes(AREA));
    } finally { bridge.faults.length = 0; }
    assert.equal((await s.view()).status, 200);
  });

  it("a location saved after a stop reaches nobody, and the sender's own readers never carry one", async () => {
    const s = await shared();
    assert.equal((await s.stop()).status, 200);
    assert.equal((await call("POST", "/me/location-state", s.owner, fix("Aftertown", Date.now()))).status, 200);
    const view = await s.view();
    withheld(view, "after stop");
    assert.ok(!view.raw.includes("Aftertown"));
    for (const path of ["/sessions/active", "/history", `/sessions/${s.session}/live-shares`, `/sessions/${s.session}/contacts`]) {
      const r = await call("GET", `/me/safe-return${path}`, s.owner);
      assert.equal(r.status, 200, `${path} ${r.raw}`);
      assert.doesNotMatch(r.raw, /Aftertown|Fixtureland|"lat"|"lng"/, path);
    }
    const inbox = await call("GET", "/me/notifications", s.friend);
    assert.equal(inbox.status, 200, inbox.raw);
    assert.doesNotMatch(inbox.raw, /Aftertown|Newtown|Fixtureland/);
  });

  it("row security: a contact reads the share row and never the traveler's location; a stranger reads neither", async () => {
    const s = await shared(); const stranger = await user("srstranger");
    const as = (id: string, q: string) => engine.request([`SELECT count(*)::text FROM (${q}) q`], "authenticated", { role: "authenticated", sub: id });
    const shareRow = `SELECT 1 FROM public.safe_return_live_shares WHERE id='${s.share}'`;
    const place = `SELECT 1 FROM public.user_location_state WHERE user_id='${s.owner}'`;
    assert.deepEqual([await as(s.owner, shareRow), await as(s.friend, shareRow), await as(stranger, shareRow)], ["1", "1", "0"]);
    assert.deepEqual([await as(s.owner, place), await as(s.friend, place), await as(stranger, place)], ["1", "0", "0"]);
    await engine.request([`UPDATE public.safe_return_live_shares SET expires_at=now()+interval '1 day' WHERE id='${s.share}'`, "SELECT 1"], "authenticated", { role: "authenticated", sub: s.friend });
    const [row] = await sql(`SELECT expires_at < now()+interval '2 hours' AS same FROM public.safe_return_live_shares WHERE id='${s.share}'`);
    assert.equal(row.same, true, "the contact cannot extend the share");
  });

  it("the location answer is not kept by any cache, and neither is a refusal", async () => {
    const s = await shared();
    assert.equal((await s.view()).cache, "private, no-store");
    await s.stop();
    assert.equal((await s.view()).cache, "private, no-store");
  });

  // ── age ──────────────────────────────────────────────────────────────────

  it("an old area says when it was seen; a hand-picked city is not presented as a sighting", async () => {
    const s = await shared();
    const now = await s.view();
    assert.equal(now.body.share.areaFreshness, "LIVE", now.raw);
    const at = Date.now() - 3 * 24 * 60 * MIN;
    await sql(`UPDATE public.user_location_state SET last_known_at='${iso(at)}', updated_at=now() WHERE user_id='${s.owner}'`);
    const old = (await s.view()).body.share;
    assert.equal(old.areaFreshness, "LAST_KNOWN");
    assert.equal(Date.parse(old.areaObservedAt), at);
    const picked = await call("POST", "/me/location-state", s.owner, { source: "manual_city", manualCity: "Picktown", manualCountry: "Fixtureland", place: { city: "Picktown", country: "Fixtureland" } });
    assert.equal(picked.status, 200);
    const manual = (await s.view()).body.share;
    assert.equal(manual.approximateArea, "Picktown, Fixtureland");
    assert.deepEqual([manual.areaFreshness, manual.areaObservedAt], ["OFFLINE", null]);
  });

  it("a replayed older fix does not move the traveler back, in coordinates or in the area a contact sees", async () => {
    const s = await shared(); const now = Date.now();
    assert.equal((await call("POST", "/me/location-state", s.owner, fix("Latertown", now))).body.observation, "written");
    const replay = await call("POST", "/me/location-state", s.owner, fix("Earliertown", now - 60 * MIN));
    assert.equal(replay.body.observation, "stale_ignored", replay.raw);
    assert.equal((await s.view()).body.share.approximateArea, "Latertown, Fixtureland");
  });

  it("an older fix that was checked before a newer one was saved cannot land on top of it", async () => {
    const s = await shared(); const now = Date.now();
    const gate = hold(/(INSERT INTO|UPDATE) public\."?user_location_state/);
    const older = call("POST", "/me/location-state", s.owner, fix("Earliertown", now + 1000));
    await gate.reached;
    assert.equal((await call("POST", "/me/location-state", s.owner, fix("Latertown", now + 2000))).body.observation, "written");
    gate.release();
    assert.equal((await older).body.observation, "stale_ignored");
    const [row] = await sql(`SELECT city, last_known_at FROM public.user_location_state WHERE user_id='${s.owner}'`);
    assert.equal(row.city, "Latertown");
    assert.equal(new Date(row.last_known_at).getTime(), now + 2000);
  });

  /** The city picked on another phone, and what a save by this phone's GPS says: how long ago it was asked for. */
  const pick = (city: string) => ({ source: "manual_city", manualCity: city, manualCountry: "Fixtureland", place: { city, country: "Fixtureland" } });
  const asked = (town: string, at: number, askedAgoMs?: number) => {
    const save = fix(town, at) as { coords: object };
    return { ...save, manualCity: null, manualCountry: null, coords: { ...save.coords, ...(askedAgoMs == null ? {} : { askedAgoMs }) } };
  };
  const place = async (owner: string) => (await sql(`SELECT manual_city, manual_country, city, source, last_known_at FROM public.user_location_state WHERE user_id='${owner}'`))[0];

  it("a position that was asked for before a city was picked on another phone does not take that city away", async () => {
    const s = await shared(); const now = Date.now();
    assert.equal((await call("POST", "/me/location-state", s.owner, pick("Picktown"))).status, 200);
    const late = await call("POST", "/me/location-state", s.owner, asked("Fixtown", now, 60_000));
    assert.deepEqual([late.status, late.body.observation, late.body.manualCityKept], [200, "written", true], late.raw);
    const row = await place(s.owner);
    assert.deepEqual([row.manual_city, row.manual_country, row.city, row.source], ["Picktown", "Fixtureland", "Picktown", "manual_city"]);
    assert.equal(new Date(row.last_known_at).getTime(), now, "the position itself is the newest one");
    assert.equal((await s.view()).body.share.approximateArea, "Picktown, Fixtureland");
  });

  it("a position that was asked for after the city was picked replaces it, also when the phone gives an older measurement", async () => {
    const s = await shared(); const now = Date.now();
    for (const save of [asked("Fixtown", now, 0), asked("Fixtown", now + 1, undefined)]) { // without the time: an app from before it
      assert.equal((await call("POST", "/me/location-state", s.owner, pick("Picktown"))).status, 200);
      const later = await call("POST", "/me/location-state", s.owner, save);
      assert.deepEqual([later.body.observation, later.body.manualCityKept], ["written", undefined], later.raw);
      assert.deepEqual([(await place(s.owner)).manual_city, (await place(s.owner)).city], [null, "Fixtown"]);
    }
  });

  it("a city that is picked while a position is on its way into the database stands", async () => {
    const s = await shared(); const now = Date.now();
    const gate = hold(/(INSERT INTO|UPDATE) public\."?user_location_state/);
    const late = call("POST", "/me/location-state", s.owner, asked("Fixtown", now, 5_000));
    await gate.reached;
    assert.equal((await call("POST", "/me/location-state", s.owner, pick("Picktown"))).status, 200);
    gate.release();
    assert.equal((await late).body.manualCityKept, true);
    assert.deepEqual([(await place(s.owner)).manual_city, (await place(s.owner)).city], ["Picktown", "Picktown"]);
  });

  it("first fixes sent together, in any order, leave the newest one", async () => {
    for (let round = 0; round < 5; round++) {
      const id = await user("srfirst"); const now = Date.now();
      const order = [3, 1, 5, 2, 4, 0];
      const replies = await Promise.all(order.map((n) => call("POST", "/me/location-state", id, fix(`Town${n}`, now - (5 - n) * 1000))));
      assert.ok(replies.every((r) => r.status === 200), replies.map((r) => r.raw).join());
      const [row] = await sql(`SELECT city, last_known_at FROM public.user_location_state WHERE user_id='${id}'`);
      assert.equal(row.city, "Town5"); assert.equal(new Date(row.last_known_at).getTime(), now);
    }
  });

  // ── simultaneous requests ────────────────────────────────────────────────

  it("simultaneous creates leave one timer; simultaneous starts give one receipt and one event", async () => {
    const owner = await user("srmany");
    const made = await Promise.all(Array.from({ length: 6 }, () => call("POST", "/me/safe-return/sessions", owner, { timerMinutes: 30 })));
    assert.deepEqual(made.map((r) => r.status).sort(), [201, 409, 409, 409, 409, 409]);
    const id = made.find((r) => r.status === 201)!.body.session.id;
    const starts = await Promise.all(Array.from({ length: 6 }, () => call("POST", `/me/safe-return/sessions/${id}/start`, owner)));
    assert.ok(starts.every((r) => r.status === 200), starts.map((r) => r.raw).join());
    assert.equal(new Set(starts.map((r) => Date.parse(r.body.session.timerStartAt))).size, 1);
    assert.equal(starts.filter((r) => !r.body.replayed).length, 1);
    assert.equal(await eventsOf(id, "session_started"), 1);
  });

  it("a start racing a cancellation ends cancelled, and a later start cannot reopen it", async () => {
    for (let round = 0; round < 8; round++) {
      const owner = await user("srstop");
      const id = (await call("POST", "/me/safe-return/sessions", owner, { timerMinutes: 30 })).body.session.id;
      const [start, cancel] = await Promise.all([call("POST", `/me/safe-return/sessions/${id}/start`, owner), call("POST", `/me/safe-return/sessions/${id}/cancel`, owner)]);
      assert.equal(cancel.status, 200, cancel.raw);
      assert.ok([200, 404].includes(start.status), start.raw);
      const [row] = await sql(`SELECT status FROM public.safe_return_sessions WHERE id='${id}'`);
      assert.equal(row.status, "cancelled");
      assert.ok(await eventsOf(id, "session_started") <= 1);
      if (start.status === 200) assert.equal(await eventsOf(id, "session_started"), 1);
      assert.equal((await call("POST", `/me/safe-return/sessions/${id}/start`, owner)).status, 404);
    }
  });

  it("simultaneous stops close a share once; a new share opens without reopening the old one", async () => {
    const s = await shared();
    const stops = await Promise.all(Array.from({ length: 6 }, () => s.stop()));
    assert.deepEqual(stops.map((r) => r.status).sort(), [200, 404, 404, 404, 404, 404]);
    assert.equal(await eventsOf(s.session, "live_share_stopped"), 1);
    const again = await s.start();
    assert.equal(again.status, 201);
    assert.notEqual(again.body.share.id, s.share);
    withheld(await s.view(), "the stopped share");
    assert.equal((await s.view(again.body.share.id)).status, 200);
  });

  it("a share start held across the close of its session is never served", async () => {
    const s = await shared();
    const gate = hold(/INSERT INTO public\."?safe_return_live_shares/);
    const late = s.start();
    await gate.reached;
    assert.equal((await s.confirm()).status, 200);
    gate.release();
    const r = await late;
    if (r.status === 201) withheld(await s.view(r.body.share.id), "a share started on a closed session");
  });

  // Owner decision of 22 December, final on 27 December (4451): a second share to the same contact replaces the first.
  it("of simultaneous shares to one contact one stays open, and a start that was replaced does not say it is on", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await shared();
      const three = await Promise.all([s.start(), s.start(), s.start()]);
      const open = await sql(`SELECT id FROM public.safe_return_live_shares WHERE session_id='${s.session}' AND status='active'`);
      assert.equal(open.length, 1, "one share is open");
      assert.equal((await s.view(open[0]!.id)).status, 200);
      withheld(await s.view(), "the share from before");
      const started = three.filter((r) => r.status === 201);
      assert.ok(started.some((r) => r.body.share.id === open[0]!.id), "the open one was answered as started");
      for (const r of started) if (r.body.share.id !== open[0]!.id) withheld(await s.view(r.body.share.id), "a replaced one");
      for (const r of three) if (r.status !== 201) {
        assert.equal(r.status, 503, JSON.stringify(r.body));
        assert.match(r.body.message, /could not confirm that sharing started.*Check your live shares/);
      }
      assert.equal(await eventsOf(s.session, "live_share_stopped"), 3, "each replaced share is closed once");
    }
  });

  it("a stop racing two expiry sweeps closes the share once, whoever wins", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await shared();
      await sql(`UPDATE public.safe_return_live_shares SET expires_at=now()-interval '1 second' WHERE id='${s.share}'`);
      await Promise.all([s.stop(), processExpiredLiveShares(bridge.client), processExpiredLiveShares(bridge.client)]);
      const [row] = await sql(`SELECT status FROM public.safe_return_live_shares WHERE id='${s.share}'`);
      assert.ok(["stopped", "expired"].includes(row.status));
      assert.equal(await eventsOf(s.session, "live_share_stopped") + await eventsOf(s.session, "live_share_expired"), 1);
      withheld(await s.view(), "swept");
    }
  });

  it("an extension that lands between the sweep's read and its write is not marked missed", async () => {
    const owner = await user("srext"); const id = await timer(owner);
    await sql(`UPDATE public.safe_return_sessions SET timer_end_at=now()-interval '1 second' WHERE id='${id}'`);
    const gate = hold(/UPDATE public\."?safe_return_sessions[\s\S]*missed/);
    const sweep = processExpiredSessions(bridge.client);
    await gate.reached;
    assert.equal((await call("POST", `/me/safe-return/sessions/${id}/extend`, owner, { minutes: 20 })).status, 200);
    gate.release(); await sweep;
    const [row] = await sql(`SELECT status, timer_end_at > now() AS ahead FROM public.safe_return_sessions WHERE id='${id}'`);
    assert.deepEqual({ ...row }, { status: "active", ahead: true });
    assert.equal(await eventsOf(id, "check_in_missed"), 0);
  });

  it("extensions and sweeps sent together never lose the extension or record two misses", async () => {
    for (let round = 0; round < 6; round++) {
      const owner = await user("srextrace"); const id = await timer(owner);
      await sql(`UPDATE public.safe_return_sessions SET timer_end_at=now()-interval '1 second' WHERE id='${id}'`);
      const [ext] = await Promise.all([
        call("POST", `/me/safe-return/sessions/${id}/extend`, owner, { minutes: 20 }),
        processExpiredSessions(bridge.client), processExpiredSessions(bridge.client),
      ]);
      const [row] = await sql(`SELECT status FROM public.safe_return_sessions WHERE id='${id}'`);
      assert.equal(row.status, ext.status === 200 ? "active" : "missed");
      assert.ok(await eventsOf(id, "check_in_missed") <= 1);
    }
  });

  // ── alerts and the trip ──────────────────────────────────────────────────

  const alerts = async (to: string) => sql<{ body: string }>(
    `SELECT body FROM public.notifications WHERE user_id='${to}' AND event_type='safe_return.trusted_circle_alert'`);
  async function trip(members: string[], owner: string): Promise<string> {
    const [t] = await sql<{ id: string }>(`INSERT INTO public.trips (owner_id,title,destination_city) VALUES ('${owner}','Access fixture','Fixture') RETURNING id`);
    for (const m of members) await sql(`INSERT INTO public.trip_members (trip_id,user_id,role,status) VALUES ('${t!.id}','${m}','member','accepted')`);
    return t!.id;
  }
  async function withKernel(on: boolean, run: () => Promise<void>) {
    const [was] = await sql<{ enabled: boolean }>(`SELECT enabled FROM public.feature_flags WHERE flag='trip_kernel_enabled'`);
    const set = (v: boolean) => sql(`INSERT INTO public.feature_flags (flag,enabled) VALUES ('trip_kernel_enabled',${v}) ON CONFLICT (flag) DO UPDATE SET enabled=${v}`);
    await set(on);
    try { await run(); } finally { await (was ? set(was.enabled) : sql(`DELETE FROM public.feature_flags WHERE flag='trip_kernel_enabled'`)); }
  }
  const left = (t: string, u: string) => sql(`UPDATE public.trip_members SET status='left' WHERE trip_id='${t}' AND user_id='${u}'`);
  const overdue = (id: string) => sql(`UPDATE public.safe_return_sessions SET timer_end_at=now()-interval '1 second' WHERE id='${id}'`);

  for (const interruption of ["after update", "lost reply", "after circle"] as const) {
    it("resumes a missed timer exactly once per recipient after interruption " + interruption, async () => {
      const owner = await user("srresume"), friend = await user("srcircle");
      const host = await user("srhost"), mate = await user("srmate");
      const t = await trip([owner, mate], host);
      const id = await timer(owner, { tripId: t, escalationLevel: 3, trustedCircleEnabled: true,
        notifyHostEnabled: true, notifyTripCrewEnabled: true,
        contacts: [{ contactMethod: "in_app", contactUserId: friend }] });
      await overdue(id);
      if (interruption === "lost reply") {
        // Commit the transition without letting the caller observe a session.
        await sql(`UPDATE public.safe_return_sessions SET status='missed', last_prompt_at=clock_timestamp()
          WHERE id='${id}' AND status='active'`);
      } else {
        const changed = await markMissed(bridge.client, id, owner);
        assert.equal(changed.outcome, "ok");
        if (changed.outcome !== "ok") throw new Error("miss failed");
        if (interruption === "after circle") {
          const sent = await deliverAudience(bridge.client, changed.session, "traveller", true);
          assert.equal(sent.delivered, 1);
          await acknowledgeAlert(bridge.client, changed.session, "traveller", sent);
          // The circle notice was stored but its acknowledgement never ran.
          assert.equal((await deliverAudience(bridge.client, changed.session, "trustedCircle", true)).delivered, 1);
        }
      }
      const pending = () => sql(`SELECT audience FROM public.safe_return_pending_alerts WHERE session_id='${id}'`);
      assert.equal((await pending()).length, interruption === "after circle" ? 3 : 4);
      await Promise.all([processExpiredSessions(bridge.client), processExpiredSessions(bridge.client)]);
      await processExpiredSessions(bridge.client);
      assert.deepEqual(await pending(), []);
      const rows = await sql<{user_id:string}>(`SELECT user_id FROM public.notifications
        WHERE source_id='${id}' AND event_type IN ('safe_return.missed','safe_return.trusted_circle_alert')`);
      assert.deepEqual(rows.map(r=>r.user_id).sort(), [owner, friend, host, mate].sort());
    });
  }

  for (const action of ["extend", "confirm"]) {
    it("retires interrupted alerts on " + action, async () => {
      const owner = await user("srretire");
      const id = await timer(owner);
      await overdue(id);
      assert.equal((await markMissed(bridge.client, id, owner)).outcome, "ok");
      const url = "/me/safe-return/sessions/" + id + "/" + action;
      assert.equal((await call("POST", url, owner, action === "extend" ? { minutes: 15 } : {})).status, 200);
      await processExpiredSessions(bridge.client);
      assert.deepEqual(await sql(`SELECT audience FROM public.safe_return_pending_alerts WHERE session_id='${id}'`), []);
      assert.deepEqual(await sql(`SELECT id FROM public.notifications WHERE source_id='${id}' AND event_type='safe_return.missed'`), []);
    });
  }

  it("refuses cancellation after a miss and preserves every pending alert", async () => {
    const owner = await user("srcancelmiss");
    const id = await timer(owner);
    await overdue(id);
    assert.equal((await markMissed(bridge.client, id, owner)).outcome, "ok");
    const pending = () => sql(`SELECT audience FROM public.safe_return_pending_alerts WHERE session_id='${id}' ORDER BY audience`);
    const before = await pending();
    assert.ok(before.length > 0);
    const url = "/me/safe-return/sessions/" + id;
    assert.equal((await call("POST", url + "/cancel", owner, {})).status, 404);
    assert.deepEqual(await pending(), before);
    assert.equal((await call("POST", url + "/confirm", owner, {})).status, 200);
    assert.deepEqual(await pending(), []);
  });

  it("a missed check-in reaches the people on the trip now, not those who left it", async () => {
    const host = await user("srhost"), owner = await user("srcrew"), mate = await user("srmate"), gone = await user("srgone");
    await here(owner);
    const t = await trip([owner, mate, gone], host); await left(t, gone);
    const id = await timer(owner, { tripId: t, escalationLevel: 3, notifyHostEnabled: true, notifyTripCrewEnabled: true });
    await overdue(id); await processExpiredSessions(bridge.client);
    assert.ok((await alerts(mate)).some((a) => a.body.includes(AREA)), "CONTROL: a current crewmate is told");
    assert.ok((await alerts(host)).length >= 1, "CONTROL: the host is told");
    assert.deepEqual(await alerts(gone), [], "someone who left the trip");
  });

  it("when the traveler has left the trip, its host and crew are alerted without the place", async () => {
    const host = await user("srhost"), owner = await user("srleaver"), mate = await user("srmate");
    await here(owner);
    const t = await trip([owner, mate], host);
    const id = await timer(owner, { tripId: t, escalationLevel: 3, notifyHostEnabled: true, notifyTripCrewEnabled: true });
    await left(t, owner); await overdue(id); await processExpiredSessions(bridge.client);
    for (const to of [host, mate]) {
      const told = await alerts(to);
      assert.ok(told.length > 0, "whether they should be alerted at all is not decided here");
      for (const a of told) assert.doesNotMatch(a.body, /Newtown|Fixtureland/);
    }
  });

  it("a subgroup of another trip, written into the session by hand, silences nobody: the trip's own crew is told", async () => {
    const host = await user("srhost"), owner = await user("srcrew"), mate = await user("srmate"), other = await user("srother");
    await here(owner);
    const t = await trip([owner, mate], host), elsewhere = await trip([], other);
    const [g] = await sql<{ id: string }>(`INSERT INTO public.trip_subgroups (trip_id,name,created_by) VALUES ('${elsewhere}','Elsewhere','${other}') RETURNING id`);
    await sql(`INSERT INTO public.trip_subgroup_members (subgroup_id,user_id) VALUES ('${g!.id}','${other}')`);
    const id = await timer(owner, { tripId: t, escalationLevel: 3, notifyTripCrewEnabled: true });
    await sql(`UPDATE public.safe_return_sessions SET subgroup_id='${g!.id}' WHERE id='${id}'`);
    await overdue(id); await processExpiredSessions(bridge.client);
    assert.ok((await alerts(mate)).some((a) => a.body.includes(AREA)), "the crew of the session's own trip");
    assert.deepEqual(await alerts(other), [], "the group has nothing to do with this trip");
  });

  it("a crew member who does not get the trip still reads, extends, confirms and cancels the timer tied to it", async () => {
    const host = await user("srhost"), owner = await user("srcrew");
    const t = await trip([owner], host);
    const ask = async (id: string, verb: string, body?: unknown) => (await call("POST", `/me/safe-return/sessions/${id}/${verb}`, owner, body)).status;
    const first = await timer(owner, { tripId: t });
    await block(host, owner);
    assert.equal((await call("GET", `/trips/${t}`, owner)).status, 404, "CONTROL: the trip itself is not found");
    await overdue(first); await processExpiredSessions(bridge.client);
    const active = (await call("GET", "/me/safe-return/sessions/active", owner)).body.session;
    assert.deepEqual([active.id, active.tripId, active.status], [first, t, "missed"]);
    assert.equal(await ask(first, "extend", { minutes: 15 }), 200);
    assert.equal(await ask(first, "cancel"), 200);
    const second = await timer(owner);
    await sql(`UPDATE public.safe_return_sessions SET trip_id='${t}' WHERE id='${second}'`);
    await overdue(second); await processExpiredSessions(bridge.client);
    assert.equal(await ask(second, "confirm"), 200);
    assert.equal((await call("GET", "/me/safe-return/sessions/active", owner)).body.session, null);
  });

  it("an alert across a block still goes out, without the place", async () => {
    const owner = await user("sralert"), friend = await user("srblocked"), ok = await user("srok");
    await here(owner);
    const contacts = [friend, ok].map((contactUserId) => ({ contactMethod: "in_app", contactUserId, canReceiveLiveLocation: false }));
    const id = await timer(owner, { escalationLevel: 1, trustedCircleEnabled: true, contacts });
    await block(owner, friend); await overdue(id); await processExpiredSessions(bridge.client);
    const [toOk] = await alerts(ok), [toBlocked] = await alerts(friend);
    assert.ok(toOk!.body.includes(AREA), "CONTROL");
    assert.ok(toBlocked, "whether to alert across a block is not decided here");
    assert.doesNotMatch(toBlocked.body, /Newtown|Fixtureland/);
  });

  it("a check-in that lands while the alert is being prepared stops the alert", async () => {
    const owner = await user("srsafe"), friend = await user("srwaiting");
    await here(owner);
    const id = await timer(owner, { escalationLevel: 1, trustedCircleEnabled: true, contacts: [{ contactMethod: "in_app", contactUserId: friend }] });
    await overdue(id);
    const gate = hold(/FROM public\."?user_location_state/);
    const sweep = processExpiredSessions(bridge.client);
    await gate.reached;
    assert.equal((await call("POST", `/me/safe-return/sessions/${id}/confirm`, owner)).status, 200);
    gate.release(); await sweep;
    assert.deepEqual(await alerts(friend), []);
  });

  it("the trip map drops the Safe Return point of someone who left, or who is blocked", async () => {
    const host = await user("srmaphost"), owner = await user("srmapcrew");
    const t = await trip([owner], host);
    const [plan] = await sql<{ id: string }>(`INSERT INTO public.trip_plan_items (trip_id,creator_id,title,lat,lng,location_is_private,privacy_scope,visibility)
      VALUES ('${t}','${host}','Dinner',10,10,false,'trip','members') RETURNING id`);
    const id = await timer(owner, { tripId: t, planItemId: plan!.id, notifyTripCrewEnabled: true });
    const points = async () => {
      const r = await call("GET", `/trips/${t}/map-projection`, host);
      assert.equal(r.body.safetyPoints.status, "ok", r.raw);
      return r.body.safetyPoints.items.map((p: any) => p.id);
    };
    assert.deepEqual(await points(), [id], "CONTROL: a current crewmate who notifies the crew");
    await block(owner, host); assert.deepEqual(await points(), []);
    await sql(`DELETE FROM public.blocks WHERE blocker_id='${owner}'`); assert.deepEqual(await points(), [id]);
    await left(t, owner); assert.deepEqual(await points(), []);
  });

  it("a trip stays disrupted when the traveller who needs help is removed; a timer by somebody who was never on it changes nothing", async () => {
    const host = await user("srlchost"), who = await user("srlcgone"), stranger = await user("srlcstranger");
    const t = await trip([who], host); await here(who);
    const state = async () => { const r = await call("GET", `/trips/${t}/lifecycle`, host); assert.equal(r.status, 200, r.raw); assert.deepEqual(r.body.unread, []); return r.body.lifecycle; };
    const calm = await state(); assert.notEqual(calm, "DISRUPTED");
    await sql(`INSERT INTO public.safe_return_sessions (user_id,trip_id,status,escalation_level,notify_trip_crew_enabled,timer_end_at) VALUES ('${stranger}','${t}','missed',3,true,now()-interval '1 hour')`);
    assert.equal(await state(), calm);
    const id = await timer(who, { tripId: t, escalationLevel: 3, notifyTripCrewEnabled: true });
    await overdue(id); await processExpiredSessions(bridge.client);
    assert.equal(await state(), "DISRUPTED", "CONTROL: while the traveller is on the trip");
    assert.equal((await call("DELETE", `/trips/${t}/members/${who}`, host)).status, 200);
    assert.equal((await sql(`SELECT 1 FROM public.trip_members WHERE trip_id='${t}' AND user_id='${who}'`)).length, 0);
    assert.equal(await state(), "DISRUPTED");
    assert.equal((await call("POST", `/me/safe-return/sessions/${id}/confirm`, who)).status, 200);
    assert.equal(await state(), calm, "the traveller is safe");
  });

  // A removal deletes the membership, so a missing one says nothing about whether the timer is real.
  for (const [path, kernelOn] of [["the direct delete", false], ["the trip kernel", true]] as const) {
    it(`a traveler the host removes while the timer runs is still reported missing: ${path}`, async () => {
      const host = await user("srhost"), mate = await user("srmate");
      const t = await trip([mate], host);
      const missing = async () => {
        const who = await user("srremoved"); await here(who);
        await sql(`INSERT INTO public.trip_members (trip_id,user_id,role,status) VALUES ('${t}','${who}','member','accepted')`);
        const id = await timer(who, { tripId: t, escalationLevel: 3, notifyHostEnabled: true, notifyTripCrewEnabled: true });
        const removed = await call("DELETE", `/trips/${t}/members/${who}`, host);
        assert.equal(removed.status, 200, removed.raw);
        assert.equal((await sql(`SELECT 1 FROM public.trip_members WHERE trip_id='${t}' AND user_id='${who}'`)).length, 0);
        assert.equal((await sql(`SELECT 1 FROM public.trip_events WHERE trip_id='${t}' AND payload_json::text LIKE '%${who}%'`)).length > 0, kernelOn, "CONTROL: the path under test");
        await overdue(id); return id;
      };
      await withKernel(kernelOn, async () => {
        const id = await missing(); await processExpiredSessions(bridge.client);
        for (const to of [host, mate]) {
          const told = await alerts(to);
          assert.ok(told.length > 0, "the host and the crewmate are told");
          for (const a of told) assert.doesNotMatch(a.body, /Newtown|Fixtureland/);
        }
        assert.ok(await eventsOf(id, "host_notified") > 0 && await eventsOf(id, "crew_notified") > 0);

        // The crew cannot be read: the host is still told, and the missing crew alert is written down.
        const before = { host: (await alerts(host)).length, mate: (await alerts(mate)).length };
        const second = await missing();
        bridge.faults.push(({ target }) => target === "trip_members" ? { status: 500, body: { code: "57P01", message: "outage" } } : null);
        try { await processExpiredSessions(bridge.client); } finally { bridge.faults.length = 0; }
        assert.ok((await alerts(host)).length > before.host, "a failed membership read does not stop the host alert");
        assert.equal((await alerts(mate)).length, before.mate);
        assert.ok(await eventsOf(second, "crew_alert_incomplete") > 0 && await eventsOf(second, "crew_notified") === 0);

        // The trip itself cannot be read: the crew is still told, and the missing host alert is written down.
        const third = await missing();
        bridge.faults.push(({ target }) => target === "trips" ? { status: 500, body: { code: "57P01", message: "outage" } } : null);
        try { await processExpiredSessions(bridge.client); } finally { bridge.faults.length = 0; }
        assert.ok((await alerts(mate)).length > before.mate, "a failed trip read does not stop the crew alert");
        assert.ok(await eventsOf(third, "host_alert_incomplete") > 0 && await eventsOf(third, "host_notified") === 0);
      });
    });
  }
});

// 4399 closed these to clients; the row policies and older files proved above are still there.
import { clientRightsAsBefore4399 } from "./clientRights.js";
clientRightsAsBefore4399("safe_return_live_shares", "user_location_state");
