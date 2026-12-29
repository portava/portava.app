/**
 * census-layover L132 / L158 / L166 / L203 / L124 / L277 — the crew location
 * share, end to end over `routes/layoverCrewLocation.ts`:
 *
 *   GET    /api/airport/sessions/:id/crew/location
 *   POST   /api/airport/sessions/:id/crew/location
 *   DELETE /api/airport/sessions/:id/crew/location
 *   PUT    /api/airport/sessions/:id/crew/location/precise-control
 *
 * Against `fakeLayoverDb`: no RLS, FK or trigger is modelled here — those are
 * 3996's and are executed on PGlite in src/test/layoverCrewLocationMigration.test.ts.
 * What this proves is that the ROUTE never relies on them: every rule the
 * schema enforces is enforced in the route as well, and fails closed.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/services/layover/__tests__/layoverCrewLocationRoute.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../../../lib/http.js"; import { logger as rootLogger } from "../../../lib/logger.js";
import crewLocationRouter from "../../../routes/layoverCrewLocation.js";
import { createClient } from "@supabase/supabase-js";
import { deleteOwnGrants, readPreciseControl, upsertCrewGrant, writePreciseControl } from "../LayoverCrewLocationStore.js";
import { makeLayoverDb, airportRow, sessionRow } from "../../../test/helpers/fakeLayoverDb.js";

let server: http.Server;
let base: string;

const TOKENS = { a: "tok-a", b: "tok-b", c: "tok-c", d: "tok-d" } as const;
const USERS = { a: "user-a", b: "user-b", c: "user-c", d: "user-d" } as const;
const SESS = { a: "session-a", b: "session-b", c: "session-c", d: "session-d" } as const;
const CREW = "crew-1";
const OTHER_CREW = "crew-2";
const H = 3_600_000;
const MIN = 60_000;

type Reply = { status: number; body: any };

function call(token: string, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body === undefined ? null : JSON.stringify(body);
    const r = http.request(
      {
        hostname: url.hostname, port: Number(url.port), path: url.pathname, method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let p: any;
          try { p = JSON.parse(raw); } catch { p = raw; }
          resolve({ status: res.statusCode ?? 0, body: p });
        });
      },
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

const loc = (session: string, suffix = "") => `/api/airport/sessions/${session}/crew/location${suffix}`;
const iso = (ms: number) => new Date(ms).toISOString();

interface StageOpts {
  flagOn?: boolean;
  grants?: Record<string, any>[];
  controls?: Record<string, any>[];
  blocks?: Record<string, any>[];
  failures?: Record<string, { message: string; code?: string }>;
  memberOver?: Partial<Record<keyof typeof USERS, Record<string, any>>>;
  sessionOver?: Partial<Record<keyof typeof USERS, Record<string, any>>>;
  paused?: Array<keyof typeof USERS>;
  zones?: Record<string, any>[];
  wrap?: (db: any) => any;
}

function stage(o: StageOpts = {}) {
  const now = Date.now();
  const s = (k: keyof typeof USERS, departH: number) =>
    sessionRow({ id: SESS[k], user_id: USERS[k], departure_time: iso(now + departH * H), ...(o.sessionOver?.[k] ?? {}) });
  const member = (k: keyof typeof USERS, crew: string, role: string) =>
    ({ crew_id: crew, user_id: USERS[k], session_id: SESS[k], role, joined_at: iso(now - 30 * MIN), left_at: null, ...(o.memberOver?.[k] ?? {}) });
  const tables: Record<string, any[]> = {
    feature_flags: [
      { flag: "airport_mode_enabled", enabled: true },
      { flag: "layover_crew_location_enabled", enabled: o.flagOn ?? true },
    ],
    airport_profiles: [airportRow()],
    layover_sessions: [s("a", 9), s("b", 5), s("c", 6), s("d", 7)],
    layover_crews: [
      { id: CREW, city: "taoyuan", airport_ref: "TPE", created_by: USERS.a, created_session_id: SESS.a, title: "Ramen", meeting_point_label: "T2 food court", status: "open", max_members: 6, expires_at: iso(now + 8 * H), created_at: iso(now - H), updated_at: iso(now - H) },
      { id: OTHER_CREW, city: "taoyuan", airport_ref: "TPE", created_by: USERS.c, created_session_id: SESS.c, title: "Temples", meeting_point_label: null, status: "open", max_members: 6, expires_at: iso(now + 8 * H), created_at: iso(now - H), updated_at: iso(now - H) },
    ],
    layover_crew_members: [member("a", CREW, "owner"), member("b", CREW, "member"), member("c", OTHER_CREW, "owner")],
    layover_crew_location_grants: o.grants ?? [],
    layover_crew_location_controls: o.controls ?? [],
    layover_events: [],
    blocks: o.blocks ?? [],
    profiles: [
      { id: USERS.a, handle: "ann", name: "Ann", avatar_url: null },
      { id: USERS.b, handle: "bo", name: "Bo", avatar_url: null },
      { id: USERS.c, handle: "cy", name: "Cy", avatar_url: null },
    ],
    profile_privacy_settings: [{ user_id: USERS.a, show_real_name: true }],
    location_preferences: (["a", "b", "c", "d"] as const).map((k) => ({ user_id: USERS[k], location_mode: "city", sharing_paused: (o.paused ?? []).includes(k) })),
    protected_zones: o.zones ?? [],
  };
  _setTestClient(
    (o.wrap ?? ((db) => db))(makeLayoverDb(tables, {
      users: { [TOKENS.a]: USERS.a, [TOKENS.b]: USERS.b, [TOKENS.c]: USERS.c, [TOKENS.d]: USERS.d },
      failures: o.failures ?? {},
    })),
    true,
  );
  return { tables, now };
}

function grantRow(k: "a" | "b", over: Record<string, any> = {}) {
  const now = Date.now();
  return {
    crew_id: CREW, user_id: USERS[k], session_id: SESS[k], purpose: "presence_in_context", precision: "area",
    label: k === "a" ? "Night market" : "Gate B12", lat: null, lng: null,
    granted_at: iso(now - 5 * MIN), expires_at: iso(now + 50 * MIN), ...over,
  };
}

before(() => {
  const app = express();
  app.use(express.json());
  app.use((r: any, _res: any, next: any) => { r.log = { error() {}, info() {}, warn() {}, debug() {} }; next(); });
  app.use("/api", crewLocationRouter);
  return new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      base = `http://127.0.0.1:${(server.address() as any).port}`;
      resolve();
    });
  });
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("the flag: seeded OFF, and stopping a share is never gated", () => {
  it("OFF: the read says the surface does not exist; the writes refuse; stop still works", async () => {
    const { tables } = stage({ flagOn: false, grants: [grantRow("a")] });
    const read = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.equal(read.body.available, false);
    assert.equal(JSON.stringify(read.body).includes("Night market"), false);
    const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", expiresAt: iso(Date.now() + 30 * MIN) });
    assert.equal(share.status, 404);
    assert.equal(share.body.error, "feature_disabled");
    const control = await call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: true });
    assert.equal(control.status, 404);
    const stop = await call(TOKENS.a, "DELETE", loc(SESS.a));
    assert.equal(stop.status, 200, JSON.stringify(stop.body));
    assert.equal(tables.layover_crew_location_grants.length, 0);
  });
});

describe("L132 — explicit, scoped, auto-expiring", () => {
  it("a traveller in no crew has nothing to share with", async () => {
    stage();
    const read = await call(TOKENS.d, "GET", loc(SESS.d));
    assert.equal(read.status, 200);
    assert.equal(read.body.inCrew, false);
    const share = await call(TOKENS.d, "POST", loc(SESS.d), { label: "Old town", expiresAt: iso(Date.now() + 30 * MIN) });
    assert.equal(share.status, 409);
    assert.equal(share.body.reason, "not_in_crew");
  });

  it("someone else's session is not found", async () => {
    stage();
    const read = await call(TOKENS.b, "GET", loc(SESS.a));
    assert.equal(read.status, 404);
  });

  it("an area share is stored without a coordinate and is seen by a crewmate, persisted not echoed", async () => {
    const { tables } = stage();
    const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Night market", expiresAt: iso(Date.now() + 60 * MIN), lat: 25.03, lng: 121.56 });
    assert.equal(share.status, 200, JSON.stringify(share.body));
    assert.equal(tables.layover_crew_location_grants.length, 1);
    const row = tables.layover_crew_location_grants[0];
    assert.equal(row.precision, "area");
    assert.equal(row.purpose, "presence_in_context");
    assert.equal(row.lat, null);
    assert.equal(row.lng, null);
    assert.equal(row.session_id, SESS.a);

    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.inCrew, true);
    assert.equal(b.body.crewmates.length, 1);
    const seen = b.body.crewmates[0];
    assert.equal(seen.userId, USERS.a);
    assert.equal(seen.label, "Night market");
    assert.equal(seen.handle, "ann");
    assert.equal(seen.position, null);
    assert.equal(seen.ring, null);
    assert.equal(b.body.mine, null);

    const a = await call(TOKENS.a, "GET", loc(SESS.a));
    assert.equal(a.body.mine.label, "Night market");
    assert.equal(a.body.preciseControl.enabled, false, "off by default");
  });

  it("a body with no expiry, or one past four hours, is refused", async () => {
    stage();
    const pin = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town" });
    assert.equal(pin.status, 400);
    assert.equal(pin.body.reason, "expiry_required");
    const long = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", expiresAt: iso(Date.now() + 5 * H) });
    assert.equal(long.status, 400);
    assert.equal(long.body.reason, "expiry_invalid");
  });

  it("audits the share with precision and times only — never the label or a coordinate", async () => {
    const { tables } = stage({ controls: [{ crew_id: CREW, user_id: USERS.a, precise_sharing_enabled: true }] });
    await call(TOKENS.a, "POST", loc(SESS.a), { label: "Gate B12", precision: "exact", expiresAt: iso(Date.now() + 30 * MIN), lat: 25.0797, lng: 121.2342 });
    const ev = tables.layover_events.find((e) => e.event_type === "crew_location_shared");
    assert.ok(ev, "an audit row is written");
    const meta = JSON.stringify(ev.metadata);
    assert.equal(meta.includes("Gate B12"), false);
    assert.equal(meta.includes("25.07"), false);
    assert.deepEqual(Object.keys(ev.metadata).sort(), ["crewId", "endsAt", "precision"]);
  });
});

describe("L158 — scoped to the session, and gone when its scope ends", () => {
  it("is cut at boarding", async () => {
    const boarding = Date.now() + 30 * MIN;
    stage({ sessionOver: { a: { boarding_time: iso(boarding) } } });
    const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", expiresAt: iso(Date.now() + 60 * MIN) });
    assert.equal(share.status, 200, JSON.stringify(share.body));
    assert.equal(share.body.endsBecause, "boarding");
    assert.equal(Math.abs(Date.parse(share.body.mine.endsAt) - boarding) < 1000, true);
  });

  it("an expired share is neither shown nor kept", async () => {
    const { tables } = stage({ grants: [grantRow("a", { expires_at: iso(Date.now() - MIN) })] });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.body.crewmates.length, 0);
    assert.equal(tables.layover_crew_location_grants.length, 0, "purged on read");
  });

  it("a member who left the crew is neither shown nor kept", async () => {
    const { tables } = stage({ grants: [grantRow("a")], memberOver: { a: { left_at: iso(Date.now() - MIN) } } });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.body.crewmates.length, 0);
    assert.equal(tables.layover_crew_location_grants.length, 0);
  });

  it("a sharer whose layover ended is neither shown nor kept", async () => {
    const { tables } = stage({ grants: [grantRow("b")], sessionOver: { b: { status: "completed" } } });
    const a = await call(TOKENS.a, "GET", loc(SESS.a));
    assert.equal(a.body.crewmates.length, 0);
    assert.equal(tables.layover_crew_location_grants.length, 0);
  });

  it("stop sharing deletes the row and is audited", async () => {
    const { tables } = stage({ grants: [grantRow("a")] });
    const stop = await call(TOKENS.a, "DELETE", loc(SESS.a));
    assert.equal(stop.status, 200);
    assert.equal(tables.layover_crew_location_grants.length, 0);
    assert.ok(tables.layover_events.some((e) => e.event_type === "crew_location_stopped"));
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.body.crewmates.length, 0);
  });

  it("an unreadable grant table is a 503, never an empty crew", async () => {
    stage({ failures: { "layover_crew_location_grants:select": { message: "boom" } } });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.status, 503);
  });
});

describe("L166 — precise sharing is a separate control, off by default", () => {
  it("exact refuses until the control is on, stores the point when it is, and is deleted when it goes off", async () => {
    const { tables } = stage();
    const body = { label: "Gate B12", precision: "exact", expiresAt: iso(Date.now() + 30 * MIN), lat: 25.0797, lng: 121.2342 };
    const refused = await call(TOKENS.a, "POST", loc(SESS.a), body);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.reason, "precise_control_off");
    assert.equal(tables.layover_crew_location_grants.length, 0);

    const on = await call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: true });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.preciseControl.enabled, true);

    const shared = await call(TOKENS.a, "POST", loc(SESS.a), body);
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    assert.equal(tables.layover_crew_location_grants[0].lat, 25.0797);
    assert.equal(tables.layover_crew_location_grants[0].purpose, "live_session_sharing");
    const seen = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.deepEqual(seen.body.crewmates[0].position, { lat: 25.0797, lng: 121.2342 });

    const off = await call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: false });
    assert.equal(off.status, 200);
    assert.equal(tables.layover_crew_location_grants.length, 0, "turning precise off ends the precise share");
    const after = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(after.body.crewmates.length, 0);
  });

  it("the control body is strict", async () => {
    stage();
    const bad = await call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: "yes" });
    assert.equal(bad.status, 400);
  });

  it("a point inside a protected place is stored without its coordinate", async () => {
    const { tables } = stage({
      controls: [{ crew_id: CREW, user_id: USERS.a, precise_sharing_enabled: true }],
      zones: [{ id: "z1", category: "private_residence", action: null, privacy_floor: null, shape: "circle", center_lat: 25.0797, center_lng: 121.2342, radius_meters: 400, ring: null, jurisdiction: null, policy_ref: null, active: true }],
    });
    const shared = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Somewhere", precision: "exact", expiresAt: iso(Date.now() + 30 * MIN), lat: 25.0797, lng: 121.2342 });
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    assert.equal(shared.body.downgraded, "protected_zone");
    assert.equal(tables.layover_crew_location_grants[0].lat, null);
  });
});

describe("L203 / L124 — membership and the explicit grant decide who sees what", () => {
  it("someone in another crew sees nothing of this crew's shares", async () => {
    stage({ grants: [grantRow("a")] });
    const c = await call(TOKENS.c, "GET", loc(SESS.c));
    assert.equal(c.status, 200);
    assert.equal(c.body.crewmates.length, 0);
    assert.equal(JSON.stringify(c.body).includes("Night market"), false);
  });

  it("a block in either direction withholds both shares", async () => {
    stage({ grants: [grantRow("a"), grantRow("b")], blocks: [{ blocker_id: USERS.b, blocked_id: USERS.a }] });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.body.crewmates.length, 0);
    assert.equal(b.body.mine.label, "Gate B12");
    const a = await call(TOKENS.a, "GET", loc(SESS.a));
    assert.equal(a.body.crewmates.length, 0);
  });

  it("an unreadable block list withholds every crewmate, and says so", async () => {
    stage({ grants: [grantRow("a"), grantRow("b")], failures: { "blocks:select": { message: "boom" } } });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.status, 200);
    assert.equal(b.body.crewmates.length, 0);
    assert.equal(b.body.crewmatesWithheld, "blocks_unreadable");
    assert.equal(b.body.mine.label, "Gate B12");
  });

  it("a crewmate who paused sharing is withheld, and cannot start a share", async () => {
    stage({ grants: [grantRow("a")], paused: ["a"] });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.body.crewmates.length, 0);
    const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", expiresAt: iso(Date.now() + 30 * MIN) });
    assert.equal(share.status, 409);
    assert.equal(share.body.reason, "sharing_paused");
  });

  it("a venue share is drawn as a ring, never as the point that was sent", async () => {
    const { tables } = stage();
    await call(TOKENS.a, "POST", loc(SESS.a), { label: "Café", precision: "venue", expiresAt: iso(Date.now() + 30 * MIN), lat: 25.03301, lng: 121.56541 });
    assert.notEqual(tables.layover_crew_location_grants[0].lat, 25.03301);
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.body.crewmates[0].position, null);
    assert.equal(b.body.crewmates[0].ring.radiusMeters, 150);
  });
});

describe("L277 — proximity inside the crew, after the viewer's own opt-in", () => {
  it("a bucket, only when both share a point", async () => {
    stage({
      grants: [
        grantRow("a", { precision: "venue", lat: 25.0335, lng: 121.5655 }),
        grantRow("b", { precision: "venue", lat: 25.0337, lng: 121.5657 }),
      ],
    });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.body.crewmates[0].proximity, "together");
    stage({ grants: [grantRow("a", { precision: "venue", lat: 25.0335, lng: 121.5655 }), grantRow("b")] });
    const b2 = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b2.body.crewmates[0].proximity, null, "the viewer shares no point, so no proximity");
  });
});

describe("the read is this crew's, and only this crew's", () => {
  it("other crews' shares are not read at all — thirteen of them cannot fill this crew's read", async () => {
    const others = Array.from({ length: 13 }, (_, i) => ({
      ...grantRow("b"), crew_id: `crew-other-${i}`, user_id: `user-other-${i}`, session_id: `session-other-${i}`, label: `Elsewhere ${i}`,
    }));
    stage({ grants: [grantRow("a"), ...others] });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.crewmates.length, 1);
    assert.equal(JSON.stringify(b.body).includes("Elsewhere"), false);
  });

  it("L277: a viewer who shares nothing gets no proximity for anyone", async () => {
    stage({ grants: [grantRow("a", { precision: "venue", lat: 25.0335, lng: 121.5655 })] });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.body.mine, null);
    assert.equal(b.body.crewmates[0].proximity, null);
  });
});

// census-layover L294 (wave 5): `publishableUserIds` is a LayoverRead. A degraded
// consent read is "could not check", never "nobody consented" and never "paused".
describe("L294 — an unreadable sharing-preferences read is said as one", () => {
  it("the read withholds every crewmate and names the consent read", async () => {
    stage({ grants: [grantRow("a"), grantRow("b")], failures: { "location_preferences:select": { message: "boom" } } });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.crewmates.length, 0);
    assert.equal(b.body.crewmatesWithheld, "sharing_preferences_unreadable");
  });

  it("a share whose sharer's own settings cannot be read is a 503, not 'paused'", async () => {
    stage({ failures: { "location_preferences:select": { message: "boom" } } });
    const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", expiresAt: iso(Date.now() + 30 * MIN) });
    assert.equal(share.status, 503, JSON.stringify(share.body));
    assert.notEqual(share.body.reason, "sharing_paused");
  });
});

describe("a phone whose clock is wrong", () => {
  it("the read says how many seconds each share has left, so a phone's wrong clock does not matter", async () => {
    stage({ grants: [grantRow("a", { expires_at: iso(Date.now() + 50 * MIN) }), grantRow("b", { expires_at: iso(Date.now() + 20 * MIN) })] });
    const { body } = await call(TOKENS.b, "GET", loc(SESS.b));
    for (const [share, minutes] of [[body.mine, 20], [body.crewmates[0], 50]] as const) {
      assert.ok(Number.isInteger(share.secondsRemaining), JSON.stringify(share));
      assert.ok(share.secondsRemaining <= minutes * 60 && share.secondsRemaining > minutes * 60 - 10, String(share.secondsRemaining));
    }
  });

  it("a share asked for by its length runs that long from the server's clock, whatever end the phone wrote", async () => {
    for (const phoneAheadMs of [2 * H, -2 * H, 10 * H]) {
      const { tables } = stage();
      const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", minutes: 60, expiresAt: iso(Date.now() + phoneAheadMs + 60 * MIN) });
      assert.equal(share.status, 200, JSON.stringify(share.body));
      const row = tables.layover_crew_location_grants[0];
      assert.equal(Date.parse(row.expires_at) - Date.parse(row.granted_at), 60 * MIN);
      assert.ok(Math.abs(Date.parse(row.granted_at) - Date.now()) < 10_000);
    }
    assert.equal((await call(TOKENS.a, "GET", loc(SESS.a))).body.acceptsMinutes, true);
  });

  it("a length meets the same limits as a time: the ceiling, and the traveller's own boarding", async () => {
    const { tables } = stage({ sessionOver: { a: { boarding_time: iso(Date.now() + 30 * MIN) } } });
    for (const [minutes, reason] of [[241, "expiry_invalid"], [Number.MAX_SAFE_INTEGER, "expiry_invalid"], [0, "invalid_body"], [-5, "invalid_body"], [1.5, "invalid_body"], ["60", "invalid_body"]] as const) {
      const refused = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", minutes, expiresAt: iso(Date.now() + 30 * MIN) });
      assert.equal(refused.status, 400, `${minutes}: ${JSON.stringify(refused.body)}`);
      assert.equal(refused.body.reason, reason, String(minutes));
    }
    assert.equal(tables.layover_crew_location_grants.length, 0);
    const cut = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", minutes: 240 });
    assert.equal(cut.status, 200, JSON.stringify(cut.body));
    assert.equal(cut.body.endsBecause, "boarding");
    assert.ok(Date.parse(tables.layover_crew_location_grants[0].expires_at) <= Date.now() + 30 * MIN);
  });
});

describe("a change the app has given up on", () => {
  it("is not written after the limit that the read names, and the answer does not say that nothing was saved", async (t) => {
    const { tables } = stage();
    const { body } = await call(TOKENS.a, "GET", loc(SESS.a));
    const limits: number[] = [];
    t.mock.method(AbortSignal, "timeout", (ms: number) => { limits.push(ms); return AbortSignal.abort(); });
    const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", minutes: 60 });
    const control = await call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: true });
    for (const late of [share, control]) {
      assert.equal(late.status, 503, JSON.stringify(late.body));
      assert.match(late.body.message, /may or may not have been saved/);
    }
    assert.equal(tables.layover_crew_location_grants.length, 0);
    assert.equal(tables.layover_crew_location_controls.length, 0);
    assert.equal(limits.length, 2);
    for (const ms of limits) assert.ok(ms > 15_000 && ms < body.lateWriteSeconds * 1000, `${ms} against ${body.lateWriteSeconds} s`);
  });
});

describe("a write without a clear answer from the database", () => {
  const share = { label: "Old town", minutes: 60 };
  const changes = [
    ["share", "layover_crew_location_grants:upsert", () => call(TOKENS.a, "POST", loc(SESS.a), share), /not shared/],
    ["stop", "layover_crew_location_grants:delete", () => call(TOKENS.a, "DELETE", loc(SESS.a)), /could not be un-shared/],
    ["exact switch", "layover_crew_location_controls:upsert", () => call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: true }), /not saved/],
  ] as const;
  for (const [what, op, send, refused] of changes) {
    it(`${what}: lost is told as uncertain with its reason, refused as refused`, async () => {
      stage({ failures: { [op]: { message: "TypeError: fetch failed" } } });
      const lost = await send();
      assert.equal(lost.status, 503);
      assert.equal(lost.body.reason, "write_unconfirmed");
      assert.match(lost.body.message, /could not confirm/);
      assert.doesNotMatch(lost.body.message, refused);
      stage({ failures: { [op]: { message: "3996: no", code: "23514" } } });
      const no = await send();
      assert.equal(no.status, 503);
      assert.equal(no.body.reason, undefined);
      assert.match(no.body.message, refused);
    });
  }

  it("the time limit gives the same reason", async (t) => {
    stage();
    t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
    assert.equal((await changes[0][2]()).body.reason, "write_unconfirmed");
    assert.equal((await changes[2][2]()).body.reason, "write_unconfirmed");
  });

  it("switching exact off: an exact share whose end is not confirmed is not said to go on", async () => {
    stage({ failures: { "layover_crew_location_grants:delete": { message: "TypeError: fetch failed" } } });
    const off = await call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: false });
    assert.equal(off.body.reason, "write_unconfirmed");
    assert.match(off.body.message, /^Exact sharing is off, but Rumazi could not confirm/);
  });

  // The installed supabase-js client, so that what it makes of each answer is not assumed.
  const answers: Array<[string, () => Promise<Response>, string]> = [
    ["the connection breaks", async () => { throw new TypeError("fetch failed"); }, "write_unconfirmed"],
    ["a gateway answers in HTML", async () => new Response("<html>", { status: 502 }), "write_unconfirmed"],
    ["a gateway answers in JSON", async () => Response.json({ message: "upstream", code: 502 }, { status: 502 }), "write_unconfirmed"],
    ["the answer to a saved write is cut", async () => new Response('[{"crew_', { status: 201 }), "write_unconfirmed"],
    ["PostgREST loses the database during the statement", async () => Response.json({ code: "PGRST001", message: "x" }, { status: 503 }), "write_unconfirmed"],
    ["the database is shut down", async () => Response.json({ code: "57P01", message: "x" }, { status: 500 }), "write_unconfirmed"],
    ["the statement took too long", async () => Response.json({ code: "57014", message: "x" }, { status: 500 }), "write_failed"],
    ["a rule refuses", async () => Response.json({ code: "23514", message: "x" }, { status: 400 }), "write_failed"],
    ["the table is not there", async () => Response.json({ code: "PGRST205", message: "x" }, { status: 404 }), "write_failed"],
  ];
  for (const [what, answer, reason] of answers) {
    it(`the store, when ${what}: ${reason}`, async () => {
      const db = createClient("http://db.invalid", "k", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: answer as typeof fetch } });
      const signal = new AbortController().signal, now = new Date().toISOString();
      const grant = { purpose: "presence_in_context", precision: "area", label: "Old town", lat: null, lng: null, grantedAt: now, expiresAt: now } as any;
      for (const out of [
        await upsertCrewGrant(db, { crewId: CREW, userId: USERS.a, sessionId: SESS.a }, grant, signal),
        await writePreciseControl(db, CREW, USERS.a, true, now, signal),
        await deleteOwnGrants(db, USERS.a, SESS.a),
      ]) assert.deepEqual(out, { ok: false, reason });
    });
  }
});

describe("a Stop that comes while an earlier share is still being worked on", () => {
  /** Runs `during` once, just before the answer of `op` on `table` is made. */
  const pausing = (table: string, op: string, during: () => Promise<unknown>) => (db: any) => ({
    ...db,
    from(name: string) {
      const q = db.from(name);
      let hit = false;
      const start = q[op], end = q.maybeSingle, list = q.then, first = async () => { if (hit) { hit = false; const run = during; during = async () => {}; await run(); } };
      if (name === table) {
        q[op] = (...a: unknown[]) => { hit = true; return start(...a); };
        q.maybeSingle = async () => { await first(); return end(); }; q.then = (ok: any, no: any) => first().then(() => new Promise((r) => { list(r, r); })).then(ok, no); // read as one row or as a list
      }
      return q;
    },
  });
  const old = { label: "Old town", minutes: 60 };

  for (const [when, table, op] of [["while the layover itself is still being read, before", "layover_sessions", "select"], ["before", "layover_crew_location_controls", "select"], ["during", "layover_crew_location_grants", "upsert"]] as const) {
    it(`${when} its write: the share does not run and says why`, async () => {
      let stop: Reply | undefined;
      const { tables } = stage({ wrap: pausing(table, op, async () => { stop = await call(TOKENS.a, "DELETE", loc(SESS.a)); }) });
      const share = await call(TOKENS.a, "POST", loc(SESS.a), old);
      assert.equal(stop?.status, 200);
      assert.equal(tables.layover_crew_location_grants.length, 0);
      assert.equal(share.status, 409, JSON.stringify(share.body));
      assert.equal(share.body.reason, "stopped");
      assert.equal(tables.layover_events.some((e) => e.event_type === "crew_location_shared"), false);
    });
  }

  for (const [method, path, body] of [["POST", loc(SESS.a), old], ["PUT", `${loc(SESS.a)}/precise-control`, { enabled: true }]] as const) {
    it(`${method} ${path.split("/").at(-1)}: its time limit runs from its arrival, not from when the layover was read`, async () => {
      const timeout = AbortSignal.timeout, limits: number[] = [];
      let byThen: number[] | undefined;
      stage({ wrap: pausing("layover_sessions", "select", async () => { byThen = [...limits]; }) });
      AbortSignal.timeout = (ms) => { limits.push(ms); return timeout.call(AbortSignal, ms); };
      try { assert.equal((await call(TOKENS.a, method, path, body)).status, 200); } finally { AbortSignal.timeout = timeout; }
      assert.deepEqual(byThen, [20_000]);
    });
  }

  it("a share that waited past a Stop does not replace the one made after it", async () => {
    const { tables } = stage({ wrap: pausing("layover_crew_location_controls", "select", async () => {
      await call(TOKENS.a, "DELETE", loc(SESS.a));
      assert.equal((await call(TOKENS.a, "POST", loc(SESS.a), { label: "Gate B12", minutes: 30 })).status, 200);
    }) });
    assert.equal((await call(TOKENS.a, "POST", loc(SESS.a), old)).body.reason, "stopped");
    assert.deepEqual(tables.layover_crew_location_grants.map((g) => g.label), ["Gate B12"]);
  });

  it("taking such a share back leaves one that was made in the meantime", async () => {
    const stopFirst = pausing("layover_crew_location_grants", "upsert", async () => { await call(TOKENS.a, "DELETE", loc(SESS.a)); await new Promise((r) => setTimeout(r, 5)); });
    let again = false;
    const { tables } = stage({ wrap: (plain) => { const db = stopFirst(plain); return { ...db, from(name: string) {
      const q = db.from(name), { in: among, then } = q;
      if (name !== "layover_crew_location_grants") return q;
      q.in = (...a: unknown[]) => {
        among(...a);
        q.then = async (ok: any, no: any) => { if (!again) { again = true; await call(TOKENS.a, "POST", loc(SESS.a), { label: "Gate B12", minutes: 30 }); } return then(ok, no); };
        return q;
      };
      return q;
    } }; } });
    assert.equal((await call(TOKENS.a, "POST", loc(SESS.a), old)).body.reason, "stopped");
    assert.equal(again, true);
    assert.deepEqual(tables.layover_crew_location_grants.map((g) => g.label), ["Gate B12"]);
  });

  it("a share that cannot be taken back is told as uncertain", async () => {
    const failures: StageOpts["failures"] = {};
    stage({ failures, wrap: pausing("layover_crew_location_grants", "upsert", async () => {
      await call(TOKENS.a, "DELETE", loc(SESS.a));
      failures["layover_crew_location_grants:delete"] = { message: "refused", code: "42501" };
    }) });
    assert.equal((await call(TOKENS.a, "POST", loc(SESS.a), old)).body.reason, "write_unconfirmed");
  });

  it("a share made after Stop runs, and one person's Stop does not touch another's share", async () => {
    const { tables } = stage({ wrap: pausing("layover_crew_location_controls", "select", async () => { await call(TOKENS.b, "DELETE", loc(SESS.b)); }) });
    await call(TOKENS.a, "DELETE", loc(SESS.a));
    const share = await call(TOKENS.a, "POST", loc(SESS.a), old);
    assert.equal(share.status, 200, JSON.stringify(share.body));
    assert.equal(tables.layover_crew_location_grants.length, 1);
  });

  it("a Stop that failed: the refused share speaks only of itself, for an earlier share still runs", async () => {
    let stop: Reply | undefined;
    const { tables } = stage({
      grants: [grantRow("a", { label: "First" })],
      failures: { "layover_crew_location_grants:delete": { message: "deadlock detected", code: "40P01" } },
      wrap: pausing("layover_crew_location_controls", "select", async () => { stop = await call(TOKENS.a, "DELETE", loc(SESS.a)); }),
    });
    const share = await call(TOKENS.a, "POST", loc(SESS.a), old);
    assert.equal(stop?.status, 503);
    assert.equal(share.status, 409, JSON.stringify(share.body));
    assert.equal(share.body.reason, "stopped");
    assert.deepEqual(tables.layover_crew_location_grants.map((g) => g.label), ["First"]);
    assert.equal(share.body.message, "You pressed Stop after this, so this request to share was not carried out.");
  });

  it("a share that was saved and then ended is not told as never carried out", async () => {
    stage({ wrap: pausing("layover_crew_location_grants", "upsert", async () => { await call(TOKENS.a, "DELETE", loc(SESS.a)); }) });
    assert.equal((await call(TOKENS.a, "POST", loc(SESS.a), old)).body.message, "You pressed Stop after this, so the share from this request was ended.");
  });
});

