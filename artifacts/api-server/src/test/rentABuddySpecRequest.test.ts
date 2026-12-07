/**
 * Rent a Buddy Spec router — booking-request blocked-date regression tests
 *
 * The spec router's POST /api/rent-a-buddy/buddies/:buddyId/request path
 * must reject bookingDates that fall inside a buddy's blocked/vacation
 * ranges (buddy_availability_exceptions) with 409 buddy_unavailable, and
 * still allow requests on free dates.
 *
 * Run: node --import tsx/esm --test src/test/rentABuddySpecRequest.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import rentABuddySpecRouter from "../routes/rentABuddySpec.js";

// ── Test server ───────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;

const FAKE_TOKEN = "rbs-req-test-token";
const USER_ID    = "spec-req-traveler-1";
const BUDDY_PROF = "spec-req-buddy-profile-1";
const BUDDY_USER = "spec-req-buddy-user-1";

function req(
  method: string,
  path: string,
  body?: unknown,
  token: string = FAKE_TOKEN,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url     = new URL(path, base);
    const payload = body ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {
      "content-type":  "application/json",
      "authorization": `Bearer ${token}`,
    };
    const r = http.request(
      { hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method, headers },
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

interface SpecState {
  buddyProfiles: any[];
  availabilityExceptions: any[];
  availability: any[];
  insertedBookings: any[];
  /** feature_flags rows read by checkRentBuddyAccess / the kill switches. */
  featureFlags: Record<string, boolean>;
  /** rent_buddy_city_rollouts rows, matched by the .ilike("city", …) probe. */
  cityRollouts: any[];
  /** rent_buddy_user_limits rows, keyed by user_id. */
  userLimits: any[];
}

const OPEN_FLAGS = (): Record<string, boolean> => ({
  // Everything the booking gate stack reads, in its permissive state, so the
  // pre-existing cases keep asserting what they were written to assert. The
  // gate-specific cases override these individually.
  rent_buddy_enabled: true,
  disable_rent_buddy_booking: false,
  disable_rab_bookings: false,
  rent_buddy_allow_bookings_without_kyc: true,
});

let state: SpecState = {
  buddyProfiles: [], availabilityExceptions: [], availability: [], insertedBookings: [],
  featureFlags: OPEN_FLAGS(), cityRollouts: [], userLimits: [],
};

