/**
 * Rent-a-Buddy booking-CREATION gate consolidation (audit RAB-1 + RAB-2)
 *
 * The canonical POST /rent-a-buddy/bookings enforces a full safety-gate stack.
 * Three OTHER paths also INSERT a rent_buddy_bookings row:
 *   RAB-1  POST /rent-a-buddy/bookings/:bookingId/rebook   (rentABuddy.ts)
 *   RAB-2  POST /rent-a-buddy/packages/:packageId/book     (rentABuddyMarketplace.ts)
 *   RAB-2  POST /rent-a-buddy/offers/:offerId/accept       (rentABuddyMarketplace.ts)
 *
 * All three now run the SAME extracted helper (enforceBookingCreationGates), so
 * none may seat a booking POST /rent-a-buddy/bookings would refuse. These tests
 * prove the four blocking cases on EACH path, plus a positive control that the
 * gate does not over-block:
 *   - a blocked traveler cannot book a buddy who blocked them
 *   - an under-min-age traveler is refused
 *   - a nightlife booking with nightlife_admin_approved=false is refused
 *   - the high-risk two-sided verification gate fires (arrival, both unverified)
 *
 * Run: node --import tsx/esm --test src/test/rentABuddyGateConsolidation.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import rentABuddyRouter from "../routes/rentABuddy.js";
import rentABuddyMarketplaceRouter from "../routes/rentABuddyMarketplace.js";
import { specAliasRewrite } from "../lib/specAliasRewrite.js";

// ── Test server ───────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;

const TRAVELER_TOKEN = "gate-traveler-token";
const TRAVELER_ID    = "gate-traveler-1";
const BUDDY_USER     = "gate-buddy-user-1";
const BUDDY_PROF     = "gate-buddy-profile-1";


/**
 * Evaluate a PostgREST `or(...)` body against one row. Understands the two
 * forms the block check emits: top-level `col.eq.val` alternatives and
 * `and(col.eq.val,col.eq.val)` conjunctions of them.
 */
function orMatches(expr: string, row: any): boolean {
  const split = (s: string): string[] => {
    const out: string[] = []; let depth = 0, cur = "";
    for (const ch of s) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
      cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
  };
  const one = (c: string): boolean => {
    const and = c.match(/^and\((.*)\)$/s);
    if (and) return split(and[1]).every(one);
    const m = c.match(/^(\w+)\.(\w+)\.(.*)$/s);
    if (!m) return false;
    const [, col, op, val] = m;
    if (op === "is") return (row[col] ?? null) === (val === "null" ? null : val);
    return String(row[col]) === val;
  };
  return split(expr).some(one);
}

function req(method: string, path: string, body?: unknown, token = TRAVELER_TOKEN): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body ? JSON.stringify(body) : undefined;
    const r = http.request(
      { hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method,
        headers: { "content-type": "application/json", "authorization": `Bearer ${token}` } },
      (inRes) => {
        let raw = "";
        inRes.on("data", (c) => (raw += c));
        inRes.on("end", () => {
          let parsed: any;
          try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          resolve({ status: inRes.statusCode ?? 0, body: parsed });
        });
      },
    );
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

// ── Fake client state ─────────────────────────────────────────────────────────

interface State {
  flags: Record<string, boolean>;
  profiles: Record<string, any>;
  buddyProfiles: Record<string, any>;
  bookings: Record<string, any>;
  packages: Record<string, any>;
  offers: Record<string, any>;
  blocks: Array<{ blocker_id: string; blocked_id: string }>;
  launchControls: any[];
  cityRestrictions: any[];
  restrictionsError: boolean; exceptionsError?: boolean;
  userLimits: Record<string, any>;
  availability: any[];
  availabilityExceptions: any[];
  insertedBookings: any[];
}

let state: State;

function freshState(): State {
  return {
    // Only rent_buddy_enabled + nightlife on by default; everything else OFF so
    // no unrelated launch flag spuriously blocks (or opens) a path.
    flags: { rent_buddy_enabled: true, RENT_BUDDY_NIGHTLIFE_ENABLED: true },
    profiles: {
      [TRAVELER_ID]: { id: TRAVELER_ID, role: "user" },
      [BUDDY_USER]:  { id: BUDDY_USER,  role: "user" },
    },
    buddyProfiles: {
      [BUDDY_PROF]: {
        // `country` is the real rent_buddy_profiles column and the server-side
        // source of the service country (deriveServiceCountry). `country_code`
        // is kept only as a harmless legacy alias some fixtures still reference.
        id: BUDDY_PROF, user_id: BUDDY_USER, city: "Miami", country: "US", country_code: "US",
        status: "active", admin_status: "active", group_approved: true,
        category_approvals: { nightlife: true, group: true },
        nightlife_admin_approved: true,
        verification_status: "verified", id_verified: true, phone_verified: true,
        hourly_rate_usd: 20, buddy_level: "established", new_buddy_public_only: false,
        new_buddy_max_hours: 8, disable_deposit_cash: false, cash_balance_accepted: true,
        risk_hold: false, available_now: false, max_group: 4,
      },
    },
    bookings: {},
    packages: {},
    offers: {},
    blocks: [],
    launchControls: [],
    cityRestrictions: [],
    restrictionsError: false,
    userLimits: {},
    availability: [],
    availabilityExceptions: [],
    insertedBookings: [],
  };
}