describe("a Stop on one server process and a share on another", () => {
  /** The same routes with a memory of their own, as another instance has them; both use the database of `stage`. */
  let other: http.Server, elsewhere: string;
  before(async () => {
    const again = "../../../routes/layoverCrewLocation.js?another-instance";
    const { default: router } = await import(again);
    assert.notEqual(router, crewLocationRouter);
    const app = express();
    app.use(express.json());
    app.use("/api", router);
    await new Promise<void>((resolve) => { other = app.listen(0, "127.0.0.1", () => resolve()); });
    elsewhere = `http://127.0.0.1:${(other.address() as any).port}`;
  });
  after(() => new Promise<void>((resolve) => other.close(() => resolve())));
  const stopElsewhere = async () => {
    const answer = await fetch(`${elsewhere}${loc(SESS.a)}`, { method: "DELETE", headers: { authorization: `Bearer ${TOKENS.a}` } });
    assert.deepEqual([answer.status, ((await answer.json()) as any).ok], [200, true]);
  };
  const share = (label = "Old town") => call(TOKENS.a, "POST", loc(SESS.a), { label, minutes: 60 });
  /** Runs `during` once, just before `op` on `table` is carried out, or just after it (`saved`). `lose`: its answer is lost. */
  const at = (table: string, op: string, during: () => Promise<unknown>, how: { saved?: boolean; lose?: boolean } = {}) => (db: any) => {
    let left = 1;
    return { ...db, from(name: string) {
      const q = db.from(name), start = q[op], { maybeSingle, then } = q;
      if (name !== table) return q;
      const around = async (carryOut: () => any) => {
        if (left-- <= 0) return carryOut();
        if (!how.saved) await during();
        const out = await carryOut();
        if (how.saved) await during();
        return how.lose ? { data: null, error: { message: "TypeError: fetch failed" } } : out;
      };
      q[op] = (...a: unknown[]) => {
        q.maybeSingle = () => around(maybeSingle);
        q.then = (ok: any, no: any) => around(() => new Promise((r) => { then(r, r); })).then(ok, no);
        return start(...a);
      };
      return q;
    } };
  };

  for (const [when, table, op] of [["before it is written", "layover_crew_location_controls", "select"], ["while it is written", "layover_crew_location_grants", "upsert"]] as const) {
    it(`the Stop comes ${when}: nothing is left running, and the share says why`, async () => {
      const { tables } = stage({ wrap: at(table, op, stopElsewhere) });
      const answer = await share();
      assert.equal(tables.layover_crew_location_grants.length, 0);
      assert.deepEqual([answer.status, answer.body.reason], [409, "stopped"]);
      assert.equal(tables.layover_events.some((e) => e.event_type === "crew_location_shared"), false);
    });
  }

  it("the Stop comes before the share request has looked for one at all: the time of its arrival decides", async () => {
    const { tables } = stage({ wrap: at("layover_sessions", "select", async () => { await new Promise((r) => setTimeout(r, 5)); await stopElsewhere(); }) });
    assert.equal((await share()).body.reason, "stopped");
    assert.equal(tables.layover_crew_location_grants.length, 0);
  });

  it("a share that is made after the Stop runs, whichever process answered it", async () => {
    const { tables } = stage();
    await stopElsewhere();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal((await share("Gate B12")).status, 200);
    assert.deepEqual(tables.layover_crew_location_grants.map((g) => g.label), ["Gate B12"]);
  });

  /** The clock of the server processes, `ms` before or after the one of the database (`new Date()` in the stand-in). */
  const serversOff = (t: any, ms: number) => { const real = Date.now; t.mock.method(Date, "now", () => real() + ms); };
  const soon = () => new Promise((r) => setTimeout(r, 5));

  it("clocks: a Stop noted before the share's first look is found by a server that is behind the database, and missed by one that is ahead", async (t) => {
    for (const [ms, status, left] of [[-3_000, 409, 0], [3_000, 200, 1]] as const) {
      const { tables } = stage({ wrap: at("layover_sessions", "select", async () => { await soon(); await stopElsewhere(); }) });
      serversOff(t, ms);
      const answer = await share();
      t.mock.restoreAll();
      assert.deepEqual([answer.status, tables.layover_crew_location_grants.length], [status, left], `${ms} ms`);
    }
  });

  it("clocks: a Stop noted after the first look is found in both directions", async (t) => {
    for (const ms of [-3_000, 3_000]) {
      const { tables } = stage({ wrap: at("layover_crew_location_grants", "upsert", stopElsewhere) });
      serversOff(t, ms);
      const answer = await share();
      t.mock.restoreAll();
      assert.deepEqual([answer.status, answer.body.reason, tables.layover_crew_location_grants.length], [409, "stopped", 0], `${ms} ms`);
    }
  });

  it("clocks: a new share shortly after a Stop is refused by a server that is behind the database, and runs on one that is ahead", async (t) => {
    for (const [ms, status] of [[-3_000, 409], [3_000, 200]] as const) {
      stage();
      await stopElsewhere();
      await soon();
      serversOff(t, ms);
      const answer = await share("Gate B12");
      t.mock.restoreAll();
      assert.equal(answer.status, status, `${ms} ms: ${JSON.stringify(answer.body)}`);
    }
  });

  it("every press is noted before it deletes, also when nothing runs, and the audit row still says how many ended", async () => {
    let noted: unknown;
    const { tables } = stage({ grants: [grantRow("a")], wrap: at("layover_crew_location_grants", "delete", async () => { noted = tables.layover_events.map((e) => e.metadata); }) });
    await stopElsewhere();
    assert.deepEqual(noted, [{ pressed: true }]);
    await stopElsewhere();
    assert.deepEqual(tables.layover_events.map((e) => [e.event_type, e.metadata]), [{ pressed: true }, { count: 1 }, { pressed: true }].map((m) => ["crew_location_stopped", m]));
  });

  it("a Stop whose note fails still stops", async () => {
    const { tables } = stage({ grants: [grantRow("a")], failures: { "layover_events:insert": { message: "TypeError: fetch failed" } } });
    await stopElsewhere();
    assert.equal(tables.layover_crew_location_grants.length, 0);
  });

  for (const [where, stop] of [["this process", () => call(TOKENS.a, "DELETE", loc(SESS.a))], ["another process", stopElsewhere]] as const) {
    it(`a share that was saved although its answer was lost, and a Stop on ${where} meanwhile: it is taken back, and told as uncertain`, async () => {
      // The Stop deletes before the row is there; the row is saved; the answer is lost.
      const { tables } = stage({ wrap: at("layover_crew_location_grants", "upsert", stop, { lose: true }) });
      const answer = await share();
      assert.deepEqual([answer.status, answer.body.reason], [503, "write_unconfirmed"]);
      assert.equal(tables.layover_crew_location_grants.length, 0);
    });
  }

  it("without a Stop, a share whose answer was lost is left for the app to find", async () => {
    const { tables } = stage({ wrap: at("layover_crew_location_grants", "upsert", async () => {}, { lose: true }) });
    assert.equal((await share()).body.reason, "write_unconfirmed");
    assert.equal(tables.layover_crew_location_grants.length, 1);
  });

  it("when the notes cannot be read, nothing is shared, and the answer does not say that Stop was pressed", async () => {
    const { tables } = stage({ failures: { "layover_events:select": { message: "boom", code: "57014" } } });
    const answer = await share();
    assert.deepEqual([answer.status, answer.body.reason], [503, undefined]);
    assert.match(answer.body.message, /^Rumazi could not check whether you pressed Stop, so your location was not shared/);
    assert.equal(tables.layover_crew_location_grants.length, 0);
  });

  it("when they cannot be read after the write, the share is ended and that is said", async () => {
    const failures: StageOpts["failures"] = {};
    const { tables } = stage({ failures, wrap: at("layover_crew_location_grants", "upsert", async () => { failures["layover_events:select"] = { message: "boom" }; }, { saved: true }) });
    const answer = await share();
    assert.deepEqual([answer.status, answer.body.reason], [503, undefined]);
    assert.match(answer.body.message, /^Rumazi could not check whether you pressed Stop, so this share was ended/);
    assert.equal(tables.layover_crew_location_grants.length, 0);
  });
});

