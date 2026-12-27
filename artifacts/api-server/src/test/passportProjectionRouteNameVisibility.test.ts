/**
 * GET /api/passport/:userId/projection — the ANONYMOUS-facing consumer of the
 * Passport projection aggregate, tested end-to-end through the real router.
 *
 * This is the most exposed instance of the live `show_real_name` leak: the
 * route resolves the viewer with `getOptionalViewerId`, which returns null for
 * a caller with no Authorization header, and then served that caller the
 * owner's real/display name regardless of
 * `profile_privacy_settings.show_real_name`.
 *
 * Every case carries a POSITIVE CONTROL (a user with `show_real_name: true`
 * whose name IS returned over the same wire, from the same fixture), so a fix
 * that hid every name always would fail here rather than pass vacuously.
 *
 * Run: node --import tsx/esm --test src/test/passportProjectionRouteNameVisibility.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http, { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import passportRouter from "../routes/passport.js";
import { buildConsumerProjection } from "../services/passport/PassportConsumerProjections.js";

const HIDDEN = "aa000000-0000-4000-a000-0000000000a1"; // show_real_name = false
const SHOWN = "bb000000-0000-4000-a000-0000000000b1"; // show_real_name = true
const HIDDEN_TOK = "tok-hidden";

const HIDDEN_NAME = "Bob Traveler";
const SHOWN_NAME = "Alice Visible";

// ── HTTP helper ───────────────────────────────────────────────────────────────

function req(
  server: ReturnType<typeof createServer>,
  path: string,
  token?: string | null,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as import("net").AddressInfo;
    const headers: Record<string, string> = {};
    if (token) headers["authorization"] = `Bearer ${token}`;
    const r = http.request(
      { hostname: "127.0.0.1", port: addr.port, path, method: "GET", headers },
      (res: any) => {
        let raw = "";
        res.on("data", (c: any) => (raw += c));
        res.on("end", () => {
          let parsed: any;
          try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    r.on("error", reject);
    r.end();
  });
}

// ── Fake Supabase ─────────────────────────────────────────────────────────────

function profileRow(id: string, handle: string, name: string) {
  return {
    id, handle, username: handle, display_name: name, name,
    avatar_url: "https://cdn.example.com/a.jpg", cover_photo_url: null,
    verified: false, verified_at: null, verification_level: null,
    home_city: "Hanoi", home_country: "Vietnam", current_city: "Hanoi",
    is_official: false, is_private: false, passport_visibility: "public",
    show_profile_picture_publicly: true,
    interests: [], availability_tags: [], spoken_languages: [],
    travel_pace: null, planning_style: null, budget_style: null,
    travel_group_style: [], open_to_meet: false,
    buddy_verified_at: null, created_at: "2023-01-01",
    account_status: "active",
  };
}

/**
 * The two profiles are IDENTICAL apart from id/handle/name — the only thing
 * that can make one name visible and the other not is the privacy row.
 */
function makeState() {
  return {
    profiles: [
      profileRow(HIDDEN, "bobt", HIDDEN_NAME),
      profileRow(SHOWN, "alicev", SHOWN_NAME),
    ],
    profile_privacy_settings: [
      { user_id: HIDDEN, show_real_name: false },
      { user_id: SHOWN, show_real_name: true },
    ],
  } as Record<string, any[]>;
}

function makeClient(state: Record<string, any[]>) {
  return {
    auth: {
      getUser: async (tok: string) =>
        tok === HIDDEN_TOK
          ? { data: { user: { id: HIDDEN } }, error: null }
          : { data: { user: null }, error: { message: "bad token" } },
    },
    from(table: string) {
      const filters: Array<(r: any) => boolean> = [];
      let limitN: number | null = null;
      // Column projection for `profiles`: without it, dropping a column from a
      // route's SELECT string would go unnoticed because the mock would keep
      // returning the whole fixture row.
      let cols: string[] | null = null;

      function rows(): any[] {
        let r = (state[table] ?? []).filter((row) => filters.every((f) => f(row)));
        if (table === "profiles" && cols) {
          r = r.map((row) => Object.fromEntries(cols!.filter((c) => c in row).map((c) => [c, row[c]])));
        }
        if (limitN !== null) r = r.slice(0, limitN);
        return r;
      }

      const b: any = {
        select(c?: string) {
          if (table === "profiles" && typeof c === "string" && c !== "*") {
            cols = c.split(",").map((s) => s.trim());
          }
          return b;
        },
        eq(col: string, val: any) { filters.push((r) => r[col] === val); return b; },
        neq(col: string, val: any) { filters.push((r) => r[col] !== val); return b; },
        in(col: string, vals: any[]) { filters.push((r) => Array.isArray(vals) && vals.includes(r[col])); return b; },
        is(col: string, val: any) { filters.push((r) => (val === null ? r[col] == null : r[col] === val)); return b; },
        gt(col: string, val: any) { filters.push((r) => r[col] > val); return b; },
        lt(col: string, val: any) { filters.push((r) => r[col] < val); return b; },
        gte(col: string, val: any) { filters.push((r) => r[col] >= val); return b; },
        lte(col: string, val: any) { filters.push((r) => r[col] <= val); return b; },
        not() { return b; },
        or() { return b; },
        order() { return b; },
        range() { return b; },
        limit(n: number) { limitN = n; return b; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        single: async () => {
          const r = rows();
          return r.length ? { data: r[0], error: null } : { data: null, error: { message: "no rows", code: "PGRST116" } };
        },
        then(onF: any, onR: any) {
          const r = rows();
          return Promise.resolve({ data: r, error: null, count: r.length }).then(onF, onR);
        },
        insert: async () => ({ data: null, error: null }),
        update: async () => ({ data: null, error: null }),
        upsert: async () => ({ data: null, error: null }),
        delete: async () => ({ data: null, error: null }),
      };
      return b;
    },
  };
}

// ── Server ────────────────────────────────────────────────────────────────────

let server: ReturnType<typeof createServer>;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((r: any, _res, next) => {
    r.log = { info() {}, warn() {}, error() {}, debug() {} };
    next();
  });
  const client = makeClient(makeState());
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  app.use("/api", passportRouter);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});

