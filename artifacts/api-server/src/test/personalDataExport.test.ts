/**
 * "Download your data" — GET /api/me/export.
 *
 * The privacy policy promises access and portability in-app; this is that
 * export. The fake client below HONOURS `.eq` / `.in` / `.order` / `.range`
 * and the select list, so ownership and column scoping are proven by the
 * production filters, not by fixtures that only hold the right rows.
 *
 *   X1  sign-in required; nothing is read without it;
 *   X2  the export holds the caller's rows and nobody else's, and every read
 *       is scoped to the caller (an owner column, or the caller's own parent ids);
 *   X3  any section that cannot be read fails the whole export — no file;
 *   X4  the push token, staff identities and staff notes are not in the file;
 *   X5  collection items come through the caller's own collections only;
 *   X6  other people are named by handle in `people`;
 *   X7  paging reads every row past one page, and a section past the cap says
 *       `truncated` and the file says `complete: false`;
 *   X8  rate limited per person;
 *   X9  every table and column the registry names is in the production
 *       baseline, and no migration drops or renames one;
 *   X10 a restricted account may still download (OD-TRUST-5);
 *   X11 a report filed through POST /api/moderation/report is in the export of
 *       the person who filed it, with their words and photos, and in nobody
 *       else's; what staff wrote and whom it was attributed to are not;
 *   X12 every table that names a reporter is exported, or is not a report a
 *       person filed, and every column of an exported one is either given to
 *       the person or withheld here by name;
 *   X13 production has every table and column the registry names; a table that
 *       still awaits its migration is marked, and is then said to be unread
 *       instead of failing the whole export;
 *   X14 a person's Safe Return sessions are there with whom they chose to be
 *       told, what happened and whom they shared their place with; how far each
 *       person was reached, and where anybody was, is not. So are the emergency
 *       contacts they saved.
 *
 * Run: node --import tsx/esm --test src/test/personalDataExport.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express } from "express";
import { createClient } from "@supabase/supabase-js";
import { _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { RESTRICTED_ACCOUNT_ROUTES } from "../lib/restrictedAccountAccess.js";
import { BASELINE_PATH } from "../scripts/parseBaselineSchema.js";
import { withV2SchemaCapability } from "../lib/capability/v2SchemaCapability.js";
import { PRODUCTION_SNAPSHOT_URL } from "../lib/capability/snapshots/current.js";
import {
  EXPORT_SECTIONS, MAX_ROWS_PER_SECTION, PAGE_SIZE, NOT_INCLUDED, buildPersonalDataExport, ExportReadError,
} from "../lib/personalDataExport.js";

const ALICE = "a1a1a1a1-aaaa-aaaa-aaaa-00000000a11c";
const BOB = "b0b0b0b0-bbbb-bbbb-bbbb-00000000b0b0";
const CAROL = "c0c0c0c0-cccc-cccc-cccc-0000000ca401";

/** The columns of every table in the production baseline, and of the later ones the export reads. */
const tables = new Map<string, Set<string>>();
for (const m of readFileSync(BASELINE_PATH, "utf8").matchAll(/^CREATE TABLE public\.([A-Za-z0-9_]+) \(([\s\S]*?)^\);/gm)) {
  tables.set(m[1], new Set([...m[2].matchAll(/^\s+([a-z_][a-z0-9_]*)\s+/gm)].map((c) => c[1])));
}
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../migrations");
/** Every migration without its comments (a rollback note in one drops nothing), read once: several tests look through them all. */
const migrations = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql"))
  .map((f) => ({ f, sql: readFileSync(join(migrationsDir, f), "utf8").replace(/--.*$/gm, "") }));
/** Tables created after the baseline, each by the migration that creates it. */
const MIGRATED: Readonly<Record<string, string>> = {
  telegraph_outcome_feedback: "4017_telegraph_outcome_feedback.sql",
  trail_reports: "2910_discovery_trails.sql",
  rab_intro_contact_reports: "4229_rab_pilot_outcomes.sql",
  rab_cash_reports: "4211_rab_segment_settlement.sql",
};
for (const [table, file] of Object.entries(MIGRATED)) {
  const sql = readFileSync(join(migrationsDir, file), "utf8").replace(/--.*$/gm, "");
  const body = sql.match(new RegExp(`CREATE TABLE(?: IF NOT EXISTS)? public\\.${table}\\s*\\(([\\s\\S]*?)\\n\\s*\\);`));
  assert.ok(body, `${file} creates ${table}`);
  let depth = 0;
  const parts = [""];
  for (const ch of body[1]) {
    if (ch === "(") depth++; else if (ch === ")") depth--;
    if (ch === "," && depth === 0) parts.push(""); else parts[parts.length - 1] += ch;
  }
  tables.set(table, new Set(parts.map((x) => x.trim().match(/^([a-z_][a-z0-9_]*)\s/)?.[1]).filter((x): x is string => !!x)));
}

type Row = Record<string, unknown>;
type Read = { table: string; select: string; eq: Array<[string, unknown]>; in: Array<[string, unknown[]]> };

let reads: Read[] = [];

function makeClient(store: Record<string, Row[]>, opts: { failTable?: string; failCode?: string } = {}) {
  return {
    auth: {
      getUser: async (token: string) => {
        const id = ({ "alice-token": ALICE, "bob-token": BOB, "carol-token": CAROL } as Record<string, string>)[token];
        return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: "not authed" } };
      },
    },
    from: (table: string) => {
      const r: Read = { table, select: "*", eq: [], in: [] };
      let orders: string[] = [];
      let range: [number, number] | null = null;
      const run = () => {
        reads.push(r);
        if (opts.failTable === table) return { data: null, error: { message: "boom", code: opts.failCode ?? "57014" } };
        let rows = (store[table] ?? []).filter((row) =>
          r.eq.every(([c, v]) => row[c] === v) && r.in.every(([c, vs]) => vs.includes(row[c])));
        if (orders.length) {
          rows = [...rows].sort((a, b) => {
            for (const c of orders) { const x = String(a[c]); const y = String(b[c]); if (x !== y) return x < y ? -1 : 1; }
            return 0;
          });
        }
        if (range) rows = rows.slice(range[0], range[1] + 1);
        if (r.select !== "*") {
          const cols = r.select.split(",").map((c) => c.trim());
          rows = rows.map((row) => Object.fromEntries(cols.filter((c) => c in row).map((c) => [c, row[c]])));
        }
        return { data: rows, error: null };
      };
      const chain: any = {
        select: (cols: string) => { r.select = cols; return chain; },
        eq: (c: string, v: unknown) => { r.eq.push([c, v]); return chain; },
        in: (c: string, vs: unknown[]) => { r.in.push([c, vs]); return chain; },
        order: (c: string) => { orders.push(c); return chain; },
        range: (a: number, b: number) => { range = [a, b]; return chain; },
        // requireUser's account-state gate (lib/accountStateGate.ts).
        maybeSingle: async () => ({ data: table === "profiles" ? { account_status: "active" } : null, error: null }),
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
      };
      return chain;
    },
  } as any;
}