describe("a read removes only the ended shares it has read", () => {
  /** Runs `during` once, after the shares were read and before anything is removed. */
  const afterReading = (during: () => void) => (db: any) => {
    let read = false;
    return { ...db, from(name: string) {
      if (name === "layover_crew_location_grants") read = true;
      else if (read) { const run = during; during = () => {}; run(); }
      return db.from(name);
    } };
  };
  const over = (k: "a" | "b") => grantRow(k, { granted_at: iso(Date.now() - 2 * H), expires_at: iso(Date.now() - H) });

  for (const reader of ["a", "b"] as const) {
    it(`a share that was made again meanwhile stays, and the other ended one goes: read by ${reader === "a" ? "its owner" : "a crewmate"}`, async () => {
      const renewed = grantRow("a", { label: "Gate B12" });
      const { tables } = stage({ grants: [over("a"), over("b")], wrap: afterReading(() => { Object.assign(tables.layover_crew_location_grants[0], renewed); }) });
      assert.equal((await call(TOKENS[reader], "GET", loc(SESS[reader]))).status, 200);
      assert.deepEqual(tables.layover_crew_location_grants.map((g) => [g.user_id, g.label]), [[USERS.a, "Gate B12"]]);
    });
  }
});

describe("a flag that cannot be read is not a flag that is off", () => {
  /** The reads of `flag` fail; with `times`, only that many of them. */
  const unreadable = (flag: string, times = Infinity) => (db: any) => ({
    ...db,
    from(name: string) {
      const q = db.from(name), { eq, maybeSingle } = q;
      if (name !== "feature_flags") return q;
      let asked: unknown;
      q.eq = (col: string, value: unknown) => { asked = value; return eq(col, value); };
      q.maybeSingle = async () => (asked === flag && times-- > 0 ? { data: null, error: { message: "TypeError: fetch failed" } } : maybeSingle());
      return q;
    },
  });

  for (const flag of ["airport_mode_enabled", "layover_crew_location_enabled"]) {
    for (const [what, times] of [["for good", Infinity], ["once", 1]] as const) {
      it(`${flag}, ${what}: the read and the writes say that they could not tell, and Stop works`, async () => {
        const send = [
          () => call(TOKENS.a, "GET", loc(SESS.a)),
          () => call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", minutes: 60 }),
          () => call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: true }),
        ];
        for (const ask of send) {
          const { tables } = stage({ grants: [grantRow("a")], wrap: unreadable(flag, times) });
          const answer = await ask();
          assert.equal(answer.status, 503, JSON.stringify(answer.body));
          assert.equal(answer.body.error, "degraded_unavailable");
          assert.equal(answer.body.available, undefined);
          assert.doesNotMatch(answer.body.message, /not switched on/);
          assert.deepEqual(tables.layover_crew_location_grants.map((g) => g.label), ["Night market"]);
          assert.equal((await call(TOKENS.a, "DELETE", loc(SESS.a))).status, 200);
          assert.equal(tables.layover_crew_location_grants.length, 0);
        }
      });
    }
  }

  it("a flag that is read as off, or that has no row, is still told as off", async () => {
    const { tables } = stage();
    for (const flag of ["layover_crew_location_enabled", "airport_mode_enabled"]) {
      const row = tables.feature_flags.find((f) => f.flag === flag);
      for (const change of [() => { row.enabled = false; }, () => { tables.feature_flags.splice(tables.feature_flags.indexOf(row), 1); }]) {
        change();
        const read = await call(TOKENS.a, "GET", loc(SESS.a));
        if (flag === "layover_crew_location_enabled") assert.deepEqual([read.status, read.body], [200, { ok: true, available: false }]);
        else assert.deepEqual([read.status, read.body.error], [404, "feature_disabled"]);
      }
    }
  });
});