function makeClient() {
  function fakeTable(table: string) {
    return {
      _table: table,
      _filters: [] as Array<[string, string, any]>,
      _insertData: null as any,
      _updateData: null as any,
      _maybeSingle: false,
      _single: false,
      _orExpr: null as string | null,

      select() { return this; },
      insert(data: any) { this._insertData = data; return this; },
      update(data: any) { this._updateData = data; return this; },
      eq(col: string, val: any) { this._filters.push(["eq", col, val]); return this; },
      neq(col: string, val: any) { this._filters.push(["neq", col, val]); return this; },
      lt(col: string, val: any) { this._filters.push(["lt", col, val]); return this; },
      gt(col: string, val: any) { this._filters.push(["gt", col, val]); return this; },
      lte(col: string, val: any) { this._filters.push(["lte", col, val]); return this; },
      gte(col: string, val: any) { this._filters.push(["gte", col, val]); return this; },
      in(col: string, val: any) { this._filters.push(["in", col, val]); return this; },
      ilike(col: string, val: any) { this._filters.push(["ilike", col, val]); return this; },
      is(col: string, val: any) { this._filters.push(["is", col, val]); return this; },
      // Records the PostgREST `.or(...)` expression instead of discarding it.
      // The block check is now lib/blockGuard's single
      // `.or(and(...),and(...)).limit(1)` query — one query rather than two
      // `.maybeSingle()` reads, because a MUTUAL block is two rows and
      // maybeSingle raised on them. A no-op `or()` made every block invisible
      // to this fake, so "a blocked traveler cannot create a booking" passed
      // for the wrong reason. Only the `blocks` branch below consults it.
      or(expr: string) { this._orExpr = expr; return this; },
      order() { return this; },
      limit() { return this; },
      maybeSingle() { this._maybeSingle = true; return this; },
      single() { this._single = true; this._maybeSingle = true; return this; },

      async then(resolve: (v: any) => void) {
        const result = await this._resolve();
        resolve(result);
        return result;
      },

      _eq(col: string): any {
        const f = this._filters.find(([op, c]) => op === "eq" && c === col);
        return f ? f[2] : undefined;
      },

      async _resolve(): Promise<any> {
        const t = this._table;

        // ── Inserts ─────────────────────────────────────────────────────────
        if (this._insertData !== null) {
          const row = { id: `gen-${Math.random().toString(36).slice(2)}`, ...this._insertData };
          if (t === "rent_buddy_bookings") state.insertedBookings.push(row);
          return { data: this._maybeSingle ? row : null, error: null };
        }

        // ── Updates ─────────────────────────────────────────────────────────
        if (this._updateData !== null) {
          if (t === "rent_buddy_offers") {
            const id = this._eq("id");
            const wantStatus = this._eq("status");
            const off = state.offers[id];
            const rows: any[] = [];
            if (off && (wantStatus === undefined || off.status === wantStatus)) {
              Object.assign(off, this._updateData);
              rows.push({ id: off.id });
            }
            return { data: this._maybeSingle ? (rows[0] ?? null) : rows, error: null };
          }
          const pkg = t === "rent_buddy_packages" && this._maybeSingle ? state.packages[this._eq("id")] : null; return { data: pkg ? Object.assign(pkg, this._updateData) : null, error: null };
        }

        // ── Selects ─────────────────────────────────────────────────────────
        if (t === "feature_flags") {
          const flag = this._eq("flag");
          if (this._maybeSingle) return { data: flag != null ? { flag, enabled: !!state.flags[flag] } : null, error: null };
          return { data: Object.entries(state.flags).map(([f, e]) => ({ flag: f, enabled: e })), error: null };
        }

        if (t === "profiles") {
          const id = this._eq("id");
          if (this._maybeSingle) return { data: state.profiles[id] ?? null, error: null };
          return { data: Object.values(state.profiles), error: null };
        }

        if (t === "rent_buddy_profiles") {
          const id = this._eq("id");
          const userId = this._eq("user_id");
          let match: any = null;
          if (id !== undefined) match = state.buddyProfiles[id] ?? null;
          else if (userId !== undefined) match = Object.values(state.buddyProfiles).find((p: any) => p.user_id === userId) ?? null;
          if (this._maybeSingle) return { data: match, error: null };
          return { data: match ? [match] : [], error: null };
        }

        if (t === "rent_buddy_bookings") {
          const id = this._eq("id");
          let rows = Object.values(state.bookings);
          if (id !== undefined) rows = rows.filter((r: any) => r.id === id);
          for (const [op, col, val] of this._filters) {
            if (op === "eq" && col !== "id") rows = rows.filter((r: any) => r[col] === val);
          }
          if (this._maybeSingle) return { data: rows[0] ?? null, error: null };
          return { data: rows, count: rows.length, error: null };
        }

        if (t === "rent_buddy_packages") {
          const id = this._eq("id");
          const pkg = id !== undefined ? state.packages[id] : Object.values(state.packages)[0];
          if (this._maybeSingle) return { data: pkg ?? null, error: null };
          return { data: pkg ? [pkg] : [], error: null };
        }

        if (t === "rent_buddy_offers") {
          const id = this._eq("id");
          const off = id !== undefined ? state.offers[id] : Object.values(state.offers)[0];
          if (this._maybeSingle) return { data: off ?? null, error: null };
          return { data: off ? [off] : [], error: null };
        }

        if (t === "blocks") {
          const hit = this._orExpr
            ? state.blocks.find((b) => orMatches(this._orExpr as string, b))
            : state.blocks.find(
                (b) => b.blocker_id === this._eq("blocker_id") && b.blocked_id === this._eq("blocked_id"),
              );
          // `.limit(1)` (no maybeSingle) resolves to an ARRAY, which is what
          // isBlockedBetween tests with `Array.isArray(data) && data.length > 0`.
          if (this._maybeSingle) return { data: hit ? { id: "block-1" } : null, error: null };
          return { data: hit ? [{ id: "block-1" }] : [], error: null };
        }

        if (t === "rent_buddy_launch_controls") {
          // Cascading match, mirroring getLaunchControl's per-query narrowing.
          let rows = [...state.launchControls];
          for (const [op, col, val] of this._filters) {
            if (op === "eq")  rows = rows.filter((r: any) => r[col] === val);
            if (op === "is" && val === null) rows = rows.filter((r: any) => r[col] == null);
          }
          if (this._maybeSingle) return { data: rows[0] ?? null, error: null };
          // count query used by the deny-by-default / countryCode fail-closed check
          return { data: state.launchControls, count: state.launchControls.length, error: null };
        }

        if (t === "rent_buddy_city_restrictions") {
          // Fail-closed probe: simulate an unreadable restrictions table.
          if (state.restrictionsError) return { data: null, error: { message: "boom" } };
          let rows = [...state.cityRestrictions];
          for (const [op, col, val] of this._filters) {
            if (op === "eq") rows = rows.filter((r: any) => r[col] === val);
            if (op === "is" && val === null) rows = rows.filter((r: any) => r[col] == null);
          }
          if (this._maybeSingle) return { data: rows[0] ?? null, error: null };
          return { data: rows, count: rows.length, error: null };
        }

        if (t === "rent_buddy_city_rollouts") {
          // Permissive: every city treated as open unless a test says otherwise.
          if (this._maybeSingle) return { data: { id: "r", city: "default", status: "public_mvp" }, error: null };
          return { data: [], count: 0, error: null };
        }

        if (t === "rent_buddy_global_controls") {
          const gc = { id: 1, all_bookings_paused: false, applications_paused: false, cash_balance_paused: false, nightlife_paused: false, force_full_in_app: false, force_public_meetup: false, force_delayed_posting: false };
          return { data: this._maybeSingle ? gc : [gc], error: null };
        }

        if (t === "rent_buddy_user_limits") {
          const userId = this._eq("user_id");
          if (this._maybeSingle) return { data: state.userLimits[userId] ?? null, error: null };
          return { data: Object.values(state.userLimits), error: null };
        }

        if (t === "rent_buddy_availability") {
          const buddyId = this._eq("buddy_id");
          const date = this._eq("date");
          const hit = state.availability.find((a) => a.buddy_id === buddyId && a.date === date);
          if (this._maybeSingle) return { data: hit ?? null, error: null };
          return { data: state.availability, error: null };
        }

        if (t === "buddy_availability_exceptions") {
          if (state.exceptionsError) return { data: null, error: { message: "boom" } }; let rows = [...state.availabilityExceptions];
          for (const [op, col, val] of this._filters) {
            if (op === "eq")  rows = rows.filter((r: any) => r[col] === val);
            if (op === "lte") rows = rows.filter((r: any) => r[col] <= val);
            if (op === "gte") rows = rows.filter((r: any) => r[col] >= val);
          }
          if (this._maybeSingle) return { data: rows[0] ?? null, error: null };
          return { data: rows, count: rows.length, error: null };
        }

        // Everything else (buddy_booking_events, fee rules, ledger, analytics,
        // beta access, requests update, …) — benign empty defaults.
        if (this._maybeSingle) return { data: null, error: null };
        return { data: [], count: 0, error: null };
      },
    };
  }

  return {
    async rpc(name:string,args:{p_offer:string;p_actor:string}){
      if(name==="rab_radar_visible")return {data:[{id:"fixture-request"}],error:null};
      if(name!=="rab_market_offer_terms")return {data:null,error:{message:"unknown RPC"}};
      const o=state.offers[args.p_offer];
      return {data:o && o.request?.traveler_id===args.p_actor ? {offer:o.id,buddy:o.buddy_profile_id,
        country:o.request.country_code,city:o.request.city,totalMinor:Number(o.proposed_price_usd)*100,paymentMode:o.payment_mode} : null,error:null};
    },
    from: (table: string) => fakeTable(table),
    auth: {
      getUser: async (token: string) => {
        if (token === TRAVELER_TOKEN) return { data: { user: { id: TRAVELER_ID } }, error: null };
        return { data: { user: null }, error: { message: "invalid token" } };
      },
    },
  };
}

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FUTURE_DATE = new Date(Date.now() + 86400000 * 14).toISOString().slice(0, 10);