function seed(): Record<string, Row[]> {
  return {
    profiles: [
      { id: ALICE, handle: "alice", name: "Alice", expo_push_token: "ExponentPushToken[secret]", safety_flags_count: 2, bio: "hi" },
      { id: BOB, handle: "bob", name: "Bob", expo_push_token: "ExponentPushToken[bob]" },
    ],
    posts: [
      { id: "p1", author_id: ALICE, content: "Lisbon" },
      { id: "p2", author_id: BOB, content: "not alice's" },
    ],
    user_follows: [
      { follower_id: ALICE, following_id: BOB },
      { follower_id: BOB, following_id: ALICE },
      { follower_id: BOB, following_id: CAROL },
    ],
    collections: [
      { id: "c-a", owner_id: ALICE, name: "Porto" },
      { id: "c-b", owner_id: BOB, name: "Bob's" },
    ],
    collection_items: [
      { id: "ci1", collection_id: "c-a", entity_type: "post", entity_id: "p2" },
      { id: "ci2", collection_id: "c-b", entity_type: "post", entity_id: "p1" },
    ],
    reports: [
      { id: "r1", reporter_id: ALICE, target_type: "post", target_id: "p9", reason_code: "spam", status: "resolved", moderation_notes: "staff only", reviewed_by: "staff-1", severity: "low", notes: "what Alice added" },
    ],
    appeals: [{ id: "a1", appellant_id: ALICE, reason: "mistake", state: "open", moderator_id: "staff-2", resolution_note: null }],
    passport_postcards: [{ id: "pc1", user_id: ALICE, stamp_revoked_by: "staff-3", caption: "hello" }],
    blocks: [{ id: "b1", blocker_id: ALICE, blocked_id: CAROL }],
    safe_return_sessions: [{ id: "sr-a", user_id: ALICE, status: "safe" }, { id: "sr-b", user_id: BOB, status: "safe" }],
  };
}

let app: Express;
let server: Server;
let port: number;

before(async () => {
  const { default: exportRouter } = await import("../routes/personalDataExport.js");
  const { default: moderationRouter } = await import("../routes/moderation.js");
  const { default: reviewsRouter } = await import("../routes/reviews.js");
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, error() {}, warn() {}, debug() {} }; next(); });
  app.use("/api", exportRouter);
  app.use("/api", moderationRouter);
  app.use("/api", reviewsRouter);
  for (const router of ["trails", "rentABuddy", "rentABuddySpec", "safeReturn", "emergencyContacts"] as const) app.use("/api", (await import(`../routes/${router}.js`)).default);
  app.use("/api/rent-a-buddy/products", (await import("../routes/rentBuddyProducts.js")).default);
  server = createServer(app);
  // The scans below can hold this process for longer than the 5 s after which the server closes an idle connection,
  // and the next request would then meet it closing (ECONNRESET).
  server.keepAliveTimeout = 0;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as any).port;
});

after(() => { server.close(); _setTestClient(null as any, false); });
beforeEach(() => { reads = []; _resetRateLimit(); });

async function get(token: string | null = "alice-token"): Promise<{ status: number; body: any; headers: Headers }> {
  const r = await fetch(`http://127.0.0.1:${port}/api/me/export`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  let body: any = null;
  try { body = await r.json(); } catch { body = null; }
  return { status: r.status, body, headers: r.headers };
}

const exportReads = () => reads.filter((r) => !(r.table === "profiles" && r.select.includes("account_status")));

describe("GET /api/me/export", () => {
  it("X1 requires sign-in and reads nothing without it", async () => {
    _setTestClient(makeClient(seed()), true as any);
    const res = await get(null);
    assert.ok(res.status === 401 || res.status === 403, `got ${res.status}`);
    assert.deepEqual(exportReads(), []);
  });

  it("X2 holds the caller's rows only, and every read is scoped to the caller", async () => {
    _setTestClient(makeClient(seed()), true as any);
    const res = await get();
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const f = res.body;
    assert.equal(f.format, "portava.personal-data-export");
    assert.equal(f.userId, ALICE);
    assert.equal(f.complete, true);
    assert.deepEqual(f.data.posts.map((p: Row) => p.id), ["p1"]);
    assert.deepEqual(f.data.profile.map((p: Row) => p.id), [ALICE]);
    assert.deepEqual(f.data.following, [{ follower_id: ALICE, following_id: BOB }]);
    assert.deepEqual(f.data.followers, [{ follower_id: BOB, following_id: ALICE }]);
    assert.equal(JSON.stringify(f.data).includes("not alice's"), false);
    assert.deepEqual(f.sections.map((s: { key: string }) => s.key), EXPORT_SECTIONS.map((s) => s.key));
    assert.deepEqual(f.notIncluded, [...NOT_INCLUDED]);
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="rumazi-data-\d{4}-\d{2}-\d{2}\.json"$/);

    const ownParentIds = ["c-a", "sr-a"];
    for (const r of exportReads()) {
      if (r.table === "profiles" && r.select === "id, handle, name") continue; // the people lookup, X6
      if (r.table === "profile_privacy_settings" && r.select === "user_id") continue; // and which of them show their name
      const byOwner = r.eq.some(([, v]) => v === ALICE);
      const byOwnParent = r.in.length > 0 && r.in.every(([, vs]) => vs.every((v) => ownParentIds.includes(String(v))));
      assert.ok(byOwner || byOwnParent, `unscoped read of ${r.table}: ${JSON.stringify(r)}`);
    }
  });

  it("X3 a section that cannot be read fails the whole export — no partial file", async () => {
    for (const table of new Set(EXPORT_SECTIONS.map((s) => s.table))) {
      reads = [];
      await assert.rejects(
        buildPersonalDataExport(makeClient(seed(), { failTable: table }), ALICE),
        (e: unknown) => e instanceof ExportReadError,
        `a failed ${table} read must not produce an export`,
      );
      // A table that is gone is a failed read too, unless it is marked as one that production does not have yet (X13).
      if (EXPORT_SECTIONS.some((s) => s.table === table && s.awaitsMigration)) continue;
      for (const failCode of ["42P01", "PGRST205", "SCHEMA_MISSING"]) {
        await assert.rejects(buildPersonalDataExport(makeClient(seed(), { failTable: table, failCode }), ALICE), ExportReadError, `${table}: ${failCode}`);
      }
    }
    _setTestClient(makeClient(seed(), { failTable: "posts" }), true as any);
    const res = await get();
    assert.equal(res.status, 500);
    assert.equal(res.body.error, "db_error");
    assert.equal(res.body.data, undefined, "no section data leaks out with the error");
    assert.equal(res.headers.get("content-disposition"), null);
  });

  it("X3b the people lookup failing fails the export too", async () => {
    const client = makeClient(seed());
    const from = client.from;
    client.from = (t: string) => {
      const c = from(t);
      const select = c.select;
      c.select = (cols: string) => cols === "id, handle, name"
        ? { in: () => ({ then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "boom" } }).then(ok) }) }
        : select(cols);
      return c;
    };
    await assert.rejects(buildPersonalDataExport(client, ALICE), (e: unknown) => e instanceof ExportReadError && e.section === "people");
  });

  it("X4 the push token, staff identities and staff notes are not in the file", async () => {
    _setTestClient(makeClient(seed()), true as any);
    const f = (await get()).body;
    assert.equal(f.data.profile[0].expo_push_token, undefined);
    assert.equal(f.data.profile[0].safety_flags_count, undefined);
    assert.equal(f.data.profile[0].bio, "hi", "the rest of the profile is there");
    assert.deepEqual(Object.keys(f.data.reportsFiled[0]).sort(), ["created_at", "id", "notes", "reason_code", "status", "target_id", "target_type"].filter((k) => k in seed().reports[0]).sort());
    for (const k of ["moderation_notes", "reviewed_by", "severity"]) assert.equal(f.data.reportsFiled[0][k], undefined, k);
    assert.equal(f.data.appeals[0].moderator_id, undefined);
    assert.equal(f.data.appeals[0].reason, "mistake");
    assert.equal(f.data.postcards[0].stamp_revoked_by, undefined);
    assert.equal(f.data.postcards[0].caption, "hello");
    const raw = JSON.stringify(f);
    for (const secret of ["ExponentPushToken", "staff only", "staff-1", "staff-2", "staff-3"]) assert.equal(raw.includes(secret), false, secret);
    assert.ok(f.sections.find((s: { key: string }) => s.key === "reportsFiled").omitted, "the file says what it left out");
  });

  it("X5 collection items come through the caller's own collections only", async () => {
    _setTestClient(makeClient(seed()), true as any);
    const f = (await get()).body;
    assert.deepEqual(f.data.collections.map((c: Row) => c.id), ["c-a"]);
    assert.deepEqual(f.data.collectionItems.map((c: Row) => c.id), ["ci1"]);
  });

  it("X6 other people are named by handle; the caller is not listed as a stranger", async () => {
    _setTestClient(makeClient(seed()), true as any);
    const f = (await get()).body;
    // This used to ask for the name "Bob". Bob has not chosen to show it, and no page tells it to Alice, so her file does not either.
    assert.deepEqual(f.people[BOB], { handle: "bob", name: null });
    assert.equal(CAROL in f.people, false, "Carol has no profile row in the fixture, so she is not invented");
    assert.equal(f.people[ALICE], undefined);
  });

  it("X7 reads every page, and a section past the cap is marked truncated", async () => {
    const store = seed();
    store.posts_comments = Array.from({ length: PAGE_SIZE * 2 + 5 }, (_, i) => ({ id: `cm${String(i).padStart(6, "0")}`, user_id: ALICE }));
    store.posts_likes = Array.from({ length: MAX_ROWS_PER_SECTION + 1 }, (_, i) => ({ id: `lk${String(i).padStart(6, "0")}`, user_id: ALICE }));
    const f = await buildPersonalDataExport(makeClient(store), ALICE);
    assert.equal(f.data.comments.length, PAGE_SIZE * 2 + 5);
    assert.equal(new Set(f.data.comments.map((c) => c.id)).size, PAGE_SIZE * 2 + 5, "no row read twice");
    assert.equal(f.data.likes.length, MAX_ROWS_PER_SECTION);
    assert.equal(f.sections.find((s) => s.key === "likes")?.truncated, true);
    assert.equal(f.sections.find((s) => s.key === "comments")?.truncated, false);
    assert.equal(f.complete, false);
  });

  it("X8 is rate limited per person", async () => {
    _setTestClient(makeClient(seed()), true as any);
    for (let i = 0; i < 5; i++) assert.equal((await get("carol-token")).status, 200);
    const sixth = await get("carol-token");
    assert.equal(sixth.status, 429);
    assert.ok(Number(sixth.headers.get("retry-after")) > 0);
    assert.equal((await get("alice-token")).status, 200, "another person is not limited by Carol's downloads");
  });
});

