/**
 * Every report and safety button of the Rent-a-Buddy screens, against the real
 * schema: the body the app sends is posted to the real route, the row must be in
 * the database afterwards, an administrator must read it through the route the
 * product has for it, and the other person on the booking must not.
 *
 * Why a database: POST /report wrote the app's sentences into an enum column.
 * The database refused every one of them, the refusal was ignored, and the
 * person read "Report submitted". A fake client accepts any word.
 *
 * The reasons are read out of the app's own screens, so a new one is tested the
 * day it is added. The routes, supabase-js and PostgreSQL are real; PostgREST is
 * postgrestSqlBridge. The Rent-a-Buddy flag is answered "on" for this process
 * only, because the flag row is shared with every other suite on the database.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { specAliasRewrite } from "../../lib/specAliasRewrite.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, rows, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
type Row = Record<string, any>;

const SCREENS = new URL("../../../../../travel-buddy-standalone/app/(rent-a-buddy)/", import.meta.url);
const screen = (path: string) => readFileSync(new URL(path, SCREENS), "utf8");
/** The reasons of a sheet: `const NAME = { 'what is sent': tr('what the person reads'), … };`. Every line has to be read, so a reason or a list that this cannot find fails here. */
function sentFrom(text: string, name: string): string[] {
  const list = new RegExp(`\\nconst ${name} = \\{[^\\n]*\\n([\\s\\S]*?)\\n\\};\\n`).exec(text);
  assert.ok(list, `${name} is not written as this test reads it`);
  return list[1]!.split("\n").map((line) => {
    const reason = /^ {2}(?:'([^'\\]+)'|"([^"\\]+)"|(\w+)): tr\('[\w.]+'\),$/.exec(line);
    assert.ok(reason, `${name}: no reason in "${line}"`);
    return (reason[1] ?? reason[2] ?? reason[3])!;
  });
}
/** The reasons written directly into a reportBooking() call. `{ reason, … }` sends the choice of the sheet. */
function sentByCalls(path: string): string[] {
  return screen(path).split("reportBooking(").slice(1).flatMap((call) => {
    const reason = /^[\w.]+(?: as string)?, \{ reason(?:: '([^'\\\n]+)'|,)/.exec(call);
    assert.ok(reason, `${path}: what does reportBooking(${call.slice(0, 80)} send?`);
    return reason[1] ?? [];
  });
}

const SAFETY = screen("buddy-dashboard/safety.tsx");
const REPORT_REASONS = sentFrom(SAFETY, "REPORT_REASONS");
const END_REASONS = sentFrom(SAFETY, "END_REASONS");
const FIXED_REASONS = [...new Set(readdirSync(SCREENS, { recursive: true, encoding: "utf8" })
  .filter((p) => p.endsWith(".tsx") && !p.includes("__tests__")).flatMap(sentByCalls))];