/** DOB for a traveler who is `years` old today. */
function dobForAge(years: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}

function seedCompletedBooking(category = "city"): string {
  const id = "orig-booking-1";
  state.bookings[id] = {
    id, traveler_id: TRAVELER_ID, buddy_id: BUDDY_PROF, status: "completed",
    city: "Miami", country_code: "US", category, duration_h: 2, group_size: 1,
    start_time: "10:00", payment_mode: "full_in_app", total_usd: 40,
  };
  return id;
}

function seedPackage(category = "city"): string {
  const id = "pkg-1";
  state.packages[id] = {
    id, buddy_id: BUDDY_PROF, is_active: true, admin_review_status: "approved",
    category, price_usd: 40, duration_h: 2, max_group: 4,
    buddy: state.buddyProfiles[BUDDY_PROF],
  };
  return id;
}

function seedOffer(category = "city"): string {
  const id = "offer-1";
  state.offers[id] = {
    id, status: "pending", buddy_profile_id: BUDDY_PROF, request_id: "rq-1",
    proposed_price_usd: 40, deposit_amount_usd: 40, cash_balance_usd: 0,
    payment_mode: "full_in_app", proposed_start: null, proposed_end: null, message: "hi",
    request: { id: "rq-1", traveler_id: TRAVELER_ID, city: "Miami", category, group_size: 1, country_code: "US" },
  };
  return id;
}

// ── Setup ─────────────────────────────────────────────────────────────────────

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(specAliasRewrite);
  app.use("/api", rentABuddyRouter);
  app.use("/api", rentABuddyMarketplaceRouter);
  await new Promise<void>((resolve, reject) => { server = app.listen(0, "127.0.0.1", err => err ? reject(err) : resolve()); });
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

after(() => {
  server.close();
  _setTestClient(null as any, false);
  _setTestServiceClient(null);
});

beforeEach(() => {
  state = freshState();
  const client = withVerifiedBookingParties(makeClient(), [TRAVELER_ID, BUDDY_USER]);
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
});

// Each path is invoked through a tiny adapter so the four gate assertions can be
// shared. Returns the HTTP result; the caller checks status + insertedBookings.
async function rebook(): Promise<{ status: number; body: any }> {
  const orig = seedCompletedBooking(currentCategory);
  return req("POST", `/api/rent-a-buddy/bookings/${orig}/rebook`, { bookingDate: FUTURE_DATE, startTime: "10:00", durationH: 2 });
}
async function packageBook(): Promise<{ status: number; body: any }> {
  const pkg = seedPackage(currentCategory);
  return req("POST", `/api/rent-a-buddy/packages/${pkg}/book`, { bookingDate: FUTURE_DATE, groupSize: 1 });
}
async function offerAccept(): Promise<{ status: number; body: any }> {
  const offer = seedOffer(currentCategory);
  return req("POST", `/api/rent-a-buddy/offers/${offer}/accept`, {
    appointmentProtocol:1,
    // offer.payment_mode drives the cash/full-in-app restriction checks
  });
}
// Canonical path — included in the "every creation path is gated" fail-closed proof.
async function directBooking(body: Record<string, unknown> = {}): Promise<{ status: number; body: any }> {
  return req("POST", `/api/rent-a-buddy/bookings`, {
    buddyId: BUDDY_PROF, bookingDate: FUTURE_DATE, durationH: 2, city: "Miami",
    category: currentCategory, groupSize: 1, ...body,
  });
}

let currentCategory = "city";
const paths: Array<{ name: string; run: () => Promise<{ status: number; body: any }> }> = [
  { name: "rebook",       run: rebook },
  { name: "package-book", run: packageBook },
  { name: "offer-accept", run: offerAccept },
];

// ── Positive control — the gate does not over-block ─────────────────────────────

describe("all creation paths seat a booking when every gate passes", () => {
  for (const p of paths) {
    it(`${p.name}: low-risk booking with no restrictions succeeds`, async () => {
      currentCategory = "city";
      const r = await p.run();
      assert.ok(r.status === 200 || r.status === 201, `expected success, got ${r.status}: ${JSON.stringify(r.body)}`);
      assert.equal(state.insertedBookings.length,p.name==="offer-accept"?0:1);
      if(p.name==="offer-accept")assert.ok(r.body.version);
    });
  }
});

// ── Gate 1: blocked traveler ────────────────────────────────────────────────────

describe("a blocked traveler cannot create a booking", () => {
  for (const p of paths) {
    it(`${p.name}: refused (403 blocked) when the buddy has blocked the traveler, no row seated`, async () => {
      currentCategory = "city";
      state.blocks.push({ blocker_id: BUDDY_USER, blocked_id: TRAVELER_ID });
      const r = await p.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "blocked");
      assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
    });
  }
});

// ── Gate 2: under-min-age traveler ──────────────────────────────────────────────

describe("an under-min-age traveler is refused", () => {
  for (const p of paths) {
    it(`${p.name}: refused (403 age_requirement) when traveler is under the launch-control minimum, no row seated`, async () => {
      currentCategory = "city";
      // Launch control for US: min age 18, ID/phone not required so age is the
      // gate that fires. Traveler is 16.
      state.launchControls = [{
        id: "lc-us", country_code: "US", city: null, category: null, enabled: true,
        waitlist_only: false, min_age: 18, nightlife_min_age: 21,
        require_id_verification: false, require_phone_verification: false, full_payment_required: false,
      }];
      state.profiles[TRAVELER_ID].date_of_birth = dobForAge(16);
      const r = await p.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "age_requirement");
      assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
    });
  }
});

// ── Gate 3: nightlife without admin approval ────────────────────────────────────