/**
 * The database for a test that writes: rows are stored with every column their
 * table has, so what the export leaves out was really there to be taken.
 * Reads that are not writes go to makeClient, the same fake as above.
 */
const DEFAULTS: Readonly<Record<string, Row>> = {
  safe_return_sessions: { status: "pending" },
  safe_return_live_shares: { status: "active", started_at: "2026-12-25T00:00:00.000Z" },
};
function makeWritableClient(store: Record<string, Row[]>) {
  const client = makeClient(store);
  const readFrom = client.from;
  client.from = (table: string) => {
    let insert: Row | Row[] | null = null;
    let patch: Row | null = null;
    let one = false;
    let limit = Infinity;
    const where: Array<(r: Row) => boolean> = [];
    const orders: Array<[string, boolean]> = [];
    const read = readFrom(table);
    const run = () => {
      const rows = (store[table] ??= []);
      if (insert) {
        const blank = Object.fromEntries([...(tables.get(table) ?? [])].map((c) => [c, null]));
        const made = [insert].flat().map((row) => ({ ...blank, id: randomUUID(), created_at: new Date().toISOString(), ...DEFAULTS[table], ...row }));
        rows.push(...made);
        return { data: one ? made[0] : made, error: null };
      }
      let hit = rows.filter((r) => where.every((w) => w(r)));
      if (patch) { for (const r of hit) Object.assign(r, patch); return { data: one ? hit[0] ?? null : hit, error: null }; }
      for (const [c, ascending] of [...orders].reverse()) {
        hit = [...hit].sort((a, b) => (ascending ? 1 : -1) * String(a[c]).localeCompare(String(b[c])));
      }
      hit = hit.slice(0, limit);
      return { data: one ? hit[0] ?? null : hit, count: hit.length, error: null };
    };
    // The export's own reads page with .range(): those run on makeClient, which records them.
    let paged = false;
    const chain: any = {
      select: (cols: string) => { read.select(cols); return chain; },
      insert: (row: Row | Row[]) => { insert = row; return chain; },
      upsert: (row: Row) => { insert = row; return chain; },
      update: (p: Row) => { patch = p; return chain; },
      eq: (c: string, v: unknown) => { read.eq(c, v); where.push((r) => r[c] === v); return chain; },
      neq: (c: string, v: unknown) => { where.push((r) => r[c] !== v); return chain; },
      is: (c: string, v: null) => { where.push((r) => (r[c] ?? null) === v); return chain; },
      or: (said: string) => { // every part must be one this stand-in knows, or the test fails
        const parts = said.split(",").map((part) => { const m = /^(\w+)\.(?:(is)\.null|(eq|gt)\.(.+))$/.exec(part); assert.ok(m, `or(${said})`); return m; });
        where.push((r) => parts.some(([, c, isNull, op, v]) => isNull ? (r[c!] ?? null) === null : op === "eq" ? r[c!] === v : r[c!] != null && Date.parse(String(r[c!])) > Date.parse(v!)));
        return chain; },
      in: (c: string, vs: unknown[]) => { read.in(c, vs); where.push((r) => vs.includes(r[c])); return chain; },
      order: (c: string, o?: { ascending?: boolean }) => { read.order(c); orders.push([c, o?.ascending !== false]); return chain; },
      limit: (n: number) => { limit = n; return chain; },
      range: (a: number, b: number) => { paged = true; read.range(a, b); return chain; },
      single: async () => { one = true; return run(); },
      maybeSingle: async () => {
        if (table === "profiles") return read.maybeSingle(); // requireUser's account-state gate
        one = true;
        return run();
      },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
        (paged ? read : Promise.resolve(run())).then(ok, bad),
    };
    return chain;
  };
  return client;
}