after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  _setTestClient(null as any, false);
  _setTestServiceClient(null as any);
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("GET /api/passport/:userId/projection — anonymous caller", () => {
  it("does not return the real name of a user who opted out", async () => {
    const r = await req(server, `/api/passport/${HIDDEN}/projection`);
    assert.equal(r.status, 200);
    assert.ok(r.body?.projection, "projection returned");
    assert.equal(
      r.body.projection.identity.name,
      null,
      "LIVE LEAK: an anonymous caller must not receive an opted-out real name",
    );
    // The rule is name-only — the rest of the identity block is unaffected.
    assert.equal(r.body.projection.identity.handle, "bobt");
    assert.equal(r.body.projection.identity.userId, HIDDEN);
  });

  it("POSITIVE CONTROL: does return the real name of a user who opted in", async () => {
    const r = await req(server, `/api/passport/${SHOWN}/projection`);
    assert.equal(r.status, 200);
    assert.equal(
      r.body.projection.identity.name,
      SHOWN_NAME,
      "an opted-in name must still be served — the fix is not 'hide every name'",
    );
  });

  it("honors the rule when the user is addressed by @handle too", async () => {
    const hidden = await req(server, `/api/passport/@bobt/projection`);
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.projection.identity.name, null);

    // POSITIVE CONTROL on the same resolution path.
    const shown = await req(server, `/api/passport/@alicev/projection`);
    assert.equal(shown.status, 200);
    assert.equal(shown.body.projection.identity.name, SHOWN_NAME);
  });
});

describe("GET /api/passport/:userId/projection across a block", () => {
  const read = async (blocks: Array<{ blocker_id: string; blocked_id: string }>) => {
    const state = makeState();
    state.profiles.forEach((p) => { p.cover_photo_url = "https://cdn.example.com/cover.jpg"; });
    state.blocks = blocks;
    _setTestClient(makeClient(state) as any, true); _setTestServiceClient(makeClient(state) as any);
    try { return await req(server, `/api/passport/${SHOWN}/projection`, HIDDEN_TOK); }
    finally { const plain = makeClient(makeState()); _setTestClient(plain as any, true); _setTestServiceClient(plain as any); }
  };
  const theyBlocked = { blocker_id: SHOWN, blocked_id: HIDDEN }, iBlocked = { blocker_id: HIDDEN, blocked_id: SHOWN };
  const said = (r: { body: any }) => { const i = r.body.projection.identity; return [i.userId, i.name, i.handle, Boolean(i.avatarUrl), Boolean(i.coverUrl)]; };

  it("CONTROL: without a block the reader sees name, handle, photo and cover", async () => {
    const r = await read([]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.projection.restricted, undefined);
    assert.deepEqual(said(r), [SHOWN, SHOWN_NAME, "alicev", true, true]);
  });

  for (const [who, blocks] of [["whoever was blocked", [theyBlocked]], ["both, after each blocked the other", [theyBlocked, iBlocked]]] as const) {
    it(`${who}: the card says that it is not available, without name, handle, photo or cover`, async () => {
      const r = await read([...blocks]);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(r.body.projection.restricted);
      assert.deepEqual(said(r), [SHOWN, null, null, false, false]);
      assert.doesNotMatch(JSON.stringify(r.body), /alice|cdn\.example/i);
    });
  }

  it("the one who made the block still sees whom they blocked", async () => {
    const r = await read([iBlocked]);
    assert.equal(r.body.projection.restricted?.reason, "blocked");
    assert.deepEqual(said(r), [SHOWN, SHOWN_NAME, "alicev", true, true]);
  });
});