describe("a nightlife booking with nightlife_admin_approved=false is refused", () => {
  for (const p of paths) {
    it(`${p.name}: refused (403 nightlife_not_approved), no row seated`, async () => {
      currentCategory = "nightlife";
      // Category is approved on the buddy, but the admin nightlife sign-off is not.
      state.buddyProfiles[BUDDY_PROF].nightlife_admin_approved = false;
      const r = await p.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "nightlife_not_approved");
      assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
    });
  }
});

// ── Gate 4: high-risk two-sided verification ────────────────────────────────────

describe("the high-risk two-sided verification gate fires", () => {
  for (const p of paths) {
    it(`${p.name}: refused (403 verification_required) for an arrival booking when neither side is verified, no row seated`, async () => {
      currentCategory = "arrival";
      // Buddy AND traveler unverified — arrival is high-risk, so both-sided check blocks.
      Object.assign(state.buddyProfiles[BUDDY_PROF], { verification_status: "unverified", id_verified: false, phone_verified: false });
      const r = await p.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "verification_required");
      assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
    });
  }
});

// ── City/category restrictions (rent_buddy_city_restrictions) ───────────────────
//
// Previously write-only (an admin route upserts it, nothing read it). It is now
// enforced inside the shared helper so every creation path honours it and no
// ordinary user can bypass it.

describe("rent_buddy_city_restrictions changes booking-gate behaviour", () => {
  it("require_public_meetup=true rejects a private-meetup booking that would otherwise succeed (POST /bookings)", async () => {
    currentCategory = "city";
    // Baseline: a private meetup on a low-risk 'city' booking succeeds when no
    // restriction is set (nightlife public-meetup gate does not apply here).
    const ok = await directBooking({ meetupLocation: "Hotel lobby" });
    assert.ok(ok.status === 201, `baseline should succeed, got ${ok.status}: ${JSON.stringify(ok.body)}`);
    assert.equal(state.insertedBookings.length, 1);

    // Now add the restriction — the SAME private-meetup booking is rejected.
    state.insertedBookings = [];
    state.cityRestrictions = [{
      id: "cr-1", city: "Miami", category: null,
      require_public_meetup: true, disable_deposit_cash: false, require_full_in_app: false,
    }];
    const blocked = await directBooking({ meetupLocation: "my flat" });
    assert.equal(blocked.status, 400, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error, "public_meetup_required");
    assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
  });

  it("require_full_in_app=true rejects a deposit_plus_cash package booking that would otherwise succeed (package-book)", async () => {
    currentCategory = "city";
    // Baseline: deposit_plus_cash package booking succeeds with no restriction.
    const okPkg = seedPackage("city");
    const ok = await req("POST", `/api/rent-a-buddy/packages/${okPkg}/book`, { bookingDate: FUTURE_DATE, groupSize: 1, paymentMode: "deposit_plus_cash" });
    assert.ok(ok.status === 201, `baseline should succeed, got ${ok.status}: ${JSON.stringify(ok.body)}`);
    assert.equal(state.insertedBookings.length, 1);

    // With require_full_in_app, the same deposit_plus_cash booking is rejected.
    state.insertedBookings = [];
    state.cityRestrictions = [{
      id: "cr-2", city: "Miami", category: null,
      require_public_meetup: false, disable_deposit_cash: false, require_full_in_app: true,
    }];
    const pkg2 = seedPackage("city");
    const blocked = await req("POST", `/api/rent-a-buddy/packages/${pkg2}/book`, { bookingDate: FUTURE_DATE, groupSize: 1, paymentMode: "deposit_plus_cash" });
    assert.equal(blocked.status, 403, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error, "full_payment_required");
    assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
  });

  it("disable_deposit_cash=true rejects a deposit_plus_cash offer acceptance that would otherwise succeed (offer-accept)", async () => {
    currentCategory = "city";
    // Baseline: an offer priced with deposit_plus_cash is accepted with no restriction.
    const okOffer = seedOffer("city");
    state.offers[okOffer].payment_mode = "deposit_plus_cash";
    const ok = await req("POST", `/api/rent-a-buddy/offers/${okOffer}/accept`, {appointmentProtocol:1});
    assert.ok(ok.status === 200 || ok.status === 201, `baseline should succeed, got ${ok.status}: ${JSON.stringify(ok.body)}`);
    assert.equal(state.insertedBookings.length, 0);
    assert.equal(ok.body.terms.paymentMode,"deposit_plus_cash");

    // With disable_deposit_cash, the same offer acceptance is rejected.
    state.insertedBookings = [];
    state.cityRestrictions = [{
      id: "cr-3", city: "Miami", category: null,
      require_public_meetup: false, disable_deposit_cash: true, require_full_in_app: false,
    }];
    const offer2 = seedOffer("city");
    state.offers[offer2].payment_mode = "deposit_plus_cash";
    const blocked = await req("POST", `/api/rent-a-buddy/offers/${offer2}/accept`, {});
    assert.equal(blocked.status, 403, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error, "cash_payment_unavailable");
    assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
    // Offer must NOT have been claimed (still pending) — gate runs before the claim.
    assert.equal(state.offers[offer2].status, "pending");
  });

  it("a category-specific restriction is applied over a city-wide one (most specific wins)", async () => {
    currentCategory = "city";
    state.cityRestrictions = [
      { id: "cr-wide", city: "Miami", category: null, require_public_meetup: false, disable_deposit_cash: false, require_full_in_app: false },
      { id: "cr-cat",  city: "Miami", category: "city", require_public_meetup: false, disable_deposit_cash: false, require_full_in_app: true },
    ];
    const r = await directBooking({ paymentMode: "deposit_plus_cash", meetupLocation: "Hotel lobby" });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.error, "full_payment_required");
    assert.equal(state.insertedBookings.length, 0);
  });
});

describe("every creation path is gated by rent_buddy_city_restrictions (fail-closed)", () => {
  const gatedPaths: Array<{ name: string; run: () => Promise<{ status: number; body: any }> }> = [
    { name: "POST /bookings", run: () => directBooking() },
    { name: "rebook",         run: rebook },
    { name: "package-book",   run: packageBook },
    { name: "offer-accept",   run: offerAccept },
  ];
  for (const p of gatedPaths) {
    it(`${p.name}: a restrictions load error rejects the booking (503), no row seated`, async () => {
      currentCategory = "city";
      state.restrictionsError = true;
      const r = await p.run();
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.equal(r.body.error, "restrictions_unavailable");
      assert.equal(state.insertedBookings.length, 0, "no booking row should be created when restrictions are unreadable");
    });
  }
});

// ── Gate 0: both people hold a current REAL identity verification ──────────────
// Owner 2026-10-04: "No unverified bookings. Require identity … before someone
// can offer or book the service" — no tester bypass, no sandbox key. Every
// creation path (rebook, package-book, offer-accept and the canonical POST) must
// refuse when EITHER person is not verified, and seat nothing.