describe("what could not be read ends nobody's share", () => {
  const FLAG = "layover_decision_persistence_enabled";
  const both = () => [grantRow("a"), grantRow("b")];
  const kept = (tables: any) => tables.layover_crew_location_grants.map((g: any) => g.label).sort();
  const report = (k: "a" | "b", over: Record<string, any> = {}) => ({
    id: `cp-${k}`, session_id: SESS[k], checkpoint_type: "AIRPORT_REENTRY", observed_at: iso(Date.now() - MIN), source: "TRAVELLER", confidence: "MEDIUM", expires_at: iso(Date.now() + 9 * H), ...over,
  });
  const on = (tables: any) => { tables.feature_flags.push({ flag: FLAG, enabled: true }); };
  /** Withheld from the crewmate and said so; the sharer's own share is there with its end; both rows are kept. */
  const notChecked = (tables: any, body: any) => {
    assert.deepEqual([body.crewmates, body.crewmatesWithheld], [[], "share_unchecked"]);
    assert.equal(JSON.stringify(body).includes("Night market"), false);
    assert.equal(body.mine.label, "Gate B12");
    assert.ok(body.mine.secondsRemaining > 0);
    assert.deepEqual(kept(tables), ["Gate B12", "Night market"]);
  };
  const shown = async () => {
    const b = await call(TOKENS.b, "GET", loc(SESS.b)), a = await call(TOKENS.a, "GET", loc(SESS.a));
    assert.deepEqual([b.body.mine.label, b.body.crewmates.map((c: any) => c.label), b.body.crewmatesWithheld], ["Gate B12", ["Night market"], null]);
    assert.deepEqual([a.body.mine.label, a.body.crewmates.map((c: any) => c.label), a.body.crewmatesWithheld], ["Night market", ["Gate B12"], null]);
  };

  it("the re-entry reports, for one read: withheld and said so, nothing removed, and shown again by the next read", async () => {
    const failures: StageOpts["failures"] = { "layover_checkpoints:select": { message: "boom", code: "57014" } };
    const { tables } = stage({ grants: both(), failures });
    on(tables);
    const { status, body } = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(status, 200);
    notChecked(tables, body);
    assert.equal((await call(TOKENS.b, "DELETE", loc(SESS.b))).body.stopped, 1, "Stop works meanwhile");
    tables.layover_crew_location_grants.push(grantRow("b"));
    delete failures["layover_checkpoints:select"];
    await shown();
  });

  it("the switch of these reports, and a report without a time", async () => {
    let fail = true;
    const { tables } = stage({ grants: both(), wrap: (db) => ({ ...db, from(name: string) {
      const q = db.from(name), { eq, maybeSingle } = q;
      let asked: unknown;
      if (name === "feature_flags") {
        q.eq = (col: string, value: unknown) => { asked = value; return eq(col, value); };
        q.maybeSingle = async () => (fail && asked === FLAG ? { data: null, error: { message: "TypeError: fetch failed" } } : maybeSingle());
      }
      return q;
    } }) });
    on(tables);
    notChecked(tables, (await call(TOKENS.b, "GET", loc(SESS.b))).body);
    fail = false;
    await shown();
    tables.layover_checkpoints = [report("a", { observed_at: "?" })];
    notChecked(tables, (await call(TOKENS.b, "GET", loc(SESS.b))).body);
  });

  it("a report that was read still ends the share, and an ended share goes although the reports cannot be read", async () => {
    const { tables } = stage({ grants: both() });
    on(tables);
    tables.layover_checkpoints = [report("a")];
    const { body } = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.deepEqual([body.crewmates, body.crewmatesWithheld, kept(tables)], [[], null, ["Gate B12"]]);
    const later = stage({ grants: [grantRow("a", { expires_at: iso(Date.now() - MIN) }), grantRow("b")], failures: { "layover_checkpoints:select": { message: "boom" } } });
    on(later.tables);
    assert.equal((await call(TOKENS.b, "GET", loc(SESS.b))).body.crewmatesWithheld, null);
    assert.deepEqual(kept(later.tables), ["Gate B12"]);
  });

  it("only the share that could not be checked is withheld, and nobody learns of one that is blocked or paused", async () => {
    const once = (db: any) => ({ ...db, from(name: string) {
      const q = db.from(name), { eq, then } = q;
      if (name === "layover_checkpoints") q.eq = (col: string, value: unknown) => {
        if (value === SESS.a) q.then = (ok: any) => Promise.resolve({ data: null, error: { message: "boom" } }).then(ok); else q.then = then;
        return eq(col, value);
      };
      return q;
    } });
    const third = { ...grantRow("b"), user_id: USERS.c, session_id: SESS.c, label: "Temple" };
    const read = async (o: StageOpts) => {
      const { tables } = stage({ grants: [...both(), third], memberOver: { c: { crew_id: CREW } }, wrap: once, ...o });
      on(tables);
      const { body } = await call(TOKENS.b, "GET", loc(SESS.b));
      assert.equal(tables.layover_crew_location_grants.length, 3);
      return [body.crewmates.map((c: any) => c.label), body.crewmatesWithheld];
    };
    assert.deepEqual(await read({}), [["Temple"], "share_unchecked"]);
    assert.deepEqual(await read({ blocks: [{ blocker_id: USERS.a, blocked_id: USERS.b }] }), [["Temple"], null]);
    assert.deepEqual(await read({ paused: ["a"] }), [["Temple"], null]);
  });

  it("no closeness is told from my own share while it could not be checked", async () => {
    const point = { precision: "venue", lat: 25.0335, lng: 121.5655 };
    const { tables } = stage({ grants: [grantRow("a", point), grantRow("b", { ...point })] });
    on(tables);
    tables.layover_checkpoints = [report("b", { observed_at: "?" })];
    const { body } = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.deepEqual([body.crewmates[0].label, body.crewmates[0].proximity, body.mine.label], ["Night market", null, "Gate B12"]);
  });

  it("a share that is saved while a read is on its way, or by a server whose clock is ahead, stays", async () => {
    const { tables } = stage({ grants: [grantRow("b"), grantRow("a", { granted_at: iso(Date.now() + 3_000) })] });
    notChecked(tables, (await call(TOKENS.b, "GET", loc(SESS.b))).body);
    const a = await call(TOKENS.a, "GET", loc(SESS.a));
    assert.equal(a.body.mine.label, "Night market");
    assert.equal(tables.layover_crew_location_grants.length, 2);
  });

  // The installed client makes an empty 404 "no error" without data.
  for (const table of ["layover_crew_members", "layover_sessions", "layover_crew_location_grants"]) {
    it(`an empty 404 instead of the rows of ${table} is no answer: nothing is said and nothing is removed`, async () => {
      const real = createClient("http://db.invalid", "k", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (async () => new Response("", { status: 404 })) as typeof fetch } });
      const { tables } = stage({ grants: both(), wrap: (db) => ({ ...db, from(name: string) {
        const q = db.from(name), { eq, in: among } = q;
        const lost = () => { q.then = (ok: any, no: any) => real.from(table).select("x").then(ok, no); };
        if (name !== table) return q;
        q.eq = (col: string, v: unknown) => { if (col === "crew_id") lost(); return eq(col, v); };
        q.in = (col: string, v: any[]) => { lost(); return among(col, v); };
        return q;
      } }) });
      const { status, body } = await call(TOKENS.b, "GET", loc(SESS.b));
      assert.deepEqual([status, body.error, kept(tables)], [503, "degraded_unavailable", ["Gate B12", "Night market"]]);
    });
  }

  /** `op` on `table` gets such an answer and is not carried out; with `among`, only the reads that name that column. */
  const emptied = (table: string, op: "select" | "insert" | "delete", among?: string) => (db: any) => {
    const real = createClient("http://db.invalid", "k", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (async () => new Response("", { status: 404 })) as typeof fetch } });
    return { ...db, from(name: string) {
      const q = db.from(name);
      if (name !== table) return q;
      const lost = () => { q.then = (ok: any, no: any) => (op === "delete" ? real.from(table).delete().select("x") : real.from(table).select("x")).then(ok, no); };
      let first = true;
      for (const method of ["select", "insert", "upsert", "delete"]) {
        const run = q[method];
        q[method] = (...a: unknown[]) => { const hit = first && method === op && (!among || String(a[0]).includes(among)); first = false; const out = run(...a); if (hit) lost(); return out; };
      }
      return q;
    } };
  };
  const post = () => call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", minutes: 60 });

  it("an empty 404 to the delete: Stop is not confirmed, the share is still there, and no end is noted", async () => {
    const { tables } = stage({ grants: both(), wrap: emptied("layover_crew_location_grants", "delete") });
    const stop = await call(TOKENS.a, "DELETE", loc(SESS.a));
    assert.deepEqual([stop.status, stop.body.ok, stop.body.reason], [503, undefined, "write_unconfirmed"]);
    assert.match(stop.body.message, /could not confirm that sharing stopped, so you may still be sharing/);
    assert.deepEqual(kept(tables), ["Gate B12", "Night market"]);
    assert.deepEqual(tables.layover_events.map((e) => e.metadata), [{ pressed: true }]);
    const off = await call(TOKENS.a, "PUT", loc(SESS.a, "/precise-control"), { enabled: false });
    assert.deepEqual([off.status, off.body.reason], [503, "write_unconfirmed"]);
    assert.match(off.body.message, /could not confirm that your exact share has ended/);
  });

  it("an empty 404 to a Stop's note: the Stop goes on, and the missing note is logged", async (t) => {
    const said: string[] = [], log = { warn: (_: unknown, text: string) => { said.push(text); } };
    t.mock.method(rootLogger, "child", () => log as any);
    const again = "../LayoverCrewLocationStore.js?its-own-log";
    const { writeStopNote } = await import(again);
    const { tables } = stage({ grants: both() });
    const answered = makeLayoverDb(tables);
    await writeStopNote(answered, USERS.a, SESS.a, new AbortController().signal);
    assert.deepEqual([said.length, tables.layover_events.length], [0, 1]);
    await writeStopNote(emptied("layover_events", "insert")(answered), USERS.a, SESS.a, new AbortController().signal);
    assert.equal(said.length, 1);
    assert.match(said[0], /^stop not noted/);
    const route = stage({ grants: both(), wrap: emptied("layover_events", "insert") });
    assert.equal((await call(TOKENS.a, "DELETE", loc(SESS.a))).body.stopped, 1);
    assert.deepEqual(kept(route.tables), ["Gate B12"]);
  });

  it("an empty 404 instead of the Stop notes: nothing is shared, for a Stop may have been pressed", async () => {
    const { tables } = stage({ wrap: emptied("layover_events", "select") });
    const answer = await post();
    assert.deepEqual([answer.status, tables.layover_crew_location_grants.length], [503, 0]);
    assert.match(answer.body.message, /^Rumazi could not check whether you pressed Stop, so your location was not shared/);
  });

  it("an empty 404 instead of the re-entry reports: the place is withheld and nothing is removed", async () => {
    const { tables } = stage({ grants: both(), wrap: emptied("layover_checkpoints", "select") });
    on(tables);
    tables.layover_checkpoints = [report("a")];
    notChecked(tables, (await call(TOKENS.b, "GET", loc(SESS.b))).body);
  });

  it("an empty 404 instead of the sharing settings: a place that may be paused is withheld, and nobody starts a share", async () => {
    stage({ grants: both(), paused: ["a"], wrap: emptied("location_preferences", "select") });
    const { body } = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.deepEqual([body.crewmates, body.crewmatesWithheld, body.mine.label], [[], "sharing_preferences_unreadable", "Gate B12"]);
    const { tables } = stage({ paused: ["a"], wrap: emptied("location_preferences", "select") });
    assert.deepEqual([(await post()).status, tables.layover_crew_location_grants.length], [503, 0]);
  });

  it("an empty 404 instead of the crewmates' profiles: withheld and said so, not shown without a name", async () => {
    stage({ grants: both(), wrap: emptied("profiles", "select", "handle, name") });
    const { body } = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.deepEqual([body.crewmates, body.crewmatesWithheld], [[], "profiles_unreadable"]);
  });

  for (const table of ["layover_crew_members", "layover_crews"]) {
    it(`an empty 404 instead of my own rows of ${table} is not "in no crew": the app would drop its Stop`, async () => {
      const { tables } = stage({ grants: both(), wrap: emptied(table, "select") });
      const { status, body } = await call(TOKENS.a, "GET", loc(SESS.a));
      assert.deepEqual([status, body.error, body.inCrew, kept(tables)], [503, "degraded_unavailable", undefined, ["Gate B12", "Night market"]]);
      assert.equal((await post()).status, 503);
    });
  }

  it("back at the airport ends a share for good, also when leaving again was reported before anybody read; a new share runs", async () => {
    for (const reader of ["b", "a"] as const) {
      const { tables } = stage({ grants: [grantRow("a", { granted_at: iso(Date.now() - H) }), grantRow("b")] });
      on(tables);
      tables.layover_checkpoints = [report("a", { id: "cp-a0", observed_at: iso(Date.now() - 2 * H) }), report("a", { observed_at: iso(Date.now() - 2 * MIN) }), report("a", { id: "cp-a2", checkpoint_type: "LANDSIDE_EXIT", observed_at: iso(Date.now() - MIN) })];
      const { body } = await call(TOKENS[reader], "GET", loc(SESS[reader]));
      assert.equal(JSON.stringify(body).includes("Night market"), false);
      assert.deepEqual([body.crewmatesWithheld, kept(tables)], [null, ["Gate B12"]]);
      assert.equal((await post()).status, 200);
      assert.deepEqual((await call(TOKENS.b, "GET", loc(SESS.b))).body.crewmates.map((c: any) => c.label), ["Old town"]);
      assert.equal((await call(TOKENS.a, "GET", loc(SESS.a))).body.mine.label, "Old town");
    }
  });

  it("the word that somebody left the airport ends no share", async () => {
    const { tables } = stage({ grants: both() });
    on(tables);
    tables.layover_checkpoints = [report("a", { checkpoint_type: "LANDSIDE_EXIT", observed_at: iso(Date.now()) })];
    const before = kept(tables), { body } = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.deepEqual([body.crewmates.map((c: any) => c.label), body.crewmatesWithheld, kept(tables)], [["Night market"], null, before]);
  });

  it("when the reports cannot be read after leaving again, the share is withheld and not removed", async () => {
    const { tables } = stage({ grants: both(), failures: { "layover_checkpoints:select": { message: "boom" } } });
    on(tables);
    tables.layover_checkpoints = [report("a"), report("a", { id: "cp-a2", checkpoint_type: "LANDSIDE_EXIT", observed_at: iso(Date.now()) })];
    notChecked(tables, (await call(TOKENS.b, "GET", loc(SESS.b))).body);
  });

  it("an empty 404 for the exact switch is told as unknown and refuses a share; no row is off", async () => {
    const answering = (reply: () => Response) => createClient("http://db.invalid", "k", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (async () => reply()) as typeof fetch } }) as any;
    const rows = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    assert.deepEqual(await readPreciseControl(answering(() => new Response("", { status: 404 })), CREW, USERS.a), { ok: false, reason: "read_failed" });
    assert.deepEqual(await readPreciseControl(answering(rows([])), CREW, USERS.a), { ok: true, value: false });
    assert.deepEqual(await readPreciseControl(answering(rows([{ precise_sharing_enabled: true }])), CREW, USERS.a), { ok: true, value: true });

    const { tables } = stage({ controls: [{ crew_id: CREW, user_id: USERS.a, precise_sharing_enabled: true }], wrap: emptied("layover_crew_location_controls", "select") });
    assert.equal((await call(TOKENS.a, "GET", loc(SESS.a))).body.preciseControl, null);
    const exact = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", precision: "exact", minutes: 60 });
    assert.deepEqual([exact.status, exact.body.reason, tables.layover_crew_location_grants.length], [503, undefined, 0]);
    stage();
    assert.deepEqual((await call(TOKENS.a, "GET", loc(SESS.a))).body.preciseControl, { enabled: false });
  });
});

