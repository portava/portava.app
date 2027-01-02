/**
 * wellKnownShare.test.ts — deep-link association files + share landing pages.
 *
 * Under test: src/routes/wellKnownShare.ts (mounted at the app root).
 *
 * Covers:
 *   A. /.well-known/apple-app-site-association — 503 when APPLE_APP_ID_PREFIX
 *      is unset; 200 with the correct appID/paths JSON when set.
 *   B. /.well-known/assetlinks.json — 503 when ANDROID_CERT_SHA256 unset;
 *      200 with package/fingerprints when set (comma-separated multi-cert).
 *   C. /u/:username — 200 with og:title/og:description/og:image for a public
 *      profile, HTML-escaping of attacker-controlled fields, deep-link button.
 *   D. /u/:username — 404 for unknown handles; generic (no-leak) card for
 *      private profiles; /passport/:username serves the same page.
 *   E. Entity catch-all (/posts /trips /event /place /memory /stamp /gems
 *      /buddy /shared-moments /plan /:id) —
 *      public entity renders its title; private, deleted and unknown-id all
 *      render the identical generic card at 200; never 404, never 500.
 *   H. /invite/:token — the trip invite landing page: same card for every
 *      token, no lookup, noindex, not cached, deep link carries the token.
 *   J. /trip/:id — the app's own path for a trip: the same page as /trips/:id
 *      for every trip, public or not.
 *
 * Run: node --import tsx/esm --test src/test/wellKnownShare.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http"; import { readFileSync } from "node:fs"; import { inspect } from "node:util";
import express from "express";
import { _setTestServiceClient } from "../lib/supabase.js";
import wellKnownShareRouter from "../routes/wellKnownShare.js";

const USER_ID = "11111111-2222-3333-4444-555555555555";

// ── Fake service client ──────────────────────────────────────────────────────
//
// Answers the two lookups the share page makes:
//   profiles by handle (maybeSingle)
//   profile_privacy_settings (nameVisibilitySet / resolveProfileVisibility)

function makeFakeSc(opts: {
  profile?: any | null;
  privacyRows?: any[];
  accountStates?: any[];
} = {}) {
  const profile = opts.profile === undefined ? null : opts.profile;
  const privacyRows = opts.privacyRows ?? [];
  const accountStates = opts.accountStates ?? [];

  function makeBuilder(rows: any[]): any {
    let current = [...rows];
    const b: any = {
      select: () => b,
      eq: (col: string, val: any) => { current = current.filter((r) => r[col] === val); return b; },
      neq: (col: string, val: any) => { current = current.filter((r) => r[col] !== val); return b; },
      in: (col: string, vals: any[]) => { current = current.filter((r) => vals.includes(r[col])); return b; },
      or: () => b,
      is: () => b,
      order: () => b,
      limit: (n: number) => { current = current.slice(0, n); return b; },
      maybeSingle: async () => ({ data: current[0] ?? null, error: null }),
      single: async () => ({ data: current[0] ?? null, error: null }),
      then: (onF: (v: any) => any, onR?: (e: any) => any) =>
        Promise.resolve({ data: current, error: null }).then(onF, onR),
    };
    return b;
  }

  return {
    from: (table: string) => {
      if (table === "profiles") return makeBuilder(profile ? [profile] : []);
      if (table === "profile_privacy_settings") return makeBuilder(privacyRows);
      if (table === "user_account_states") return makeBuilder(accountStates);
      return makeBuilder([]);
    },
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "no auth" } }) },
  };
}

/**
 * Fake service client for the entity pages: `tables` maps table name → rows,
 * filtered by the same eq()/maybeSingle() chain the real client offers.
 * `throwOn` makes one table's builder blow up, to prove the handler fails
 * closed to the generic card instead of 500ing.
 */
function makeEntitySc(tables: Record<string, any[]>, throwOn?: string) {
  function makeBuilder(rows: any[]): any {
    let current = [...rows];
    const b: any = {
      select: () => b,
      eq: (col: string, val: any) => { current = current.filter((r) => r[col] === val); return b; },
      // nameVisibilitySet() filters with .in("user_id", ids).eq("show_real_name", true).
      in: (col: string, vals: any[]) => { current = current.filter((r) => vals.includes(r[col])); return b; },
      neq: (col: string, val: any) => { current = current.filter((r) => r[col] !== val); return b; },
      is: () => b,
      order: () => b,
      limit: (n: number) => { current = current.slice(0, n); return b; },
      maybeSingle: async () => ({ data: current[0] ?? null, error: null }),
      single: async () => ({ data: current[0] ?? null, error: null }),
      then: (onF: (v: any) => any, onR?: (e: any) => any) =>
        Promise.resolve({ data: current, error: null }).then(onF, onR),
    };
    return b;
  }
  return {
    from: (table: string) => {
      if (table === throwOn) throw new Error("simulated lookup failure");
      // Every trip and event here is of one person whose account is open; closedTripsAndEventsElsewhere.test.ts closes it.
      if (table === "trips") return makeBuilder((tables.trips ?? []).map((r) => ({ owner_id: USER_ID, ...r })));
      if (table === "events") return makeBuilder((tables.events ?? []).map((r) => ({ host_id: USER_ID, ...r })));
      if (table === "profiles") return makeBuilder(tables.profiles ?? [{ id: USER_ID, account_status: "active", is_private: false }]);
      return makeBuilder(tables[table] ?? []);
    },
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "no auth" } }) },
  };
}

