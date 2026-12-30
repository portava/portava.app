/**
 * rentABuddyHalfPairCoords.test.ts
 *
 * Confirms that all four rent-a-buddy endpoints that accept coordinates
 * reject a "half-pair" payload (only lat, or only lng) with 400
 * invalid_payload — the server-side defence that complements the
 * client-side cityCoordSpread guard.
 *
 * Endpoints under test:
 *   POST /api/rent-a-buddy/search        (rentABuddy router)
 *   POST /api/rent-a-buddy/waitlist      (rentABuddy router — v1)
 *   POST /api/rent-a-buddy/requests      (rentABuddyMarketplace router)
 *   POST /api/rent-a-buddy/waitlist/v2   (rentABuddyMarketplace router)
 *
 * One suite here is not about coordinates: what rent_buddy_waitlist holds after
 * a join through v1 or through POST /api/rent-buddy/waitlist (rentABuddyRollout
 * router), on the baseline's own table in PostgreSQL (PGlite).
 *
 * Run: node --import tsx/esm --test src/test/rentABuddyHalfPairCoords.test.ts
 */
import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import { PGlite } from "@electric-sql/pglite";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import rentABuddyRouter from "../routes/rentABuddy.js";
import rentABuddyMarketplaceRouter from "../routes/rentABuddyMarketplace.js";
import rentABuddyRolloutRouter from "../routes/rentABuddyRollout.js";
import { makeBridge, type Bridge, type BridgeEngine } from "./db/postgrestSqlBridge.js";

// ── Test server ───────────────────────────────────────────────────────────────

let server: http.Server;
let base: string;

const USER_TOKEN = "half-pair-test-token";
const USER_ID    = "half-pair-user-id-1";

function req(
  method: string,
  path: string,
  body?: unknown,
  token: string = USER_TOKEN,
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

// ── Minimal fake builder ───────────────────────────────────────────────────────
//
// The half-pair check fires before any real DB call, so the builder only
// needs to support the chaining methods used prior to that check:
//   feature_flags  → .select().eq().maybeSingle()   (requireRentBuddyEnabled)
//   auth.getUser   → requireUser
//
function makeBuilder(result: any): any {
  const b: any = {
    select: () => b,
    insert: () => b,
    upsert: () => b,
    update: () => b,
    delete: () => b,
    eq: () => b,
    neq: () => b,
    in: () => b,
    is: () => b,
    gte: () => b,
    lte: () => b,
    gt: () => b,
    lt: () => b,
    like: () => b,
    ilike: () => b,
    contains: () => b,
    overlaps: () => b,
    order: () => b,
    limit: () => b,
    range: () => b,
    single:      () => Promise.resolve({ data: result, error: null }),
    maybeSingle: () => Promise.resolve({ data: result, error: null }),
    then: (resolve: (r: any) => any) =>
      Promise.resolve({ data: result ? [result] : [], error: null }).then(resolve),
  };
  return b;
}

function makeAuthClient(userId: string) {
  return {
    auth: {
      getUser: (_token: string) =>
        Promise.resolve({ data: { user: { id: userId } }, error: null }),
    },
    from: (table: string) => {
      if (table === "feature_flags") {
        return makeBuilder({ flag: "rent_buddy_enabled", enabled: true });
      }
      if (table === "profiles") {
        return makeBuilder({ id: userId, role: "user", is_banned: false, suspended_until: null });
      }
      return makeBuilder(null);
    },
  };
}

function makeServiceClient() {
  return {
    auth: { getUser: () => Promise.resolve({ data: { user: null }, error: null }) },
    from: (table: string) => {
      if (table === "feature_flags") {
        // Rent a Buddy is on and no emergency stop is: a request is only read once a booking could follow.
        const flags = makeBuilder(null);
        flags.eq = (_column: string, flag: string) => makeBuilder({ flag, enabled: flag === "rent_buddy_enabled" });
        return flags;
      }
      if (table === "rent_buddy_city_rollouts") return makeBuilder({ id: "rollout-1", city: "Bangkok", country: "TH", status: "public_mvp" });
      return makeBuilder(null);
    },
  };
}

// ── Server lifecycle ──────────────────────────────────────────────────────────

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", rentABuddyRouter);
  app.use("/api", rentABuddyMarketplaceRouter);
  app.use("/api", rentABuddyRolloutRouter);

  _setTestClient(makeAuthClient(USER_ID) as any, true);
  _setTestServiceClient(makeServiceClient() as any);

  await new Promise<void>((resolve) => {
    server = http.createServer(app);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

after(() => new Promise<void>((resolve, reject) =>
  server.close((err) => (err ? reject(err) : resolve()))
));

// ── Suite: POST /api/rent-a-buddy/search ─────────────────────────────────────

describe("POST /api/rent-a-buddy/search — half-pair coord rejection", () => {
  it("rejects lat without lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: 13.7563,
      // lng omitted
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects lng without lat", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      // lat omitted
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("accepts both lat and lng (valid pair)", async () => {
    // Should not be rejected with 400 due to the half-pair check.
    // The DB returns empty results but the coord validation passes.
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: 13.7563,
      lng: 100.5018,
    });
    // The handler returns 200 with a buddies list (possibly empty); never 400.
    assert.notEqual(res.status, 400, `unexpected invalid_payload: ${JSON.stringify(res.body)}`);
  });

  it("accepts neither lat nor lng (both omitted)", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
    });
    assert.notEqual(res.status, 400, `unexpected invalid_payload: ${JSON.stringify(res.body)}`);
  });
});