describe("the end that is named before sharing is the one that counts", () => {
  const FLAG = "layover_decision_persistence_enabled";
  const at = (ms: number) => iso(Date.now() + ms);
  const cases: Array<[string, Record<string, any>, number | null, string, string, number]> = [
    ["the departure, while no boarding time is known", { departure_time: at(2 * H) }, null, "departure", "departure", 2 * H],
    ["the boarding time, when it is known", { departure_time: at(2 * H), boarding_time: at(80 * MIN) }, null, "boarding", "boarding", 80 * MIN],
    ["the crew's end, when that is first", { departure_time: at(2 * H) }, H, "crew_ends", "crew_ends", H],
    ["the longest share, when the layover goes on for longer", {}, null, "longest", "requested", 4 * H],
  ];
  for (const [what, session, crewEnds, named, because, left] of cases) {
    it(what, async () => {
      const { tables } = stage({ sessionOver: { a: session } });
      if (crewEnds !== null) tables.layover_crews[0].expires_at = at(crewEnds);
      const { body } = await call(TOKENS.a, "GET", loc(SESS.a));
      assert.equal(body.shareEndsWith, named);
      assert.ok(Math.abs(Date.parse(body.shareEndsBy) - Date.now() - left) < 10_000, body.shareEndsBy);
      const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", minutes: 240 });
      assert.equal(share.body.endsBecause, because);
      assert.ok(Math.abs(Date.parse(share.body.mine.endsAt) - Date.parse(body.shareEndsBy)) < 10_000);
    });
  }

  it("whether the word that I am back at the airport can end it: only when these reports are switched on", async () => {
    for (const [enabled, said] of [[true, true], [false, false], [null, false]] as const) {
      const { tables } = stage();
      if (enabled !== null) tables.feature_flags.push({ flag: FLAG, enabled });
      assert.equal((await call(TOKENS.a, "GET", loc(SESS.a))).body.endsOnAirportReturn, said);
    }
  });

  it("a share asked for after the departure names no boarding that nobody knows of", async () => {
    stage({ sessionOver: { a: { departure_time: at(-MIN) } } });
    const share = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Old town", minutes: 60 });
    assert.deepEqual([share.status, share.body.reason], [409, "layover_ending"]);
    assert.match(share.body.message, /^The boarding or departure time of your flight has passed, or your crew has ended/);
  });
});

