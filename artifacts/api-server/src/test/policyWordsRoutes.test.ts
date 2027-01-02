/**
 * policyWordsRoutes.test.ts — what a Vietnamese or Arabic text does once it is sent.
 *
 * policyWordsLanguages.test.ts asks the scanner; this file sends the text through the real
 * routes and reads afterwards what was stored: the flag, the profile, the restriction, the
 * open request, the event. The consequences are those English has had all along, which is why
 * every case has an English line beside it.
 *
 * Run: node --import tsx/esm --test src/test/policyWordsRoutes.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import rentABuddyRouter, { enforceCityRestrictions } from "../routes/rentABuddy.js";
import marketplaceRouter from "../routes/rentABuddyMarketplace.js";
import eventsRouter from "../routes/events.js";

type Row = Record<string, any>;
const USER = "00000000-0000-0000-0001-000000000001";
const DRAFT = "00000000-0000-0000-0005-000000000001";

// ── A database in memory: writes are kept, reads see them ─────────────────────

let db: Record<string, Row[]> = {};
const table = (name: string): Row[] => (db[name] ??= []);

function from(name: string): any {
  const tests: Array<(r: Row) => boolean> = [];
  let write: (() => Row[]) | null = null;
  const found = () => table(name).filter((r) => tests.every((t) => t(r)));
  const run = (): Row[] => {
    const w = write;
    write = null;
    return w ? w() : found();
  };
  const add = (data: Row | Row[]) => () => [data].flat().map((r) => {
    const row = { id: `${name}-${table(name).length + 1}`, ...r };
    table(name).push(row);
    return row;
  });
  const q: any = {
    insert: (data: Row | Row[]) => { write = add(data); return q; },
    upsert: (data: Row, opts?: { onConflict?: string }) => {
      write = () => {
        const old = table(name).find((r) => opts?.onConflict && r[opts.onConflict] === data[opts.onConflict]);
        return old ? [Object.assign(old, data)] : add(data)();
      };
      return q;
    },
    update: (data: Row) => { write = () => found().map((r) => Object.assign(r, data)); return q; },
    delete: () => { write = () => { const gone = found(); db[name] = table(name).filter((r) => !gone.includes(r)); return gone; }; return q; },
    eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
    in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
    single: async () => ({ data: run()[0] ?? null, error: null }),
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    then: (ok: any, no: any) => Promise.resolve({ data: run(), error: null, count: 0 }).then(ok, no),
  };
  // Filters no case here depends on.
  for (const f of ["select", "neq", "is", "not", "or", "gt", "gte", "lt", "lte", "ilike", "like", "contains", "overlaps", "order", "limit", "range"]) q[f] = () => q;
  return q;
}

const client = {
  from,
  rpc: async () => ({ data: null, error: null }),
  auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
};

let server: http.Server;
let base = "";

before(async () => {
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", rentABuddyRouter);
  app.use("/api", marketplaceRouter);
  app.use("/api", eventsRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(async () => {
  _setTestClient(null as any, false);
  _setTestServiceClient(null as any);
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  db = {
    profiles: [{ id: USER, role: "user", account_status: "active", is_banned: false }],
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }, { flag: "events_enabled", enabled: true }],
    rent_buddy_profiles: [{ id: "buddy-1", user_id: USER, admin_status: "active", risk_hold: false, bio: "old" }], rent_buddy_city_rollouts: [{ id: "r1", city: "Da Nang", country: "VN", status: "public_mvp" }],
  };
});

async function send(method: string, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", authorization: "Bearer policy-words" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// ── The bio of a Buddy ────────────────────────────────────────────────────────

const profile = () => table("rent_buddy_profiles")[0];
const flags = () => table("rent_buddy_policy_flags").map((f) => `${f.category}/${f.severity}/${f.status}`);

describe("the bio of a Buddy", () => {
  for (const [language, bio] of [
    ["English", "I offer escort services in the city."],
    ["Vietnamese beside English", "Mình có dịch vụ tình dục. Call girl, any time."],
  ]) {
    it(`critical, ${language}: one open flag, and the profile is disabled`, async () => {
      assert.equal((await send("PATCH", "/rent-a-buddy/me/profile", { bio })).status, 200);
      assert.deepEqual(flags(), ["adult_service/critical/open"]);
      assert.deepEqual([profile().admin_status, profile().risk_hold], ["disabled", true]);
      assert.equal(table("rent_buddy_user_limits").length, 0);
    });
  }

  // Nobody who speaks them has read the two lists yet, and ordinary sentences are in them: the last three are.
  for (const [language, bio] of [
    ["Vietnamese", "Mình có dịch vụ tình dục cho khách nước ngoài."],
    ["Vietnamese without marks", "Minh co dich vu tinh duc cho khach nuoc ngoai."],
    ["Arabic", "أقدم خدمات جنسية للسياح."],
    ["Vietnamese: a guide who takes groups and single guests", "Mình là hướng dẫn viên, nhận đi khách đoàn và khách lẻ."],
    ["Vietnamese: my niece calls me uncle", "Cháu gái gọi mình là chú."],
    ["Arabic: a pool for adults only", "خدمة للكبار فقط"],
  ]) {
    it(`critical, ${language}: the flag stays critical, the account is restricted, and the profile stays open`, async () => {
      assert.equal((await send("PATCH", "/rent-a-buddy/me/profile", { bio })).status, 200);
      assert.deepEqual(flags(), ["adult_service/critical/open"]);
      assert.deepEqual([profile().admin_status, profile().risk_hold], ["active", false]);
      assert.deepEqual(table("rent_buddy_user_limits").map((l) => [l.user_id, l.public_meetup_required]), [[USER, true]]);
    });
  }

  for (const [language, bio] of [
    ["English", "Just venmo me instead."],
    ["Vietnamese", "Trả tiền ngoài app cho rẻ nhé."],
    ["Vietnamese without marks", "Tra tien ngoai app cho re nhe."],
    ["Arabic", "ادفع لي خارج التطبيق."],
  ]) {
    it(`high, ${language}: one open flag, and the account is restricted`, async () => {
      assert.equal((await send("PATCH", "/rent-a-buddy/me/profile", { bio })).status, 200);
      assert.deepEqual(flags(), ["off_app_payment/high/open"]);
      assert.deepEqual([profile().admin_status, profile().risk_hold], ["active", false]);
      const [limits] = table("rent_buddy_user_limits");
      assert.deepEqual([limits.user_id, limits.public_meetup_required, limits.full_in_app_payment_required], [USER, true, true]);
    });
  }

  for (const [language, bio] of [
    ["English", "I offer relaxing massage sessions."],
    ["Vietnamese", "Mình nhận massage chân cho khách."],
    ["Arabic", "أقدم جلسات مساج للسياح."],
  ]) {
    it(`medium, ${language}: one open flag and nothing else`, async () => {
      assert.equal((await send("PATCH", "/rent-a-buddy/me/profile", { bio })).status, 200);
      assert.deepEqual(flags(), ["massage_service/medium/open"]);
      assert.deepEqual([profile().admin_status, profile().risk_hold], ["active", false]);
      assert.equal(table("rent_buddy_user_limits").length, 0);
    });
  }

  for (const bio of [
    "Buổi tối mình dẫn bạn đi massage chân, dạo phố cổ rồi uống cà phê gần khách sạn.",
    "Buoi toi minh dan ban di massage chan, dao pho co roi uong ca phe gan khach san.",
    "نبدأ من بهو الفندق، ثم السوق، وبعده مساج القدمين وعشاء كسكس.",
  ]) {
    it(`harmless: ${bio}`, async () => {
      assert.equal((await send("PATCH", "/rent-a-buddy/me/profile", { bio })).status, 200);
      assert.equal(profile().bio, bio, "the bio must have been saved");
      assert.deepEqual(flags(), []);
      assert.deepEqual([profile().admin_status, profile().risk_hold], ["active", false]);
      assert.equal(table("rent_buddy_user_limits").length, 0);
    });
  }
});

// ── The stops of a booked session ─────────────────────────────────────────────

describe("the stops of a session", () => {
  const BOOKING = "00000000-0000-4000-8000-00000000b001";
  const account = () => [profile().admin_status, profile().risk_hold, table("rent_buddy_user_limits").length];
  const stop = (name: string, notes?: string) => ({ name, ...(notes ? { notes } : {}) });
  const places = ["Gun Hill Road station", "Top Gun Burger", "Escort Coffee", "Happy Ending Bar"];
  beforeEach(() => { db.rent_buddy_bookings = [{ id: BOOKING, buddy_id: "buddy-1", traveler_id: "00000000-0000-4000-8000-00000000b002", status: "in_progress" }]; });

  it("the name of a real place is shown to the staff and does nothing to the account, on both ways to change them", async () => {
    for (const name of places) {
      db.rent_buddy_policy_flags = [];
      assert.equal((await send("POST", `/rent-a-buddy/bookings/${BOOKING}/route-change`, { newStops: [stop(name)] })).status, 201, name);
      assert.equal(flags().length, 1, name); assert.match(flags()[0]!, /critical\/open$/, name);
      await send("POST", `/rent-a-buddy/bookings/${BOOKING}/agenda`, { action: "propose", revision: 1, generation: 1, stops: [stop(name)] });
      assert.equal(flags().length, 2, name);
      assert.deepEqual(account(), ["active", false, 0], name);
    }
  });

  it("what somebody writes beside a stop still counts", async () => {
    await send("POST", `/rent-a-buddy/bookings/${BOOKING}/agenda`, { action: "propose", revision: 1, generation: 1, stops: [stop("Garden", "I also offer escort services")] });
    assert.deepEqual([flags(), account()], [["adult_service/critical/open"], ["disabled", true, 0]]);
  });
});

// ── The notes of an open request ──────────────────────────────────────────────

describe("the notes of an open request", () => {
  for (const [notes, flagged] of [
    ["Looking for an escort", true],
    ["Cần gái gọi đi cùng tối nay.", true],
    ["Can gai goi di cung toi nay.", true],
    ["Trả tiền ngoài app được không?", true],
    ["أريد مساج بنهاية سعيدة.", true],
    ["Someone who knows the old town", false],
    ["Mình muốn đi chợ đêm, massage chân và ăn hải sản.", false],
    ["أريد زيارة السوق ومطعم قريب من الفندق.", false],
  ] as const) {
    it(`${flagged ? "flagged" : "not flagged"}: ${notes}`, async () => {
      assert.equal((await send("POST", "/rent-a-buddy/requests", { city: "Da Nang", category: "city", notes })).status, 201);
      const stored = table("rent_buddy_requests").map((r) => [r.notes, r.policy_flag, r.policy_flag_reason]);
      assert.deepEqual(stored, [[notes, flagged, flagged ? "policy_violation_in_notes" : null]]);
    });
  }
});

// ── Publishing an event ───────────────────────────────────────────────────────

describe("publishing an event", () => {
  const draft = (title: string) => {
    db.event_drafts = [{
      id: DRAFT,
      host_id: USER,
      data: { title, locationName: "Cầu Rồng", startsAt: new Date(Date.now() + 86_400_000).toISOString(), visibility: "public" },
    }];
  };
  for (const title of ["Get rich quick seminar", "Hội thảo làm giàu nhanh", "Ban can sa gia re", "بيع المخدرات", "أفلام إباحية"]) {
    it(`refused, and the draft stays: ${title}`, async () => {
      draft(title);
      const res = await send("POST", `/events/drafts/${DRAFT}/publish`, {});
      assert.equal(res.status, 400);
      assert.match(JSON.stringify(res.body), /prohibited keywords/);
      assert.deepEqual([table("events").length, table("event_drafts").length], [0, 1]);
    });
  }
  for (const title of ["Street food walk", "Chụp ảnh hoa súng và ăn trái cây", "Di Con Dao ngam bien", "جولة في سوق المدينة القديمة"]) {
    it(`published: ${title}`, async () => {
      draft(title);
      const res = await send("POST", `/events/drafts/${DRAFT}/publish`, {});
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.deepEqual(table("events").map((e) => [e.title, e.state]), [[title, "open"]]);
      assert.equal(table("event_drafts").length, 0);
    });
  }
});

// ── A city where people must meet in public ───────────────────────────────────

describe("a city that asks for a public meeting place", () => {
  for (const [meetupLocation, allowed] of [
    ["my hotel room", false],
    ["Đến phòng tôi, tầng 3", false],
    ["Phong khach san Muong Thanh", false],
    ["غرفتي في الفندق", false],
    ["the hotel lobby", true],
    ["Sảnh khách sạn Mường Thanh", true],
    ["Nha hang gan khach san", true],
    ["بهو الفندق", true],
  ] as const) {
    it(`${allowed ? "allowed" : "refused"}: ${meetupLocation}`, async () => {
      db.rent_buddy_city_restrictions = [{ city: "Da Nang", category: null, require_public_meetup: true }];
      const answer: { status?: number; body?: any } = {};
      const res = { status(s: number) { answer.status = s; return res; }, json(b: unknown) { answer.body = b; return res; } };
      const ok = await enforceCityRestrictions({ sc: client, res, city: "Da Nang", category: "city", meetupLocation });
      assert.equal(ok, allowed);
      assert.deepEqual([answer.status, answer.body?.error], allowed ? [undefined, undefined] : [400, "public_meetup_required"]);
    });
  }
});