const DISPUTE_REASONS = [...screen("booking/[id].tsx").matchAll(/\{ value: '([a-z_]+)', label:/g)].map((m) => m[1]!);

const pool = HAVE_DB ? new pg.Pool({ connectionString: LOCAL_DB_URL, max: 4 }) : null;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const engine: BridgeEngine = {
  query: async (sql) => last(await pool!.query(sql)).rows,
  async request(statements, role, claims) {
    const c = await pool!.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  },
};

let traveler: string, buddy: string, stranger: string, admin: string, profile: string, booking: string;
let bridge: Bridge, server: Server, origin: string;
const bookings: string[] = [];

before(async () => {
  if (!HAVE_DB) return;
  traveler = seedUser("srtraveler"); buddy = seedUser("srbuddy"); stranger = seedUser("srstranger"); admin = seedUser("sradmin");
  profile = randomUUID();
  exec(`SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role='admin' WHERE id='${admin}';
    INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,status,admin_status) VALUES('${profile}','${buddy}','Synthetic Buddy','Testville','active','active');`, { single: true });
  const people = Object.fromEntries([traveler, buddy, stranger, admin].map((id) => [id, id]));
  bridge = makeBridge(engine, { url: "https://safety-report.invalid", tokens: () => people });
  bridge.faults.push(({ method, target, params }) =>
    method === "GET" && target === "feature_flags" && params.get("flag") === "eq.rent_buddy_enabled"
      ? { status: 200, body: [{ flag: "rent_buddy_enabled", enabled: true }] } : null);
  _setTestServiceClient(bridge.client);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use(specAliasRewrite);
  for (const route of ["rentABuddy", "rentABuddySpec", "rentABuddyRollout", "moderation", "admin"]) app.use("/api", (await import(`../../routes/${route}.js`)).default);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  if (!HAVE_DB) return;
  // The bookings of the tests before are over. With another meeting of now an alert that the app guessed is not certain, and marks no booking.
  if (bookings.length > 0) exec(`SET LOCAL session_replication_role = replica;
    UPDATE public.rent_buddy_bookings SET status='completed', started_at=now()-interval '5 days', completed_at=now()-interval '5 days'+interval '3 hours' WHERE id IN (${bookings.map((b) => `'${b}'`).join(",")});`, { single: true });
  booking = randomUUID();
  bookings.push(booking);
  exec(`SET LOCAL session_replication_role = replica;
    INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,start_time,duration_h,group_size,city,category,total_usd,cash_balance_usd,payment_mode,status,started_at,updated_at)
    VALUES('${booking}','${profile}','${traveler}',CURRENT_DATE+${bookings.length},'10:00',3,1,'Testville','city',60,40,'deposit_plus_cash','in_progress',now(),now()-interval '1 hour');`, { single: true });
});

after(async () => {
  if (!HAVE_DB) return;
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  const ids = bookings.map((b) => `'${b}'`).join(",");
  const who = [traveler, buddy, stranger, admin].map((u) => `'${u}'`).join(",");
  exec([
    ...["rent_buddy_support_reports", "rent_buddy_safety_events", "rent_buddy_safety_checkins", "rent_buddy_disputes", "rent_buddy_policy_flags", "buddy_booking_events"]
      .map((t) => `DELETE FROM public.${t} WHERE booking_id IN (${ids});`),
    `DELETE FROM public.moderation_reports WHERE reporter_id IN (${who});`,
    `SET LOCAL session_replication_role = replica;`,
    // Replica mode suppresses the 4406 booking cascade. Clear only this suite's delayed notices.
    `DELETE FROM public.rab_ending_notices WHERE booking_id IN (${ids});`,
    `DELETE FROM public.rent_buddy_bookings WHERE id IN (${ids});`,
    `DELETE FROM public.rent_buddy_profiles WHERE id='${profile}';`,
    `DELETE FROM public.notifications WHERE user_id IN (${who});`,
    `SET LOCAL session_replication_role = origin;`,
    `DELETE FROM auth.users WHERE id IN (${who});`,
  ].join("\n"), { single: true });
  await pool!.end();
});

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await fetch(origin + path, {
    method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Row };
}
const on = (path: string) => `/api/rent-a-buddy/bookings/${booking}${path}`;
const stored = (table: string, at = booking) => rows<Row>(`SELECT * FROM public.${table} WHERE booking_id='${at}'`);
/** The rows of this booking in an administrator's queue, read as each kind of person. */
async function queue(path: string, key: string): Promise<Row[]> {
  for (const who of [traveler, buddy, stranger]) assert.equal((await call(who, "GET", path)).status, 403, path);
  const r = await call(admin, "GET", path);
  assert.equal(r.status, 200, r.text);
  return r.body[key].filter((x: Row) => x.booking_id === booking);
}
const SUPPORT = ["/api/rent-a-buddy/admin/support/reports?status=open&page=1", "reports"] as const;
const EVENTS = ["/api/rent-a-buddy/admin/safety/events", "events"] as const;
const DISPUTES = ["/api/admin/buddy-reports", "reports"] as const;

async function readBy(who: string): Promise<string[]> {
  const base = [`/api/rent-a-buddy/bookings/${booking}`, `/api/buddy-bookings/${booking}`];
  const lists = who === buddy
    ? ["/api/rent-a-buddy/me/requests", "/api/rent-a-buddy/dashboard/requests", "/api/me/buddy-requests?status=in_progress&limit=50", "/api/rent-a-buddy/me/profile", "/api/rent-a-buddy/me/eligibility"]
    : ["/api/rent-a-buddy/bookings", "/api/me/buddy-bookings", "/api/ME/buddy-bookings"];
  const seen: string[] = [];
  for (const path of [...base.flatMap((b) => [b, `${b}/events`, `${b}/dispute`, `${b}/safety-events`, `${b}/safety-checkins`]), ...lists]) {
    const r = await call(who, "GET", path);
    assert.equal(r.status, 200, `${path}: ${r.text}`);
    seen.push(`${path} ${r.text}`);
  }
  return seen;
}

describe("the reasons the app sends", () => {
  it("are read from its screens", () => {
    assert.ok(REPORT_REASONS.length >= 6 && END_REASONS.length >= 6, "the Safety Tools lists moved");
    for (const r of ["safety_concern", "Unapproved extra guest", "Earnings dispute"]) assert.ok(FIXED_REASONS.includes(r), r);
    assert.equal(DISPUTE_REASONS.length, 6);
  });
});

describe("the report buttons", { skip }, () => {
  const cases: Array<[string, () => string, () => string, Row]> = [
    ...FIXED_REASONS.map((reason): [string, () => string, () => string, Row] =>
      [reason, reason === "safety_concern" ? () => traveler : () => buddy, reason === "safety_concern" ? () => buddy : () => traveler, { reason, details: reason === "safety_concern" ? undefined : "Flagged from Safety Tools." }]),
    ...REPORT_REASONS.map((reason): [string, () => string, () => string, Row] => [reason, () => buddy, () => traveler, { reason, details: `in my own words: ${reason}` }]),
    ["no reason at all", () => traveler, () => buddy, {}],
    ["harassment", () => traveler, () => buddy, { reason: "harassment", details: "text me on whatsapp, he said" }],
  ];
  for (const [name, reporter, other, body] of cases) {
    it(`"${name}" is stored, read by an administrator, and by nobody else`, async () => {
      const before = await readBy(other());
      const sent = await call(reporter(), "POST", on("/report"), body);
      assert.equal(sent.status, 201, sent.text);
      assert.deepEqual(sent.body, { ok: true });

      assert.equal(stored("rent_buddy_support_reports").length, 1);
      assert.equal(stored("rent_buddy_disputes").length, 0);
      const [report, ...more] = await queue(...SUPPORT);
      assert.deepEqual([more.length, report!.reporter_id, report!.status], [0, reporter(), "open"]);
      for (const said of [body.reason, body.details]) if (said) assert.ok(report!.details.includes(said), report!.details);

      assert.deepEqual(await readBy(other()), before);
    });
  }

  it("a report the database refuses is not answered with ok", async () => {
    const refusal = ({ method, target }: { method: string; target: string }) =>
      method === "POST" && target === "rent_buddy_support_reports" ? { status: 503, body: { code: "57014", message: "canceling statement" } } : null;
    bridge.faults.push(refusal);
    try {
      const sent = await call(traveler, "POST", on("/report"), { reason: "safety_concern" });
      assert.equal(sent.status, 500);
      assert.notEqual(sent.body.ok, true);
    } finally { bridge.faults.splice(bridge.faults.indexOf(refusal), 1); }
    assert.equal(stored("rent_buddy_support_reports").length, 0);
  });

  it("a character PostgreSQL cannot keep does not lose a report", async () => {
    const words = "he said\0 \ud83d no";
    for (const [path, body, table] of [
      ["/report", { reason: "safety\0_concern", details: words }, "rent_buddy_support_reports"],
      ["/support/report", { category: "harassment", details: words }, "rent_buddy_support_reports"],
      ["/safety/feel-unsafe", { details: words }, "rent_buddy_safety_events"],
      ["/safety/end-early", { reason: words }, "rent_buddy_safety_events"],
    ] as const) {
      const before = stored(table).length;
      const sent = await call(traveler, "POST", on(path), body);
      assert.ok(sent.status < 300, `${path}: ${sent.text}`);
      const now = stored(table);
      assert.equal(now.length, before + 1, path);
      assert.ok(now.some((r) => JSON.stringify(r).includes("he said \ufffd no")), path);
    }
  });

  it("an open report or safety event keeps the booking's city from being ready, until it is closed", async () => {
    const city = `Testville ${booking.slice(0, 8)}`, rollout = randomUUID();
    exec(`SET LOCAL session_replication_role = replica;
      INSERT INTO public.rent_buddy_city_rollouts(id,city,country) VALUES('${rollout}','${city}','TT');
      UPDATE public.rent_buddy_bookings SET city='${city.toUpperCase()}' WHERE id='${booking}';`, { single: true });
    try {
      const open = async () => {
        const r = await call(admin, "GET", `/api/admin/rent-buddy/rollout/cities/${rollout}/metrics`);
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.graduationChecklist.noOpenDisputes, r.body.safety.openSafetyReports === 0);
        return r.body.safety.openSafetyReports;
      };
      assert.equal(await open(), 0);
      await call(traveler, "POST", on("/report"), { reason: "safety_concern" });
      assert.equal(await open(), 1);
      await call(traveler, "POST", on("/safety/feel-unsafe"), {});
      assert.equal(await open(), 2);
      exec(`UPDATE public.rent_buddy_support_reports SET status='in_review' WHERE booking_id='${booking}';
        UPDATE public.rent_buddy_safety_events SET event_status='reviewing' WHERE booking_id='${booking}';`);
      assert.equal(await open(), 2);
      exec(`UPDATE public.rent_buddy_support_reports SET status='resolved' WHERE booking_id='${booking}';
        UPDATE public.rent_buddy_safety_events SET event_status='resolved' WHERE booking_id='${booking}';`);
      assert.equal(await open(), 0);
    } finally {
      exec(`SET LOCAL session_replication_role = replica; DELETE FROM public.rent_buddy_city_rollouts WHERE id='${rollout}';`, { single: true });
    }
  });

  it("\"Report this listing\" reaches the moderation queue", async () => {
    const sent = await call(traveler, "POST", "/api/moderation/report", { subjectType: "buddy_listing", subjectId: profile, category: "safety_concern", details: "listing words" });
    assert.equal(sent.status, 201, sent.text);
    assert.equal((await call(buddy, "GET", "/api/admin/moderation/reports?status=open")).status, 403);
    const list = await call(admin, "GET", "/api/admin/moderation/reports?status=open&subject_type=buddy_listing");
    const mine = list.body.reports.find((r: Row) => r.id === sent.body.reportId);
    assert.deepEqual([mine.reporter_id, mine.subject_user_id, mine.details], [traveler, buddy, "listing words"]);
  });
});