describe("the places a member protected themself (home, work, school)", () => {
  const PLACES = "map_personal_protected_places", AT = { lat: 25.0797, lng: 121.2342 };
  const home = (k: keyof typeof USERS) => ({ id: `home-${k}`, owner_user_id: USERS[k], category: "home", center_lat: AT.lat, center_lng: AT.lng, radius_meters: 1500 });
  const here = (o: StageOpts, places: Record<string, any>[]) => { const staged = stage(o); staged.tables[PLACES] = places; return staged; };
  const venue = { precision: "venue", ...AT };

  it("a share made inside one's own keeps the name that was typed and no point; one inside a crewmate's keeps its point", async () => {
    for (const [whose, stored, downgraded] of [["a", ["area", null, null], "protected_zone"], ["b", ["exact", AT.lat, AT.lng], null]] as const) {
      const { tables } = here({ controls: [{ crew_id: CREW, user_id: USERS.a, precise_sharing_enabled: true }] }, [home(whose)]);
      const { status, body } = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Somewhere", precision: "exact", minutes: 30, ...AT });
      assert.deepEqual([status, body.downgraded], [200, downgraded], whose);
      const [row] = tables.layover_crew_location_grants;
      assert.deepEqual([row.precision, row.lat, row.lng], stored, whose);
    }
  });
  it("places that cannot be read drop the point, as an unreadable general policy does", async () => {
    const { tables } = here({ failures: { [`${PLACES}:select`]: { message: "boom" } } }, []);
    const { status, body } = await call(TOKENS.a, "POST", loc(SESS.a), { label: "Somewhere", precision: "venue", minutes: 30, ...AT });
    assert.deepEqual([status, body.downgraded, tables.layover_crew_location_grants[0].lat], [200, "zones_unreadable", null]);
  });
  it("a share that is older than the protection is not shown to the crew, and its owner still sees it", async () => {
    here({ grants: [grantRow("a", venue), grantRow("b", venue)] }, [home("a")]);
    const b = (await call(TOKENS.b, "GET", loc(SESS.b))).body;
    assert.deepEqual([b.crewmates, b.crewmatesWithheld], [[], null], "nothing tells the crew why");
    const a = (await call(TOKENS.a, "GET", loc(SESS.a))).body;
    assert.deepEqual([a.mine.label, a.crewmates.length], ["Night market", 1], "the other member protected nothing");
  });
  it("places that cannot be read withhold every crewmate, and it says so", async () => {
    here({ grants: [grantRow("a", venue), grantRow("b", venue)], failures: { [`${PLACES}:select`]: { message: "boom" } } }, []);
    const { body } = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.deepEqual([body.crewmates, body.crewmatesWithheld, body.mine.label], [[], "sharing_preferences_unreadable", "Gate B12"]);
  });
});

describe("L158 — the founder's layover is the crew's", () => {
  it("when it ends there is no crew any more, and nobody is shown in it", async () => {
    stage({ grants: [grantRow("a")], sessionOver: { a: { status: "completed" } } });
    const b = await call(TOKENS.b, "GET", loc(SESS.b));
    assert.equal(b.status, 200);
    assert.deepEqual([b.body.inCrew, b.body.crewmates], [false, undefined]);
  });
});
