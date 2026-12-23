/**
 * Owner, 2026-12-23: "Block administrators from decisions on their own Buddy profile".
 *
 * Every decision about a Buddy, their application, their offers and their limits, tried by the administrator whose own it is, by
 * a colleague, and while it cannot be read whose it is. The last test compares the
 * routers with this file, so that a new address in them has to be put somewhere here.
 *
 * Run: node --import tsx/esm --test src/test/adminOwnBuddyDecisions.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import rentABuddyRouter, { TRAINING_CHECKLIST_ITEMS } from "../routes/rentABuddy.js";
import { withVerifiedLayoverSpecialists } from "./helpers/verifiedLayoverSpecialists.js";
import marketplaceRouter from "../routes/rentABuddyMarketplace.js";
import productsRouter from "../routes/rentBuddyProducts.js";
import rentABuddySpecRouter from "../routes/rentABuddySpec.js";

type Row = Record<string, any>;
/** With letters, so that capitals are another way to write it. */
const id = (n: number) => `abcdef00-0000-4000-8abc-${String(n).padStart(12, "0")}`;
/** PostgreSQL reads an id with or without hyphens, in braces and in capitals as the same one. */
const uuid = (v: unknown) => { const bare = String(v).replace(/^\{(.*)\}$/, "$1").replace(/-/g, "").toLowerCase(); return /^[0-9a-f]{32}$/.test(bare) ? bare : v; };
const ME = id(1), COLLEAGUE = id(2), STRANGER = id(3), PROFILE = id(4), APPLICATION = id(5), PACKAGE = id(6), SERVICE = id(7), SERIES = id(10), OTHER_PROFILE = id(8), OTHER_APPLICATION = id(9);
const WAYS: Record<string, (v: string) => string> = { "in capitals": (v) => v.toUpperCase(), "without hyphens": (v) => v.replace(/-/g, ""), "in braces": (v) => encodeURIComponent(`{${v}}`) };

let tables: Record<string, Row[]>;
let unreadable: Record<string, Row>;
/** Whatever was changed. */
let done: string[];
let updateResult: "error" | "missing" | undefined;

function client() {
  const from = (table: string) => {
    const keep: Array<(r: Row) => boolean> = [];
    let write: string | null = null;
    /** Only what was asked for comes back, as from the database. */
    let columns: string[] | null = null;
    const answer = (one: boolean) => {
      const rows = (tables[table] ?? []).filter((r) => keep.every((k) => k(r)));
      if (write) done.push(`${write} ${table}`);
      else if (unreadable[table]) return { data: null, error: unreadable[table], count: null };
      if (write === "update" && table === "rent_buddy_profiles" && updateResult) {
        return updateResult === "error" ? { data: null, error: { message: "failed" } } : { data: [], error: null };
      }
      const shown = rows.map((r) => columns ? Object.fromEntries(columns.map((c) => [c, r[c]])) : r);
      return { data: one ? shown[0] ?? null : shown, error: null, count: rows.length };
    };
    const q: any = {
      select: (c = "*") => { columns = /^[\w, ]+$/.test(c) ? c.split(",").map((x: string) => x.trim()) : null; return q; }, order: () => q, limit: () => q, or: () => q, is: (c: string, v: unknown) => { keep.push((r) => (r[c] ?? null) === v); return q; },
      in: (c: string, v: unknown[]) => { keep.push((r) => v.map(uuid).includes(uuid(r[c]))); return q; },
      eq: (c: string, v: unknown) => { keep.push((r) => uuid(r[c]) === uuid(v)); return q; },
      insert: () => { write = "insert"; return q; }, update: () => { write = "update"; return q; }, upsert: () => { write = "upsert"; return q; }, delete: () => { write = "delete"; return q; },
      maybeSingle: async () => answer(true), single: async () => answer(true),
      then: (yes: any, no: any) => Promise.resolve(answer(false)).then(yes, no),
    };
    return q;
  };
  return {
    from, rpc: async (name: string) => { done.push(`rpc ${name}`); return { data: null, error: null }; },
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
  };
}