function makeClient() {
  function fakeTable(table: string) {
    return {
      _table: table,
      _filters: [] as Array<[string, string, any]>,
      _insertData: null as any,
      _maybeSingle: false,

      select() { return this; },
      insert(data: any) { this._insertData = data; return this; },
      eq(col: string, val: any) { this._filters.push(["eq", col, val]); return this; },
      lte(col: string, val: any) { this._filters.push(["lte", col, val]); return this; },
      gte(col: string, val: any) { this._filters.push(["gte", col, val]); return this; },
      // checkRentBuddyAccess probes the city rollout with .ilike("city", city)
      // (rentABuddyRollout.ts). Without this method the booking gate throws
      // "this.ilike is not a function" and asyncHandler turns it into a 500 on
      // every case in this file. Treated as eq — these fixtures use exact city
      // names, so case-insensitivity is not what is under test here.
      ilike(col: string, val: any) { this._filters.push(["eq", col, val]); return this; },
      or(expr: string) {
        if (this._table === "buddy_availability_exceptions") {
          const day = /end_date\.gte\.(\d{4}-\d{2}-\d{2})$/.exec(expr)?.[1];
          if (!day) throw new Error("Unrecognized exception date filter");
          this._filters.push(["overlap", "end_date", day]);
        }
        return this;
      },
      order() { return this; },
      // PostgREST `.is("category", null)` — reached since this route began
      // enforcing rent_buddy_city_restrictions through the shared
      // enforceCityRestrictions helper, whose city-wide lookup asks for the row
      // with a NULL category. Without this method the route crashes with a
      // TypeError and a 500-from-crash would masquerade as a refusal.
      is(col: string, val: any) { this._filters.push(["is", col, val]); return this; },
      // PostgREST `.limit()` — reached since the block check became
      // lib/blockGuard's single `.or(...).limit(1)` query (one query instead of
      // two `.maybeSingle()` reads, because a MUTUAL block is two rows and
      // maybeSingle raised on them). Without this method the route crashes with
      // a TypeError and a 500-from-crash would masquerade as a refusal.
      limit() { return this; },
      maybeSingle() { this._maybeSingle = true; return this; },
      single() { this._maybeSingle = true; return this; },

      async then(resolve: (v: any) => void) {
        const result = await this._resolve();
        resolve(result);
        return result;
      },

      async _resolve(): Promise<any> {
        const t = this._table;

        if (this._insertData !== null) {
          const row = { id: `gen-${Math.random().toString(36).slice(2)}`, ...this._insertData };
          if (t === "rent_buddy_bookings") state.insertedBookings.push(row);
          return { data: this._maybeSingle ? row : null, error: null };
        }

        if (t === "rent_buddy_profiles") {
          let rows = [...state.buddyProfiles];
          for (const [op, col, val] of this._filters) {
            if (op === "eq") rows = rows.filter((r: any) => r[col] === val);
          }
          if (this._maybeSingle) return { data: rows[0] ?? null, error: null };
          return { data: rows, count: rows.length, error: null };
        }

        // Tables the booking gate stack reads. Before the gates were added to
        // this route none of them were touched, so the fake fell through to the
        // empty default — which now reads as "feature off" and 403s everything.
        if (t === "feature_flags") {
          const flag = this._filters.find(([op, col]) => op === "eq" && col === "flag")?.[2];
          const enabled = state.featureFlags[flag as string];
          if (enabled === undefined) return { data: null, error: null };
          return { data: { flag, enabled }, error: null };
        }

        // rent_buddy_city_restrictions — no restriction rows in these fixtures,
        // so the helper finds nothing and enforces nothing. Answered explicitly
        // (rather than by falling through to the empty default) so that a future
        // fixture can seed a row here and have it actually apply.
        if (t === "rent_buddy_city_restrictions") {
          return { data: this._maybeSingle ? null : [], error: null };
        }

        if (t === "rent_buddy_city_rollouts") {
          let rows = [...state.cityRollouts];
          for (const [op, col, val] of this._filters) {
            if (op === "eq") rows = rows.filter((r: any) => r[col] === val);
          }
          if (this._maybeSingle) return { data: rows[0] ?? null, error: null };
          return { data: rows, count: rows.length, error: null };
        }

        if (t === "rent_buddy_user_limits") {
          let rows = [...state.userLimits];
          for (const [op, col, val] of this._filters) {
            if (op === "eq") rows = rows.filter((r: any) => r[col] === val);
          }
          if (this._maybeSingle) return { data: rows[0] ?? null, error: null };
          return { data: rows, count: rows.length, error: null };
        }

        if (t === "rent_buddy_availability") {
          let rows = state.availability;
          for (const [op, col, val] of this._filters) {
            if (op === "eq") rows = rows.filter(row => row[col] === val);
          }
          return { data: rows[0] ?? null, error: null };
        }

        if (t === "buddy_availability_exceptions") {
          let rows = [...state.availabilityExceptions];
          for (const [op, col, val] of this._filters) {
            if (op === "overlap") rows = rows.filter((r: any) => (r.end_date ?? r.exception_date) >= val);
            if (op === "eq")  rows = rows.filter((r: any) => r[col] === val);
            if (op === "lte") rows = rows.filter((r: any) => r[col] <= val);
            if (op === "gte") rows = rows.filter((r: any) => r[col] >= val);
          }
          if (this._maybeSingle) return { data: rows[0] ?? null, error: null };
          return { data: rows, count: rows.length, error: null };
        }

        if (this._maybeSingle) return { data: null, error: null };
        return { data: [], count: 0, error: null };
      },
    };
  }

  return {
    from: (table: string) => fakeTable(table),
    auth: {
      getUser: async (token: string) => {
        if (token === FAKE_TOKEN) return { data: { user: { id: USER_ID } }, error: null };
        return { data: { user: null }, error: { message: "invalid token" } };
      },
    },
  };
}

// ── Setup ─────────────────────────────────────────────────────────────────────

const FUTURE_DATE = new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 10);
const OTHER_DATE  = new Date(Date.now() + 86400000 * 20).toISOString().slice(0, 10);

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", rentABuddySpecRouter);

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

after(() => {
  server.close();
  _setTestClient(null as any, false);
  _setTestServiceClient(null);
});

beforeEach(() => {
  state = {
    buddyProfiles: [
      {
        id: BUDDY_PROF, user_id: BUDDY_USER,
        status: "active", admin_status: "active", verified: true,
        categories: ["city", "food"],
      },
    ],
    availabilityExceptions: [],
    availability: [],
    insertedBookings: [],
    // Gate stack open by default so the availability cases below keep testing
    // availability rather than the gates. Each gate case closes exactly one.
    //
    // "public_mvp", not "live": the status string is matched against
    // KNOWN_CITY_STATUSES in rentABuddyRollout.ts, and anything outside that
    // set hits the deliberate fail-closed branch and 403s with
    // city_not_available. "live" is not a rollout status and never was — the
    // fixture invented it, so every case in this describe block was rejected by
    // the gate before reaching the availability logic it was written to test.
    // The guard behaved correctly; the fixture named a state that does not
    // exist. KNOWN_CITY_STATUSES is the source of truth for this value.
    featureFlags: OPEN_FLAGS(),
    cityRollouts: [{ city: "Seoul", status: "public_mvp", is_active: true }],
    userLimits: [],
  };
  const client = withVerifiedBookingParties(makeClient(), [USER_ID, BUDDY_USER]);
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
});