// ── Suite: POST /api/rent-a-buddy/search — non-numeric coord rejection ────────

describe("POST /api/rent-a-buddy/search — non-numeric coord rejection", () => {
  it("rejects string lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: "13.7563",
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects boolean lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: true,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects object lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: { value: 13.7563 },
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects numeric lat with string lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: 13.7563,
      lng: "100.5018",
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects both string lat and string lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: "13.7563",
      lng: "100.5018",
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });
});

// ── Suite: POST /api/rent-a-buddy/requests ───────────────────────────────────

describe("POST /api/rent-a-buddy/requests — half-pair coord rejection", () => {
  const requiredFields = { city: "Bangkok", category: "city" };

  it("rejects lat without lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: 13.7563,
      // lng omitted
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects lng without lat", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      // lat omitted
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("accepts both lat and lng (valid pair)", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: 13.7563,
      lng: 100.5018,
    });
    // 400 only means invalid_payload; a db_error or other status is fine for this test's scope.
    if (res.status === 400) {
      assert.notEqual(res.body.error, "invalid_payload",
        `coord validation incorrectly rejected a valid pair: ${JSON.stringify(res.body)}`);
    }
  });

  it("accepts neither lat nor lng (both omitted)", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
    });
    if (res.status === 400) {
      assert.notEqual(res.body.error, "invalid_payload",
        `coord validation incorrectly rejected missing coords: ${JSON.stringify(res.body)}`);
    }
  });
});

// ── Suite: POST /api/rent-a-buddy/requests — non-numeric coord rejection ──────

describe("POST /api/rent-a-buddy/requests — non-numeric coord rejection", () => {
  const requiredFields = { city: "Bangkok", category: "city" };

  it("rejects string lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: "13.7563",
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects boolean lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: true,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects object lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: { value: 13.7563 },
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects both string lat and string lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: "13.7563",
      lng: "100.5018",
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });
});

// ── Suite: POST /api/rent-a-buddy/waitlist (v1) ───────────────────────────────

describe("POST /api/rent-a-buddy/waitlist — half-pair coord rejection (v1)", () => {
  const requiredFields = { city: "Bangkok" };

  it("rejects lat without lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist", {
      ...requiredFields,
      lat: 13.7563,
      // lng omitted
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects lng without lat", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist", {
      ...requiredFields,
      // lat omitted
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("accepts both lat and lng (valid pair)", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist", {
      ...requiredFields,
      lat: 13.7563,
      lng: 100.5018,
    });
    if (res.status === 400) {
      assert.notEqual(res.body.error, "invalid_payload",
        `coord validation incorrectly rejected a valid pair: ${JSON.stringify(res.body)}`);
    }
  });

  it("accepts neither lat nor lng (both omitted)", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist", {
      ...requiredFields,
    });
    if (res.status === 400) {
      assert.notEqual(res.body.error, "invalid_payload",
        `coord validation incorrectly rejected missing coords: ${JSON.stringify(res.body)}`);
    }
  });
});