describe("X11 — a safety report is in the export of the person who filed it", () => {
  const PHOTO = "https://media.example.test/evidence-1.jpg";
  const LATER_PHOTO = "https://media.example.test/evidence-2.jpg";
  const CAROLS_POST = "d0d0d0d0-dddd-4ddd-8ddd-0000000d0d0d";
  const PLACE = "e0e0e0e0-eeee-4eee-8eee-0000000e0e0e";

  async function file(token: string, body: Row): Promise<string> {
    const r = await fetch(`http://127.0.0.1:${port}/api/moderation/report`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer: any = await r.json();
    assert.ok(r.status === 201 || r.status === 200, `the report was not filed: ${r.status} ${JSON.stringify(answer)}`);
    return answer.reportId;
  }

  /** Alice reports Bob twice, a post of Carol's and a place; Bob reports Carol; staff picks Alice's first one up. */
  async function filed() {
    const store = seed();
    store.posts.push({ id: CAROLS_POST, author_id: CAROL, content: "the reported post" });
    _setTestClient(makeWritableClient(store), true as any);
    const aboutBob = await file("alice-token", { subjectType: "user", subjectId: BOB, category: "safety_concern", details: "He followed me to my hostel", imageUrl: PHOTO });
    assert.equal(await file("alice-token", { subjectType: "user", subjectId: BOB, category: "safety_concern", details: "He is outside again", imageUrl: LATER_PHOTO }), aboutBob, "the second one joins the open report");
    const aboutPost = await file("alice-token", { subjectType: "post", subjectId: CAROLS_POST, category: "harassment", details: "This post is about me" });
    const aboutPlace = await file("alice-token", { subjectType: "place", subjectId: PLACE, category: "closed" });
    const bobs = await file("bob-token", { subjectType: "user", subjectId: CAROL, category: "spam", details: "what Bob wrote" });
    Object.assign(store.moderation_reports.find((r) => r.id === aboutBob)!, { status: "reviewing", resolver_id: "staff-4", resolver_note: "staff wrote this" });
    return { store, aboutBob, aboutPost, aboutPlace, bobs };
  }

  it("the person finds every report they filed, with their words, their photos and its status", async () => {
    const { store, aboutBob, aboutPost, aboutPlace } = await filed();
    const f = (await get()).body;
    const reports = new Map<string, Row>((f.data.safetyReportsFiled ?? []).map((r: Row) => [r.id as string, r]));
    assert.deepEqual([...reports.keys()].sort(), [aboutBob, aboutPost, aboutPlace].sort());

    const r = reports.get(aboutBob)!;
    assert.equal(r.subject_type, "user");
    assert.equal(r.subject_id, BOB);
    assert.equal(r.category, "safety_concern");
    assert.equal(r.status, "reviewing");
    assert.equal(r.image_url, PHOTO);
    assert.match(String(r.details), /^He followed me to my hostel$/m);
    assert.match(String(r.details), /^He is outside again$/m);
    assert.ok(String(r.details).split("\n").includes(`Photo: ${LATER_PHOTO}`), String(r.details));
    assert.equal(r.created_at, store.moderation_reports.find((x) => x.id === aboutBob)!.created_at);

    assert.equal(reports.get(aboutPost)!.details, "This post is about me");
    assert.equal(reports.get(aboutPlace)!.category, "closed");
    const section = f.sections.find((s: { key: string }) => s.key === "safetyReportsFiled");
    assert.equal(section.rows, 3);
    assert.ok(section.omitted, "the file says what it left out");
  });

  it("nobody else's report is in it, nor what staff wrote, nor whom a report was attributed to", async () => {
    const { store, aboutPost, bobs } = await filed();
    assert.equal(store.moderation_reports.find((r) => r.id === aboutPost)!.subject_user_id, CAROL, "the route did attribute the post to Carol");
    const alices = (await get()).body.data.safetyReportsFiled;
    assert.equal(alices.length, 3);
    for (const withheld of [bobs, "what Bob wrote", "staff-4", "staff wrote this", CAROL]) {
      assert.equal(JSON.stringify(alices).includes(withheld), false, withheld);
    }
    // Bob is told of his own report, and not that Alice reported him.
    const bob = (await get("bob-token")).body;
    assert.deepEqual(bob.data.safetyReportsFiled.map((r: Row) => r.id), [bobs]);
    assert.equal(JSON.stringify(bob).includes("hostel"), false);
  });

  it("a review report has the note its author added, and not the moderator's", async () => {
    const REVIEW = "f0f0f0f0-ffff-4fff-8fff-0000000f0f0f";
    const store = seed();
    store.reports = [];
    store.reviews = [{ id: REVIEW, reviewer_id: BOB, state: "published" }];
    _setTestClient(makeWritableClient(store), true as any);
    const r = await fetch(`http://127.0.0.1:${port}/api/reviews/${REVIEW}/report`, {
      method: "POST",
      headers: { Authorization: "Bearer alice-token", "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "harassment", notes: "He wrote this after I blocked him" }),
    });
    assert.equal(r.status, 201, await r.text());
    Object.assign(store.reports[0], { moderation_notes: "staff wrote this" });
    const f = (await get()).body;
    assert.equal(f.data.reportsFiled.length, 1);
    assert.equal(f.data.reportsFiled[0].target_id, REVIEW);
    assert.equal(f.data.reportsFiled[0].notes, "He wrote this after I blocked him");
    assert.equal(JSON.stringify(f).includes("staff wrote this"), false);
  });

  /** Alice booked Bob, who is a Buddy, and was introduced to him; there is a Trail of Carol's. */
  const BOOKING = "ab0ab0ab-aaaa-4aaa-8aaa-000000ab0ab0";
  const BOBS_LISTING = "bb1bb1bb-bbbb-4bbb-8bbb-000000bb1bb1";
  const INTRO = "cc2cc2cc-cccc-4ccc-8ccc-000000cc2cc2";
  const TRAIL = "dd3dd3dd-dddd-4ddd-8ddd-000000dd3dd3";
  const buddyWorld = (): Record<string, Row[]> => ({
    ...seed(),
    feature_flags: [{ flag: "rent_buddy_enabled", enabled: true }],
    rent_buddy_profiles: [{ id: BOBS_LISTING, user_id: BOB, status: "active" }],
    rent_buddy_bookings: [{ id: BOOKING, traveler_id: ALICE, buddy_id: BOBS_LISTING, status: "completed", completed_at: new Date().toISOString() }],
    rab_introductions: [{ id: INTRO, traveler: ALICE, recipient: BOBS_LISTING, state: "introduced" }],
    trails: [{ id: TRAIL, created_by: CAROL, lifecycle_status: "active", review_state: "approved" }],
  });
  async function press(token: string, path: string, body: Row): Promise<void> {
    const r = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.ok(r.ok, `POST ${path}: ${r.status} ${await r.text()}`);
  }

  it("reports about a Rent-a-Buddy booking are there, for the one who filed them alone", async () => {
    const store = buddyWorld();
    _setTestClient(makeWritableClient(store), true as any);
    await press("alice-token", `/rent-a-buddy/bookings/${BOOKING}/report`, { reason: "harassment", details: "He would not let me leave" });
    await press("alice-token", `/rent-a-buddy/bookings/${BOOKING}/support/report`, { category: "emergency", details: "I need somebody to call me" });
    assert.equal(store.rent_buddy_support_reports.length, 2);
    for (const r of store.rent_buddy_support_reports) Object.assign(r, { admin_notes: "staff wrote this", template_id: "template-1" });
    store.rent_buddy_support_reports[1].status = "in_review";

    const f = (await get()).body;
    const mine: Row[] = f.data.buddyBookingReportsFiled;
    assert.deepEqual(mine.map((r) => [r.booking_id, r.category, r.details, r.status]).sort(), [
      [BOOKING, "emergency", "I need somebody to call me", "in_review"],
      [BOOKING, "harassment", "[harassment] He would not let me leave", "open"],
    ]);
    for (const withheld of ["staff wrote this", "template-1"]) assert.equal(JSON.stringify(f).includes(withheld), false, withheld);
    // The report is confidential: the Buddy's own export does not hint at it.
    const bob = (await get("bob-token")).body;
    assert.deepEqual(bob.data.buddyBookingReportsFiled, []);
    assert.equal(JSON.stringify(bob.data).includes("let me leave"), false);
  });

  it("no-shows, safety check-ins, safety alerts and disputes on a Rent-a-Buddy booking are there, for the one who made them alone", async () => {
    const store = buddyWorld();
    const status = (to: string) => Object.assign(store.rent_buddy_bookings[0], { status: to });
    _setTestClient(makeWritableClient(store), true as any);
    status("confirmed");
    await press("alice-token", `/rent-a-buddy/bookings/${BOOKING}/no-show`, { note: "I waited for an hour" }); // the app's button
    status("confirmed");
    await press("alice-token", `/rent-a-buddy/bookings/${BOOKING}/report-no-show`, { notes: "He did not come" });
    status("in_progress");
    await press("alice-token", `/rent-a-buddy/bookings/${BOOKING}/safety/checkin`, { checkinType: "uncomfortable", response: "I want to leave" }); // makes an alert as well
    await press("alice-token", `/rent-a-buddy/bookings/${BOOKING}/safety/feel-unsafe`, { details: "He is blocking the door" });
    await press("alice-token", `/rent-a-buddy/bookings/${BOOKING}/dispute`, { reason: "harassment" });
    status("in_progress");
    await press("bob-token", `/rent-a-buddy/bookings/${BOOKING}/dispute`, { reason: "policy_violation" });
    for (const r of store.rent_buddy_safety_events) r.admin_notes = "staff wrote this";

    const f = (await get()).body;
    assert.deepEqual(f.data.buddySafetyCheckins.map((r: Row) => [r.booking_id, r.checkin_type, r.response]).sort(), [[BOOKING, "could_not_find", "I waited for an hour"], [BOOKING, "uncomfortable", "I want to leave"]]);
    const said = (r: Row) => { const m = r.metadata as Row; return m.notes ?? m.response ?? m.details; };
    assert.deepEqual(f.data.buddySafetyAlerts.map((r: Row) => [r.booking_id, r.event_type, r.event_status, said(r)]).sort(), [
      [BOOKING, "comfort_check_distress", "open", "I want to leave"],
      [BOOKING, "feel_unsafe", "open", "He is blocking the door"],
      [BOOKING, "no_show", "open", "He did not come"],
    ]);
    assert.deepEqual(f.data.disputesRaised.map((r: Row) => [r.booking_id, r.reason, r.status]), [[BOOKING, "harassment", "open"]]);
    for (const withheld of ["staff wrote this", "policy_violation"]) assert.equal(JSON.stringify(f.data).includes(withheld), false, withheld);
    assert.ok(f.notIncluded.some((n: string) => /check-ins outside Rent-a-Buddy/.test(n) && /disputes that the other person/.test(n)), "and the file says what is not in it");

    // The one it is about reads nothing of it, though the alerts name him.
    assert.ok(store.rent_buddy_safety_events.some((r) => r.target_user_id === BOB), "an alert names Bob");
    const bob = (await get("bob-token")).body;
    assert.deepEqual([bob.data.buddySafetyCheckins, bob.data.buddySafetyAlerts], [[], []]);
    assert.deepEqual(bob.data.disputesRaised.map((r: Row) => r.reason), ["policy_violation"]);
    for (const hers of ["waited for an hour", "want to leave", "blocking the door", "did not come", "harassment"]) assert.equal(JSON.stringify(bob.data).includes(hers), false, hers);
  });

  it("nobody learns from their export that others complained about the same Buddy", async () => {
    // Written by the server in the name of the last person to complain (routes/rentABuddy.ts, support/report).
    const notice = { id: "n1", booking_id: BOOKING, actor_user_id: ALICE, event_type: "venue_scam_complaint", event_status: "open", metadata: { buddyId: BOBS_LISTING, reportCount: 3 }, created_at: "2026-12-01T00:00:00Z" };
    const at = () => new Date("2026-12-25T12:00:00Z");
    const without = await buildPersonalDataExport(makeClient({ ...buddyWorld(), rent_buddy_safety_events: [] }), ALICE, at);
    const withIt = await buildPersonalDataExport(makeClient({ ...buddyWorld(), rent_buddy_safety_events: [notice] }), ALICE, at);
    assert.deepEqual(withIt, without);
  });

  it("every type of safety alert is given, except the one that the app keeps from everybody on a booking", () => {
    const types = readFileSync(BASELINE_PATH, "utf8").match(/CREATE TYPE public\.rent_buddy_safety_event_type AS ENUM \(([\s\S]*?)\);/)![1].match(/[a-z_]+/g)!;
    const kept = readFileSync(join(migrationsDir, "../routes/rentABuddySpec.ts"), "utf8").match(/^const ADMIN_ONLY_SAFETY_EVENT = "([a-z_]+)";$/m)![1];
    assert.ok(types.length > 10 && types.includes(kept), `${kept} is one of ${types}`);
    assert.deepEqual([...EXPORT_SECTIONS.find((s) => s.key === "buddySafetyAlerts")!.only!.values].sort(), types.filter((t) => t !== kept).sort());
    for (const { f, sql } of migrations) assert.doesNotMatch(sql, /ALTER TYPE (?:public\.)?rent_buddy_safety_event_type ADD VALUE/i, `${f} adds a type: decide whether its person may read it`);
  });

  it("the cash amounts a person reported are there, every version, and not the other person's", async () => {
    const cash = (actor: string, revision: number, amount_minor: number) => ({ booking_id: BOOKING, transfer_id: "t1", actor, revision, amount_minor, currency: "USD", direction: "to_buddy", created_at: `2026-12-0${revision}T00:00:00Z` });
    const f = await buildPersonalDataExport(makeClient({ ...seed(), rab_cash_reports: [cash(ALICE, 2, 4000), cash(BOB, 1, 9900), cash(ALICE, 1, 3000)] }), ALICE);
    assert.deepEqual(f.data.cashAmountsReported.map((r) => [r.revision, r.amount_minor, r.currency, r.direction]), [[1, 3000, "USD", "to_buddy"], [2, 4000, "USD", "to_buddy"]]);
    assert.equal(JSON.stringify(f.data).includes("9900"), false);
  });

  it("the label says how a request that the app opened for a person really begins, whatever the app is called", () => {
    const stored = readFileSync(join(migrationsDir, "../services/payments/bookingPayments/refundRequests.ts"), "utf8").match(/^const BY_THE_SYSTEM = "([^"]+)";$/m)![1];
    const label = EXPORT_SECTIONS.find((s) => s.key === "buddyBookingReportsFiled")!.label;
    const said = label.match(/begins with "([^"]+)"/)![1];
    assert.ok(stored.startsWith(`${said} `), `the label says "${said}", the row says "${stored}"`);
    assert.doesNotMatch(said, /^Added by .+/, "without the name: older rows keep the one they were written with");
  });

  it("a report of unwanted contact after a Buddy introduction is there", async () => {
    const store = buddyWorld();
    _setTestClient(makeWritableClient(store), true as any);
    await press("alice-token", "/rent-a-buddy/products/unwanted-contact", { id: INTRO });
    assert.deepEqual((await get()).body.data.introductionReportsFiled.map((r: Row) => r.intro), [INTRO]);
    assert.deepEqual((await get("bob-token")).body.data.introductionReportsFiled, []);
  });

  it("a report about a Trail is there, without what was decided about the Trail", async () => {
    const store = buddyWorld();
    _setTestClient(makeWritableClient(store), true as any);
    await press("alice-token", `/v1/discovery/trails/${TRAIL}/reports`, { reason: "abuse" });
    store.trail_reports[0].resolution = "marked_stale";
    const f = (await get()).body;
    assert.deepEqual(f.data.trailReportsFiled.map((r: Row) => [r.trail_id, r.reason]), [[TRAIL, "abuse"]]);
    assert.equal(JSON.stringify(f.data).includes("marked_stale"), false);
    assert.deepEqual((await get("bob-token")).body.data.trailReportsFiled, []);
  });

  it("a photo held as a storage name is given as it is stored", async () => {
    const store = seed();
    const ref = `post-media/${ALICE}/1766500000000.jpg`;
    store.moderation_reports = [{ id: "m1", reporter_id: ALICE, subject_type: "user", subject_id: BOB, category: "safety_concern", status: "open", image_url: ref }];
    const f = await buildPersonalDataExport(makeClient(store), ALICE);
    assert.equal(f.data.safetyReportsFiled?.[0]?.image_url, ref);
    assert.ok(f.notIncluded.some((n) => /photo you sent with a report/i.test(n) && n.includes("Photo: ")), "the file says where a report's photos are listed");
  });
});

