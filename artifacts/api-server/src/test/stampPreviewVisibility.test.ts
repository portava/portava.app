/**
 * Stamp share-link preview visibility tests
 *
 * Covers GET /users/:username/stamps/:stampId/preview and the ?stamp=<id>
 * variant of GET /users/:username/og-image.png. Share links
 * (/u/<username>?stamp=<id>) are rendered for anonymous crawlers, so a stamp
 * preview must only be served when the owner's profile is publicly visible
 * AND the stamp is public, non-revoked, and owned by that user. Everything
 * else must 404 (JSON endpoint) or fall back to the passport/generic card
 * (og-image) so link previews never leak private or revoked stamps.
 *
 * Run: node --import tsx/esm --test src/test/stampPreviewVisibility.test.ts
 */
import { describe, it, before, after } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import http, { createServer } from "node:http";
import express from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { publicPrints, shareableShowcase } from "../services/passport/publicPrints.js";
import passportRouter from "../routes/passport.js";
import stampsRouter from "../routes/stamps.js";

const ALICE = "bb000000-0000-4000-a000-000000000002"; // public profile
const BOB   = "cc000000-0000-4000-a000-000000000003"; // private profile
const CARL  = "dd000000-0000-4000-a000-000000000004"; // deactivated account
const DANA  = "ee000000-0000-4000-a000-000000000005"; // second public profile

// Stamp IDs (all valid UUIDs)
const STAMP_PUBLIC       = "11111111-1111-4111-a111-111111111111"; // Alice, public, active
const STAMP_FRIENDS_ONLY = "22222222-2222-4222-a222-222222222222"; // Alice, friends_only
const STAMP_PRIVATE      = "33333333-3333-4333-a333-333333333333"; // Alice, private
const STAMP_REVOKED      = "44444444-4444-4444-a444-444444444444"; // Alice, public but revoked
const STAMP_OF_DANA      = "55555555-5555-4555-a555-555555555555"; // Dana's public stamp
const STAMP_OF_BOB       = "66666666-6666-4666-a666-666666666666"; // Bob's public stamp (private profile)
const STAMP_OF_CARL      = "88888888-8888-4888-a888-888888888888"; // Carl's public stamp (he asked for deletion)
const STAMP_MISSING     = "77777777-7777-4777-a777-777777777777"; // does not exist

// ── Request helpers ───────────────────────────────────────────────────────────

function getRaw(
  server: ReturnType<typeof createServer>,
  path: string,
): Promise<{ status: number; contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as import("net").AddressInfo;
    const r = http.request(
      { hostname: "127.0.0.1", port: addr.port, path, method: "GET" },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            contentType: String(res.headers["content-type"] ?? ""),
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    r.on("error", reject);
    r.end();
  });
}

async function getJson(server: ReturnType<typeof createServer>, path: string) {
  const r = await getRaw(server, path);
  let json: any = null;
  try { json = JSON.parse(r.body.toString("utf-8")); } catch { /* non-JSON */ }
  return { status: r.status, json };
}

// ── Fake Supabase service client ──────────────────────────────────────────────

type FakeState = Record<string, any[]>;