// ── Suite: POST /api/rent-a-buddy/waitlist (v1) — 201 success path ───────────
//
// A separate service client is needed here because all other suites use a
// client where every feature_flags query returns the same row (rent_buddy_enabled
// = true), which causes RENT_BUDDY_ADMIN_ONLY_MODE to also appear enabled and
// blocks the request at 403 before a 201 can be produced.
//
// This client uses a flag-aware builder that captures the flag name from the
// .eq() call so only rent_buddy_enabled resolves to true; all other flags
// return null (false).  It also supplies a public_mvp city rollout so
// checkRentBuddyAccess reaches the allowed:true branch.

function makeFlagAwareBuilder(): any {
  let capturedFlag: string | null = null;
  const b: any = {
    select: () => b,
    insert: () => b,
    upsert: () => b,
    update: () => b,
    delete: () => b,
    eq: (_col: string, val: string) => { capturedFlag = val; return b; },
    neq: () => b,
    in: () => b,
    is: () => b,
    gte: () => b,
    lte: () => b,
    gt: () => b,
    lt: () => b,
    like: () => b,
    ilike: () => b,
    contains: () => b,
    overlaps: () => b,
    order: () => b,
    limit: () => b,
    range: () => b,
    single: () => {
      const enabled = capturedFlag === "rent_buddy_enabled";
      return Promise.resolve({ data: enabled ? { enabled: true } : null, error: null });
    },
    maybeSingle: () => {
      const enabled = capturedFlag === "rent_buddy_enabled";
      return Promise.resolve({ data: enabled ? { enabled: true } : null, error: null });
    },
    then: (resolve: (r: any) => any) =>
      Promise.resolve({ data: [], error: null }).then(resolve),
  };
  return b;
}

function makeWaitlist201ServiceClient() {
  return {
    auth: { getUser: () => Promise.resolve({ data: { user: null }, error: null }) },
    from: (table: string) => {
      if (table === "feature_flags") {
        return makeFlagAwareBuilder();
      }
      if (table === "rent_buddy_global_controls") {
        return makeBuilder({
          id: 1,
          all_bookings_paused: false,
          applications_paused: false,
          cash_balance_paused: false,
          nightlife_paused: false,
          force_full_in_app: false,
          force_public_meetup: false,
          force_delayed_posting: false,
        });
      }
      if (table === "rent_buddy_city_rollouts") {
        return makeBuilder({ id: "rollout-1", status: "public_mvp" });
      }
      return makeBuilder(null);
    },
  };
}

describe("POST /api/rent-a-buddy/waitlist — v1 returns 201 on success", () => {
  before(() => {
    _setTestServiceClient(makeWaitlist201ServiceClient() as any);
  });

  after(() => {
    // Restore the original service client for subsequent suites.
    _setTestServiceClient(makeServiceClient() as any);
  });

  it("returns 201 ok:true for a valid city-only entry", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist", { city: "Bangkok" });
    assert.equal(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.ok, true);
  });

  it("returns 201 ok:true for a valid city + coord pair", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist", {
      city: "Bangkok",
      lat: 13.7563,
      lng: 100.5018,
    });
    assert.equal(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.ok, true);
  });
});

// ── Suite: the waitlist joins — what the table holds after ───────────────────
//
// The routes, supabase-js and PostgreSQL are real; PostgREST is
// postgrestSqlBridge. The table is the baseline's own definition with its two
// keys, without the foreign key to profiles. Only rent_buddy_waitlist is read
// from the database: flags, controls and rollout come from the client above.