describe("two-sided identity eligibility on every creation path (lib/rentBuddyIdentityEligibility.ts)", () => {
  const all = [...paths, { name: "direct", run: () => directBooking() }];
  const reinstall = (verified: string[], restrictions?: Record<string, string[]>) => {
    const c = withVerifiedBookingParties(makeClient(), verified, { restrictions });
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
  };

  for (const p of all) {
    it(`${p.name}: an UNVERIFIED traveller is refused (403 identity_verification_required), no row seated`, async () => {
      currentCategory = "city";
      reinstall([BUDDY_USER]);
      const r = await p.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "identity_verification_required");
      assert.equal(r.body.side, "traveler");
      assert.equal(state.insertedBookings.length, 0);
    });

    it(`${p.name}: an UNVERIFIED buddy cannot be booked (403 buddy_unavailable, nothing about why), no row seated`, async () => {
      currentCategory = "city";
      reinstall([TRAVELER_ID]);
      const r = await p.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "buddy_unavailable");
      assert.doesNotMatch(String(r.body.message), /verif|minor|restrict/i, "the traveller learns nothing about the buddy's status");
      assert.equal(state.insertedBookings.length, 0);
    });

    it(`${p.name}: a buddy under a Trust 'hosting' restriction cannot be booked, no row seated`, async () => {
      currentCategory = "city";
      reinstall([TRAVELER_ID, BUDDY_USER], { [BUDDY_USER]: ["hosting"] });
      const r = await p.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "buddy_unavailable");
      assert.equal(state.insertedBookings.length, 0);
    });
  }
});

// Both booking parties read as verified adults (owner 2026-10-04: no unverified
// bookings — lib/rentBuddyIdentityEligibility.ts). Appended at the foot so every
// cited line keeps its number; the subject of this suite is a different gate.
import { withVerifiedBookingParties } from "./helpers/verifiedBookingParties.js";

// ── OD-PAY-10, second half: payment-provider verification on every door ───────
// "Require identity and payment-provider verification before someone can offer
// or book the service." The buddy's stored recipient row must say onboarding
// 'verified' and charges enabled (services/payments/bookingPayments/
// recipientReadiness.ts). Two kinds of door:
//   CREATION — a traveller seats a booking (the four paths here; the fifth, the
//              spec alias, is in rentABuddySpecRequest.test.ts). Refused with the
//              SAME opaque buddy_unavailable the identity gate uses.
//   PUBLISH  — the buddy creates or activates something a traveller can book.
//              Refused with what the BUDDY must do (payout_setup_required).
// An unreadable recipient is a 503 on both, never a verdict.

const BUDDY_TOKEN = "gate-buddy-token";