describe("X9 — the registry names only baseline or explicitly migrated tables", () => {
  it("parses the baseline (the check has a subject)", () => {
    assert.ok(tables.size > 300, `parsed ${tables.size} tables`);
  });

  for (const s of EXPORT_SECTIONS) {
    it(`${s.key}: ${s.table}`, () => {
      const cols = tables.get(s.table);
      assert.ok(cols, `${s.table} is not in the production baseline`);
      const named = [...s.owners, ...s.orderBy, ...(s.columns ?? []), ...(s.omit ?? []), ...(s.people ?? []), ...(s.via ? [s.via.column] : []), ...(s.only ? [s.only.column] : [])];
      for (const c of named) assert.ok(cols!.has(c), `${s.table}.${c} is not in the production baseline`);
      assert.ok(s.owners.length > 0 || s.via, "a section is read by an owner column or through a parent");
      if (s.via) {
        const parent = EXPORT_SECTIONS.find((p) => p.key === s.via!.section);
        assert.ok(parent && !parent.via && parent.orderBy.includes("id"), "the parent is a direct section with ids");
      }
      for (const { f, sql } of migrations) {
        assert.doesNotMatch(sql, new RegExp(`DROP TABLE(?: IF EXISTS)?\\s+(?:public\\.)?${s.table}\\b`, "i"), `${f} drops ${s.table}`);
        for (const c of named) {
          const alter = new RegExp(`ALTER TABLE(?: IF EXISTS)?(?: ONLY)?\\s+(?:public\\.)?${s.table}\\b[^;]*(?:DROP COLUMN(?: IF EXISTS)?|RENAME COLUMN)\\s+${c}\\b`, "i");
          assert.doesNotMatch(sql, alter, `${f} drops or renames ${s.table}.${c}`);
        }
      }
    });
  }

  it("section keys are unique", () => {
    assert.equal(new Set(EXPORT_SECTIONS.map((s) => s.key)).size, EXPORT_SECTIONS.length);
  });
});