function makeClient(state: FakeState) {
  return {
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "no token" } }),
    },
    from: (table: string) => {
      const filters: Array<(r: any) => boolean> = [];
      let _head = false;
      let _count: string | null = null;

      // "profiles" answers only the columns that were asked for, as the database does.
      let profileCols: string[] | null = null;

      function rows() {
        const r = (state[table] ?? []).filter((row) => filters.every((f) => f(row)));
        return table === "profiles" && profileCols
          ? r.map((row) => Object.fromEntries(profileCols!.filter((c) => c in row).map((c) => [c, row[c]])))
          : r;
      }

      const builder: any = {
        select(cols?: string, opts?: any) {
          if (table === "profiles" && typeof cols === "string" && cols !== "*") profileCols = cols.split(",").map((c) => c.trim());
          if (opts?.count) _count = opts.count;
          if (opts?.head) _head = true;
          return builder;
        },
        not(col: string, op: string, val: unknown) {
          assert.equal(op, "is"); assert.equal(val, null);
          filters.push(r => r[col] != null);
          return builder;
        },
        neq(col: string, val: any) { filters.push((r) => r[col] !== val); return builder; },
        eq(col: string, val: any) { filters.push((r) => r[col] === val); return builder; },
        in(col: string, vals: any[]) { filters.push((r) => vals.includes(r[col])); return builder; },
        or() { return builder; },
        limit() { return builder; },
        order() { return builder; },
        maybeSingle() {
          const r = rows();
          return Promise.resolve({ data: r[0] ?? null, error: null });
        },
        single() {
          const r = rows();
          return Promise.resolve(
            r.length
              ? { data: r[0], error: null }
              : { data: null, error: { message: "no rows", code: "PGRST116" } },
          );
        },
        then(resolve: any, reject?: any) {
          if (_head && _count) {
            return Promise.resolve({ data: null, count: rows().length, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: rows(), error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

const stampDef = { name: "Tokyo Wanderer", stamp_type: "city", universal_artwork_url: null, slug: "city_explorer" };

const baseState: FakeState = {
  profiles: [
    {
      id: ALICE, handle: "alice_public", username: "alice_public",
      display_name: "Alice Explorer", name: "Alice",
      avatar_url: null,
      is_private: false, passport_visibility: "public", account_status: "active",
    },
    {
      id: BOB, handle: "bob_private", username: "bob_private",
      display_name: "Bob Secret", name: "Bob",
      avatar_url: null,
      is_private: true, passport_visibility: "private", account_status: "active",
    },
    {
      id: CARL, handle: "carl_gone", username: "carl_gone",
      display_name: "Carl Gone", name: "Carl",
      avatar_url: null,
      is_private: false, passport_visibility: "public", account_status: "deactivated",
    },
    {
      id: DANA, handle: "dana_public", username: "dana_public",
      display_name: "Dana Roamer", name: "Dana",
      avatar_url: null,
      is_private: false, passport_visibility: "public", account_status: "active",
    },
  ],
  blocks: [],
  user_follows: [],
  user_account_states: [],
  profile_privacy_settings: [],
  user_friendships: [],
  trips: [{ id: "t1", owner_id: ALICE }],
  stamps: [{ id: "s1", user_id: ALICE, locked: false }],
  user_stamps: [
    {
      id: STAMP_PUBLIC, user_id: ALICE, city: "Tokyo", country: "Japan",
      earned_at: "2026-05-01T00:00:00Z", title_override: null,
      visibility: "public", is_revoked: false, stamp_definitions: stampDef,
    },
    {
      id: STAMP_FRIENDS_ONLY, user_id: ALICE, city: "Paris", country: "France",
      earned_at: "2026-05-02T00:00:00Z", title_override: null,
      visibility: "friends_only", is_revoked: false, stamp_definitions: stampDef,
    },
    {
      id: STAMP_PRIVATE, user_id: ALICE, city: "Lima", country: "Peru",
      earned_at: "2026-05-03T00:00:00Z", title_override: null,
      visibility: "private", is_revoked: false, stamp_definitions: stampDef,
    },
    {
      id: STAMP_REVOKED, user_id: ALICE, city: "Rome", country: "Italy",
      earned_at: "2026-05-04T00:00:00Z", title_override: null,
      visibility: "public", is_revoked: true, stamp_definitions: stampDef,
    },
    {
      id: STAMP_OF_DANA, user_id: DANA, city: "Oslo", country: "Norway",
      earned_at: "2026-05-05T00:00:00Z", title_override: null,
      visibility: "public", is_revoked: false, stamp_definitions: stampDef,
    },
    {
      id: STAMP_OF_BOB, user_id: BOB, city: "Cairo", country: "Egypt",
      earned_at: "2026-05-06T00:00:00Z", title_override: null,
      visibility: "public", is_revoked: false, stamp_definitions: stampDef,
    },
    {
      id: STAMP_OF_CARL, user_id: CARL, city: "Quito", country: "Ecuador",
      earned_at: "2026-05-07T00:00:00Z", title_override: null,
      visibility: "public", is_revoked: false, stamp_definitions: stampDef,
    },
  ],
};

// H4, wave 5 (stampPresenceView.ts): the preview names a stamp's place only for
// a presence stamp whose own source's evidence holds. These are GPS-postcard
// city stamps, so each names its post and the eligible postcard is staged. HEAD
// selected neither the slug nor the source and read no postcard: premise-neutral.
baseState.user_stamps = baseState.user_stamps.map((r) => ({ ...r, source_type: "posts", source_id: `post-${r.id}` }));
baseState.passport_postcards = baseState.user_stamps.map((r) => ({ user_id: r.user_id, post_id: `post-${r.id}`, stamp_eligible: true, stamp_revoked: false }));

// ── Test server ───────────────────────────────────────────────────────────────

let server: ReturnType<typeof createServer>;

before(async () => {
  const app = express();
  app.use((req: any, _res, next) => {
    req.log = { info() {}, warn() {}, error() {} };
    next();
  });
  const client = makeClient(JSON.parse(JSON.stringify(baseState)));
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  app.use("/", passportRouter);
  app.use("/", express.json(), stampsRouter);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});

after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  _setTestClient(null as any, false);
  _setTestServiceClient(null as any);
});

// ── JSON preview endpoint ─────────────────────────────────────────────────────

describe("GET /users/:username/stamps/:stampId/preview", () => {
  it("public profile + public stamp → 200 stamp card", async () => {
    const r = await getJson(server, `/users/alice_public/stamps/${STAMP_PUBLIC}/preview`);
    assert.equal(r.status, 200);
    assert.equal(r.json.label, "Tokyo Wanderer");
    assert.equal(r.json.city, "Tokyo");
    assert.equal(r.json.country, "Japan");
    assert.equal(r.json.ownerUsername, "alice_public");
  });

  it("withdrawal also hides an individually public preview", async () => {
    const hidden = makeClient({ ...baseState, profile_privacy_settings: [{ user_id: ALICE, show_stamps: false }] });
    _setTestServiceClient(hidden as any);
    _setTestClient(hidden as any, true);
    try {
      assert.equal((await getJson(server, `/users/alice_public/stamps/${STAMP_PUBLIC}/preview`)).status, 404);
    } finally {
      const restored = makeClient(baseState);
      _setTestServiceClient(restored as any);
      _setTestClient(restored as any, true);
    }
  });

  it("friends_only stamp → 404", async () => {
    const r = await getJson(server, `/users/alice_public/stamps/${STAMP_FRIENDS_ONLY}/preview`);
    assert.equal(r.status, 404);
  });

  it("private stamp → 404", async () => {
    const r = await getJson(server, `/users/alice_public/stamps/${STAMP_PRIVATE}/preview`);
    assert.equal(r.status, 404);
  });

  it("revoked stamp → 404", async () => {
    const r = await getJson(server, `/users/alice_public/stamps/${STAMP_REVOKED}/preview`);
    assert.equal(r.status, 404);
  });

  it("stamp owned by a different user → 404 (no cross-user probing)", async () => {
    const r = await getJson(server, `/users/alice_public/stamps/${STAMP_OF_DANA}/preview`);
    assert.equal(r.status, 404);
  });

  it("public stamp on a PRIVATE profile → 404 (profile visibility wins)", async () => {
    const r = await getJson(server, `/users/bob_private/stamps/${STAMP_OF_BOB}/preview`);
    assert.equal(r.status, 404);
  });

  it("unavailable (deactivated) account → 404, for another person's stamp and for their own (roadmap 291)", async () => {
    // The state stands on the profile alone, as after a request for deletion.
    for (const stamp of [STAMP_PUBLIC, STAMP_OF_CARL]) {
      const r = await getJson(server, `/users/carl_gone/stamps/${stamp}/preview`);
      assert.equal(r.status, 404, JSON.stringify(r.json));
    }
  });

  it("unknown user → 404", async () => {
    const r = await getJson(server, `/users/nobody_here/stamps/${STAMP_PUBLIC}/preview`);
    assert.equal(r.status, 404);
  });

  it("missing stamp id → 404", async () => {
    const r = await getJson(server, `/users/alice_public/stamps/${STAMP_MISSING}/preview`);
    assert.equal(r.status, 404);
  });

  it("malformed (non-UUID) stamp id → 404", async () => {
    const r = await getJson(server, "/users/alice_public/stamps/not-a-uuid/preview");
    assert.equal(r.status, 404);
  });
});

// ── og-image ?stamp= variant ──────────────────────────────────────────────────

describe("GET /users/:username/og-image.png?stamp=<id>", () => {
  let passportPng: Buffer; // Alice's plain passport card (no stamp param)
  let genericPng: Buffer;  // generic branded card (unknown user)
  let stampPng: Buffer;    // Alice's public stamp card

  before(async () => {
    passportPng = (await getRaw(server, "/users/alice_public/og-image.png")).body;
    genericPng = (await getRaw(server, "/users/does_not_exist_xyz/og-image.png")).body;
  });

  it("public stamp → 200 PNG distinct from the passport card", async () => {
    const r = await getRaw(server, `/users/alice_public/og-image.png?stamp=${STAMP_PUBLIC}`);
    assert.equal(r.status, 200);
    assert.match(r.contentType, /^image\/png/);
    assert.ok(!r.body.equals(passportPng), "stamp variant should render a stamp card, not the passport card");
    assert.ok(!r.body.equals(genericPng), "stamp variant should not be the generic card");
    stampPng = r.body;
  });

  it("friends_only stamp → falls back to the passport card (no stamp leak)", async () => {
    const r = await getRaw(server, `/users/alice_public/og-image.png?stamp=${STAMP_FRIENDS_ONLY}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(passportPng), "must be byte-identical to the passport card");
  });

  it("private stamp → falls back to the passport card", async () => {
    const r = await getRaw(server, `/users/alice_public/og-image.png?stamp=${STAMP_PRIVATE}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(passportPng));
  });

  it("revoked stamp → falls back to the passport card", async () => {
    const r = await getRaw(server, `/users/alice_public/og-image.png?stamp=${STAMP_REVOKED}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(passportPng));
  });

  it("stamp owned by another user → falls back to the passport card", async () => {
    const r = await getRaw(server, `/users/alice_public/og-image.png?stamp=${STAMP_OF_DANA}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(passportPng));
  });

  it("valid public stamp but PRIVATE profile → generic card (no stamp, no profile leak)", async () => {
    const r = await getRaw(server, `/users/bob_private/og-image.png?stamp=${STAMP_OF_BOB}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(genericPng), "private profile must yield the generic card even with a valid stamp id");
    assert.ok(!r.body.equals(stampPng));
  });

  it("unavailable (deactivated) account + stamp param → generic card", async () => {
    const r = await getRaw(server, `/users/carl_gone/og-image.png?stamp=${STAMP_PUBLIC}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(genericPng));
  });

  it("unknown user + stamp param → generic card", async () => {
    const r = await getRaw(server, `/users/ghost_user/og-image.png?stamp=${STAMP_PUBLIC}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(genericPng));
  });

  it("malformed stamp id → falls back to the passport card (never 500)", async () => {
    const r = await getRaw(server, "/users/alice_public/og-image.png?stamp=<script>");
    assert.equal(r.status, 200);
    assert.ok(r.body.equals(passportPng));
  });

  it("personalized stamp render must not be cached forever (no immutable cache leak window)", async () => {
    // The stamp card is public data, but assert cache-control is bounded.
    const addr = server.address() as import("net").AddressInfo;
    const resp = await fetch(`http://127.0.0.1:${addr.port}/users/alice_public/og-image.png?stamp=${STAMP_PUBLIC}`);
    const cc = resp.headers.get("cache-control") ?? "";
    assert.ok(!/immutable/.test(cc), "stamp preview must not be immutable-cached");
  });
});

describe("personalized stamps", () => {
  it("keeps the award readable and refuses edits before the style migration is available", async () => {
    const state: FakeState = JSON.parse(JSON.stringify(baseState));
    state.feature_flags = [{ flag: "stamp_system_v2_enabled", enabled: true }];
    const base = makeClient(state);
    const calls: string[] = [];
    let code = "PGRST202";
    const client = {
      ...base,
      from: (name: string) => name === "passport_stamp_styles"
        ? { select: () => ({ in: async () => ({ data: null, error: { code: "42P01" } }) }) }
        : base.from(name),
      auth: { getUser: async () => ({ data: { user: { id: ALICE } }, error: null }) },
      rpc: async (name: string) => {
        calls.push(name);
        return { data: null, error: { code, message: "internal schema detail" } };
      },
    };
    const addr = server.address() as import("net").AddressInfo;
    const url = `http://127.0.0.1:${addr.port}/stamps/${STAMP_PUBLIC}`;
    const headers = { "content-type": "application/json", authorization: "Bearer style-test" };
    _setTestClient(client, true);
    _setTestServiceClient(client as unknown as SupabaseClient);
    try {
      const read = await fetch(url, { headers });
      assert.equal(read.status, 200);
      const body = await read.json() as { stamp: Record<string, unknown> };
      assert.equal(body.stamp.userId, ALICE);
      assert.ok(!("styleVersion" in body.stamp));
      assert.ok(!("personalStyle" in body.stamp));
      for (code of ["PGRST202", "42883", "42501"]) {
        const response = await fetch(url + "/style", {
          method: "PATCH", headers, body: JSON.stringify({ personalStyle: null, expectedVersion: 0 }),
        });
        if (code === "42501") assert.equal(response.status, 500);
        else {
          assert.equal(response.status, 503);
          assert.deepEqual(await response.json(), {
            error: "feature_not_available", message: "Stamp editing is temporarily unavailable.",
          });
        }
      }
      assert.deepEqual(calls, Array(3).fill("save_passport_stamp_style"));
      assert.deepEqual(state.user_stamps, baseState.user_stamps);
    } finally {
      const restored = makeClient(baseState);
      _setTestServiceClient(restored as unknown as SupabaseClient);
      _setTestClient(restored, true);
    }
  });

  it("saves with the owner account, reads on a second device and shows only the public design on share links", async () => {
    const state: FakeState = JSON.parse(JSON.stringify(baseState));
    state.feature_flags = [{ flag: "stamp_system_v2_enabled", enabled: true }];
    const saved: any[] = state.passport_stamp_styles = [];
    const client = {
      ...makeClient(state),
      auth: { getUser: async () => ({ data: { user: { id: ALICE } }, error: null }) },
      rpc: async (name: string, args: any) => {
        assert.equal(name, "save_passport_stamp_style");
        assert.equal(args.p_owner_id, ALICE);
        assert.equal(args.p_user_stamp_id, STAMP_PUBLIC);
        if (args.p_expected_revision !== (saved[0]?.revision ?? 0)) return { data: 0 };
        saved[0] = { user_stamp_id: STAMP_PUBLIC, style: args.p_style, revision: args.p_expected_revision + 1 };
        return { data: saved[0].revision };
      },
    };
    const addr = server.address() as import("net").AddressInfo;
    const call = (id: string, body?: object) => fetch(`http://127.0.0.1:${addr.port}/stamps/${id}` + (body ? "/style" : ""), {
      method: body ? "PATCH" : "GET",
      headers: { "content-type": "application/json", authorization: "Bearer style-test" },
      body: body && JSON.stringify(body),
    });
    const personalStyle = { light: "day", activity: "camera", district: "Shibuya" };
    const patch = { personalStyle, expectedVersion: 0 };
    const preview = `/users/alice_public/stamps/${STAMP_PUBLIC}/preview`;
    const card = `/users/alice_public/og-image.png?stamp=${STAMP_PUBLIC}`;
    _setTestClient(client, true);
    _setTestServiceClient(client as any);
    try {
      const print = preview.replace('/preview', '/print.png?v=1');
      const before = (await getRaw(server, card)).body;
      const denied = await call(STAMP_OF_DANA, patch);
      assert.equal(denied.status, 404, await denied.text());
      assert.equal((await call(STAMP_REVOKED, patch)).status, 404);
      assert.equal((await call(STAMP_PUBLIC, { ...patch, city: "Rome" })).status, 400);
      assert.equal((await call(STAMP_PUBLIC, { ...patch, personalStyle: { ...personalStyle, district: "<svg>" } })).status, 400);
      const write = await call(STAMP_PUBLIC, patch);
      assert.equal(write.status, 200);
      assert.deepEqual(await write.json(), { id: STAMP_PUBLIC, personalStyle, styleVersion: 1 });
      const response = await call(STAMP_PUBLIC);
      assert.equal(response.status, 200);
      const body: unknown = await response.json();
      assert.ok(body && typeof body === "object" && "stamp" in body);
      const read = body.stamp;
      assert.ok(read && typeof read === "object" && "userId" in read && "styleVersion" in read && "personalStyle" in read);
      assert.equal(read.userId, ALICE);
      assert.equal(read.styleVersion, 1);
      assert.deepEqual(read.personalStyle, personalStyle);
      assert.equal((await call(STAMP_PUBLIC, patch)).status, 409);
      const publicCard = (await getJson(server, preview)).json;
      assert.equal((await getRaw(server, print)).contentType,'image/png');
      assert.equal((await getRaw(server, print.replace('v=1','v=0'))).status,404);
      assert.match(publicCard.artworkUrl, /^data:image\/png;base64,iVBOR/);
      assert.ok(!("styleVersion" in publicCard));
      const after = await getRaw(server, card);
      assert.equal(after.contentType, "image/png");
      assert.ok(!after.body.equals(before));
      state.user_stamps.find(row => row.id === STAMP_PUBLIC).visibility = "private";
      assert.equal((await getJson(server, preview)).status, 404);
      state.user_stamps.find(row => row.id === STAMP_PUBLIC).visibility = "public";
      state.passport_postcards = [];
      assert.equal((await call(STAMP_PUBLIC, { personalStyle: null, expectedVersion: 1 })).status, 404);
      assert.equal((await getJson(server, preview)).status, 404);
      state.passport_postcards = baseState.passport_postcards;
      assert.equal((await call(STAMP_PUBLIC, { personalStyle: null, expectedVersion: 1 })).status, 200);
      assert.match((await getJson(server, preview)).json.artworkUrl, /^data:image\/png;base64,/);
      assert.equal((await getRaw(server, print)).status, 404);
    } finally {
      const restored = makeClient(baseState);
      _setTestServiceClient(restored as any);
      _setTestClient(restored as any, true);
    }
  });
});

it("shares only three public city illustrations in owner order without leaking private fields", async () => {
  const sc = makeClient(baseState);
  const card = { user_id: ALICE, city: 'Tokyo', country: 'JP', visibility: 'public', is_revoked: false,
    display_on_passport: true, presenceClaimHolds: true, front: {personalStyle:{district:'Shibuya'},styleVersion:2} };
  const data = [card, {...card,visibility:'private'}, {...card,is_revoked:true}, {...card,user_id:DANA},
    {...card,presenceClaimHolds:false}, {...card,city:'Paris'}, {...card,city:'Kyoto'}, {...card,city:'Osaka'}, {...card,display_on_passport:false}];
  const records = new Map(data.map((v,i)=>[String(i),v]));
  const order = ['1','2','3','4','8','5','0','6','7'].map(user_stamp_id=>({user_stamp_id}));
  const result = await shareableShowcase(sc,ALICE,'alice_public',order,records);
  assert.deepEqual(result.map(p=>p.city), ['Paris','Tokyo','Kyoto']);
  assert.deepEqual(result[1], {city:'Tokyo',country:'JP',personalStyle:{district:'Shibuya'}});
  assert.deepEqual(await shareableShowcase(sc,ALICE,'other',order,records), []);
  records.set('0',{...card,user_id:BOB});
  assert.deepEqual(await shareableShowcase(sc,BOB,baseState.profiles.find(p=>p.id===BOB).username,order,records), []);
});

it("prints the same featured award on a public web card and removes it when hidden", async () => {
  const state: FakeState = JSON.parse(JSON.stringify(baseState));
  state.feature_flags = [{ flag: "stamp_showcase_enabled", enabled: true }];
  state.user_stamp_showcase = [{user_id:ALICE,user_stamp_id:STAMP_PUBLIC,rank:0}];
  const award = state.user_stamps.find(r=>r.id===STAMP_PUBLIC);
  award.display_on_passport = false;
  const client = makeClient(state);
  _setTestServiceClient(client as any);
  try {
    const cover = async () => (await getRaw(server, "/users/alice_public/og-image.png")).body;
    const blank = await cover();
    award.display_on_passport = true;
    const illustrated = await cover();
    assert.ok(!blank.equals(illustrated));
    state.passport_stamp_styles = [{user_stamp_id:STAMP_PUBLIC, revision:1,
      style:{light:"sunset",district:"Asakusa",activity:"garden",inscription:"Our trip"}}];
    assert.ok(!illustrated.equals(await cover()));
    award.visibility = "private";
    assert.ok(blank.equals(await cover()));
    award.visibility = "public";
    state.passport_postcards = [];
    assert.ok(blank.equals(await cover()));
  } finally { _setTestServiceClient(makeClient(baseState) as any); }
});

describe("the personal design of a stamp on everything that is shared by a link", () => {
  const district = "Shibuya", print = `/users/alice_public/stamps/${STAMP_PUBLIC}/print.png`;
  const closings: [string, (state: FakeState, owner: any) => void][] = [
    ["a private passport", (_s, owner) => { owner.passport_visibility = "private"; }],
    ["a passport for followers", (_s, owner) => { owner.passport_visibility = "followers_only"; }],
    ["a passport for friends", (_s, owner) => { owner.passport_visibility = "friends_only"; }],
    ["a private account", (_s, owner) => { owner.is_private = true; }],
  ];
  for (const [name, close] of closings) it(`leaves it out for ${name}, although the profile is public`, async () => {
    const state: FakeState = JSON.parse(JSON.stringify(baseState));
    state.feature_flags = [{ flag: "stamp_showcase_enabled", enabled: true }];
    state.user_stamp_showcase = [{ user_id: ALICE, user_stamp_id: STAMP_PUBLIC, rank: 0 }];
    state.profile_privacy_settings = [{ user_id: ALICE, profile_visibility: "public", show_stamps: true }];
    const wear = (style: object | null) => { state.passport_stamp_styles = style ? [{ user_stamp_id: STAMP_PUBLIC, style, revision: 1 }] : []; };
    state.user_stamps.find((r) => r.id === STAMP_PUBLIC).display_on_passport = true;
    const owner = state.profiles.find((p) => p.id === ALICE), open = { ...owner };
    const client = makeClient(state);
    _setTestServiceClient(client as any); _setTestClient(client as any, true);
    /** Every way a picture or a name of the design gets out without a sign-in, and what the owner may put on a postcard. */
    const shown = async () => {
      const revision = state.passport_stamp_styles.length, pinned = await getRaw(server, `${print}?v=${revision}`);
      return {
        preview: (await getJson(server, `/users/alice_public/stamps/${STAMP_PUBLIC}/preview`)).json.artworkUrl,
        card: (await getRaw(server, `/users/alice_public/og-image.png?stamp=${STAMP_PUBLIC}`)).body.toString("base64"),
        passportCard: (await getRaw(server, "/users/alice_public/og-image.png")).body.toString("base64"),
        pinned: pinned.status === 200 ? pinned.body.toString("base64") : pinned.status,
        offered: (await publicPrints(client, ALICE)).map((p) => p.name).join(),
        oneOffered: (await publicPrints(client, ALICE, STAMP_PUBLIC)).map((p) => p.name).join(),
      };
    };
    try {
      wear(null); const plain = await shown();
      wear({ light: "day", activity: "camera", district }); const designed = await shown();
      for (const way of Object.keys(plain) as (keyof typeof plain)[]) assert.notEqual(designed[way], plain[way], `CONTROL: the design is in "${way}" while the passport is open`);
      assert.match(designed.offered, /Shibuya/);
      close(state, owner);
      assert.deepEqual(await shown(), { ...plain, pinned: 404, offered: "", oneOffered: "" });
      // Opened again, the same pinned address on an old postcard answers again.
      Object.assign(owner, open);
      assert.deepEqual(await shown(), designed);
    } finally { const r = makeClient(baseState); _setTestServiceClient(r as any); _setTestClient(r as any, true); }
  });

  it("has no other reader: whoever shows a stamp to somebody else asks for the design by the rule", () => {
    const src = new URL("../", import.meta.url), readers: string[] = [];
    for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
      if (!/\.[mc]?[jt]s$/.test(file) || file.startsWith("test/") || file.startsWith("scripts/")) continue;
      const text = readFileSync(new URL(file, src), "utf8");
      if (/\breadStampStyles\(|from\(["'`]passport_stamp_styles/.test(text)) readers.push(file);
    }
    // stamps.ts: the owner's own collection, GET /stamps/me/unified.
    assert.deepEqual(readers.sort(), ["routes/stamps.ts", "services/passport/stampStyles.ts"]);
    assert.equal(readFileSync(new URL("routes/stamps.ts", src), "utf8").match(/\breadStampStyles\(/g)?.length, 1);
  });
});