describe("Rent a Buddy waitlist — what the table holds after a join", () => {
  const V1 = "/api/rent-a-buddy/waitlist";
  const ROLLOUT = "/api/rent-buddy/waitlist";
  const JOINER = "5b0c8f0e-3f51-4c57-9a55-0d7a3f1c2e01";
  const CITY = "Bangkok";
  let db: PGlite;
  let bridge: Bridge;

  const waitlistRows = async (): Promise<any[]> =>
    (await db.query("SELECT *, desired_date::text AS day FROM public.rent_buddy_waitlist")).rows;
  const listed = async (): Promise<any[]> => {
    const res = await req("GET", V1);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.waitlist;
  };

  before(async () => {
    const baseline = readFileSync(new URL("../../baseline/20260819_baseline_structure.sql", import.meta.url), "utf8");
    const table = /CREATE TABLE public\.rent_buddy_waitlist \([\s\S]*?\n\);/.exec(baseline)?.[0];
    const keys = baseline.match(/ALTER TABLE ONLY public\.rent_buddy_waitlist\n    ADD CONSTRAINT \w+ (?:PRIMARY KEY|UNIQUE) [^;]+;/g);
    assert.ok(table, "the baseline has no rent_buddy_waitlist");
    assert.equal(keys?.length, 2, "the baseline has no primary key and unique (user_id, city)");
    db = new PGlite();
    await db.exec(`CREATE ROLE service_role; ${table} ${keys!.join("\n")} GRANT ALL ON public.rent_buddy_waitlist TO service_role;`);

    const engine: BridgeEngine = {
      query: async (sql) => (await db.query<Record<string, unknown>>(sql)).rows,
      request: (statements, role) => db.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE ${role}`);
        let row: Record<string, unknown> | undefined;
        for (const statement of statements) row = (await tx.query<Record<string, unknown>>(statement)).rows[0];
        return String(Object.values(row ?? { none: "null" })[0]);
      }),
    };
    bridge = makeBridge(engine, { url: "https://waitlist.invalid", tokens: () => ({}) });
    const rest = makeWaitlist201ServiceClient();
    _setTestClient(makeAuthClient(JOINER) as any, true);
    _setTestServiceClient({
      ...rest,
      from: (name: string) => (name === "rent_buddy_waitlist" ? bridge.client : rest).from(name),
    } as any);
  });

  beforeEach(async () => {
    await db.exec("DELETE FROM public.rent_buddy_waitlist");
    bridge.failed.length = 0;
  });

  after(async () => {
    // Restore the original clients for subsequent suites.
    _setTestClient(makeAuthClient(USER_ID) as any, true);
    _setTestServiceClient(makeServiceClient() as any);
    await db.close();
  });

  it("stores the entry that it answers 201 for, and lists it", async () => {
    const res = await req("POST", V1, {
      city: CITY, category: "city", desiredDate: "2027-02-03", budgetUsd: 999999.99,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const rows = await waitlistRows();
    assert.equal(rows.length, 1);
    assert.deepEqual(
      [rows[0].user_id, rows[0].city, rows[0].category, rows[0].day, rows[0].budget_usd, rows[0].status],
      [JOINER, CITY, "city", "2027-02-03", "999999.99", "active"],
    );
    assert.deepEqual((await listed()).map((w) => w.id), [rows[0].id]);
  });

  for (const [route, what, field, sqlstate] of [
    [V1, "a budget above numeric(8,2)", { budgetUsd: 1_000_000 }, /:: 22003 /],
    [V1, "a desired date that is not a date", { desiredDate: "next Friday" }, /:: 22007 /],
    [ROLLOUT, "a text with a NUL character", { category: "city\u0000" }, /:: 22P05 /],
  ] as const) {
    it(`POST ${route} does not say "joined" when the database refuses ${what}`, async () => {
      const res = await req("POST", route, { city: CITY, ...field });
      assert.equal(bridge.failed.length, 1, "the database was expected to refuse this entry, once");
      assert.match(bridge.failed[0]!, sqlstate);
      assert.deepEqual(await waitlistRows(), []);
      assert.equal(res.status, 500, `nothing was stored, answered ${res.status}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error, "db_error");
      assert.equal(res.body.ok, undefined);
      assert.equal(res.body.inWaitlist, undefined);
    });
  }

  for (const route of [V1, ROLLOUT]) {
    it(`POST ${route} puts a person who cancelled the entry back on the list`, async () => {
      assert.equal((await req("POST", route, { city: CITY, category: "city" })).status, 201);
      const [first] = await listed();
      assert.equal((await req("DELETE", `${V1}/${first.id}`)).status, 200);
      assert.deepEqual((await waitlistRows()).map((r) => r.status), ["cancelled"], "the cancel by id is a soft cancel");
      assert.deepEqual(await listed(), []);

      assert.equal((await req("POST", route, { city: CITY, category: "language" })).status, 201);
      assert.deepEqual((await waitlistRows()).map((r) => [r.id, r.status, r.category]), [[first.id, "active", "language"]]);
      assert.deepEqual((await listed()).map((w) => w.city), [CITY]);
    });

    for (const status of ["matched", "expired"]) {
      it(`POST ${route} starts anew an entry that was ${status}: active, not yet notified, no old end date`, async () => {
        await db.query(
          `INSERT INTO public.rent_buddy_waitlist (user_id, city, status, notified_at, expires_at)
           VALUES ($1, $2, $3, '2026-01-02T00:00:00Z', '2026-01-08T00:00:00Z')`, [JOINER, CITY, status]);
        assert.equal((await req("POST", route, { city: CITY })).status, 201);
        assert.deepEqual(
          (await waitlistRows()).map((r) => [r.status, r.notified_at, r.expires_at]),
          [["active", null, null]],
        );
      });
    }
  }
});

