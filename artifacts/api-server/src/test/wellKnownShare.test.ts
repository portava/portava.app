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
import wellKnownShareRouter from "../routes/wellKnownShare.js"; import { en } from "../i18n/catalogs/en/index.js";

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
    assert.deepEqual(body.applinks.details[0].paths, ["/passport", "/passport/*", "/u", "/u/*", "/invite/*", "/stamp/*"]);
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
    process.env.ANDROID_CERT_SHA256 = "AA:BB:CC, DD:EE:FF";
    const { status, headers, text } = await getReq("/.well-known/assetlinks.json");
    assert.equal(status, 200);
    assert.match(headers["content-type"] ?? "", /application\/json/);
    const body = JSON.parse(text);
    assert.equal(body.length, 1);
    assert.deepEqual(body[0].relation, ["delegate_permission/common.handle_all_urls"]);
    assert.equal(body[0].target.package_name, "com.passporttravelbuddy.app");
    assert.deepEqual(body[0].target.sha256_cert_fingerprints, ["AA:BB:CC", "DD:EE:FF"]);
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

    assert.match(text, /<meta property="og:title" content="Wan Derer · Portava Passport"\/>/);
    assert.match(text, /<meta property="og:description" content="Chasing sunsets\."\/>/);
    assert.match(text, /og:image" content="[^"]*\/api\/users\/wanderer\/og-image\.png"/);
    assert.match(text, /href="travelbuddy:\/\/passport\/@wanderer"/, "deep-link button present");
    assert.match(text, /App Store or Google Play/, "store-fallback copy present");
  });

  it("shows @handle (not the real name) when the owner has not opted in", async () => {
    _setTestServiceClient(makeFakeSc({
      profile: publicProfile(),
      privacyRows: [], // no privacy row → show_real_name defaults to false
    }) as any);

    const { status, text } = await getReq("/u/wanderer");
    assert.equal(status, 200);
    assert.match(text, /og:title" content="@wanderer · Portava Passport"/);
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
    assert.match(text, /og:title" content="@wanderer · Portava Passport"/);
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
    assert.match(text, /og:title" content="Portava Passport"/, "generic title");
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
  assert.match(text, /<meta property="og:title" content="Portava"\/>/, "generic og:title");
  assert.match(text, /noindex/, "generic cards are noindex'd");
  assert.match(text, /\/api\/users\/_\/og-image\.png/, "generic brand og:image");
  if (secret) assert.ok(!text.includes(secret), `must not leak: ${secret}`);
}

describe("E: entity share landing pages", () => {
  // ── public entities render their own title ────────────────────────────────

  it("renders a public post's content as the title and description", async () => {
    _setTestServiceClient(makeEntitySc({
      posts: [{
        id: EID, content: "Sunrise over Batad rice terraces.",
        visibility: "public", status: "active", post_status: "published", deleted_at: null,
      }],
    }) as any);

    const { status, headers, text } = await getReq(`/posts/${EID}`);
    assert.equal(status, 200);
    assert.match(headers["content-type"] ?? "", /text\/html/);
    assert.match(headers["cache-control"] ?? "", /max-age=300/);
    assert.match(text, /og:title" content="Sunrise over Batad rice terraces\. · Portava"/);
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
    assert.match(text, /og:title" content="Luzon loop · Portava"/);
    assert.match(text, /og:description" content="A trip to Manila, Philippines on Portava\."/);
    // Web path is plural (/trips/:id), the expo-router screen is app/trip/[id].
    assert.match(text, new RegExp(`href="travelbuddy://trip/${EID}"`), "deep link uses the app segment");
    assert.match(text, new RegExp(`og:url" content="http[^"]*/trips/${EID}"`), "og:url keeps the web segment");
  });

  it("renders a public event, place, memory and stamp", async () => {
    _setTestServiceClient(makeEntitySc({
      events: [{ id: EID, title: "Jazz Night", description: "Live sets until 2am.", visibility: "public", state: "open", city: "Lisbon", country: "PT" }],
    }) as any);
    let r = await getReq(`/event/${EID}`);
    assert.match(r.text, /og:title" content="Jazz Night · Portava"/);
    assert.match(r.text, /og:description" content="Live sets until 2am\."/);

    _setTestServiceClient(makeEntitySc({
      places: [{ id: EID, name: "Time Out Market", city: "Lisbon", country_code: "PT", status: "active", merged_into_place_id: null }],
    }) as any);
    r = await getReq(`/place/${EID}`);
    assert.match(r.text, /og:title" content="Time Out Market · Portava"/);
    assert.match(r.text, /og:description" content="Lisbon, PT — on Portava\."/);

    _setTestServiceClient(makeEntitySc({
      memories: [{ id: EID, title: "First night out", caption: "We got lost twice.", visibility: "public", state: "published", location_city: "Lisbon", location_country: "PT" }],
    }) as any);
    r = await getReq(`/memory/${EID}`);
    assert.match(r.text, /og:title" content="First night out · Portava"/);

    _setTestServiceClient(makeEntitySc({
      user_stamps: [{ id: EID, user_id: USER_ID, title_override: null, visibility: "public", is_revoked: false, city: "Lisbon", country: "PT", stamp_definition_id: "def-1" }],
      stamp_definitions: [{ id: "def-1", name: "Lisbon Explorer" }],
    }) as any);
    r = await getReq(`/stamp/${EID}`);
    assert.match(r.text, /og:title" content="Lisbon Explorer · Portava Passport"/, "falls back to the catalog name");
  });

  // ── private entities ──────────────────────────────────────────────────────

  it("withholds the stamp title when its owner hides their collection", async () => {
    _setTestServiceClient(makeEntitySc({
      user_stamps: [{ id: EID, user_id: USER_ID, visibility: "public", is_revoked: false, title_override: "Withheld stamp" }],
      profile_privacy_settings: [{ user_id: USER_ID, show_stamps: false }],
    }) as any);
    assert.doesNotMatch((await getReq(`/stamp/${EID}`)).text, /Withheld stamp/);
  });

  it("serves the generic card for a private post, trip, event, memory and stamp", async () => {
    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, content: "SECRET-POST", visibility: "private", status: "active", post_status: "published", deleted_at: null }],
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
    assert.match(text, /og:title" content="Luzon loop · Portava"/, "the title is still public");
    assert.ok(!text.includes("Manila"), "show_destination_city=false must be honoured");
  });

  // ── deleted / withdrawn entities ──────────────────────────────────────────

  it("serves the generic card for deleted, cancelled, revoked and merged entities", async () => {
    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, content: "DELETED-POST", visibility: "public", status: "active", post_status: "published", deleted_at: "2026-01-01T00:00:00Z" }],
    }) as any);
    let r = await getReq(`/posts/${EID}`);
    assertGenericCard(r.status, r.text, "DELETED-POST");

    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, content: "REMOVED-POST", visibility: "public", status: "deleted", post_status: "published", deleted_at: null }],
    }) as any);
    r = await getReq(`/posts/${EID}`);
    assertGenericCard(r.status, r.text, "REMOVED-POST");

    _setTestServiceClient(makeEntitySc({
      posts: [{ id: EID, content: "UNPUBLISHED-POST", visibility: "public", status: "active", post_status: "pending_delay", deleted_at: null }],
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
      posts: [{ id: EID, content: "SECRET", visibility: "private", status: "active", post_status: "published", deleted_at: null }],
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
    assert.match(text, /og:title" content="The stairwell bar · Portava"/);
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

  it("renders an active buddy who opted in to showing their name", async () => {
    _setTestServiceClient(makeEntitySc({
      rent_buddy_profiles: [buddy()], profile_privacy_settings: optedIn,
    }) as any);
    const { status, text } = await getReq(`/buddy/${EID}`);
    assert.equal(status, 200);
    assert.match(text, /og:title" content="Ana Sousa · Portava Buddy"/);
    assert.match(text, /og:description" content="Fado and food tours"/);
    assert.match(text, new RegExp(`href="travelbuddy://buddy/${EID}"`));
  });

  it("falls back to the city when the buddy has not opted in", async () => {
    _setTestServiceClient(makeEntitySc({
      rent_buddy_profiles: [buddy()], profile_privacy_settings: optedOut,
    }) as any);
    const { status, text } = await getReq(`/buddy/${EID}`);
    assert.equal(status, 200);
    assert.match(text, /og:title" content="Lisbon, PT · Portava Buddy"/);
    assert.ok(!text.includes("Ana Sousa"), "real name must not leak without opt-in");
  });

  it("withholds a buddy held on any one of the three switches", async () => {
    for (const o of [
      { status: "paused" },
      { admin_status: "disabled" },
      { risk_hold: true },
    ]) {
      _setTestServiceClient(makeEntitySc({
        rent_buddy_profiles: [buddy(o)], profile_privacy_settings: optedIn,
      }) as any);
      const { status, text } = await getReq(`/buddy/${EID}`);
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
    assert.match(text, /Open in Portava/);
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
    assert.match(text, /og:title" content="Plan for Luzon loop · Portava"/);
    assert.match(text, /og:description" content="The day-by-day plan for Luzon loop on Portava\."/);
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
      assert.match(r.text, /og:title" content="First night out · Portava"/);
      assert.doesNotMatch(r.text, /Lisbon|PT\./, `label ${JSON.stringify(label)}`);
    }
  });

  it("gate UNREADABLE (the flag read throws): no place at all — never read as 'off'", async () => {
    _setTestServiceClient(makeEntitySc({ memories: [mem()] }, "feature_flags") as any);
    const r = await getReq(`/memory/${MID}`);
    assert.match(r.text, /og:title" content="First night out · Portava"/);
    assert.match(r.text, /og:description" content="A memory on Portava\."/);
    assert.doesNotMatch(r.text, /Lisbon/);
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
    assert.match(text, /Open in Portava/);
    assert.match(text, /TRIP INVITE/);
    assert.match(text, /og:title" content="You&#39;re invited to a trip · Portava"/);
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
  it("app.json lists the stamp path for Android beside the Apple paths", () => {
    const config = JSON.parse(readFileSync(new URL("../../../../travel-buddy-standalone/app.json", import.meta.url), "utf8"));
    const verified = config.expo.android.intentFilters.filter((f: any) => f.autoVerify).flatMap((f: any) => f.data);
    assert.deepEqual(verified.filter((d: any) => d.pathPrefix === "/stamp"),
      [{ scheme: "https", host: "rumazi.com", pathPrefix: "/stamp" }]);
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

// ── K. the language of the visitor ───────────────────────────────────────────

describe("K: the pages speak the language the visitor's browser or chat app asks for", () => {
  const getIn = (language: string, path: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    http.get(new URL(path, base), { headers: { "accept-language": language } }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (part) => { text += part; }).on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    }).on("error", reject);
  });
  /** Title and description as a chat shows them, and the small line on the page. */
  const shown = (text: string) => [/og:title" content="([^"]*)"/, /og:description" content="([^"]*)"/, /class="kicker">([^<]*)</].map((part) => part.exec(text)?.[1]);

  const place = { visibility: "public", city: "Da Nang", country: "VN" };
  // Nothing here has a text of its own, so the page has to say what it is.
  const things = {
    posts: [{ id: EID, content: null, visibility: "public", status: "active", post_status: "published", deleted_at: null }],
    trips: [{ id: EID, title: null, visibility: "public", status: "planning", destination_city: "Da Nang", destination_country: "VN", show_destination_city: true }],
    events: [{ id: EID, title: null, description: null, state: "open", ...place }],
    places: [{ id: EID, name: null, city: "Da Nang", country_code: "VN", status: "active", merged_into_place_id: null }],
    memories: [{ id: EID, title: null, caption: null, visibility: "public", state: "published", location_city: "Da Nang", location_country: "VN" }],
    user_stamps: [{ id: EID, user_id: USER_ID, title_override: null, is_revoked: false, stamp_definition_id: null, visibility: "public", city: null, country: null }],
    hidden_gems: [{ id: EID, name: null, description: null, neighborhood: null, status: "active", moderation_status: "approved", sensitivity_level: "public", merged_into: null, ...place }],
    rent_buddy_profiles: [{ id: EID, user_id: null, display_name: null, tagline: null, bio: null, city: null, country: null, status: "active", admin_status: "active", risk_hold: false }],
  };
  const SEGMENTS = ["posts", "trips", "plan", "event", "place", "memory", "stamp", "gems", "buddy", "shared-moments"];

  it("for every kind of link", async () => {
    _setTestServiceClient(makeEntitySc(things) as any);
    const vietnamese = Object.fromEntries(await Promise.all(SEGMENTS.map(async (segment) => [segment, shown((await getIn("vi-VN,vi;q=0.9,en;q=0.8", `/${segment}/${EID}`)).text)])));
    assert.deepEqual(vietnamese, {
      posts: ["Bài viết · Portava", "Một bài viết trên Portava.", "PORTAVA · BÀI VIẾT"],
      trips: ["Chuyến đi · Portava", "Chuyến đi đến Da Nang, Việt Nam trên Portava.", "PORTAVA · CHUYẾN ĐI"],
      plan: ["Kế hoạch chuyến đi · Portava", "Kế hoạch của một chuyến đi trên Portava.", "PORTAVA · KẾ HOẠCH"],
      event: ["Sự kiện · Portava", "Một sự kiện ở Da Nang, Việt Nam trên Portava.", "PORTAVA · SỰ KIỆN"],
      place: ["Địa điểm · Portava", "Da Nang, Việt Nam — trên Portava.", "PORTAVA · ĐỊA ĐIỂM"],
      memory: ["Kỷ niệm · Portava", "Một kỷ niệm từ Da Nang, Việt Nam.", "PORTAVA · KỶ NIỆM"],
      stamp: ["Con dấu · Hộ chiếu Portava", "Một con dấu hộ chiếu nhận được trên Portava.", "PORTAVA · CON DẤU"],
      gems: ["Viên ngọc ẩn · Portava", "Một viên ngọc ẩn ở Da Nang, Việt Nam, trên Portava.", "PORTAVA · VIÊN NGỌC ẨN"],
      buddy: ["Bạn đồng hành · Bạn đồng hành Portava", "Một bạn đồng hành địa phương trên Portava.", "PORTAVA · BẠN ĐỒNG HÀNH"],
      "shared-moments": ["Portava", "Mở liên kết này trong Portava để xem. Chuyến đi, con dấu, sự kiện và bưu thiếp của du khách khắp thế giới.", "PORTAVA"],
    });
  });

  it("with nothing of ours left in English, from right to left in Arabic, and a cache that keeps the languages apart", async () => {
    _setTestServiceClient(makeEntitySc({ ...things, profiles: [publicProfile({ bio: null })] }) as any);
    // Every run of English words that stands between two values.
    const english = Object.values(en.sharePages).flatMap((text) => (typeof text === "string" ? text : text.other).split(/\{\w+\}/)).filter((piece) => /[a-z]{3} (.* )?[a-z]{2}/i.test(piece));
    assert.ok(english.length > 40);
    for (const [language, direction] of [["vi", "ltr"], ["ar", "rtl"]] as const) {
      for (const path of [...SEGMENTS.map((segment) => `/${segment}/${EID}`), "/u/wanderer", "/u/nobody_here", "/invite/some-token"]) {
        const { headers, text } = await getIn(language, path);
        assert.match(text, new RegExp(`<html lang="${language}" dir="${direction}">`), path);
        assert.match(headers["vary"] ?? "", /Accept-Language/i, path);
        const words = text.replace(/<style>[\s\S]*<\/style>/, "").replace(/\u2068|\u2069/g, "");
        for (const piece of english) assert.ok(!words.includes(piece.replace(/&/g, "&amp;").replace(/'/g, "&#39;")), `${language} ${path}: ${piece}`);
      }
    }
  });

  it("for a passport, one that nobody has, and an invitation", async () => {
    _setTestServiceClient(makeFakeSc({ profile: publicProfile({ bio: null }), privacyRows: [] }) as any);
    const passport = await getIn("ar", "/u/wanderer");
    assert.deepEqual(shown(passport.text), ["\u2068@wanderer\u2069 · جواز سفر Portava", "إليك جواز سفر \u2068@wanderer\u2069 على Portava.", "PORTAVA · جواز السفر"]);
    assert.match(passport.text, />الفتح في Portava<\/a>/);
    const missing = await getIn("vi", "/u/nobody_here");
    assert.equal(missing.status, 404);
    assert.match(missing.text, /<title>Không tìm thấy · Portava<\/title>[\s\S]*<h1>Không tìm thấy du khách này<\/h1>/);
    const invite = await getIn("vi", "/invite/some-token");
    assert.deepEqual(shown(invite.text), ["Bạn được mời tham gia một chuyến đi · Portava", "Mở lời mời này trong Portava để xem chuyến đi và tham gia.", "PORTAVA · LỜI MỜI THAM GIA CHUYẾN ĐI"]);
    assert.equal((await getIn("de-DE,de;q=0.9", "/invite/some-token")).text, (await getReq("/invite/some-token")).text);
  });

  it("and name a country and a stamp of ours in it, but nothing a person has written", async () => {
    const def = { id: "def-1", slug: "first_trip_created", name: "First Step" };
    const stamp = { ...things.user_stamps[0], source_type: "gps", stamp_definition_id: def.id };
    const of = async (language: string, path: string, over: object) => { _setTestServiceClient(makeEntitySc({ ...things, stamp_definitions: [def], user_stamps: [stamp], ...over }) as any); return shown((await getIn(language, `/${path}/${EID}`)).text).slice(0, 2); };
    const event = { events: [{ ...things.events[0], country: "Vietnam" }] };
    assert.deepEqual(await of("en", "event", event), ["Event · Portava", "An event in Da Nang, Vietnam on Portava."]);
    assert.deepEqual(await of("vi", "event", event), ["Sự kiện · Portava", "Một sự kiện ở Da Nang, Việt Nam trên Portava."]);
    // The city stands first for a reader who starts at the right, though its letters are Latin.
    assert.deepEqual(await of("ar", "event", event), ["فعالية · Portava", "فعالية في \u2068\u200F\u2068Da Nang\u2069، \u2068فيتنام\u2069\u2069 على Portava."]);
    assert.equal((await of("vi", "trips", { trips: [{ ...things.trips[0], destination_city: null, destination_country: "Vietnam" }] }))[1], "Chuyến đi đến Việt Nam trên Portava.");
    assert.equal((await of("en", "stamp", {}))[0], "First Step · Portava Passport");
    assert.equal((await of("vi", "stamp", {}))[0], "Bước đầu tiên · Hộ chiếu Portava");
    assert.equal((await of("ar", "stamp", {}))[0], "\u2068الخطوة الأولى\u2069 · جواز سفر Portava");
    assert.equal((await of("vi", "stamp", { user_stamps: [{ ...stamp, title_override: "First Step" }] }))[0], "First Step · Hộ chiếu Portava");
  });

  it("with a picture in the same language, and texts of people in the direction of their own letters", async () => {
    _setTestServiceClient(makeEntitySc({ ...things, profiles: [publicProfile()] }) as any);
    for (const path of ["/u/wanderer", `/posts/${EID}`, "/invite/some-token"]) {
      const pictures = async (language: string) => [...(await getIn(language, path)).text.matchAll(/(?:og|twitter):image" content="([^"]*)"/g)].map(([, url]) => url);
      const [plain] = await pictures("en");
      assert.match(plain!, /\/og-image\.png$/);
      assert.deepEqual(await pictures("vi"), [`${plain}?lang=vi`, `${plain}?lang=vi`]);
      assert.deepEqual(await pictures("ar"), [`${plain}?lang=ar`, `${plain}?lang=ar`]);
      assert.deepEqual([await pictures("ko"), await pictures("zh"), await pictures("pt-PT"), await pictures("ja"), await pictures("th")], ["ko", "zh", "pt", "ja", "th"].map((lang) => [`${plain}?lang=${lang}`, `${plain}?lang=${lang}`]));
    }
    assert.match((await getIn("ar", "/u/wanderer")).text, /h1,p\{unicode-bidi:plaintext\}/);
  });

  it("and are as careful as the English ones with markup and with what is not public", async () => {
    const evil = '<img src=x onerror="steal()">';
    const own = { ...publicProfile({ bio: evil, display_name: evil }) };
    const loud = Object.fromEntries(Object.entries(things).map(([table, [row]]) => [table, [{
      ...row, ...Object.fromEntries(["content", "title", "description", "name", "caption", "title_override", "tagline"].filter((column) => column in row!).map((column) => [column, evil])),
    }]]));
    // One at a time, whatever makes a thing not public. The destination of a trip can be hidden alone.
    const hidden: [string, string, object][] = [
      ["posts", "posts", { visibility: "followers" }], ["posts", "posts", { deleted_at: "2026-01-01" }], ["trips", "trips", { visibility: "private" }], ["trips", "trips", { status: "draft" }], ["plan", "trips", { visibility: "private" }],
      ["event", "events", { visibility: "invite_only" }], ["event", "events", { state: "cancelled" }], ["place", "places", { status: "merged" }], ["memory", "memories", { visibility: "private" }], ["stamp", "user_stamps", { visibility: "private" }],
      ["stamp", "user_stamps", { is_revoked: true }], ["gems", "hidden_gems", { sensitivity_level: "protected" }], ["buddy", "rent_buddy_profiles", { risk_hold: true }],
    ];
    for (const language of ["vi", "ar", "ko", "zh", "es", "pt", "fr", "ja", "th"]) {
      _setTestServiceClient(makeEntitySc({ ...loud, profiles: [own], profile_privacy_settings: [{ user_id: USER_ID, show_real_name: true }] }) as any);
      for (const path of [...SEGMENTS.map((segment) => `/${segment}/${EID}`), "/u/wanderer"]) {
        const { text } = await getIn(language, path);
        assert.ok(!text.includes("<img"), `${language} ${path}`);
        if (!path.startsWith("/shared-moments") && !path.startsWith("/buddy")) assert.ok(text.includes("&lt;img src=x onerror=&quot;"), `${language} ${path}: shows the text`);
      }
      const generic = shown((await getIn(language, `/shared-moments/${EID}`)).text);
      for (const [segment, table, over] of hidden) {
        _setTestServiceClient(makeEntitySc({ ...things, [table]: [{ ...(things as Record<string, object[]>)[table]![0], ...over }] }) as any);
        const { text } = await getIn(language, `/${segment}/${EID}`);
        assert.deepEqual(shown(text), generic, `${language} ${segment} ${JSON.stringify(over)}`);
        assert.match(text, /noindex/);
      }
      _setTestServiceClient(makeEntitySc({ ...things, trips: [{ ...things.trips[0], show_destination_city: false }] }) as any);
      assert.doesNotMatch((await getIn(language, `/trips/${EID}`)).text, /Da Nang|VN|Vi[eệê]t ?[Nn]am|Vietnã|فيتنام|베트남|越南|ベトナム|เวียดนาม/);
      _setTestServiceClient(makeFakeSc({ profile: publicProfile({ display_name: "Secret Name", bio: "Secret bio", passport_visibility: "private", is_private: true }) }) as any);
      assert.doesNotMatch((await getIn(language, "/u/wanderer")).text, /Secret/);
    }
  });
});