describe("X12 — no report a person filed is missing without a word", () => {
  /** Columns the export leaves out of each table of reports. Everything else in the table must be in the file. */
  const WITHHELD: Readonly<Record<string, readonly string[]>> = {
    moderation_reports: ["reporter_id", "subject_user_id", "resolver_id", "resolver_note"],
    reports: ["reporter_id", "severity", "moderation_notes", "reviewed_by", "reviewed_at"],
    event_reports: ["reporter_id"],
    hidden_gem_reports: ["reporter_id"],
    highlight_reports: ["reporter_id"],
    hashtag_reports: ["reporter_id"],
    discovery_place_reports: ["reporter_id"],
    place_image_reports: ["reported_by", "confidence_adjustment", "reviewed_by", "reviewed_at"],
    place_mismatch_reports: ["reporter_id", "reported_place_id", "resolved_by", "resolved_action", "resolved_at"],
    message_reports: ["reporter_id"],
    thread_reports: ["reporter_id"],
    rent_buddy_support_reports: ["reporter_id", "admin_notes", "template_id", "updated_at"],
    rab_intro_contact_reports: ["reporter"],
    trail_reports: ["reported_by", "resolution"],
    rent_buddy_disputes: ["raised_by"],
    rent_buddy_safety_checkins: ["user_id"],
    rent_buddy_safety_events: ["actor_user_id", "target_user_id", "admin_notes"],
    rab_cash_reports: ["actor"],
  };
  /** These hold reports beside other things, or name the reporter with a general word, so the scan below cannot find them. */
  const NOT_FOUND_BY_NAME = ["rent_buddy_safety_checkins", "rent_buddy_safety_events", "rab_cash_reports"];
  /** Tables that name a reporter and hold no report that the person filed. */
  const NOT_A_REPORT_THEY_FILED: Readonly<Record<string, string>> = {
    rent_buddy_policy_flags: "raised by the text scan, not by the person",
    reviews: "someone else's review; the report itself is in `reports`",
  };
  const REPORTER = /^(?:reporter|reported_by|reporter_id|reporter_user_id|raised_by)$/;

  /** Every table that names a reporter: the baseline's, and those a later migration creates. */
  function reporterTables(): string[] {
    const found = new Set<string>();
    for (const [table, cols] of tables) if ([...cols].some((c) => REPORTER.test(c))) found.add(table);
    for (const { sql } of migrations) {
      for (const m of sql.matchAll(/^\s*CREATE TABLE(?: IF NOT EXISTS)?\s+(?:public\.)?([a-z0-9_]+)\s*\(([\s\S]*?)^\s*\);/gim)) {
        if (/(?:^|,)\s*(?:reporter|reported_by|reporter_id|reporter_user_id|raised_by)\s+uuid/im.test(m[2])) found.add(m[1]);
      }
    }
    return [...found].sort();
  }

  it("every table that names a reporter is exported, or holds no report they filed", () => {
    const exported = new Set(EXPORT_SECTIONS.map((s) => s.table));
    const found = reporterTables();
    assert.ok(found.includes("moderation_reports") && found.includes("trail_reports"), `the scan reads the baseline and the migrations: ${found}`);
    assert.deepEqual(found, [...Object.keys(WITHHELD), ...Object.keys(NOT_A_REPORT_THEY_FILED)].filter((t) => !NOT_FOUND_BY_NAME.includes(t)).sort());
    for (const table of Object.keys(WITHHELD)) assert.ok(exported.has(table), `${table} is not exported`);
    assert.equal(NOT_INCLUDED.some((n) => /reports you filed/i.test(n)), false, "the file does not deny a report it holds");
  });

  for (const [table, withheld] of Object.entries(WITHHELD)) {
    it(`${table}: the person's own row, every column of it but the withheld ones`, async () => {
      const cols = [...tables.get(table)!];
      const section = EXPORT_SECTIONS.find((s) => s.table === table)!;
      const key = section.orderBy.at(-1)!; // the column that tells two rows apart
      const row = (owner: string, id: string) => ({ ...Object.fromEntries(cols.map((c) => [c, `${id}:${c}`])), [key]: id, [section.owners[0]]: owner, ...(section.only ? { [section.only.column]: section.only.values[0] } : {}) });
      const another = section.only ? [{ ...row(ALICE, "other"), [section.only.column]: "something else" }] : [];
      const store = { ...seed(), [table]: [row(ALICE, "hers"), row(BOB, "his"), ...another] };
      const f = await buildPersonalDataExport(makeClient(store), ALICE);
      const expected = Object.fromEntries(cols.filter((c) => !withheld.includes(c)).map((c) => [c, c === key ? "hers" : c === section.only?.column ? section.only.values[0] : `hers:${c}`]));
      assert.deepEqual(f.data[section.key], [expected]);
      for (const c of withheld) assert.ok(cols.includes(c), `${table}.${c} does not exist`);
    });
  }

  it("a safety report gives only columns migration 3700 lets its reporter read", () => {
    const sql = readFileSync(join(migrationsDir, "3700_moderation_reports_resolver_columns_withheld.sql"), "utf8");
    const grant = sql.match(/GRANT SELECT \(([^)]*)\) ON TABLE public\.moderation_reports TO anon, authenticated;/);
    assert.ok(grant, "3700 grants the reporter's columns by name");
    const readable = grant[1].split(",").map((c) => c.trim());
    assert.equal(readable.length, 12);
    for (const c of EXPORT_SECTIONS.find((s) => s.table === "moderation_reports")!.columns!) assert.ok(readable.includes(c), c);
  });
});