function publicProfile(overrides: Record<string, any> = {}): any {
  return {
    id: USER_ID,
    handle: "wanderer",
    username: "wanderer",
    display_name: "Wan Derer",
    name: null,
    bio: "Chasing sunsets.",
    avatar_url: null,
    passport_visibility: "public",
    is_private: false,
    account_status: "active",
    ...overrides,
  };
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────

let server: http.Server;
let base: string; const logged: unknown[][] = [];

function getReq(path: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const req = http.request(
      { hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method: "GET" },
      (res) => {
        let raw = "";
        res.on("data", (c) => { raw += c; });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: raw }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

// ── Server setup ─────────────────────────────────────────────────────────────

before(async () => {
  await new Promise<void>((resolve) => {
    const app = express();
    app.use((req: any, _res: any, next: any) => {
      req.log = { info: () => {}, warn: (...entry: unknown[]) => { logged.push(entry); }, error: () => {}, debug: () => {} };
      next();
    });
    app.use(wellKnownShareRouter); // mounted at root, same as app.ts
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as any;
      base = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((res) => server.close(() => res()));
});

const savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  _setTestServiceClient(null as any);
  for (const k of ["APPLE_APP_ID_PREFIX", "ANDROID_CERT_SHA256"]) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});
after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// ── A. apple-app-site-association ────────────────────────────────────────────

describe("A: /.well-known/apple-app-site-association", () => {
  it("returns 503 with a clear message when APPLE_APP_ID_PREFIX is unset", async () => {
    const { status, headers, text } = await getReq("/.well-known/apple-app-site-association");
    assert.equal(status, 503);
    assert.match(headers["content-type"] ?? "", /application\/json/);
    const body = JSON.parse(text);
    assert.equal(body.error, "not_configured");
    assert.match(body.message, /APPLE_APP_ID_PREFIX/);
  });

  it("returns the AASA document with appID = <team>.<bundle> when configured", async () => {
    process.env.APPLE_APP_ID_PREFIX = "A1B2C3D4E5";
    const { status, headers, text } = await getReq("/.well-known/apple-app-site-association");
    assert.equal(status, 200);
    assert.match(headers["content-type"] ?? "", /application\/json/);
    assert.match(headers["cache-control"] ?? "", /max-age/);
    const body = JSON.parse(text);
    assert.deepEqual(body.applinks.apps, [], "legacy apps key must stay empty");
    assert.equal(body.applinks.details.length, 1);
    assert.equal(body.applinks.details[0].appID, "A1B2C3D4E5.com.passporttravelbuddy.app");
    assert.deepEqual(body.applinks.details[0].paths, [
      "/", "/update-password", "/u/*", "/passport/*", "/invite/*", "/stamp/*", "/posts/*", "/trip/*",
      "/trips/*", "/plan/*", "/event/*", "/place/*", "/memory/*", "/gems/*", "/buddy/*", "/shared-moments/*",
    ]);
  });
});

// ── B. assetlinks.json ───────────────────────────────────────────────────────

describe("B: /.well-known/assetlinks.json", () => {
  it("returns 503 with a clear message when ANDROID_CERT_SHA256 is unset", async () => {
    const { status, text } = await getReq("/.well-known/assetlinks.json");
    assert.equal(status, 503);
    const body = JSON.parse(text);
    assert.equal(body.error, "not_configured");
    assert.match(body.message, /ANDROID_CERT_SHA256/);
  });

  it("returns the statement list with all comma-separated fingerprints when configured", async () => {
    const signers = ["AA", "DD"].map(byte => Array(32).fill(byte).join(":"));
    process.env.ANDROID_CERT_SHA256 = signers.join(", ").toLowerCase();
    const { status, headers, text } = await getReq("/.well-known/assetlinks.json");
    assert.equal(status, 200);
    assert.match(headers["content-type"] ?? "", /application\/json/);
    const body = JSON.parse(text);
    assert.equal(body.length, 1);
    assert.deepEqual(body[0].relation, ["delegate_permission/common.handle_all_urls"]);
    assert.equal(body[0].target.package_name, "com.passporttravelbuddy.app");
    assert.deepEqual(body[0].target.sha256_cert_fingerprints, signers);
  });
});

// ── C. public share page ─────────────────────────────────────────────────────

describe("C: GET /u/:username for a public profile", () => {
  it("renders og tags, the deep-link button, and the passport og-image URL", async () => {
    _setTestServiceClient(makeFakeSc({
      profile: publicProfile(),
      // Owner opted in to showing their real name.
      privacyRows: [{ user_id: USER_ID, show_real_name: true, profile_visibility: "public" }],
    }) as any);

    const { status, headers, text } = await getReq("/u/wanderer");
    assert.equal(status, 200);
    assert.match(headers["content-type"] ?? "", /text\/html/);
    assert.match(headers["cache-control"] ?? "", /max-age=300/);

    assert.match(text, /<meta property="og:title" content="Wan Derer · Rumazi Passport"\/>/);
    assert.match(text, /<meta property="og:description" content="Chasing sunsets\."\/>/);
    assert.match(text, /og:image" content="[^"]*\/api\/users\/wanderer\/og-image\.png"/);
    assert.match(text, /href="travelbuddy:\/\/passport\/@wanderer"/, "deep-link button present");
    assert.match(text, /Open this link on a device with/, "install guidance");
    assert.match(text, /<img [^>]*src="[^"]*\/api\/users\/wanderer\/og-image\.png"/, "public web preview visible");
  });

  it("shows @handle (not the real name) when the owner has not opted in", async () => {
    _setTestServiceClient(makeFakeSc({
      profile: publicProfile(),
      privacyRows: [], // no privacy row → show_real_name defaults to false
    }) as any);

    const { status, text } = await getReq("/u/wanderer");
    assert.equal(status, 200);
    assert.match(text, /og:title" content="@wanderer · Rumazi Passport"/);
    assert.ok(!text.includes("Wan Derer"), "real name must not leak without opt-in");
  });

  it("HTML-escapes attacker-controlled profile fields", async () => {
    _setTestServiceClient(makeFakeSc({
      profile: publicProfile({
        display_name: `<script>alert(1)</script>`,
        bio: `"><img src=x onerror=alert(2)>`,
      }),
      privacyRows: [{ user_id: USER_ID, show_real_name: true, profile_visibility: "public" }],
    }) as any);

    const { status, text } = await getReq("/u/wanderer");
    assert.equal(status, 200);
    assert.ok(!text.includes("<script>alert(1)</script>"), "script tag must be escaped");
    assert.ok(!text.includes(`"><img src=x onerror=alert(2)>`), "attribute breakout must be escaped");
    assert.match(text, /&lt;script&gt;/, "escaped entities present");
  });

  it("/passport/:username serves the same share page", async () => {
    _setTestServiceClient(makeFakeSc({
      profile: publicProfile(),
      privacyRows: [],
    }) as any);

    const { status, text } = await getReq("/passport/wanderer");
    assert.equal(status, 200);
    assert.match(text, /og:title" content="@wanderer · Rumazi Passport"/);
  });
});

// ── D. unknown + private profiles ────────────────────────────────────────────

describe("D: unknown and non-public profiles", () => {
  it("returns a 404 page for an unknown handle", async () => {
    _setTestServiceClient(makeFakeSc({ profile: null }) as any);

    const { status, headers, text } = await getReq("/u/ghost_handle");
    assert.equal(status, 404);
    assert.match(headers["content-type"] ?? "", /text\/html/);
    assert.match(text, /Traveler not found/);
  });

  it("returns 404 for an unusable (fully sanitised-away) handle", async () => {
    _setTestServiceClient(makeFakeSc({ profile: null }) as any);
    const { status } = await getReq("/u/%2e%2e%2f");
    assert.equal(status, 404);
  });

  it("serves the generic card (no name/bio leak) for a private profile", async () => {
    _setTestServiceClient(makeFakeSc({
      profile: publicProfile({ is_private: true, passport_visibility: "private" }),
      privacyRows: [{ user_id: USER_ID, show_real_name: true, profile_visibility: "private" }],
    }) as any);

    const { status, text } = await getReq("/u/wanderer");
    assert.equal(status, 200, "private profiles must not 404 (that would leak account state)");
    assert.match(text, /og:title" content="Rumazi Passport"/, "generic title");
    assert.ok(!text.includes("Wan Derer"), "name must not leak");
    assert.ok(!text.includes("Chasing sunsets"), "bio must not leak");
    assert.match(text, /noindex/, "generic pages are noindex'd");
    assert.match(text, /\/api\/users\/_\/og-image\.png/, "username-less generic og-image");
  });
});

// ── E. entity catch-all ──────────────────────────────────────────────────────

const EID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

/** The generic card, asserted the same way everywhere it must appear. */
function assertGenericCard(status: number, text: string, secret?: string) {
  assert.equal(status, 200, "entity pages never 404 — that would leak existence");
  assert.match(text, /<meta property="og:title" content="Rumazi"\/>/, "generic og:title");
  assert.match(text, /noindex/, "generic cards are noindex'd");
  assert.match(text, /\/api\/users\/_\/og-image\.png/, "generic brand og:image");
  if (secret) assert.ok(!text.includes(secret), `must not leak: ${secret}`);
}

describe("E: entity share landing pages", () => {
  // ── public entities render their own title ────────────────────────────────

  it("renders a public post's content as the title and description", async () => {
    _setTestServiceClient(makeEntitySc({
      posts: [{
        id: EID, content: "Sunrise over Batad rice terraces.", author_id: USER_ID,
        visibility: "public", status: "active", post_status: "published", deleted_at: null,
      }],
    }) as any);

    const { status, headers, text } = await getReq(`/posts/${EID}`);
    assert.equal(status, 200);
    assert.match(headers["content-type"] ?? "", /text\/html/);
    assert.match(headers["cache-control"] ?? "", /max-age=300/);
    assert.match(text, /og:title" content="Sunrise over Batad rice terraces\. · Rumazi"/);
    assert.match(text, /og:description" content="Sunrise over Batad rice terraces\."/);
    assert.match(text, /<meta property="og:type" content="website"\/>/);
    assert.ok(!text.includes("noindex"), "a public entity page is indexable");
  });

  it("renders a public trip and points the button at the singular app route", async () => {
    _setTestServiceClient(makeEntitySc({
      trips: [{
        id: EID, title: "Luzon loop", visibility: "public", status: "planning",
        destination_city: "Manila", destination_country: "Philippines", show_destination_city: true,
      }],
    }) as any);

    const { status, text } = await getReq(`/trips/${EID}`);
    assert.equal(status, 200);
    assert.match(text, /og:title" content="Luzon loop · Rumazi"/);
    assert.match(text, /og:description" content="A trip to Manila, Philippines on Rumazi\."/);
    // Web path is plural (/trips/:id), the expo-router screen is app/trip/[id].
    assert.match(text, new RegExp(`href="travelbuddy://trip/${EID}"`), "deep link uses the app segment");
    assert.match(text, new RegExp(`og:url" content="http[^"]*/trips/${EID}"`), "og:url keeps the web segment");
  });

  it("keeps restricted event details out of previews while preserving the app link", async () => {
    for (const gate of [{ age_min: 18 }, { age_max: 30 }, { trust_score_min: "65.00" }, { verified_only: true }]) {
      _setTestServiceClient(makeEntitySc({
        events: [{ id: EID, title: "SECRET-EVENT", description: "SECRET-DESC", visibility: "public", state: "open", ...gate }],
      }) as any);
      const r = await getReq(`/event/${EID}`);
      assert.doesNotMatch(r.text, /SECRET-/);
      assert.match(r.text, /available to your account/);
      assert.ok(r.text.includes(`travelbuddy://event/${EID}`));
    }
  });

  it("renders a public event, place, memory and stamp", async () => {
    _setTestServiceClient(makeEntitySc({
      events: [{ id: EID, title: "Jazz Night", description: "Live sets until 2am.", visibility: "public", state: "open", city: "Lisbon", country: "PT" }],
    }) as any);
    let r = await getReq(`/event/${EID}`);
    assert.match(r.text, /og:title" content="Jazz Night · Rumazi"/);
    assert.match(r.text, /og:description" content="Live sets until 2am\."/);

    _setTestServiceClient(makeEntitySc({
      places: [{ id: EID, name: "Time Out Market", city: "Lisbon", country_code: "PT", status: "active", merged_into_place_id: null }],
    }) as any);
    r = await getReq(`/place/${EID}`);
    assert.match(r.text, /og:title" content="Time Out Market · Rumazi"/);
    assert.match(r.text, /og:description" content="Lisbon, PT — on Rumazi\."/);

    _setTestServiceClient(makeEntitySc({
      memories: [{ id: EID, title: "First night out", caption: "We got lost twice.", visibility: "public", state: "published", location_city: "Lisbon", location_country: "PT" }],
    }) as any);
    r = await getReq(`/memory/${EID}`);
    assert.match(r.text, /og:title" content="First night out · Rumazi"/);

    _setTestServiceClient(makeEntitySc({
      user_stamps: [{ id: EID, user_id: USER_ID, title_override: null, visibility: "public", is_revoked: false, city: "Lisbon", country: "PT", stamp_definition_id: "def-1" }],
      stamp_definitions: [{ id: "def-1", name: "Lisbon Explorer" }],
      profiles: [publicProfile()],
    }) as any);
    r = await getReq(`/stamp/${EID}`);
    assert.match(r.text, /og:title" content="Lisbon Explorer · Rumazi Passport"/, "falls back to the catalog name");
    assert.ok(r.text.includes(`/api/users/wanderer/og-image.png?stamp=${EID}`));
  });

  // ── private entities ──────────────────────────────────────────────────────

  it("does not reveal an owner handle or stamp art in a private passport link", async () => {
    _setTestServiceClient(makeEntitySc({
      profiles: [publicProfile({ is_private: true, passport_visibility: "private" })],
      user_stamps: [{ id: EID, user_id: USER_ID, visibility: "public", is_revoked: false, title_override: "Withheld stamp" }],
    }) as any);
    const { text } = await getReq(`/stamp/${EID}`);
    assert.doesNotMatch(text, /Withheld stamp|wanderer|og-image\.png\?stamp=/);
  });

  it("withholds the stamp title when its owner hides their collection", async () => {
    _setTestServiceClient(makeEntitySc({
      user_stamps: [{ id: EID, user_id: USER_ID, visibility: "public", is_revoked: false, title_override: "Withheld stamp" }],
      profile_privacy_settings: [{ user_id: USER_ID, show_stamps: false }],
    }) as any);
    assert.doesNotMatch((await getReq(`/stamp/${EID}`)).text, /Withheld stamp/);
  });

  it("withholds a stamp whose owner's passport is closed to visitors: banned, suspended, unreadable or private", async () => {
    const stamp = { id: EID, user_id: USER_ID, visibility: "public", is_revoked: false, title_override: "Withheld stamp" };
    const cases: [string, Record<string, unknown>, Record<string, unknown>[]][] = [
      ["deactivated", { account_status: "deactivated" }, []],
      ["banned", {}, [{ user_id: USER_ID, state: "banned", expires_at: null }]],
      ["suspended", {}, [{ user_id: USER_ID, state: "suspended", expires_at: null }]],
      ["private", { is_private: true }, []],
    ];
    for (const [why, profile, states] of cases) {
      _setTestServiceClient(makeEntitySc({
        user_stamps: [stamp], profiles: [{ id: USER_ID, account_status: "active", is_private: false, ...profile }], user_account_states: [...states],
      }) as any);
      const { status, text } = await getReq(`/stamp/${EID}`);
      assert.ok(!text.includes("Withheld stamp"), why);
      assertGenericCard(status, text);
    }
    for (const table of ["profiles", "user_account_states"]) {
      _setTestServiceClient(makeEntitySc({ user_stamps: [stamp] }, table) as any);
      assert.doesNotMatch((await getReq(`/stamp/${EID}`)).text, /Withheld stamp/, `${table} unreadable`);
    }
  });

  it("serves the generic card for a private post, trip, event, memory and stamp", async () => {
    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, author_id: USER_ID, content: "SECRET-POST", visibility: "private", status: "active", post_status: "published", deleted_at: null }],
    }) as any);
    let r = await getReq(`/posts/${EID}`);
    assertGenericCard(r.status, r.text, "SECRET-POST");

    _setTestServiceClient(makeEntitySc({
      trips: [{ id: EID, title: "SECRET-TRIP", visibility: "buddies", status: "planning", destination_city: "Manila", destination_country: "PH", show_destination_city: true }],
    }) as any);
    r = await getReq(`/trips/${EID}`);
    assertGenericCard(r.status, r.text, "SECRET-TRIP");

    _setTestServiceClient(makeEntitySc({
      events: [{ id: EID, title: "SECRET-EVENT", description: null, visibility: "invite_only", state: "open", city: null, country: null }],
    }) as any);
    r = await getReq(`/event/${EID}`);
    assertGenericCard(r.status, r.text, "SECRET-EVENT");

    _setTestServiceClient(makeEntitySc({
      memories: [{ id: EID, title: "SECRET-MEMORY", caption: null, visibility: "only_me", state: "published", location_city: null, location_country: null }],
    }) as any);
    r = await getReq(`/memory/${EID}`);
    assertGenericCard(r.status, r.text, "SECRET-MEMORY");

    _setTestServiceClient(makeEntitySc({
      user_stamps: [{ id: EID, title_override: "SECRET-STAMP", visibility: "friends_only", is_revoked: false, city: null, country: null, stamp_definition_id: null }],
    }) as any);
    r = await getReq(`/stamp/${EID}`);
    assertGenericCard(r.status, r.text, "SECRET-STAMP");
  });

  it("does not reveal a trip's destination when the owner hid it", async () => {
    _setTestServiceClient(makeEntitySc({
      trips: [{ id: EID, title: "Luzon loop", visibility: "public", status: "planning", destination_city: "Manila", destination_country: "Philippines", show_destination_city: false }],
    }) as any);
    const { status, text } = await getReq(`/trips/${EID}`);
    assert.equal(status, 200);
    assert.match(text, /og:title" content="Luzon loop · Rumazi"/, "the title is still public");
    assert.ok(!text.includes("Manila"), "show_destination_city=false must be honoured");
  });

  // ── deleted / withdrawn entities ──────────────────────────────────────────

  it("serves the generic card for deleted, cancelled, revoked and merged entities", async () => {
    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, author_id: USER_ID, content: "DELETED-POST", visibility: "public", status: "active", post_status: "published", deleted_at: "2026-01-01T00:00:00Z" }],
    }) as any);
    let r = await getReq(`/posts/${EID}`);
    assertGenericCard(r.status, r.text, "DELETED-POST");

    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, author_id: USER_ID, content: "REMOVED-POST", visibility: "public", status: "deleted", post_status: "published", deleted_at: null }],
    }) as any);
    r = await getReq(`/posts/${EID}`);
    assertGenericCard(r.status, r.text, "REMOVED-POST");

    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, author_id: USER_ID, content: "UNPUBLISHED-POST", visibility: "public", status: "active", post_status: "pending_delay", deleted_at: null }],
    }) as any);
    r = await getReq(`/posts/${EID}`);
    assertGenericCard(r.status, r.text, "UNPUBLISHED-POST");

    _setTestServiceClient(makeEntitySc({
      events: [{ id: EID, title: "CANCELLED-EVENT", description: null, visibility: "public", state: "cancelled", city: null, country: null }],
    }) as any);
    r = await getReq(`/event/${EID}`);
    assertGenericCard(r.status, r.text, "CANCELLED-EVENT");

    _setTestServiceClient(makeEntitySc({
      trips: [{ id: EID, title: "ARCHIVED-TRIP", visibility: "public", status: "archived", destination_city: null, destination_country: null, show_destination_city: true }],
    }) as any);
    r = await getReq(`/trips/${EID}`);
    assertGenericCard(r.status, r.text, "ARCHIVED-TRIP");

    _setTestServiceClient(makeEntitySc({
      memories: [{ id: EID, title: "DRAFT-MEMORY", caption: null, visibility: "public", state: "draft", location_city: null, location_country: null }],
    }) as any);
    r = await getReq(`/memory/${EID}`);
    assertGenericCard(r.status, r.text, "DRAFT-MEMORY");

    _setTestServiceClient(makeEntitySc({
      user_stamps: [{ id: EID, title_override: "REVOKED-STAMP", visibility: "public", is_revoked: true, city: null, country: null, stamp_definition_id: null }],
    }) as any);
    r = await getReq(`/stamp/${EID}`);
    assertGenericCard(r.status, r.text, "REVOKED-STAMP");

    _setTestServiceClient(makeEntitySc({
      places: [{ id: EID, name: "MERGED-PLACE", city: null, country_code: null, status: "duplicate", merged_into_place_id: "other" }],
    }) as any);
    r = await getReq(`/place/${EID}`);
    assertGenericCard(r.status, r.text, "MERGED-PLACE");
  });

  // ── unknown / malformed ids, and failure modes ────────────────────────────

  it("serves the generic card for an unknown id on every segment", async () => {
    _setTestServiceClient(makeEntitySc({}) as any);
    for (const seg of ["posts", "trips", "event", "place", "memory", "stamp", "gems", "buddy", "shared-moments", "plan"]) {
      const { status, text } = await getReq(`/${seg}/${EID}`);
      assertGenericCard(status, text);
    }
  });

  it("byte-identical output for unknown vs private, so existence cannot be probed", async () => {
    _setTestServiceClient(makeEntitySc({}) as any);
    const unknown = await getReq(`/posts/${EID}`);

    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, author_id: USER_ID, content: "SECRET", visibility: "private", status: "active", post_status: "published", deleted_at: null }],
    }) as any);
    const priv = await getReq(`/posts/${EID}`);

    assert.equal(unknown.status, priv.status);
    assert.equal(unknown.text, priv.text, "the two responses must be indistinguishable");
  });

  it("serves the generic card for a malformed id without touching the database", async () => {
    // throwOn: any from() call is a failure — a non-UUID must short-circuit first.
    _setTestServiceClient(makeEntitySc({}, "posts") as any);
    const { status, text } = await getReq("/posts/not-a-uuid");
    assertGenericCard(status, text);
  });

  it("serves the generic card, not a 500, when the lookup throws", async () => {
    _setTestServiceClient(makeEntitySc({}, "events") as any);
    const { status, text } = await getReq(`/event/${EID}`);
    assertGenericCard(status, text);
  });

  it("serves the generic card when the service client is unavailable", async () => {
    _setTestServiceClient(null as any);
    const { status, text } = await getReq(`/place/${EID}`);
    assertGenericCard(status, text);
  });

  it("HTML-escapes entity text pulled from user content", async () => {
    _setTestServiceClient(makeEntitySc({
      events: [{
        id: EID, title: `<script>alert(1)</script>`, description: `"><img src=x onerror=alert(2)>`,
        visibility: "public", state: "open", city: null, country: null,
      }],
    }) as any);
    const { status, text } = await getReq(`/event/${EID}`);
    assert.equal(status, 200);
    assert.ok(!text.includes("<script>alert(1)</script>"), "script tag must be escaped");
    assert.ok(!text.includes(`"><img src=x onerror=alert(2)>`), "attribute breakout must be escaped");
    assert.match(text, /&lt;script&gt;/);
  });

  it("leaves the profile pages' 404 behaviour alone", async () => {
    _setTestServiceClient(makeFakeSc({ profile: null }) as any);
    const { status } = await getReq("/u/ghost_handle");
    assert.equal(status, 404, "handles are an enumerable namespace — unchanged");
  });
});