describe("a deactivated, deleted or banned account: GET /api/passport/:userId/projection and the header of a chat", () => {
  type Block = { blocker_id: string; blocked_id: string };
  const theyBlocked: Block = { blocker_id: SHOWN, blocked_id: HIDDEN }, iBlocked: Block = { blocker_id: HIDDEN, blocked_id: SHOWN };
  function client(state: string | null, blocks: Block[] | "unreadable", expires: string | null = null) {
    const rows = makeState();
    rows.profiles.forEach((p) => { p.cover_photo_url = "https://cdn.example.com/cover.jpg"; });
    rows.user_account_states = state ? [{ user_id: SHOWN, state, expires_at: expires }] : [];
    rows.blocks = blocks === "unreadable" ? [] : blocks;
    const real = makeClient(rows), failed = { data: null, error: { message: "timeout", code: "57014" } };
    const broken: any = { select: () => broken, eq: () => broken, or: () => broken, limit: () => broken, then: (ok: any, no: any) => Promise.resolve(failed).then(ok, no) };
    return blocks === "unreadable" ? { ...real, from: (table: string) => (table === "blocks" ? broken : real.from(table)) } : real;
  }
  async function card(sc: any, token: string | null = HIDDEN_TOK) {
    _setTestClient(sc, true); _setTestServiceClient(sc);
    try { return await req(server, `/api/passport/${SHOWN}/projection`, token); }
    finally { const plain = makeClient(makeState()); _setTestClient(plain as any, true); _setTestServiceClient(plain as any); }
  }
  const header = async (sc: any) => { const h = (await buildConsumerProjection(sc, "telegraph", SHOWN, HIDDEN))!; return [h.restricted?.reason, h.identity.name, h.identity.handle, Boolean(h.identity.avatarUrl)]; };
  const PERSON = /alice|cdn\.example/i;

  for (const state of ["deactivated", "deleted", "banned"]) {
    for (const [what, blocks] of [["they blocked the reader", [theyBlocked]], ["the reader blocked them", [iBlocked]], ["the blocks cannot be read", "unreadable"], ["there is no block", []]] as const) {
      it(`${state}, ${what}: the passport says only that the account is not available`, async () => {
        const r = await card(client(state, blocks as any));
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.projection.restricted.reason, "account_unavailable");
        assert.doesNotMatch(JSON.stringify(r.body), PERSON);
      });
      it(`${state}, ${what}: the header of the chat ${blocks.length === 0 ? "keeps the name" : "names nobody"}`, async () => {
        assert.deepEqual(await header(client(state, blocks as any)), blocks.length === 0
          ? ["account_unavailable", SHOWN_NAME, "alicev", true] : ["account_unavailable", null, null, false]);
      });
    }
    it(`${state}, not signed in: not available either, so signing out shows nothing more`, async () => {
      const r = await card(client(state, [theyBlocked]), null);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.projection.restricted?.reason, "account_unavailable");
      assert.doesNotMatch(JSON.stringify(r.body), PERSON);
    });
  }

  it("CONTROL: a ban that is over, and an account without a state, are shown to everybody without a block", async () => {
    for (const sc of [() => client("banned", [], "2020-01-01T00:00:00Z"), () => client(null, [])]) {
      for (const token of [HIDDEN_TOK, null]) assert.equal((await card(sc(), token)).body.projection.identity.name, SHOWN_NAME);
      assert.deepEqual(await header(sc()), [undefined, SHOWN_NAME, "alicev", true]);
    }
  });
});

describe("GET /api/passport/:userId/projection — the owner reading their own passport", () => {
  it("still returns the owner's own name despite show_real_name = false", async () => {
    const r = await req(server, `/api/passport/${HIDDEN}/projection`, HIDDEN_TOK);
    assert.equal(r.status, 200);
    assert.equal(
      r.body.projection.identity.name,
      HIDDEN_NAME,
      "opting out hides the name from OTHERS, never from the owner",
    );
  });
});

describe("GET /api/passport/:userId/projection — a cache on the way", () => {
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${(server.address() as import("net").AddressInfo).port}${path}`, { headers });
  const varies = (r: Response) => (r.headers.get("vary") ?? "").split(",").map((name) => name.trim().toLowerCase());

  it("the answer to everybody is not the answer to whoever is signed in: both, and their 304, vary by Authorization", async () => {
    const path = `/api/passport/${HIDDEN}/projection`, signedIn = { authorization: `Bearer ${HIDDEN_TOK}` };
    const everybody = await get(path), owner = await get(path, signedIn);
    assert.match(everybody.headers.get("cache-control")!, /^public, max-age=\d+$/);
    assert.match(owner.headers.get("cache-control")!, /^private, max-age=\d+$/);
    assert.notDeepEqual(await everybody.json(), await owner.json(), "CONTROL: one address, two answers");
    assert.ok(varies(everybody).includes("authorization"), "a shared cache may keep this one, and would hand it to the owner as well");
    assert.ok(varies(owner).includes("authorization"), "the cache of a device would hand it to the next person who signs in there");
    for (const [first, headers] of [[everybody, {}], [owner, signedIn]] as const) {
      const again = await get(path, { ...headers, "if-none-match": first.headers.get("etag")! });
      assert.equal(again.status, 304);
      assert.ok(varies(again).includes("authorization"));
    }
  });
});