describe("the safety buttons", { skip }, () => {
  const signals: Array<[string, () => string, () => string, string, Row, string]> = [
    ["the emergency phrase", () => traveler, () => buddy, "/safety/emergency-phrase", {}, "emergency_phrase_triggered"],
    ["\"I feel unsafe\"", () => traveler, () => buddy, "/safety/feel-unsafe", {}, "feel_unsafe"],
    ["the Buddy's emergency button", () => buddy, () => traveler, "/safety/feel-unsafe", { details: "Emergency button pressed from Safety Tools." }, "feel_unsafe"],
  ];
  for (const [name, reporter, other, path, body, type] of signals) {
    it(`${name} is stored, read by an administrator, and changes nothing for the other person`, async () => {
      const before = await readBy(other());
      const sent = await call(reporter(), "POST", on(path), body);
      assert.equal(sent.status, 200, sent.text);
      assert.equal(stored("rent_buddy_safety_events").length, 1);
      const [event] = await queue(...EVENTS);
      assert.deepEqual([event!.actor_user_id, event!.event_type, event!.event_status], [reporter(), type, "open"]);
      if (body.details) assert.equal(event!.metadata.details, body.details);
      assert.deepEqual(await readBy(other()), before);
      const flagged = await call(admin, "GET", "/api/rent-a-buddy/admin/bookings?status=in_progress&city=Testville");
      assert.notEqual(flagged.body.bookings.find((b: Row) => b.id === booking).safetyStatus, "normal");
    });
  }

  for (const [reporter, other, reason] of [
    [() => traveler, () => buddy, "emergency_phrase"], [() => traveler, () => buddy, "unsafe_behavior"],
    ...END_REASONS.map((r) => [() => buddy, () => traveler, `${r}: in my own words`] as const),
  ] as const) {
    it(`ending early with "${reason}" is stored with its reason; the other person sees an ordinary end`, async () => {
      const sent = await call(reporter(), "POST", on("/safety/end-early"), { reason });
      assert.equal(sent.status, 200, sent.text);
      const [event] = await queue(...EVENTS);
      assert.deepEqual([event!.actor_user_id, event!.event_type, event!.metadata.reason], [reporter(), "end_early", reason]);
      // The event log is written after the answer.
      for (let n = 0; n < 200 && stored("buddy_booking_events").length === 0; n++) await new Promise((ok) => setTimeout(ok, 25));
      const log = await call(other(), "GET", on("/events"));
      assert.deepEqual(log.body.events.map((e: Row) => e.event), [sent.body.status === "completed" ? "completed" : "buddy_marked_complete"]);
      assert.equal((await call(reporter(), "GET", on("/events"))).body.events[0].event, "ended_early");
      const seen = (await readBy(other())).join("\n");
      assert.doesNotMatch(seen, /ended_early|own words|unsafe_behavior|emergency_phrase|:"emergency"|safety_?status/i);
    });
  }

  it("the check-in buttons are stored, and the other person does not read them", async () => {
    const sent: Array<[string, Row]> = [
      ["/check-in", { checkinType: "arrival", response: "Testville" }],
      ["/check-in", { checkinType: "check_ok", response: "Testville" }],
      ["/check-in", { checkinType: "start_safe_return", response: "Testville" }],
      ["/safety/checkin", { checkinType: "check_ok", response: "ok" }],
    ];
    const before = await readBy(buddy);
    for (const [path, body] of sent) assert.ok((await call(traveler, "POST", on(path), body)).status < 300);
    assert.equal(stored("rent_buddy_safety_checkins").length, sent.length);
    assert.equal((await call(traveler, "GET", on("/safety-checkins"))).body.checkins.length, sent.length);
    assert.deepEqual(await readBy(buddy), before);
  });
});

describe("the dispute buttons", { skip }, () => {
  for (const reason of DISPUTE_REASONS) {
    it(`"${reason}" opens a dispute an administrator reads in full`, async () => {
      const sent = await call(traveler, "POST", on("/dispute"), { reason });
      assert.equal(sent.status, 200, sent.text);
      const [dispute] = await queue(...DISPUTES);
      assert.deepEqual([dispute!.raised_by, dispute!.reason, dispute!.status], [traveler, reason, "open"]);
      const told = (await call(buddy, "GET", on("/dispute"))).body.dispute;
      assert.equal(told.status, "open");
      assert.equal(told.reason, ["harassment", "policy_violation"].includes(reason) ? "other" : reason);
      assert.equal((await call(traveler, "GET", on("/dispute"))).body.dispute.reason, reason);
    });
  }

  it("\"Flag unpaid cash balance\" opens one too", async () => {
    const sent = await call(buddy, "POST", on("/confirm-cash"), { confirmed: false });
    assert.equal(sent.status, 200, sent.text);
    assert.equal(sent.body.disputed, true, sent.text);
    const [dispute] = await queue(...DISPUTES);
    assert.deepEqual([dispute!.raised_by, dispute!.reason], [buddy, "cash_balance_disagreement"]);
  });
});