// ── F. gems, buddy, shared-moments (14c) ─────────────────────────────────────

describe("F: hidden gem share pages", () => {
  const gem = (o: Record<string, any> = {}) => ({
    id: EID, name: "The stairwell bar", description: "Third floor, no sign.",
    city: "Lisbon", country: "PT", neighborhood: "Alfama",
    status: "active", visibility: "public", moderation_status: "approved",
    sensitivity_level: "public", merged_into: null, ...o,
  });

  it("renders a public, approved, non-protected gem", async () => {
    _setTestServiceClient(makeEntitySc({ hidden_gems: [gem()] }) as any);
    const { status, text } = await getReq(`/gems/${EID}`);
    assert.equal(status, 200);
    assert.match(text, /og:title" content="The stairwell bar · Rumazi"/);
    assert.match(text, /og:description" content="Third floor, no sign\."/);
    assert.match(text, new RegExp(`href="travelbuddy://gems/${EID}"`));
    assert.ok(!text.includes("noindex"));
  });

  it("withholds a protected gem — name and city must never leave the app", async () => {
    // HiddenGemPrivacyGuard is explicit that a protected gem's name and city
    // are not LLM/Telegraph safe; an anonymous OG card is no different.
    _setTestServiceClient(makeEntitySc({ hidden_gems: [gem({ sensitivity_level: "protected" })] }) as any);
    const { status, text } = await getReq(`/gems/${EID}`);
    assertGenericCard(status, text, "The stairwell bar");
    assert.ok(!text.includes("Alfama"), "neighbourhood must not leak either");
  });

  it("withholds private, unmoderated, inactive and merged gems", async () => {
    for (const o of [
      { visibility: "private" },
      { moderation_status: "pending" },
      { moderation_status: "rejected" },
      { status: "removed" },
      { merged_into: "other-gem" },
    ]) {
      _setTestServiceClient(makeEntitySc({ hidden_gems: [gem(o)] }) as any);
      const { status, text } = await getReq(`/gems/${EID}`);
      assertGenericCard(status, text, "The stairwell bar");
    }
  });

  it("withholds a gem whose submitter's account is closed or cannot be read, and keeps one nobody is named for", async () => {
    const gone = { id: USER_ID, account_status: "active" };
    for (const [profiles, states] of [
      [[{ ...gone, account_status: "deactivated" }], "deactivated"],
      [[{ ...gone, user_account_states: [{ state: "banned", expires_at: null, lifted_at: null }] }], "banned"],
      [[{ ...gone, user_account_states: [{ state: "suspended", expires_at: null, lifted_at: null }] }], "suspended"],
      [[{ ...gone, user_account_states: "not a list" }], "unreadable"],
    ] as const) {
      const sc = makeEntitySc({ hidden_gems: [gem({ submitted_by: USER_ID })], profiles: [...profiles] });
      _setTestServiceClient(sc as any);
      const { status, text } = await getReq(`/gems/${EID}`);
      assert.ok(!text.includes("The stairwell bar"), states);
      assertGenericCard(status, text, "The stairwell bar");
    }
    _setTestServiceClient(makeEntitySc({ hidden_gems: [gem({ submitted_by: USER_ID })] }, "profiles") as any);
    const unread = await getReq(`/gems/${EID}`);
    assertGenericCard(unread.status, unread.text, "The stairwell bar");
    for (const submitted_by of [USER_ID, null]) {
      _setTestServiceClient(makeEntitySc({ hidden_gems: [gem({ submitted_by })] }) as any);
      assert.match((await getReq(`/gems/${EID}`)).text, /og:title" content="The stairwell bar/, `submitted by ${submitted_by}`);
    }
  });

  it("generic card for an unknown gem id", async () => {
    _setTestServiceClient(makeEntitySc({}) as any);
    const { status, text } = await getReq(`/gems/${EID}`);
    assertGenericCard(status, text);
  });
});

describe("F: buddy profile share pages", () => {
  const BUDDY_USER = "99999999-8888-7777-6666-555555555555";
  const buddy = (o: Record<string, any> = {}) => ({
    id: EID, user_id: BUDDY_USER, display_name: "Ana Sousa",
    tagline: "Fado and food tours", bio: "Lisbon born.",
    city: "Lisbon", country: "PT",
    status: "active", admin_status: "active", risk_hold: false, ...o,
  });
  /** nameVisibleFor reads profile_privacy_settings. */
  const optedIn  = [{ user_id: BUDDY_USER, show_real_name: true }];
  const optedOut: any[] = [];
  const on = [{ flag: "rent_buddy_enabled", enabled: true }]; // Rent a Buddy

  it("renders an active buddy who opted in to showing their name", async () => {
    _setTestServiceClient(makeEntitySc({
      feature_flags: on, rent_buddy_profiles: [buddy()], profile_privacy_settings: optedIn,
    }) as any);
    const { status, text } = await getReq(`/buddy/${EID}`);
    assert.equal(status, 200);
    assert.match(text, /og:title" content="Ana Sousa · Rumazi Buddy"/);
    assert.match(text, /og:description" content="Fado and food tours"/);
    assert.match(text, new RegExp(`href="travelbuddy://buddy/${EID}"`));
  });

  it("while Rent a Buddy is switched off, or its switch cannot be read, the page names no Buddy", async () => {
    for (const [flags, unreadable] of [[[{ flag: "rent_buddy_enabled", enabled: false }]], [[]], [on, "feature_flags"]] as Array<[any[], string?]>) {
      _setTestServiceClient(makeEntitySc({ feature_flags: flags, rent_buddy_profiles: [buddy()], profile_privacy_settings: optedIn }, unreadable) as any);
      const { text } = await getReq(`/buddy/${EID}`);
      assert.doesNotMatch(text, /Ana Sousa|Fado and food tours|Lisbon/);
    }
  });

  it("falls back to the city when the buddy has not opted in", async () => {
    _setTestServiceClient(makeEntitySc({
      feature_flags: on, rent_buddy_profiles: [buddy()], profile_privacy_settings: optedOut,
    }) as any);
    const { status, text } = await getReq(`/buddy/${EID}`);
    assert.equal(status, 200);
    assert.match(text, /og:title" content="Lisbon, PT · Rumazi Buddy"/);
    assert.ok(!text.includes("Ana Sousa"), "real name must not leak without opt-in");
  });

  it("withholds a buddy held on any one of the three switches", async () => {
    for (const o of [
      { status: "paused" },
      { admin_status: "disabled" },
      { risk_hold: true },
    ]) {
      _setTestServiceClient(makeEntitySc({
        feature_flags: on, rent_buddy_profiles: [buddy(o)], profile_privacy_settings: optedIn,
      }) as any);
      const { status, text } = await getReq(`/buddy/${EID}`);
      assertGenericCard(status, text, "Ana Sousa");
    }
  });

  it("withholds a buddy whose account is closed or cannot be read", async () => {
    for (const profile of [
      { account_status: "deactivated" },
      { account_status: "active", user_account_states: [{ state: "banned", expires_at: null }] },
      { account_status: "active", user_account_states: [{ state: "suspended", expires_at: null }] },
      { account_status: "active", user_account_states: "not a list" },
    ]) {
      _setTestServiceClient(makeEntitySc({
        feature_flags: on, rent_buddy_profiles: [buddy()], profile_privacy_settings: optedIn, profiles: [{ id: BUDDY_USER, ...profile }],
      }) as any);
      const { status, text } = await getReq(`/buddy/${EID}`);
      assert.ok(!text.includes("Fado and food tours"), JSON.stringify(profile));
      assertGenericCard(status, text, "Ana Sousa");
    }
  });

  it("generic card for an unknown buddy id", async () => {
    _setTestServiceClient(makeEntitySc({}) as any);
    const { status, text } = await getReq(`/buddy/${EID}`);
    assertGenericCard(status, text);
  });
});

describe("F: shared moment share pages", () => {
  it("always renders the generic card — there is no public shared moment", async () => {
    // join_policy is only invite_only | approval_required, and every read in
    // routes/sharedMoments.ts requires an accepted membership row. An active
    // moment is still not public.
    _setTestServiceClient(makeEntitySc({
      shared_moments: [{
        id: EID, title: "Rooftop sunset", description: "Bring something.",
        join_policy: "invite_only", status: "active",
      }],
    }) as any);
    const { status, text } = await getReq(`/shared-moments/${EID}`);
    assertGenericCard(status, text, "Rooftop sunset");
  });

  it("still serves the page and the deep link instead of a 404", async () => {
    // The point of the route: a member following a shared link used to get
    // Express's 404. Now they get a way into the app.
    _setTestServiceClient(makeEntitySc({}) as any);
    const { status, text } = await getReq(`/shared-moments/${EID}`);
    assert.equal(status, 200);
    assert.match(text, new RegExp(`href="travelbuddy://shared-moments/${EID}"`));
    assert.match(text, /Open in Rumazi/);
  });

  it("makes no database call at all", async () => {
    // throwOn every table: resolve() is unconditionally null, so nothing is queried.
    _setTestServiceClient(makeEntitySc({}, "shared_moments") as any);
    const { status, text } = await getReq(`/shared-moments/${EID}`);
    assertGenericCard(status, text);
  });
});

// ── G. /plan/:id — a trip id, gated exactly like the trip (15e) ──────────────

describe("G: plan share pages", () => {
  const trip = (o: Record<string, any> = {}) => ({
    id: EID, title: "Luzon loop", visibility: "public", status: "planning",
    destination_city: "Manila", destination_country: "Philippines",
    show_destination_city: true, ...o,
  });

  it('renders "Plan for <trip>" for a public trip', async () => {
    _setTestServiceClient(makeEntitySc({ trips: [trip()] }) as any);
    const { status, text } = await getReq(`/plan/${EID}`);
    assert.equal(status, 200);
    assert.match(text, /og:title" content="Plan for Luzon loop · Rumazi"/);
    assert.match(text, /og:description" content="The day-by-day plan for Luzon loop on Rumazi\."/);
    assert.match(text, new RegExp(`href="travelbuddy://plan/${EID}"`));
    assert.ok(!text.includes("noindex"));
  });

  it("never prints the destination, even when the trip page would", async () => {
    // A plan link is the one most likely to travel past the crew it was for.
    _setTestServiceClient(makeEntitySc({ trips: [trip({ show_destination_city: true })] }) as any);
    const { text } = await getReq(`/plan/${EID}`);
    assert.ok(!text.includes("Manila"), "destination is not on the plan card");
  });

  it("uses the same gate as the trip segment", async () => {
    for (const o of [
      { visibility: "buddies" },
      { visibility: "private" },
      { status: "draft" },
      { status: "cancelled" },
      { status: "archived" },
    ]) {
      _setTestServiceClient(makeEntitySc({ trips: [trip(o)] }) as any);
      const { status, text } = await getReq(`/plan/${EID}`);
      assertGenericCard(status, text, "Luzon loop");
    }
  });

  it("agrees with /trips/:id on every gate input", async () => {
    // If these two ever diverge, one of them is leaking.
    for (const o of [{}, { visibility: "private" }, { status: "draft" }, { status: "archived" }]) {
      _setTestServiceClient(makeEntitySc({ trips: [trip(o)] }) as any);
      const planPublic = !(await getReq(`/plan/${EID}`)).text.includes("noindex");
      _setTestServiceClient(makeEntitySc({ trips: [trip(o)] }) as any);
      const tripPublic = !(await getReq(`/trips/${EID}`)).text.includes("noindex");
      assert.equal(planPublic, tripPublic, `gate mismatch for ${JSON.stringify(o)}`);
    }
  });

  it("generic card for an unknown trip id", async () => {
    _setTestServiceClient(makeEntitySc({}) as any);
    const { status, text } = await getReq(`/plan/${EID}`);
    assertGenericCard(status, text);
  });
});

// ── §10 on the Memory link preview (lane R recheck, 2026-10-07) ──────────────

describe("E: the Memory preview's place words take the §10 precision gate", () => {
  const MID = "11111111-2222-4333-8444-555555555555";
  const mem = (over: Record<string, any> = {}) =>
    ({ id: MID, title: "First night out", caption: null, visibility: "public", state: "published", location_city: "Lisbon", location_country: "PT", ...over });
  const gate = (enabled: boolean) => [{ flag: "memory_location_precision_enabled", enabled }];

  it("gate OFF: 'A memory from Lisbon, PT.' as before 2338 (intended case)", async () => {
    _setTestServiceClient(makeEntitySc({ memories: [mem()], feature_flags: gate(false) }) as any);
    const r = await getReq(`/memory/${MID}`);
    assert.match(r.text, /og:description" content="A memory from Lisbon, PT\."/);
  });

  it("gate ON, owner chose 'city': both words stay", async () => {
    _setTestServiceClient(makeEntitySc({ memories: [mem({ location_precision: "city" })], feature_flags: gate(true) }) as any);
    const r = await getReq(`/memory/${MID}`);
    assert.match(r.text, /og:description" content="A memory from Lisbon, PT\."/);
  });

  it("gate ON, owner chose 'country': the country only, never the city", async () => {
    _setTestServiceClient(makeEntitySc({ memories: [mem({ location_precision: "country" })], feature_flags: gate(true) }) as any);
    const r = await getReq(`/memory/${MID}`);
    assert.match(r.text, /og:description" content="A memory from PT\."/);
    assert.doesNotMatch(r.text, /Lisbon/);
  });

  it("gate ON, owner chose 'hidden', or the label is unreadable: no place at all", async () => {
    for (const label of ["hidden", null, "EXACT"]) {
      _setTestServiceClient(makeEntitySc({ memories: [mem({ location_precision: label })], feature_flags: gate(true) }) as any);
      const r = await getReq(`/memory/${MID}`);
      assert.match(r.text, /og:title" content="First night out · Rumazi"/);
      assert.doesNotMatch(r.text, /Lisbon|PT\./, `label ${JSON.stringify(label)}`);
    }
  });

  it("gate UNREADABLE (the flag read throws): no place at all — never read as 'off'", async () => {
    _setTestServiceClient(makeEntitySc({ memories: [mem()] }, "feature_flags") as any);
    const r = await getReq(`/memory/${MID}`);
    assert.match(r.text, /og:title" content="First night out · Rumazi"/);
    assert.match(r.text, /og:description" content="A memory on Rumazi\."/);
    assert.doesNotMatch(r.text, /Lisbon/);
  });
});

// The preview is a publication to everyone, so the owner's ceiling for `public` counts too (H33).
describe("E: the Memory preview's place words are never finer than the owner's `public` ceiling (H33)", () => {
  const MID = "11111111-2222-4333-8444-555555555556";
  const OWNER_ID = "99999999-2222-4333-8444-555555555555";
  const mem = () => ({ id: MID, owner_id: OWNER_ID, title: "First night out", caption: null, visibility: "public", state: "published", location_city: "Lisbon", location_country: "PT", location_precision: "exact" });
  const flags = (policies: boolean) => [{ flag: "memory_location_precision_enabled", enabled: true }, { flag: "memory_visibility_policies_enabled", enabled: policies }];
  const ceiling = (audience: string, rung: string) => [{ owner_id: OWNER_ID, audience, location_precision: rung }];
  const preview = async (tables: Record<string, any[]>, throwOn?: string) => {
    _setTestServiceClient(makeEntitySc({ memories: [mem()], ...tables }, throwOn) as any);
    return (await getReq(`/memory/${MID}`)).text;
  };

  it("a `public` ceiling of `country`: the country only, though the Memory's own rung is `exact`", async () => {
    const t = await preview({ feature_flags: flags(true), memory_visibility_policies: ceiling("public", "country") });
    assert.match(t, /og:description" content="A memory from PT\."/);
    assert.doesNotMatch(t, /Lisbon/);
  });

  it("a `public` ceiling of `hidden`, or a policy table that cannot be read: no place at all", async () => {
    for (const t of [
      await preview({ feature_flags: flags(true), memory_visibility_policies: ceiling("public", "hidden") }),
      await preview({ feature_flags: flags(true) }, "memory_visibility_policies"),
    ]) {
      assert.match(t, /og:title" content="First night out · Rumazi"/);
      assert.doesNotMatch(t, /Lisbon|PT\./);
    }
  });

  it("controls: no ceiling, a ceiling for another audience, and the switch off keep both words", async () => {
    for (const t of [
      await preview({ feature_flags: flags(true), memory_visibility_policies: [] }),
      await preview({ feature_flags: flags(true), memory_visibility_policies: ceiling("followers", "hidden") }),
      await preview({ feature_flags: flags(false), memory_visibility_policies: ceiling("public", "hidden") }),
    ]) assert.match(t, /og:description" content="A memory from Lisbon, PT\."/);
  });
});

// ── H. /invite/:token — the trip invite a trip owner shares ──────────────────

describe("H: trip invite landing page", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef01234567";

  it("serves the invite card with a deep link that carries the token", async () => {
    const { status, headers, text } = await getReq(`/invite/${TOKEN}`);
    assert.equal(status, 200);
    assert.match(headers["content-type"] ?? "", /text\/html/);
    assert.match(text, new RegExp(`href="travelbuddy://invite/${TOKEN}"`));
    assert.match(text, /Open in Rumazi/);
    assert.match(text, /TRIP INVITE/);
    assert.match(text, /og:title" content="You&#39;re invited to a trip · Rumazi"/);
  });

  it("never looks the token up, so it says nothing about the trip", async () => {
    let touched = false;
    _setTestServiceClient({ from: () => { touched = true; throw new Error("no lookup expected"); } } as any);
    const a = await getReq(`/invite/${TOKEN}`);
    const b = await getReq(`/invite/not-a-real-token`);
    assert.equal(touched, false);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    // Same card for a live token and a made-up one, apart from the token itself.
    assert.equal(a.text.split(TOKEN).join("T"), b.text.split("not-a-real-token").join("T"));
  });

  it("is noindex and not stored by shared caches (the token is a secret)", async () => {
    const { headers, text } = await getReq(`/invite/${TOKEN}`);
    assert.match(text, /<meta name="robots" content="noindex, nofollow"\/>/);
    assert.match(headers["cache-control"] ?? "", /no-store/);
    assert.doesNotMatch(headers["cache-control"] ?? "", /public/);
  });

  it("HTML-escapes a hostile token", async () => {
    const { status, text } = await getReq(`/invite/${encodeURIComponent('"><script>x</script>')}`);
    assert.equal(status, 200);
    assert.doesNotMatch(text, /<script>x<\/script>/);
  });
});

// ── I. stamp links open the app, and the button keeps what the link carried ──

describe("I: stamp app links", () => {
  it("keeps the two mobile platforms on the same Rumazi routes", async () => {
    const { expo } = JSON.parse(readFileSync(new URL("../../../../travel-buddy-standalone/app.json", import.meta.url), "utf8"));
    assert.deepEqual(expo.ios.associatedDomains, ["applinks:rumazi.com"]);
    const filters = expo.android.intentFilters.filter((f: any) => f.autoVerify);
    assert.equal(filters.length, 1);
    const data = filters[0].data;
    assert.deepEqual(data.map((d: any) => d.host).filter(Boolean), ["rumazi.com"]);
    assert.deepEqual(data.map((d: any) => d.scheme).filter(Boolean).sort(), ["http", "https"]);
    const routes = data.flatMap((d: any) => d.pathPrefix ? [d.pathPrefix + "*"] : d.path ? [d.path] : []);
    process.env.APPLE_APP_ID_PREFIX = "A1B2C3D4E5";
    const { text } = await getReq("/.well-known/apple-app-site-association");
    assert.deepEqual(routes, JSON.parse(text).applinks.details[0].paths);
  });
});

describe("I: the app button keeps the stamp id", () => {
  const STAMP = "0a1b2c3d-1111-4222-8333-444455556666";
  const open = async (query: string) => {
    _setTestServiceClient(makeFakeSc({ profile: publicProfile() }) as any);
    return getReq(`/u/wanderer${query}`);
  };

  it("carries a valid stamp id into the deep link and og:url", async () => {
    const { text } = await open(`?stamp=${STAMP}`);
    assert.ok(text.includes(`/api/users/wanderer/og-image.png?stamp=${STAMP}`));
    assert.match(text, new RegExp(`href="travelbuddy://passport/@wanderer\\?stamp=${STAMP}"`));
    assert.match(text, new RegExp(`og:url" content="http[^"]*/u/wanderer\\?stamp=${STAMP}"`));
  });

  it("ignores an absent, malformed or repeated stamp id", async () => {
    for (const query of ["", "?stamp=", "?stamp=first-flight", `?stamp=${STAMP}%22%3E%3Cb%3E`, `?stamp=${STAMP}&stamp=${STAMP}`]) {
      const { status, text } = await open(query);
      assert.equal(status, 200);
      assert.match(text, /href="travelbuddy:\/\/passport\/@wanderer"/, query);
      assert.doesNotMatch(text, /stamp=/, query);
    }
  });
});

describe("I: the app button keeps an event's share token", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef";
  const event = { id: EID, title: "Jazz Night", description: null, visibility: "public", state: "open", city: null, country: null };
  const open = async (path: string, rows: any[] = []) => {
    _setTestServiceClient(makeEntitySc({ events: rows }) as any);
    return getReq(path);
  };

  it("carries a valid token, is noindex and is never stored", async () => {
    for (const rows of [[], [event]]) {
      const { status, headers, text } = await open(`/event/${EID}?share=${TOKEN}`, rows);
      assert.equal(status, 200);
      assert.match(text, new RegExp(`href="travelbuddy://event/${EID}\\?share=${TOKEN}"`));
      assert.match(text, /noindex/);
      assert.equal(headers["cache-control"], "private, no-store");
    }
  });

  it("drops a malformed or repeated token and still does not store the page", async () => {
    for (const query of ["share=", "share=short", `share=${TOKEN}ff`, `share=${TOKEN}%22%3E`, `share=${TOKEN}&share=${TOKEN}`]) {
      const { headers, text } = await open(`/event/${EID}?${query}`);
      assert.match(text, new RegExp(`href="travelbuddy://event/${EID}"`), query);
      assert.doesNotMatch(text, /share=/, query);
      assert.equal(headers["cache-control"], "private, no-store", query);
    }
  });

  it("leaves a link without a token, and other entities, as they were", async () => {
    const plain = await open(`/event/${EID}`, [event]);
    assert.match(plain.text, new RegExp(`href="travelbuddy://event/${EID}"`));
    assert.match(plain.headers["cache-control"] ?? "", /max-age=300/);
    assert.ok(!plain.text.includes("noindex"));
    const trip = await open(`/trips/${EID}?share=${TOKEN}`);
    assert.ok(!trip.text.includes(TOKEN));
  });

  it("does not log the token when the lookup fails", async () => {
    _setTestServiceClient(makeEntitySc({}, "events") as any);
    logged.length = 0;
    const { status, text } = await getReq(`/event/${EID}?share=${TOKEN}`);
    assert.equal(status, 200);
    assert.ok(text.includes(TOKEN));
    assert.equal(logged.length, 1);
    assert.ok(!inspect(logged, { depth: 5 }).includes(TOKEN));
  });
});

describe("J: a trip at the app's own path", () => {
  const trip = {
    id: EID, title: "Luzon loop", visibility: "public", status: "planning",
    destination_city: "Manila", destination_country: "Philippines", show_destination_city: true,
  };

  it("is the same page as /trips/:id, whatever the trip lets others see", async () => {
    const rows: Record<string, any[]> = {
      "a public trip": [trip],
      "a public trip that keeps its place to itself": [{ ...trip, show_destination_city: false }],
      "for buddies": [{ ...trip, visibility: "buddies" }],
      "by invitation": [{ ...trip, visibility: "invite" }],
      "a private trip": [{ ...trip, visibility: "private" }],
      "a draft": [{ ...trip, status: "draft" }],
      "a cancelled trip": [{ ...trip, status: "cancelled" }],
      "an archived trip": [{ ...trip, status: "archived" }],
      "no such trip": [],
    };
    for (const [name, trips] of Object.entries(rows)) {
      _setTestServiceClient(makeEntitySc({ trips }) as any);
      const [page, own] = [await getReq(`/trips/${EID}`), await getReq(`/trip/${EID}`)];
      assert.equal(own.status, 200, name);
      assert.equal(own.text, page.text, name);
      for (const header of ["content-type", "cache-control"]) assert.equal(own.headers[header], page.headers[header], `${name}: ${header}`);
      assert.equal(own.text.includes("Luzon loop"), name.startsWith("a public trip"), name);
    }
  });

  it("opens the trip in the app and names /trips/:id as its address", async () => {
    _setTestServiceClient(makeEntitySc({ trips: [trip] }) as any);
    const { text } = await getReq(`/trip/${EID}`);
    assert.match(text, new RegExp(`href="travelbuddy://trip/${EID}"`));
    assert.match(text, new RegExp(`og:url" content="http[^"]*/trips/${EID}"`));
  });

  it("is the generic card for a malformed id and when the lookup fails", async () => {
    _setTestServiceClient(makeEntitySc({}, "trips") as any);
    for (const id of ["not-a-uuid", EID]) {
      const { status, text } = await getReq(`/trip/${id}`);
      assertGenericCard(status, text);
    }
  });
});

describe("K: an event Passport's link", () => {
  const TOKEN = `aB3_${"x".repeat(16)}-9`;
  it("opens the app with the token, without looking it up, and is neither indexed nor stored", async () => {
    let lookups = 0;
    _setTestServiceClient({ from() { lookups++; throw new Error("no lookup expected"); } } as any);
    const { status, headers, text } = await getReq(`/passport/event/${TOKEN}`);
    assert.equal(status, 200);
    assert.match(text, new RegExp(`href="travelbuddy://passport/event/${TOKEN}"`));
    assert.match(text, /noindex/);
    assert.equal(headers["cache-control"], "private, no-store");
    assert.equal(lookups, 0);
  });
  it("puts no markup from the token on the page", async () => {
    const { text } = await getReq(`/passport/event/${encodeURIComponent('"><script>x</script>')}`);
    assert.doesNotMatch(text, /<script>x/);
  });
});