// ── Suite: POST /api/rent-a-buddy/waitlist/v2 ────────────────────────────────

describe("POST /api/rent-a-buddy/waitlist/v2 — half-pair coord rejection", () => {
  const requiredFields = { city: "Bangkok" };

  it("rejects lat without lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: 13.7563,
      // lng omitted
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects lng without lat", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      // lat omitted
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("accepts both lat and lng (valid pair)", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: 13.7563,
      lng: 100.5018,
    });
    if (res.status === 400) {
      assert.notEqual(res.body.error, "invalid_payload",
        `coord validation incorrectly rejected a valid pair: ${JSON.stringify(res.body)}`);
    }
  });

  it("accepts neither lat nor lng (both omitted)", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
    });
    if (res.status === 400) {
      assert.notEqual(res.body.error, "invalid_payload",
        `coord validation incorrectly rejected missing coords: ${JSON.stringify(res.body)}`);
    }
  });
});

// ── Suite: POST /api/rent-a-buddy/waitlist/v2 — non-numeric coord rejection ───

describe("POST /api/rent-a-buddy/waitlist/v2 — non-numeric coord rejection", () => {
  const requiredFields = { city: "Bangkok" };

  it("rejects string lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: "13.7563",
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects boolean lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: true,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects object lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: { value: 13.7563 },
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects both string lat and string lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: "13.7563",
      lng: "100.5018",
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });
});

// ── Suite: POST /api/rent-a-buddy/search — NaN / Infinity coord rejection ─────
//
// NaN and Infinity are typeof "number" but not Number.isFinite, so they are
// caught by the isNonNumericCoord guard (which uses Number.isFinite).
// JSON.stringify serialises both to null, which the server receives as an
// absent (non-finite) coordinate.  When paired with a valid lng that IS
// finite, the half-pair guard fires and returns 400 invalid_payload — so the
// values are never silently stored.

describe("POST /api/rent-a-buddy/search — NaN / Infinity lat rejection", () => {
  it("rejects NaN lat with numeric lng", async () => {
    // NaN → null over the wire; server sees null lat + finite lng → half-pair guard fires
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: NaN,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects Infinity lat with numeric lng", async () => {
    // Infinity → null over the wire; server sees null lat + finite lng → half-pair guard fires
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: Infinity,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects numeric lat with NaN lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: 13.7563,
      lng: NaN,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects numeric lat with Infinity lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/search", {
      city: "Bangkok",
      lat: 13.7563,
      lng: Infinity,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });
});

// ── Suite: POST /api/rent-a-buddy/requests — NaN / Infinity coord rejection ───

describe("POST /api/rent-a-buddy/requests — NaN / Infinity lat rejection", () => {
  const requiredFields = { city: "Bangkok", category: "city" };

  it("rejects NaN lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: NaN,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects Infinity lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: Infinity,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects numeric lat with NaN lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: 13.7563,
      lng: NaN,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects numeric lat with Infinity lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/requests", {
      ...requiredFields,
      lat: 13.7563,
      lng: Infinity,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });
});

// ── Suite: POST /api/rent-a-buddy/waitlist/v2 — NaN / Infinity coord rejection

describe("POST /api/rent-a-buddy/waitlist/v2 — NaN / Infinity lat rejection", () => {
  const requiredFields = { city: "Bangkok" };

  it("rejects NaN lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: NaN,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects Infinity lat with numeric lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: Infinity,
      lng: 100.5018,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects numeric lat with NaN lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: 13.7563,
      lng: NaN,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });

  it("rejects numeric lat with Infinity lng", async () => {
    const res = await req("POST", "/api/rent-a-buddy/waitlist/v2", {
      ...requiredFields,
      lat: 13.7563,
      lng: Infinity,
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, "invalid_payload");
  });
});