const routers = [rentABuddyRouter, rentABuddySpecRouter, marketplaceRouter];
let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", ...routers);
  await new Promise<void>((up) => { server = app.listen(0, "127.0.0.1", () => up()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(() => { server.close(); _setTestClient(null as never, false); _setTestServiceClient(null); });

beforeEach(() => {
  unreadable = {};
  updateResult = undefined;
  done = [];
  tables = {
    profiles: [ME, COLLEAGUE].map((p) => ({ id: p, role: "admin", account_status: null })),
    rent_buddy_profiles: [{ id: PROFILE, user_id: ME }, { id: OTHER_PROFILE, user_id: STRANGER }],
    rent_buddy_applications: [{ id: APPLICATION, user_id: ME, city: "Testville", categories: ["food"], languages: [] }, { id: OTHER_APPLICATION, user_id: STRANGER, city: "Testville", categories: ["food"], languages: [] }],
    rent_buddy_training_checklist: [APPLICATION, OTHER_APPLICATION].flatMap((a) => TRAINING_CHECKLIST_ITEMS.map((_, n) => ({ id: n, application_id: a, completed: true }))),
    rent_buddy_packages: [{ id: PACKAGE, buddy_id: PROFILE }], buddy_services: [{ id: SERVICE, buddy_id: PROFILE }],
    rab_experience_editions: [{ series: SERIES, edition: 1, buddy_id: PROFILE, content: { market: "Testville", service: "food" }, state: "submitted" }],
    rent_buddy_user_limits: [{ user_id: ME }, { user_id: STRANGER }],
  };
  const c = client();
  _setTestClient(c as never, true);
  _setTestServiceClient(c as never);
});

async function send(as: string, method: string, path: string, body: Row): Promise<{ status: number; error: unknown; message: string }> {
  const r = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${as}` }, body: JSON.stringify(body) });
  const b = (await r.json().catch(() => null) ?? {}) as Row;
  return { status: r.status, error: b["error"], message: String(b["message"] ?? "") };
}

const A = "/rent-a-buddy/admin";
/** The address as the router has it, what stands for its id, what is sent, and what says whose it is. */
const BY_ID: Array<[string, string, string, Row, string[]]> = [
  ["PATCH", `${A}/applications/:appId`, APPLICATION, { status: "approved" }, ["rent_buddy_applications"]],
  ["PATCH", `${A}/applications/:appId`, APPLICATION, { status: "rejected" }, ["rent_buddy_applications"]],
  ["PATCH", `${A}/applications/:appId`, APPLICATION, { adminStatus: "limited" }, ["rent_buddy_applications"]],
  ...["suspend", "reactivate", "feature", "unfeature", "approve", "reject", "unsuspend"].map((what): [string, string, string, Row, string[]] =>
    ["POST", `${A}/buddies/:buddyId/${what}`, PROFILE, {}, ["rent_buddy_profiles"]]),
  ["POST", `${A}/buddies/:buddyId/nightlife-approve`, PROFILE, { approved: true }, ["rent_buddy_profiles"]],
  ["PATCH", `${A}/buddies/:buddyId/level`, PROFILE, { level: "elite" }, ["rent_buddy_profiles"]],
  ["PATCH", `${A}/buddies/:buddyId/categories`, PROFILE, { categories: ["food"] }, ["rent_buddy_profiles"]],
  ["POST", `${A}/profiles/:id/feature`, PROFILE, {}, ["rent_buddy_profiles"]],
  ["DELETE", `${A}/profiles/:id/feature`, PROFILE, {}, ["rent_buddy_profiles"]],
  ["POST", `${A}/profiles/:id/city-ambassador`, PROFILE, {}, ["rent_buddy_profiles"]],
  ...["approve", "disable"].flatMap((what): Array<[string, string, string, Row, string[]]> => [
    ["POST", `${A}/packages/:id/${what}`, PACKAGE, {}, ["rent_buddy_packages", "rent_buddy_profiles"]],
    ["POST", `/admin/rent-a-buddy/services/:serviceId/${what}`, SERVICE, {}, ["buddy_services", "rent_buddy_profiles"]]]),
  ["POST", `${A}/users/:userId/limits`, ME, { rentBuddyDisabled: false }, []],
  ["PATCH", `${A}/users/:userId/limits`, ME, { rentBuddyDisabled: false }, []],
  ["POST", `${A}/users/:userId/risk-status`, ME, { status: "normal" }, []],
  ["PATCH", `${A}/users/:userId/verification`, ME, { idVerified: true }, []],
  ["POST", `${A}/users/:userId/force-public-meetup`, ME, {}, []],
  ["POST", `${A}/users/:userId/force-full-in-app`, ME, {}, []],
];
const at = (path: string, value: string) => path.replace(/:\w+/, value);

for (const [method, path, mine, body, names] of BY_ID) describe(`${method} ${path} ${JSON.stringify(body)}`, () => {
  it("is refused about their own, however the id is written, and changes nothing", async () => {
    for (const [way, write] of [["as stored", (v: string) => v] as const, ...Object.entries(WAYS)]) {
      const r = await send(ME, method, at(path, write(mine)), body);
      assert.deepEqual([r.status, r.error, done], [403, "own_buddy_profile", []], way);
      assert.match(r.message, /Another administrator has to decide it\. Nothing was changed\./);
    }
  });
  it("is open to a colleague", async () => {
    const r = await send(COLLEAGUE, method, at(path, mine), body);
    assert.ok(r.status < 300 && done.length > 0, `${r.status} ${String(r.error)} ${done.join()}`);
  });
  if (names.length) it("is refused while it cannot be read whose it is", async () => {
    for (const table of names) {
      done = [];
      unreadable = { [table]: { message: "stub" } };
      const r = await send(ME, method, at(path, mine), body);
      assert.deepEqual([r.status, done], [500, []], table);
      assert.match(r.message, /your own Buddy profile could not be read\. Nothing was changed/);
    }
  });
});

const EMPTY = { clearances: null, seats: {} };
const candidate = (buddy: string) => ({ time_zone: "UTC", place_label: "x", id: buddy, market: "x", services: ["x"], place_id: "x", market_open: true, account_ok: true, pair_ok: true, verified: true, covers_place: true, capacity: 1, quote_minor: 100, currency: "USD", appointment_transport: EMPTY });
/** The Buddy is named in what is sent. */
const BY_BODY: Array<[string, (buddy: string) => Row]> = [
  [`${A}/turnover-policy`, (buddyId) => ({ buddyId, sourceVersion: 1, beforeSeconds: 0, afterSeconds: 0 })],
  [`${A}/provider-evidence`, (buddyId) => ({ buddyId, sourceVersion: 1, issuedAt: 1, expiresAt: 2, facts: { market: "x", services: ["x"], account_ok: true, verified: true, market_open: true, transport: EMPTY } })],
  [`${A}/appointment-inventory`, (buddy) => ({ viewerId: STRANGER, sourceVersion: 1, issuedAt: 1, expiresAt: 2, appointment: { market: "x", service: "x", place_id: "x", start: 1, end: 2, party: 1, radius_m: 1, currency: "USD" },
    candidates: [...new Set([OTHER_PROFILE.toLowerCase(), buddy])].map(candidate) })],
];
for (const [path, body] of BY_BODY) describe(`POST ${path}`, () => {
  it("is refused about their own, also in capitals, and while it cannot be read; anything else goes through", async () => {
    for (const mine of [PROFILE, PROFILE.toUpperCase()]) {
      const r = await send(ME, "POST", path, body(mine));
      assert.deepEqual([r.status, r.error, done], [403, "own_buddy_profile", []]);
    }
    unreadable = { rent_buddy_profiles: { message: "stub" } };
    assert.deepEqual([(await send(ME, "POST", path, body(PROFILE))).status, done], [500, []]);
    unreadable = {};
  updateResult = undefined;
    for (const [as, buddy] of [[COLLEAGUE, PROFILE], [ME, OTHER_PROFILE]] as const) {
      done = [];
      const r = await send(as, "POST", path, body(buddy));
      assert.deepEqual([r.status, done.length], [200, 1], String(r.error));
    }
  });
});

describe("POST /rent-a-buddy/products/studio/moderation", () => {
  const path = "/rent-a-buddy/products/studio/moderation";
  const BODIES = [{ series: SERIES, edition: 1, action: "approve" }, { series: SERIES, edition: 1, action: "return", note: "synthetic" }];
  it("nobody publishes or returns an experience of their own, also while it cannot be read whose it is", async () => {
    for (const body of BODIES) {
      for (const series of [SERIES, SERIES.toUpperCase()]) {
        const r = await send(ME, "POST", path, { ...body, series });
        assert.deepEqual([r.status, r.error, done], [403, "own_buddy_profile", []], body.action);
      }
      for (const [table, status] of [["rab_experience_editions", 503], ["rent_buddy_profiles", 500]] as const) {
        unreadable = { [table]: { message: "stub" } };
        assert.deepEqual([(await send(ME, "POST", path, body)).status, done], [status, []], `${body.action} ${table}`);
      }
      unreadable = {};
  updateResult = undefined;
    }
  });
  it("a colleague returns it, and is asked whether the market is ready before it is published", async () => {
    assert.deepEqual([(await send(COLLEAGUE, "POST", path, BODIES[1]!)).status, done], [200, ["rpc rab_studio_edit"]]);
    assert.deepEqual((await send(COLLEAGUE, "POST", path, BODIES[0]!)).error, "market_not_ready");
  });
  it("one that does not exist is answered as before", async () => {
    assert.equal((await send(ME, "POST", path, { ...BODIES[0], edition: 9 })).error, "resource_unavailable");
    assert.deepEqual(done, []);
    assert.equal((await send(ME, "POST", path, { ...BODIES[1], edition: 9 })).status, 200); // the database refuses it
    assert.deepEqual(done, ["rpc rab_studio_edit"]);
  });
});

for (const field of ["categories", "level"]) {
  for (const failure of ["error", "missing"] as const) {
    it(`does not log a successful ${field} edit on ${failure}`, async () => {
      updateResult = failure;
      const r = await send(COLLEAGUE, "PATCH", `${A}/buddies/${OTHER_PROFILE}/${field}`,
        field === "level" ? {level: "elite"} : {categories: ["food"]});
      assert.equal(r.status, failure === "error" ? 503 : field === "level" ? 404 : 409);
      assert.deepEqual(done, ["update rent_buddy_profiles"]);
    });
  }
}

it("a colleague can save the categories of a Buddy who offers layovers: the check is asked about that Buddy", async () => {
  withVerifiedLayoverSpecialists(tables);
  const r = await send(COLLEAGUE, "PATCH", `${A}/buddies/${OTHER_PROFILE}/categories`, { categories: ["food", "layover"] });
  assert.deepEqual([r.status, done], [200, ["update rent_buddy_profiles", "insert rent_buddy_admin_actions"]], r.message);
});

describe("what is not their own", () => {
  it("an administrator who is a Buddy still decides about another Buddy", async () => {
    for (const [method, path, value, body] of [["POST", `${A}/buddies/:id/suspend`, OTHER_PROFILE, {}], ["PATCH", `${A}/applications/:id`, OTHER_APPLICATION, { status: "approved" }], ["POST", `${A}/users/:id/limits`, STRANGER, {}]] as const) {
      done = [];
      assert.ok((await send(ME, method, at(path, value), body)).status < 300 && done.length > 0, path);
    }
  });
  it("what does not exist, and an id that is none, is answered as before", async () => {
    assert.equal((await send(ME, "POST", `${A}/buddies/${id(99)}/suspend`, {})).status, 404);
    unreadable = { rent_buddy_profiles: { code: "22P02", message: "invalid input syntax for type uuid" } };
    assert.equal((await send(ME, "POST", `${A}/buddies/none/suspend`, {})).status, 404);
    assert.deepEqual(done, []);
  });
});

/** Decided about something else than a Buddy, and why that is not asked here. */
const ELSEWHERE: Record<string, string[]> = {
  "a booking, its money, its reviews or a report: adminOwnBookingDecisions.test.ts and the tests of the cases": ["POST /admin/bookings/:bookingId/resolve-dispute", "POST /admin/payouts/:payoutId/hold", "POST /admin/payouts/:payoutId/release",
    "POST /admin/review-appeals/:id", "POST /admin/reviews/:id/eligibility-hold", "POST /admin/reviews/:reviewId/approve", "POST /admin/reviews/:reviewId/reject", "POST /admin/segment-settlements/:id",
    "POST /admin/segment-settlements/:id/followup", "POST /admin/segment-settlements/:id/payout-responsibility", "POST /admin/safety/flags/:flagId/confirm", "POST /admin/safety/flags/:flagId/dismiss",
    "POST /admin/safety/flags/:flagId/escalate", "PATCH /admin/support/reports/:reportId"],
  "everybody, and it leaves out the administrator who runs it": ["POST /admin/run-risk-scan"],
  "a city, a category or everybody": ["POST /admin/kill-switch", "POST /admin/city-status", "POST /admin/city-status/:city", "PATCH /admin/city-status/:city", "POST /admin/category-status", "POST /admin/category-status/:category",
    "PATCH /admin/category-status/:category", "PATCH /admin/fee-rules", "POST /admin/launch-controls", "PATCH /admin/launch-controls/:controlId", "POST /admin/restrictions/city-category", "POST /products/staffing"],
  "what a person does as themselves, without being an administrator": ["studio", "radar", "gaps", "gap-feedback", "introductions", "proposal-effort", "referral-request", "unwanted-contact"].map((p) => `POST /products/${p}`),
};
it("every administrator's decision in these routers, and in one mounted in them, is among those above", () => {
  const walk = (r: any, within: string): string[] => r.stack.flatMap((l: any) => l.route ? Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${within}${l.route.path}`)
    : l.handle?.stack ? walk(l.handle, l.handle === productsRouter ? "/rent-a-buddy/products" : "/a router this test does not know") : []);
  const found = routers.flatMap((r) => walk(r, "")).filter((r) => !r.startsWith("GET ") && /\/admin\/| \/rent-a-buddy\/products\/|does not know/.test(r));
  const known = [...BY_ID.map(([m, p]) => `${m} ${p}`), ...BY_BODY.map(([p]) => `POST ${p}`), "POST /rent-a-buddy/products/studio/moderation",
    ...Object.values(ELSEWHERE).flat().map((r) => r.replace(" /", " /rent-a-buddy/"))];
  assert.deepEqual([...new Set(found)].sort(), [...new Set(known)].sort());
});