function requestBody(overrides: Record<string, unknown> = {}) {
  return { bookingDate: FUTURE_DATE, durationH: 3, city: "Seoul", category: "city", ...overrides };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("Spec router booking request — blocked-date enforcement", () => {
  it("declines a day the host explicitly closed and accepts it after the host reopens it", async () => {
    const day = { id: "day-1", buddy_id: BUDDY_PROF, date: FUTURE_DATE, is_available: false };
    state.availability = [day];
    const url = `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`;
    const closed = await req("POST", url, requestBody());
    assert.equal(closed.status, 409);
    assert.equal(closed.body.error, "buddy_unavailable");
    assert.equal(state.insertedBookings.length, 0);
    day.is_available = true;
    const reopened = await req("POST", url, requestBody());
    assert.equal(reopened.status, 201);
    assert.equal(state.insertedBookings.length, 1);
  });

  it("rejects a request on a single blocked date with 409 buddy_unavailable", async () => {
    state.availabilityExceptions = [
      { id: "ex-1", buddy_id: BUDDY_PROF, exception_date: FUTURE_DATE, end_date: null, exception_type: "blocked" },
    ];
    const r = await req("POST", `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`, requestBody());
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "buddy_unavailable");
    assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
  });

  it("rejects a request inside a vacation range with 409 buddy_unavailable", async () => {
    const rangeStart = new Date(Date.now() + 86400000 * 8).toISOString().slice(0, 10);
    const rangeEnd   = new Date(Date.now() + 86400000 * 12).toISOString().slice(0, 10);
    state.availabilityExceptions = [
      { id: "ex-2", buddy_id: BUDDY_PROF, exception_date: rangeStart, end_date: rangeEnd, exception_type: "vacation" },
    ];
    const r = await req("POST", `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`, requestBody());
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "buddy_unavailable");
    assert.match(r.body.message ?? "", /vacation/i);
    assert.equal(state.insertedBookings.length, 0, "no booking row should be created");
  });

  it("allows a request on a free date (201) even when other dates are blocked", async () => {
    state.availabilityExceptions = [
      { id: "ex-3", buddy_id: BUDDY_PROF, exception_date: FUTURE_DATE, end_date: null, exception_type: "blocked" },
    ];
    const r = await req("POST", `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`, requestBody({ bookingDate: OTHER_DATE }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.booking?.booking_date, OTHER_DATE);
    assert.equal(r.body.booking?.status, "pending");
    assert.equal(state.insertedBookings.length, 1);
  });

  it("allows a request when the buddy has no availability exceptions at all (201)", async () => {
    const r = await req("POST", `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`, requestBody());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.booking?.city, "Seoul");
    assert.equal(r.body.booking?.category, "city");
    assert.equal(state.insertedBookings.length, 1);
  });
});

// The fifth creation path (/buddies/:buddyId/request) calls the same two-sided
// identity helper as the shared gate stack (owner 2026-10-04: no unverified bookings).
describe("Spec router booking request — two-sided identity eligibility", () => {
  const reinstall = (verified: string[]) => {
    const c = withVerifiedBookingParties(makeClient(), verified);
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
  };
  it("an unverified traveller is refused 403 identity_verification_required and nothing is seated", async () => {
    reinstall([BUDDY_USER]);
    const r = await req("POST", `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`, requestBody());
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.error, "identity_verification_required");
    assert.equal(state.insertedBookings.length, 0);
  });
  it("an unverified buddy cannot be requested: 403 buddy_unavailable and nothing is seated", async () => {
    reinstall([USER_ID]);
    const r = await req("POST", `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`, requestBody());
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.error, "buddy_unavailable");
    assert.equal(state.insertedBookings.length, 0);
  });
});

// Both booking parties read as verified adults (owner 2026-10-04: no unverified
// bookings — lib/rentBuddyIdentityEligibility.ts). Appended at the foot so every
// cited line keeps its number; the subject of this suite is a different gate.
import { withVerifiedBookingParties } from "./helpers/verifiedBookingParties.js";

// OD-PAY-10, second half: the fifth creation path also refuses a buddy whose
// payment-provider verification does not hold (services/payments/bookingPayments/
// recipientReadiness.ts, through the same two-sided helper).
describe("Spec router booking request — the buddy's payment-provider verification (OD-PAY-10)", () => {
  const reinstall = (payments: Record<string, "no_recipient" | "onboarding_incomplete" | "charges_disabled" | "unreadable">) => {
    const c = withVerifiedBookingParties(makeClient(), [USER_ID, BUDDY_USER], { payments });
    _setTestClient(c as any, true);
    _setTestServiceClient(c as any);
  };
  for (const why of ["no_recipient", "onboarding_incomplete", "charges_disabled"] as const) {
    it(`buddy ${why}: 403 buddy_unavailable ("This Buddy can't take bookings right now.") and nothing is seated`, async () => {
      reinstall({ [BUDDY_USER]: why });
      const r = await req("POST", `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`, requestBody());
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "buddy_unavailable");
      assert.equal(r.body.message, "This Buddy can't take bookings right now.");
      assert.equal(state.insertedBookings.length, 0);
    });
  }
  it("an UNREADABLE recipient: 503 payment_verification_unavailable and nothing is seated", async () => {
    reinstall({ [BUDDY_USER]: "unreadable" });
    const r = await req("POST", `/api/rent-a-buddy/buddies/${BUDDY_PROF}/request`, requestBody());
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(r.body.error, "payment_verification_unavailable");
    assert.equal(state.insertedBookings.length, 0);
  });
});