describe("X14 — Safe Return and emergency contacts", () => {
  const TABLES = {
    safe_return_sessions: [],
    safe_return_contacts: ["notified_at", "acknowledged_at"],
    safe_return_events: ["user_id", "metadata"],
    safe_return_live_shares: ["user_id", "last_location_snapshot_id"],
  } as Readonly<Record<string, readonly string[]>>;
  const of = (table: string) => EXPORT_SECTIONS.find((s) => s.table === table)!;

  async function press(path: string, body: Row): Promise<any> {
    const r = await fetch(`http://127.0.0.1:${port}/api/me/safe-return${path}`, {
      method: "POST", headers: { Authorization: "Bearer alice-token", "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const text = await r.text();
    assert.ok(r.ok, `POST ${path}: ${r.status} ${text}`);
    return JSON.parse(text);
  }

  it("a session set up in the app is there, with its note, its contact, its events and its location share", async () => {
    const store: Record<string, Row[]> = { ...seed(), user_follows: [], safe_return_sessions: [], feature_flags: [{ flag: "safe_return_enabled", enabled: true }] };
    store.profiles.push({ id: CAROL, handle: "carol", name: "Carol" });
    store.blocks = [];
    const client = makeWritableClient(store);
    _setTestClient(client, true as any);
    const { session } = await press("/sessions", {
      timerMinutes: 60, escalationLevel: 1, trustedCircleEnabled: true, liveShareEnabled: true, emergencyNote: "Blue jacket, room 12",
      contacts: [{ contactUserId: BOB, contactName: "Bobby", contactPhone: "+351 900 000 000", contactMethod: "in_app", canReceiveLiveLocation: true },
        { contactUserId: CAROL, contactMethod: "in_app" }],
    });
    await press(`/sessions/${session.id}/start`, {});
    const contact = store.safe_return_contacts[0];
    const { startShare } = await import("../services/safeReturn/SafeReturnLiveShareService.js");
    assert.ok(await startShare(client, session.id, ALICE, BOB, contact.id as string, 30));
    await press(`/sessions/${session.id}/confirm`, {});
    // What the server notes for itself: whether Bob was reached, a trip's host, where Alice was.
    Object.assign(contact, { notified_at: "2026-12-25T01:00:00Z" });
    Object.assign(store.safe_return_live_shares[0], { last_location_snapshot_id: "snapshot-1" });
    store.safe_return_events.push({ id: "e9", session_id: session.id, user_id: ALICE, event_type: "host_alert_incomplete", metadata: { hostId: "the-host-of-the-trip", reason: "notification_not_created" }, created_at: "2026-12-25T01:00:00Z" });

    const f = (await get()).body;
    assert.deepEqual(f.data.safeReturnSessions.map((r: Row) => [r.id, r.status, r.emergency_note, r.trusted_circle_enabled]), [[session.id, "safe", "Blue jacket, room 12", true]]);
    assert.deepEqual(f.data.safeReturnContacts.map((r: Row) => [r.session_id, r.contact_user_id, r.contact_name, r.contact_phone, r.can_receive_live_location]).sort(), [[session.id, BOB, "Bobby", "+351 900 000 000", true], [session.id, CAROL, null, null, false]]);
    assert.deepEqual(f.data.safeReturnEvents.map((r: Row) => r.event_type).sort(), ["host_alert_incomplete", "live_share_started", "safe_confirmed", "session_created", "session_started"]);
    assert.deepEqual(f.data.safeReturnShares.map((r: Row) => [r.session_id, r.recipient_user_id, r.recipient_contact_id]), [[session.id, BOB, contact.id]]);
    assert.deepEqual(f.people, { [BOB]: { handle: "bob", name: null }, [CAROL]: { handle: "carol", name: null } }, "those whom Alice chose are named, by their handle as in X6");
    for (const withheld of ["notified_at", "snapshot-1", "the-host-of-the-trip", "notification_not_created"]) assert.equal(JSON.stringify(f.data.safeReturnContacts.concat(f.data.safeReturnEvents, f.data.safeReturnShares)).includes(withheld), false, withheld);

    // Bob is somebody else's contact: that is hers to tell him, and not in his file.
    const bob = (await get("bob-token")).body;
    for (const key of ["safeReturnSessions", "safeReturnContacts", "safeReturnEvents", "safeReturnShares"]) assert.deepEqual(bob.data[key], [], key);
    assert.equal(JSON.stringify(bob.data).includes("Blue jacket"), false);
  });

  it("the emergency contacts a person saved are there, whole and in their own order, and nobody else's", async () => {
    const store = seed();
    store.profile_emergency_contacts = [{ id: "ec-b", user_id: BOB, name: "Bob's mother", phone: "+44 1", sort_order: 0 }];
    _setTestClient(makeWritableClient(store), true as any);
    for (const body of [{ name: "Marta", label: "Sister", phone: "+351 911 111 111", sortOrder: 2 }, { name: "Dr. Reis", label: "Doctor", email: "reis@example.test", sortOrder: 1 }]) {
      const r = await fetch(`http://127.0.0.1:${port}/api/me/emergency-contacts`, {
        method: "POST", headers: { Authorization: "Bearer alice-token", "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      assert.ok(r.ok, `${r.status} ${await r.text()}`);
    }
    const f = (await get()).body;
    assert.deepEqual(f.data.emergencyContacts.map((r: Row) => [r.name, r.label, r.phone, r.email]), [["Dr. Reis", "Doctor", null, "reis@example.test"], ["Marta", "Sister", "+351 911 111 111", null]]);
    assert.deepEqual(Object.keys(f.data.emergencyContacts[0]).sort(), [...tables.get("profile_emergency_contacts")!].sort(), "every column of it");
    assert.equal(JSON.stringify(f).includes("Bob's mother"), false);
    assert.equal(NOT_INCLUDED.some((n) => /emergency contacts/.test(n)), false, "the file does not deny what it holds");
  });

  it("nothing of a stranger's session comes with it, and every column is given or withheld by name", async () => {
    const store: Record<string, Row[]> = seed();
    for (const [table, withheld] of Object.entries(TABLES)) {
      const cols = [...tables.get(table)!];
      for (const c of withheld) assert.ok(cols.includes(c), `${table}.${c} does not exist`);
      const row = (who: string, owner: string) => ({ ...Object.fromEntries(cols.map((c) => [c, `${who}:${c}`])), ...(cols.includes("user_id") ? { user_id: owner } : {}), ...(table === "safe_return_sessions" ? { id: `${who}:session_id` } : {}) });
      store[table] = [row("hers", ALICE), row("his", BOB)];
    }
    const f = await buildPersonalDataExport(makeClient(store), ALICE);
    for (const [table, withheld] of Object.entries(TABLES)) {
      const mine = store[table][0];
      assert.deepEqual(f.data[of(table).key], [Object.fromEntries(Object.entries(mine).filter(([c]) => !withheld.includes(c)))], table);
    }
    assert.equal(JSON.stringify(f.data).includes("his:"), false);
  });

  it("the file says that where a person was is not in it", () => {
    assert.ok(NOT_INCLUDED.some((n) => /where you were during a Safe Return/.test(n)));
    assert.equal(NOT_INCLUDED.some((n) => /Safe Return sessions/.test(n)), false, "it does not deny what it holds");
    for (const t of ["safe_return_contacts", "safe_return_events", "safe_return_live_shares"]) assert.ok(of(t).omitWhy, `${t} says what it leaves out`);
  });
});

describe("X13 — a table that production does not have yet does not cost a person their export", () => {
  const { tables: production, enums } = JSON.parse(readFileSync(PRODUCTION_SNAPSHOT_URL, "utf8")) as { tables: Record<string, string[]>; enums: string[] };
  const awaited = EXPORT_SECTIONS.filter((s) => s.awaitsMigration);

  it("production has every table and column the export names, except in a section marked as awaiting its migration", () => {
    assert.ok(Object.keys(production).length > 400, "the snapshot was read");
    for (const s of EXPORT_SECTIONS) {
      if (s.awaitsMigration) { assert.equal(MIGRATED[s.table], s.awaitsMigration, `${s.key} names the migration that creates its table`); continue; }
      assert.ok(production[s.table], `production has no ${s.table}: the whole export would fail there. Mark ${s.key} with awaitsMigration.`);
      for (const c of [...s.owners, ...s.orderBy, ...(s.columns ?? []), ...(s.only ? [s.only.column] : [])]) assert.ok(production[s.table].includes(c), `production has no ${s.table}.${c}`);
    }
  });

  it("production knows every value that a section asks for: an unknown one would fail the read, and so the export", () => {
    // The snapshot lists enums by name. Their values are the baseline's, which is production's own structure.
    const baseline = readFileSync(BASELINE_PATH, "utf8");
    const asked = EXPORT_SECTIONS.filter((s) => s.only);
    assert.ok(asked.length > 0, "there is a section to check");
    for (const s of asked) {
      const table = baseline.match(new RegExp(`^CREATE TABLE public\\.${s.table} \\(([\\s\\S]*?)^\\);`, "m"))![1];
      const type = table.match(new RegExp(`^\\s+${s.only!.column} public\\.([a-z_]+)`, "m"))![1];
      const values = baseline.match(new RegExp(`CREATE TYPE public\\.${type} AS ENUM \\(([\\s\\S]*?)\\);`))![1].match(/[a-z_]+/g)!;
      assert.ok(enums.includes(type), `production has ${type}`);
      for (const v of s.only!.values) assert.ok(values.includes(v), `${type} has no '${v}'`);
      for (const { f, sql } of migrations) {
        assert.doesNotMatch(sql, new RegExp(`(?:ALTER TYPE\\s+(?:public\\.)?${type}\\s+RENAME|DROP TYPE(?: IF EXISTS)?\\s+(?:public\\.)?${type}\\b)`, "i"), `${f} renames or drops ${type} or a value of it`);
      }
    }
  });

  /** The service client as production builds it: supabase-js behind the migration gate, over a database that answers `answer`. */
  function gated(answer: (path: string) => Response) {
    const asked: string[] = [];
    const url = "http://database.test";
    const send = (async (input: any) => {
      const path = new URL(String(input?.url ?? input)).pathname.replace("/rest/v1/", "");
      asked.push(path);
      return answer(path);
    }) as typeof fetch;
    return { asked, client: createClient(url, "key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: withV2SchemaCapability(url, send) } }) as any };
  }

  it("without the migration the export is whole, and says that this part was not read", async () => {
    assert.ok(awaited.length > 0, "there is a section to prove this with");
    const { asked, client } = gated(() => Response.json([]));
    const f = await buildPersonalDataExport(client, ALICE);
    assert.equal(f.complete, true);
    assert.ok(asked.includes("schema_migration_ledger") && asked.includes("moderation_reports"), "the gate and the other sections were asked");
    for (const s of awaited) {
      assert.deepEqual(f.data[s.key], []);
      assert.equal(asked.includes(s.table), false, `${s.table} is not there to be asked`);
      assert.match(f.sections.find((x) => x.key === s.key)!.omitted ?? "", /not ready when this file was made, so nothing was read/);
    }
    for (const failCode of ["42P01", "PGRST205"]) {
      for (const s of awaited) assert.deepEqual((await buildPersonalDataExport(makeClient(seed(), { failTable: s.table, failCode }), ALICE)).data[s.key], []);
    }
  });

  it("when it cannot be told whether the table is there, there is no export", async () => {
    const { client } = gated((path) => path === "schema_migration_ledger" ? Response.json({ message: "down" }, { status: 500 }) : Response.json([]));
    await assert.rejects(buildPersonalDataExport(client, ALICE), (e: unknown) => e instanceof ExportReadError && awaited.some((s) => s.key === e.section));
  });

  it("with the migration its rows are read, and nothing is said to be missing", async () => {
    for (const s of awaited) {
      const store = { ...seed(), [s.table]: [{ ...Object.fromEntries([...tables.get(s.table)!].map((c) => [c, "x"])), [s.owners[0]]: ALICE }] };
      const f = await buildPersonalDataExport(makeClient(store), ALICE);
      assert.equal(f.data[s.key].length, 1);
      assert.doesNotMatch(f.sections.find((x) => x.key === s.key)!.omitted ?? "", /nothing was read/);
    }
  });
});

describe("X10 — a restricted account may still download its data", () => {
  it("GET /api/me/export is on the restricted-account allow-list", () => {
    const e = RESTRICTED_ACCOUNT_ROUTES.find((r) => r.method === "GET" && r.path === "/api/me/export");
    assert.ok(e && /OD-TRUST-5/.test(e.why));
  });
});