/** The suite's client with the buddy's payment state set, the buddy able to sign in, and every publish write recorded. */
function installPayments(payments: Record<string, "no_party" | "no_recipient" | "onboarding_incomplete" | "charges_disabled" | "unreadable">) {
  const base = makeClient();
  const c: any = withVerifiedBookingParties(base, [TRAVELER_ID, BUDDY_USER], { payments });
  c.auth = {
    getUser: async (token: string) =>
      token === BUDDY_TOKEN ? { data: { user: { id: BUDDY_USER } }, error: null } : base.auth.getUser(token),
  };
  const from = c.from.bind(c);
  c.from = (table: string) => {
    if (table === "rent_buddy_requests") {
      const row = { id: "rq-open", traveler_id: TRAVELER_ID, city: "Miami", category: "city", status: "open", group_size: 1 };
      const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }) };
      return q;
    }
    const inner = from(table);
    if (!["rent_buddy_offers", "rent_buddy_packages", "rent_buddy_profiles"].includes(table)) return inner;
    return new Proxy(inner, {
      get(target, prop) {
        if (prop === "insert" || prop === "update" || prop === "upsert") {
          return (...args: unknown[]) => { publishWrites.push(`${String(prop)}:${table}`); publishRows.push(args[0]); return (target as any)[prop](...args); };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  };
  _setTestClient(c, true);
  _setTestServiceClient(c);
}
let publishWrites: string[] = [], publishRows: any[] = [];

describe("OD-PAY-10: no booking is created against a buddy whose payment-provider verification does not hold", () => {
  const all = [...paths, { name: "direct", run: () => directBooking() }];
  for (const p of all) {
    for (const why of ["no_recipient", "onboarding_incomplete", "charges_disabled"] as const) {
      it(`${p.name}: buddy ${why} -> 403 buddy_unavailable ("This Buddy can't take bookings right now."), no row seated`, async () => {
        currentCategory = "city";
        installPayments({ [BUDDY_USER]: why });
        const r = await p.run();
        assert.equal(r.status, 403, JSON.stringify(r.body));
        assert.equal(r.body.error, "buddy_unavailable");
        assert.equal(r.body.message, "This Buddy can't take bookings right now.");
        assert.equal(state.insertedBookings.length, 0);
      });
    }
    it(`${p.name}: an UNREADABLE recipient -> 503 payment_verification_unavailable, no row seated`, async () => {
      currentCategory = "city";
      installPayments({ [BUDDY_USER]: "unreadable" });
      const r = await p.run();
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.equal(r.body.error, "payment_verification_unavailable");
      assert.equal(state.insertedBookings.length, 0);
    });
  }
});

describe("OD-PAY-10: a buddy cannot publish anything bookable without payment-provider verification", () => {
  const buddyReq = (method: string, path: string, body?: unknown) => req(method, path, body, BUDDY_TOKEN);
  const doors: Array<{ name: string; write: string; run: () => Promise<{ status: number; body: any }> }> = [
    { name: "POST /requests/:id/offers", write: "insert:rent_buddy_offers",
      run: () => buddyReq("POST", "/api/rent-a-buddy/requests/rq-open/offers", { proposedPriceUsd: 40 }) },
    { name: "POST /me/packages/v2", write: "insert:rent_buddy_packages",
      run: () => buddyReq("POST", "/api/rent-a-buddy/me/packages/v2", { title: "Old town walk", category: "city", priceUsd: 40 }) },
    { name: "PATCH /me/packages/v2/:id (isActive true)", write: "update:rent_buddy_packages",
      run: () => { seedPackage(); return buddyReq("PATCH", "/api/rent-a-buddy/me/packages/v2/pkg-1", { isActive: true }); } },
    { name: "POST /dashboard/packages", write: "insert:rent_buddy_packages",
      run: () => buddyReq("POST", "/api/rent-a-buddy/dashboard/packages", { title: "Old town walk", category: "city", durationH: 2, priceUsd: 40 }) },
    { name: "PATCH /dashboard/packages/:id (isActive true)", write: "update:rent_buddy_packages",
      run: () => buddyReq("PATCH", "/api/rent-a-buddy/dashboard/packages/pkg-1", { isActive: true }) },
    { name: "POST /me/available-now", write: "update:rent_buddy_profiles",
      run: () => buddyReq("POST", "/api/rent-a-buddy/me/available-now", { durationMinutes: 60 }) },
  ];
  beforeEach(() => { publishWrites = []; });

  for (const d of doors) {
    it(`${d.name}: payout onboarding incomplete -> 403 payout_setup_required, nothing written`, async () => {
      installPayments({ [BUDDY_USER]: "onboarding_incomplete" });
      const r = await d.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "payout_setup_required");
      assert.deepEqual(publishWrites.filter((w) => w === d.write), []);
    });
    it(`${d.name}: charges disabled -> 403 payout_setup_required, nothing written`, async () => {
      installPayments({ [BUDDY_USER]: "charges_disabled" });
      const r = await d.run();
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.deepEqual(publishWrites.filter((w) => w === d.write), []);
    });
    it(`${d.name}: an UNREADABLE recipient -> 503 payout_status_unavailable, nothing written`, async () => {
      installPayments({ [BUDDY_USER]: "unreadable" });
      const r = await d.run();
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.equal(r.body.error, "payout_status_unavailable");
      assert.deepEqual(publishWrites.filter((w) => w === d.write), []);
    });
    it(`${d.name}: verified + charges enabled -> the write happens (positive control)`, async () => {
      installPayments({});
      const r = await d.run();
      assert.ok(r.status !== 403 && r.status !== 503, `${r.status} ${JSON.stringify(r.body)}`);
      assert.ok(publishWrites.includes(d.write), `expected ${d.write}, saw ${JSON.stringify(publishWrites)}`);
    });
  }

  it("a DRAFT (isActive false) or a non-activating edit is not publishing, and is allowed while onboarding is incomplete", async () => {
    installPayments({ [BUDDY_USER]: "onboarding_incomplete" });
    const draft = await buddyReq("POST", "/api/rent-a-buddy/me/packages/v2", { title: "Draft", category: "city", priceUsd: 40, isActive: false });
    assert.ok(draft.status !== 403 && draft.status !== 503, JSON.stringify(draft.body));
    seedPackage();
    const edit = await buddyReq("PATCH", "/api/rent-a-buddy/me/packages/v2/pkg-1", { title: "Renamed" });
    assert.ok(edit.status !== 403 && edit.status !== 503, JSON.stringify(edit.body));
    assert.deepEqual(publishWrites, ["insert:rent_buddy_packages", "update:rent_buddy_packages"]);
  });
});

// ── N-1 (lane B wave 3, 2026-10-06): no identity-verification bypass on ANY door ──
//
// Owner, 2026-10-04: first-release bookings require REAL identity verification,
// "No tester bypass or sandbox verification key." lib/rentBuddyKycGate.ts reads
// no flag, and 3932 deletes the old override row. These cases seed that row TRUE
// (the state an operator could have left behind) and make verification
// non-operational four different ways; every door must still refuse with 503
// verification_unavailable and seat nothing. The rentABuddySpec door has the
// same cases in rentABuddySpecBookingBypass.test.ts.
const RETIRED_KYC_OVERRIDE = "rent_buddy_allow_bookings_without_kyc";
const VERIFICATION_NOT_OPERATIONAL: ReadonlyArray<readonly [string, Readonly<Record<string, string | undefined>>]> = [
  ["a production host (the mock is refused)", { NODE_ENV: "production" }],
  ["a dev host (pnpm dev, NODE_ENV=development, no test runner)", { NODE_ENV: "development", NODE_TEST_CONTEXT: undefined }],
  ["a hosted deployment (REPLIT_DEPLOYMENT)", { REPLIT_DEPLOYMENT: "1" }],
  ["a SANDBOX identity key (uncertified adapter, test key)", { IDENTITY_PROVIDER: "stripe", STRIPE_IDENTITY_SECRET_KEY: "sk_test_n1_not_real" }],
  ["a LIVE key, live allowed, on an UNCERTIFIED adapter (booking-grade but not operational; verifier F3)", { IDENTITY_PROVIDER: "stripe", STRIPE_IDENTITY_SECRET_KEY: "sk_live_f3_not_real", PAYMENTS_ALLOW_LIVE: "true" }],
];

async function underEnv<T>(overrides: Readonly<Record<string, string | undefined>>, fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try { return await fn(); } finally {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

describe("N-1: every booking door refuses while identity verification is not operational, whatever the retired override row says", () => {
  const doors: Array<{ name: string; run: () => Promise<{ status: number; body: any }> }> = [
    { name: "direct (POST /rent-a-buddy/bookings)", run: () => directBooking() },
    ...paths,
  ];
  for (const d of doors) {
    for (const [why, envs] of VERIFICATION_NOT_OPERATIONAL) {
      it(`${d.name} on ${why}: 503 verification_unavailable with the override row TRUE, no row seated`, async () => {
        currentCategory = "city";
        state.flags[RETIRED_KYC_OVERRIDE] = true;
        const r = await underEnv(envs, () => d.run());
        assert.equal(r.status, 503, `${r.status} ${JSON.stringify(r.body)}`);
        assert.equal(r.body?.error, "verification_unavailable");
        assert.equal(state.insertedBookings.length, 0, "no booking row may be seated");
      });
    }
    it(`${d.name}: control — under the test runner (booking-grade mock) the same TRUE row changes nothing and one booking is seated`, async () => {
      currentCategory = "city";
      state.flags[RETIRED_KYC_OVERRIDE] = true;
      const r = await d.run();
      assert.ok(r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body)}`);
      assert.equal(state.insertedBookings.length,d.name==="offer-accept"?0:1);
    });
  }
});

// ── N-1b (#612, after lane B): a CERTIFIED keyed provider on a SANDBOX key ──────
//
// The gate's two halves — operational AND booking-grade — only disagree for a
// keyed provider that is certified (in IMPLEMENTED_PROVIDERS) and running on a
// test key. #612 adds such a provider (Sumsub). Certified here through the
// test-runner-only seam, it is OPERATIONAL on an `sbx:` key, and every door must
// still refuse 503 verification_unavailable (owner: "No tester bypass or sandbox
// verification key"). Dropping the booking-grade conjunct sends the request on to
// the market-coverage refusal instead (verification_market_unknown): that is the
// mutant this kills. Control: a `prd:` key that live mode permits IS booking-grade,
// so the identity gate passes and the coverage gate (no market threaded yet) refuses.
import { _certifyIdentityProvidersForTest } from "../services/identityVerification/readiness.js";

const SUMSUB_SANDBOX_ENV = { IDENTITY_PROVIDER: "sumsub", SUMSUB_APP_TOKEN: "sbx:n1b-not-real", PAYMENTS_ALLOW_LIVE: undefined } as const;
const SUMSUB_LIVE_ENV = { IDENTITY_PROVIDER: "sumsub", SUMSUB_APP_TOKEN: "prd:n1b-not-real", PAYMENTS_ALLOW_LIVE: "true" } as const;

describe("N-1b: a certified keyed provider (Sumsub) OPERATIONAL on a sandbox key is refused at every door", () => {
  const doors: Array<{ name: string; run: () => Promise<{ status: number; body: any }> }> = [
    { name: "direct (POST /rent-a-buddy/bookings)", run: () => directBooking() },
    ...paths,
  ];
  for (const d of doors) {
    it(`${d.name}: sbx: key → 503 verification_unavailable, no row seated`, async () => {
      currentCategory = "city";
      _certifyIdentityProvidersForTest(["mock", "sumsub"]);
      try {
        const r = await underEnv(SUMSUB_SANDBOX_ENV, () => d.run());
        assert.equal(r.status, 503, `${r.status} ${JSON.stringify(r.body)}`);
        assert.equal(r.body?.error, "verification_unavailable", "a sandbox key is operational but never booking-grade");
        assert.equal(state.insertedBookings.length, 0);
      } finally { _certifyIdentityProvidersForTest(null); }
    });
    it(`${d.name}: control — prd: key, live permitted → the identity gate passes and market coverage decides`, async () => {
      currentCategory = "city";
      _certifyIdentityProvidersForTest(["mock", "sumsub"]);
      try {
        const r = await underEnv(SUMSUB_LIVE_ENV, () => d.run());
        assert.equal(r.status, 503, `${r.status} ${JSON.stringify(r.body)}`);
        assert.equal(r.body?.error, "verification_market_unknown");
        assert.equal(state.insertedBookings.length, 0);
      } finally { _certifyIdentityProvidersForTest(null); }
    });
  }
});

// ── P-1 (lead ruling, 2026-10-07): the coverage market is the booking's SERVICE COUNTRY ──
//
// With a certified, booking-grade, market-scoped provider (Sumsub on a live key
// that PAYMENTS_ALLOW_LIVE permits), every door must ask market coverage for the
// service country the new booking carries — "US" in these fixtures — and an
// absent one refuses. US excluded → 503 verification_unsupported_market; US
// supported → the identity gates pass and one booking is seated; a buddy with no
// registered country → 503 verification_market_unknown. A door that drops its
// second (market) call seats the excluded-market booking, and one that passes no
// market refuses the supported one: each is red here.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function underCoverage<T>(supported: string[], unsupported: string[], fn: () => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "p1-coverage-"));
  const file = join(dir, "identity-market-coverage.json");
  writeFileSync(file, JSON.stringify({
    provider: "sumsub", level: "id_selfie", revision: "p1-door-test",
    retrievedAt: "2026-10-07T00:00:00.000Z", supported, unsupported,
  }));
  _certifyIdentityProvidersForTest(["mock", "sumsub"]);
  try {
    return await underEnv({ ...SUMSUB_LIVE_ENV, IDENTITY_COVERAGE_MANIFEST: file }, fn);
  } finally {
    _certifyIdentityProvidersForTest(null);
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("P-1: every door asks identity coverage for the booking's service country", () => {
  const doors: Array<{ name: string; run: () => Promise<{ status: number; body: any }> }> = [
    { name: "direct (POST /rent-a-buddy/bookings)", run: () => directBooking() },
    ...paths,
  ];
  for (const d of doors) {
    it(`${d.name}: service country US excluded → 503 verification_unsupported_market, no row seated`, async () => {
      currentCategory = "city";
      const r = await underCoverage(["GB"], ["US"], () => d.run());
      assert.equal(r.status, 503, `${r.status} ${JSON.stringify(r.body)}`);
      assert.equal(r.body?.error, "verification_unsupported_market");
      assert.equal(state.insertedBookings.length, 0);
    });
    it(`${d.name}: service country US supported → the identity gates pass and one booking is seated`, async () => {
      currentCategory = "city";
      const r = await underCoverage(["US"], [], () => d.run());
      assert.ok(r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body)}`);
      assert.equal(state.insertedBookings.length,d.name==="offer-accept"?0:1);
    });
  }
  for (const d of [
    { name: "direct (POST /rent-a-buddy/bookings)", run: () => directBooking() },
    { name: "package-book", run: packageBook },
  ]) {
    it(`${d.name}: the buddy has no registered country (no service country) → 503 verification_market_unknown`, async () => {
      currentCategory = "city";
      state.buddyProfiles[BUDDY_PROF].country = null;
      state.buddyProfiles[BUDDY_PROF].country_code = null;
      const r = await underCoverage(["US"], [], () => d.run());
      assert.equal(r.status, 503, `${r.status} ${JSON.stringify(r.body)}`);
      assert.equal(r.body?.error, "verification_market_unknown");
      assert.equal(state.insertedBookings.length, 0);
    });
  }
});

describe("RAB marketplace product entry points",()=>{
  const root="/api/rent-a-buddy/products";
  it("refuses non-staff access to moderation, recruiting and pilot counts",async()=>{
    for(const path of ["/studio/moderation","/staffing?month=2040-10-01","/trial-report"]){
      assert.equal((await req("GET",root+path)).status,403);
    }
  });
  it("rejects asserted staff approval and private itinerary fields before saving a draft",async()=>{
    const body={series:"45454545-4545-4454-8454-454545454545",edition:0,action:"approve",content:{ticketNumber:"private"}};
    assert.equal((await req("POST",root+"/studio",body)).status,400);
    const gap={enrollment:body.series,startsAt:"2040-10-01T10:00:00Z",returnBy:"2040-10-01T11:00:00Z",approved:true,shared:{ticketNumber:"private"}};
    assert.equal((await req("POST",root+"/gaps",gap)).status,400);
  });
  it("refuses a referral payload that attempts to choose another traveler or include their private details",async()=>{
    const body={id:"45454545-4545-4454-8454-454545454545",action:"approve",traveler:"other",shared:{name:"Traveler",goal:"Museum",language:"English",address:"private"}};
    assert.equal((await req("POST",root+"/introductions",body)).status,400);
  });
  it("binds a Studio draft to the signed-in actor and returns the version from the database",async()=>{
    const calls:Array<[string,{p_series:string;p_actor:string;p_body:unknown}]>=[];
    const db={...makeClient(),rpc:async(name:string,args:{p_series:string;p_actor:string;p_body:unknown})=>{calls.push([name,args]);return {data:{series:args.p_series,edition:1,state:"draft"},error:null};}};
    _setTestServiceClient(db as any);
    const content={title:"Museum walk",audience:"Visitors",market:"Fixture",service:"culture",hours:1,feeMinor:4000,capacity:2,itinerary:["Museum"],meeting:"Square",includes:[],excludes:["Admission"],addons:[],transport:"Walk",accessibility:"Lift",fallback:"Gallery"};
    const r=await req("POST",root+"/studio",{series:"45454545-4545-4454-8454-454545454545",edition:0,action:"save",content});
    assert.equal(r.status,200);assert.equal(r.body.data.edition,1);assert.equal(calls[0][1].p_actor,TRAVELER_ID);assert.deepEqual(calls[0][1].p_body,content);
  });
});

// ── Gate: the meeting place has to be public ───────────────────────────────────
// `new_buddy_public_only` is true for every Buddy (DDL default, no writer), so an
// ordinary booking may not name a private place. The route tested the CITY for it.
// Each case ends with a public place being taken, so a gate that refuses
// everything fails here too. The short request is in rentABuddySpecParity.test.ts.

const PRIVATE_PLACES: unknown[] = [
  "my apartment", "my flat", "My house", "a private apartment", "Come to my room", "The hotel room, floor 3", "my\n apartment", "my\0 apartment",
  { type: "private" }, { type: "public", name: "my apartment" }, ["my apartment"],
];

describe("a private meeting place is refused, and nothing is stored", () => {
  beforeEach(() => {
    currentCategory = "city";
    state.buddyProfiles[BUDDY_PROF].new_buddy_public_only = true;
  });

  const refused = (r: { status: number; body: any }, what: unknown) => {
    assert.deepEqual([r.status, r.body.error], [400, "invalid_location"], `${JSON.stringify(what)}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, /public location/);
    assert.equal(state.insertedBookings.length, 0, `${JSON.stringify(what)}: no booking row should be created`);
  };
  const taken = (r: { status: number; body: any }, rows: number) => {
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(state.insertedBookings.length, rows);
  };

  it("POST /bookings: refused for an ordinary booking; a public place, and none, are taken", async () => {
    for (const place of PRIVATE_PLACES) refused(await directBooking({ meetupLocation: place }), place);
    taken(await directBooking({ meetupLocation: "Hotel lobby" }), 1);
    taken(await directBooking({ meetupLocation: { type: "public", name: "Museum entrance" } }), 2);
    taken(await directBooking(), 3);
  });

  it("POST /bookings: it is the Buddy's rule that refuses, and nightlife has it without the Buddy's", async () => {
    refused(await directBooking({ meetupLocation: "my apartment" }), "city");
    state.buddyProfiles[BUDDY_PROF].new_buddy_public_only = false;
    currentCategory = "nightlife";
    refused(await directBooking({ meetupLocation: "my apartment" }), "nightlife");
    currentCategory = "city";
    taken(await directBooking({ meetupLocation: "my apartment" }), 1);
  });

  it("rebook: refused when the old booking has a private place; with a public one, or none stored, it is taken", async () => {
    const again = (label?: string) => {
      const original = seedCompletedBooking();
      if (label) state.bookings[original].rab_meeting_label = label;
      return req("POST", `/api/buddy-bookings/${original}/rebook`, { bookingDate: FUTURE_DATE, startTime: "10:00" });
    };
    for (const place of ["my apartment", "my flat"]) refused(await again(place), place);
    taken(await again("Museum entrance, by the clock"), 1);
    taken(await again(), 2);
  });
});

// ── A day the Buddy has blocked ─────────────────────────────────────────────
describe("no way of making a booking lands on a day its Buddy has blocked, or that could not be read", () => {
  const PATHS = { "package-book": packageBook, rebook, "POST /bookings": () => directBooking() };
  const blocked = (from: string, to: string | null, exception_type = "vacation") => ({ id: "ex-1", buddy_id: BUDDY_PROF, exception_date: from, end_date: to, exception_type });
  const later = (days: number) => new Date(Date.now() + 86400000 * (14 + days)).toISOString().slice(0, 10);
  beforeEach(() => { currentCategory = "city"; });

  for (const [name, book] of Object.entries(PATHS)) {
    it(name, async () => {
      for (const row of [blocked(FUTURE_DATE, null, "blocked"), blocked(later(-3), later(2))]) {
        state.availabilityExceptions = [row];
        const refused = await book();
        assert.deepEqual([refused.status, refused.body.error, state.insertedBookings.length], [409, "buddy_unavailable", 0]);
      }
      state.availabilityExceptions = [];
      state.exceptionsError = true;
      const unread = await book();
      assert.deepEqual([unread.status, state.insertedBookings.length], [503, 0], JSON.stringify(unread.body));
      state.exceptionsError = false;
      state.availabilityExceptions = [blocked(later(-3), later(-1)), blocked(later(1), null)]; // the days around it
      const free = await book();
      assert.deepEqual([free.status, state.insertedBookings.length], [201, 1], JSON.stringify(free.body));
    });
  }

  it("a package is not booked for something that is no date", async () => {
    for (const bookingDate of ["next friday", 20270101, "2027-1-1"]) {
      const { status } = await req("POST", `/api/rent-a-buddy/packages/${seedPackage("city")}/book`, { bookingDate, groupSize: 1 });
      assert.deepEqual([status, state.insertedBookings.length], [400, 0], String(bookingDate));
    }
  });
});

// Owner, 2026-10-04: "The first release has no deposit." A new offer or package cannot ask for one, whoever sends it: an
// app that is older than this rule still has the field. What is stored from before stays readable.
describe("no new offer and no new package asks for a deposit", () => {
  const send = (method: string, path: string, body: unknown) => req(method, `/api/rent-a-buddy${path}`, body, BUDDY_TOKEN);
  const offer = (body: object) => send("POST", "/requests/rq-open/offers", { proposedPriceUsd: 80, ...body });
  beforeEach(() => { installPayments({}); publishWrites = []; publishRows = []; });
  const refused = (r: { status: number; body: any }) => {
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "invalid_payload");
    assert.match(r.body.message, /can't ask for a deposit/);
    assert.deepEqual(publishWrites, []);
  };

  for (const deposit of [20, "20", 0.5, -1, "a lot", true]) for (const paymentMode of ["deposit_plus_cash", "full_in_app"]) it(`an offer with the deposit ${JSON.stringify(deposit)} (${paymentMode}) is refused, and nothing is stored`, async () => {
    refused(await offer({ depositAmountUsd: deposit, cashBalanceDue: 60, paymentMode }));
  });

  for (const deposit of [undefined, null, 0, "0"]) it(`without one (${JSON.stringify(deposit)}) the whole price is paid in cash or in the app, whatever cash was sent along`, async () => {
    for (const [paymentMode, cash] of [["deposit_plus_cash", 80.3], ["full_in_app", 0], [undefined, 0]] as const) {
      publishRows = [];
      const r = await offer({ proposedPriceUsd: 80.3, depositAmountUsd: deposit, cashBalanceDue: 5, paymentMode });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.deepEqual([publishRows[0].deposit_amount_usd, publishRows[0].cash_balance_usd], [0, cash], String(paymentMode));
    }
  });

  for (const ask of [{ depositRequired: true }, { depositPercent: 20 }]) it(`a package with ${JSON.stringify(ask)} is refused, new or changed`, async () => {
    refused(await send("POST", "/me/packages/v2", { title: "Old town walk", category: "city", priceUsd: 40, ...ask }));
    seedPackage();
    refused(await send("PATCH", "/me/packages/v2/pkg-1", ask));
  });

  it("a new package is stored without one, also where the app does not mention it and the column's default is 20", async () => {
    await send("POST", "/me/packages/v2", { title: "Old town walk", category: "city", priceUsd: 40, depositRequired: false, depositPercent: 0 });
    await send("POST", "/dashboard/packages", { title: "Old town walk", category: "city", durationH: 2, priceUsd: 40 });
    assert.deepEqual(publishRows.map((row) => [row.deposit_required, row.deposit_percent]), [[false, 0], [false, 0]]);
  });

  it("a package from before says no deposit, because none was ever taken, and can still be changed", async () => {
    Object.assign(state.packages[seedPackage()], { deposit_required: true, deposit_percent: 20 });
    const r = await send("PATCH", "/me/packages/v2/pkg-1", { title: "Renamed" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.pkg.depositRequired, r.body.pkg.depositPercent], [false, 0]);
  });
});
