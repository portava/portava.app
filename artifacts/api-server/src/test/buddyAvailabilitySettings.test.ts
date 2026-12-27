/**
 * A Buddy's availability settings can be saved, come back as they were saved,
 * and never look like a day on which the Buddy is free.
 *
 * `rent_buddy_availability` needs a date and is unique only on (buddy_id, date).
 * The page saved with neither, so every save was refused. The fake table below
 * has the same two rules.
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import rentABuddyRouter from "../routes/rentABuddy.js";
import marketplaceRouter from "../routes/rentABuddyMarketplace.js";
import specRouter from "../routes/rentABuddySpec.js";

const USER = "aaaaaaaa-1111-4111-8111-000000000001";
const BUDDY = "bbbbbbbb-2222-4222-8222-000000000002";
type Row = Record<string, any>;
let tables: Record<string, Row[]> = {};
let writes: string[] = [];
let unreadable = new Set<string>();

function from(table: string) {
  const tests: Array<(r: Row) => boolean> = [];
  let write: (() => { code: string; message: string } | null) | null = null;
  const all = () => (tables[table] ??= []);
  const matching = () => all().filter((r) => tests.every((t) => t(r)));
  const run = () => {
    if (!write && unreadable.has(table)) return { data: null, error: { message: `${table} unreadable` }, count: null };
    const refused = write?.() ?? null;
    if (write) writes.push(table);
    if (refused) return { data: null, error: refused, count: null };
    return { data: write ? null : structuredClone(matching()), error: null, count: matching().length };
  };
  const one = async () => {
    const r = run();
    if (Array.isArray(r.data) && r.data.length > 1) return { data: null, error: { code: "PGRST116", message: "multiple rows returned" } };
    return { ...r, data: r.data?.[0] ?? null };
  };
  const b: any = {
    select: () => b, order: () => b, limit: () => b, range: () => b, not: () => b, is: () => b, like: () => b,
    eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return b; },
    neq: (c: string, v: unknown) => { tests.push((r) => r[c] !== v); return b; },
    in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return b; },
    gte: (c: string, v: any) => { tests.push((r) => r[c] >= v); return b; },
    lte: (c: string, v: any) => { tests.push((r) => r[c] <= v); return b; },
    or: (f: string) => {
      const today = /end_date\.gte\.(\d{4}-\d{2}-\d{2})/.exec(f)?.[1];
      if (today) tests.push((r) => (r.end_date ?? r.exception_date) >= today);
      return b;
    },
    update: (patch: Row) => { write = () => { matching().forEach((r) => Object.assign(r, patch)); return null; }; return b; },
    delete: () => { write = () => { const gone = matching(); tables[table] = all().filter((r) => !gone.includes(r)); return null; }; return b; },
    insert: (rows: Row | Row[]) => {
      write = () => { for (const row of [rows].flat()) all().push({ id: `${table}-${all().length + 1}-${writes.length}`, ...row }); return null; };
      return b;
    },
    upsert: (row: Row, options: { onConflict: string }) => {
      write = () => {
        if (table === "rent_buddy_availability") {
          if (options.onConflict !== "buddy_id,date") return { code: "42P10", message: "there is no unique or exclusion constraint matching the ON CONFLICT specification" };
          if (!row.date) return { code: "23502", message: 'null value in column "date" violates not-null constraint' };
        }
        const keys = options.onConflict.split(",");
        const held = all().find((r) => keys.every((k) => r[k] === row[k]));
        if (held) Object.assign(held, row);
        else all().push({
          id: `row-${all().length + 1}`, time_slots: [], weekly_blocks: [], one_time_blocks: [], nightlife_available: false,
          arrival_available: false, group_available: false, custom_available: true, is_available: true, ...row,
        });
        return null;
      };
      return b;
    },
    maybeSingle: one, single: one,
    then: (ok: any, bad: any) => Promise.resolve(run()).then(ok, bad),
  };
  return b;
}

let server: http.Server;
let base = "";
before(async () => {
  const client: any = {
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    from, rpc: async () => ({ data: null, error: null }),
  };
  _setTestClient(client, true);
  _setTestServiceClient(client);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use("/", marketplaceRouter);
  app.use("/", rentABuddyRouter);
  app.use("/", specRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  writes = [];
  unreadable = new Set();
  tables = {
    profiles: [{ id: USER, account_status: "active", role: "user" }],
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }],
    rent_buddy_profiles: [{
      id: BUDDY, user_id: USER, status: "active", admin_status: "active", risk_hold: false,
      min_notice_hours: 5, buffer_minutes: null, max_bookings_per_day: null, availability_blocks: [],
    }],
    rent_buddy_availability: [],
    buddy_availability_exceptions: [],
  };
});

async function call(method: string, path: string, body?: object) {
  const r = await fetch(base + path, {
    method, headers: { "content-type": "application/json", authorization: "Bearer fake.jwt.token" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: (await r.json()) as any };
}
const SETTINGS = "/rent-a-buddy/me/availability-settings";
const year = new Date().getUTCFullYear() + 1;

describe("a Buddy's availability settings", () => {
  it("are saved, come back in the words of the app, and a second save changes the same row", async () => {
    const sent = { minNoticeHours: 12, bufferMinutes: 45, maxBookingsPerDay: 2, nightlifeAvailable: true, customAvailable: false, weeklyBlocks: [{ day: 1 }] };
    const saved = await call("PATCH", SETTINGS, sent);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const { settings } = (await call("GET", SETTINGS)).body;
    assert.deepEqual(settings, { ...sent, oneTimeBlocks: [], vacationDates: [], arrivalAvailable: false, groupAvailable: false });

    assert.equal((await call("PATCH", SETTINGS, { groupAvailable: true })).status, 200);
    assert.equal(tables.rent_buddy_availability!.length, 1);
    const again = (await call("GET", SETTINGS)).body.settings;
    assert.deepEqual(again, { ...settings, groupAvailable: true });
  });

  it("give the same notice, buffer and limit as the dashboard, and an emptied field is emptied", async () => {
    assert.equal((await call("GET", SETTINGS)).body.settings.minNoticeHours, 5);
    await call("PATCH", SETTINGS, { minNoticeHours: null, maxBookingsPerDay: 4 });
    const dashboard = (await call("GET", "/rent-a-buddy/dashboard/availability")).body.settings;
    assert.equal(dashboard.minNoticeHours, null);
    assert.equal(dashboard.maxBookingsPerDay, 4);
    assert.equal(tables.rent_buddy_availability!.length, 0, "these three have their place on the profile");
  });

  it("are read when the Buddy also has days in the calendar", async () => {
    await call("PATCH", SETTINGS, { arrivalAvailable: true });
    for (const d of ["01", "02"]) tables.rent_buddy_availability!.push({ id: d, buddy_id: BUDDY, date: `${year}-05-${d}`, is_available: true, time_slots: [] });
    const r = await call("GET", SETTINGS);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.settings.arrivalAvailable, true);
  });

  it("are not a day in the public list, and do not complete the profile", async () => {
    await call("PATCH", SETTINGS, { nightlifeAvailable: true });
    assert.equal(tables.rent_buddy_availability!.length, 1);
    assert.equal(tables.rent_buddy_availability![0]!.is_available, false);
    assert.deepEqual((await call("GET", `/rent-a-buddy/buddies/${BUDDY}/availability`)).body.availability, []);
    assert.equal((await call("GET", "/rent-a-buddy/me/profile/checklist")).body.fields.availability, false);
    tables.rent_buddy_profiles![0]!.status = "pending";
    assert.ok((await call("POST", "/rent-a-buddy/me/profile/submit", {})).body.missing.includes("availability"));

    tables.rent_buddy_availability!.push({ id: "d", buddy_id: BUDDY, date: `${year}-05-01`, is_available: true, time_slots: [] });
    assert.equal((await call("GET", `/rent-a-buddy/buddies/${BUDDY}/availability`)).body.availability.length, 1);
    assert.equal((await call("GET", "/rent-a-buddy/me/profile/checklist")).body.fields.availability, true);
    assert.ok(!(await call("POST", "/rent-a-buddy/me/profile/submit", {})).body.missing.includes("availability"));
  });

  it("keep vacation where bookings look for it, and change only what changed", async () => {
    const kept = { id: "kept", buddy_id: BUDDY, exception_type: "vacation", exception_date: `${year}-03-01`, end_date: `${year}-03-05` };
    const over = { id: "over", buddy_id: BUDDY, exception_type: "vacation", exception_date: "2020-01-01", end_date: "2020-01-02" };
    const blocked = { id: "blocked", buddy_id: BUDDY, exception_type: "blocked", exception_date: `${year}-07-01`, end_date: null };
    const ended = { id: "ended", buddy_id: BUDDY, exception_type: "vacation", exception_date: `${year}-04-01`, end_date: null };
    tables.buddy_availability_exceptions = [kept, over, blocked, ended];
    const shown = (await call("GET", SETTINGS)).body.settings.vacationDates;
    assert.deepEqual(shown, [{ from: `${year}-03-01`, to: `${year}-03-05` }, { from: `${year}-04-01`, to: `${year}-04-01` }]);

    writes = [];
    assert.equal((await call("PATCH", SETTINGS, { vacationDates: shown })).status, 200);
    assert.deepEqual(writes, [], "the same list again writes nothing");

    const next = await call("PATCH", SETTINGS, { vacationDates: [shown[0], `${year}-08-09`] });
    assert.equal(next.status, 200, JSON.stringify(next.body));
    const held = tables.buddy_availability_exceptions!;
    assert.deepEqual(held.map((e) => `${e.exception_type} ${e.exception_date}`).sort(), [
      "blocked " + `${year}-07-01`, "vacation 2020-01-01", `vacation ${year}-03-01`, `vacation ${year}-08-09`,
    ]);
    assert.equal(tables.rent_buddy_availability!.length, 0);
  });

  it("refuse what cannot be stored, and store nothing of it", async () => {
    for (const bad of [{ minNoticeHours: 1.5 }, { bufferMinutes: -1 }, { nightlifeAvailable: "yes" }, { weeklyBlocks: {} }, { vacationDates: ["2027-02-30"] }, { vacationDates: "soon" }]) {
      const r = await call("PATCH", SETTINGS, { arrivalAvailable: true, ...bad });
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.deepEqual(writes, []);
    }
  });

  it("say so when they cannot be read", async () => {
    for (const table of ["rent_buddy_availability", "buddy_availability_exceptions"]) {
      unreadable = new Set([table]);
      const r = await call("GET", SETTINGS);
      assert.equal(r.body.error, "db_error", table);
      assert.equal(r.body.settings, undefined);
    }
  });
});
