/**
 * census-trust TV-4a — the admin moderation_reports queue: filter by
 * category, see what was reported, and ACT on a report.
 *
 * WHAT WAS WRONG (census-trust TV-4a, re-confirmed by grep before this change)
 * ============================================================================
 *  - No category filter: the axis a moderator triages on.
 *  - Only `place` reports were enriched; everything else was a bare UUID, and
 *    the place read discarded its error (an unreadable `places` showed every
 *    place report with no name).
 *  - "nothing updates moderation_reports.status, so the queue can only grow".
 *
 * WHAT THIS PINS — against a store-backed fake whose writes PERSIST, so every
 * assertion is about the state afterwards, not the response:
 *  1. category / status filters apply; an unknown value is refused by name.
 *  2. each supported subject type gets an `ok` snapshot with the content's own
 *     words; a deleted message shows no text; a missing row is `not_found`; a
 *     FAILED read is `unavailable` and is named in `snapshotsUnavailableFor`.
 *  3. POST …/review moves open → reviewing → actioned|dismissed; the closing
 *     decisions write the moderation_actions audit row FIRST and a failed audit
 *     leaves the report untouched; terminal states are 409; a non-admin is 403.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/adminModerationReportReview.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import adminRouter from "../routes/admin.js";
import { SNAPSHOT_EXCERPT_CHARS, SNAPSHOT_SUBJECT_TYPES } from "../lib/moderationReportSnapshots.js";
import { readFileSync as __readContract } from "node:fs";
import { fileURLToPath as __contractUrl } from "node:url";
import { dirname as __contractDir, resolve as __contractResolve } from "node:path";
import { buildSnapshotContract, contractFileText, CONTRACT_FIXTURE_PATH } from "./helpers/moderationSnapshotContract.js";

const ADMIN = "bbbbbbbb-0000-4000-8000-000000000002";
const AUTHOR = "aaaaaaaa-0000-4000-8000-000000000001";
const REPORTER = "eeeeeeee-0000-4000-8000-000000000005";
const R = (n: number) => `cccccccc-0000-4000-8000-${String(n).padStart(12, "0")}`;
const POST = "dddddddd-0000-4000-8000-000000000001";
const MSG = "dddddddd-0000-4000-8000-000000000002";
const MSG_DELETED = "dddddddd-0000-4000-8000-000000000003";
const EVENT = "dddddddd-0000-4000-8000-000000000004";
const PLACE = "dddddddd-0000-4000-8000-000000000005";
const GONE = "dddddddd-0000-4000-8000-000000000099";

type Row = Record<string, any>;

interface Fake {
  client: any;
  store: Record<string, Row[]>;
  inserts: Array<{ table: string; row: Row }>;
}

/** A PostgREST-shaped fake whose updates and inserts persist; `errorOn` tables answer an error. */
interface FakeOpts {
  role?: string;
  errorOn?: string[];
  failInsertOn?: string[];
  /** Called before each UPDATE on a table; return an error to make that update fail. */
  onUpdate?: (table: string, store: Record<string, Row[]>, n: number) => { message: string } | void;
}

function makeFake(store: Record<string, Row[]>, opts: FakeOpts = {}): Fake {
  const updateCount: Record<string, number> = {};
  const inserts: Array<{ table: string; row: Row }> = [];
  const tbl = (t: string) => (store[t] ??= []);
  const client: any = {
    auth: { getUser: async () => ({ data: { user: { id: ADMIN } }, error: null }) },
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let pending: { verb: "update" | "insert"; payload: any } | null = null, asked: string[] | null = null;
      // Only the columns that were asked for, as the database answers. A selection with more than plain names gets the whole row.
      const answer = (r: Row) => (asked ? Object.fromEntries(asked.filter((c) => c in r).map((c) => [c, r[c]])) : r);
      const fail = (opts.errorOn ?? []).includes(table);
      const err = { message: `${table} unavailable`, code: "XX000" };
      const run = (single: boolean) => {
        if (fail) return { data: null, error: err, count: null };
        if (pending?.verb === "insert") {
          if ((opts.failInsertOn ?? []).includes(table)) { pending = null; return { data: null, error: { message: "insert refused", code: "23503" } }; }
          const row = { id: `ins-${inserts.length + 1}`, ...pending.payload };
          tbl(table).push(row); inserts.push({ table, row }); pending = null;
          return { data: single ? row : [row], error: null };
        }
        if (pending?.verb === "update") {
          const n = (updateCount[table] = (updateCount[table] ?? 0) + 1);
          const hookErr = opts.onUpdate?.(table, store, n);
          if (hookErr) { pending = null; return { data: null, error: hookErr }; }
        }
        const hit = tbl(table).filter((r) => filters.every((f) => f(r)));
        if (pending?.verb === "update") { for (const r of hit) Object.assign(r, pending.payload); pending = null; }
        const shown = hit.map(answer);
        return { data: single ? shown[0] ?? null : shown, error: null, count: hit.length };
      };
      const b: any = {
        select: (columns?: string) => { asked = columns && /^[\w, ]+$/.test(columns) ? columns.split(/, */) : null; return b; },
        eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return b; },
        in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(r[c])); return b; },
        is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return b; }, gte: (c: string, v: any) => { filters.push((r) => r[c] != null && r[c] >= v); return b; },
        neq: () => b, or: () => b, order: () => b, limit: () => b, range: () => b,
        update: (p: any) => { pending = { verb: "update", payload: p }; return b; },
        insert: (p: any) => { pending = { verb: "insert", payload: Array.isArray(p) ? p[0] : p }; return b; },
        maybeSingle: async () => run(true),
        single: async () => run(true),
        then: (ok: any, bad: any) => Promise.resolve(run(false)).then(ok, bad),
      };
      return b;
    },
  };
  tbl("profiles").push({ id: ADMIN, role: opts.role ?? "admin", name: "Admin", handle: "admin" });
  return { client, store, inserts };
}

function world(): Record<string, Row[]> {
  const now = new Date().toISOString();
  const rep = (n: number, subject_type: string, subject_id: string, category: string, status = "open") =>
    ({ id: R(n), reporter_id: REPORTER, subject_type, subject_id, subject_user_id: null, category, details: "reported", status, created_at: now, resolved_at: null, resolver_id: null, resolver_note: null });
  return {
    profiles: [{ id: AUTHOR, name: "Author", handle: "author", account_status: "active", role: "user" }],
    moderation_reports: [
      rep(1, "post", POST, "harassment"),
      rep(2, "message", MSG, "scam_fraud"),
      rep(3, "message", MSG_DELETED, "harassment"),
      rep(4, "event", EVENT, "safety_concern"),
      rep(5, "place", PLACE, "wrong_photo"),
      rep(6, "post", GONE, "spam"),
      rep(7, "user", AUTHOR, "impersonation"),
      rep(8, "post", POST, "spam", "actioned"),
    ],
    posts: [{ id: POST, author_id: AUTHOR, content: "x".repeat(SNAPSHOT_EXCERPT_CHARS + 50), created_at: now, deleted_at: null }],
    messages: [
      { id: MSG, thread_id: "t1", sender_id: AUTHOR, body: "send me your card number", created_at: now, deleted_at: null },
      { id: MSG_DELETED, thread_id: "t1", sender_id: AUTHOR, body: "something removed", created_at: now, deleted_at: now },
    ],
    events: [{ id: EVENT, host_id: AUTHOR, title: "Night walk", starts_at: now, city: "Da Nang", state: "published" }],
    places: [{ id: PLACE, name: "The Grand Café", address: "1 Main St" }],
    moderation_actions: [],
  };
}

let server: http.Server;
let base: string;

function install(f: Fake) { _setTestClient(f.client, true); _setTestServiceClient(f.client); }

function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body ? JSON.stringify(body) : undefined;
    const r = http.request({ hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method, headers: { "content-type": "application/json", authorization: "Bearer t" } }, (res) => {
      let raw = ""; res.on("data", (c) => (raw += c));
      res.on("end", () => { let parsed: any; try { parsed = JSON.parse(raw); } catch { parsed = raw; } resolve({ status: res.statusCode ?? 0, body: parsed }); });
    });
    r.on("error", reject); if (payload) r.write(payload); r.end();
  });
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((r: any, _res: any, next: any) => { r.log = { info() {}, warn() {}, error() {}, debug() {} }; next(); });
  app.use(adminRouter);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => server.close());

describe("TV-4a §1 — filters", () => {
  it("category filters the queue to that category", async () => {
    install(makeFake(world()));
    const { status, body } = await call("GET", "/admin/moderation/reports?category=harassment");
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.reports.map((r: any) => r.id).sort(), [R(1), R(3)]);
  });

  it("an UNKNOWN category or status is refused by name, not answered with an empty page", async () => {
    install(makeFake(world()));
    const c = await call("GET", "/admin/moderation/reports?category=rudeness");
    assert.equal(c.status, 400);
    assert.match(String(c.body.message), /Unknown category 'rudeness'/);
    const s = await call("GET", "/admin/moderation/reports?status=resolved");
    assert.equal(s.status, 400);
    assert.match(String(s.body.message), /Unknown status 'resolved'/);
  });
});

describe("TV-4a §2 — what was reported, not a bare UUID", () => {
  it("each supported subject carries an ok snapshot in the content's own words, truncated", async () => {
    install(makeFake(world()));
    const { body } = await call("GET", "/admin/moderation/reports?status=open");
    const by = new Map(body.reports.map((r: any) => [r.id, r.subject_snapshot]));
    const post: any = by.get(R(1));
    assert.equal(post.state, "ok");
    assert.equal(post.accountableUserId, AUTHOR);
    assert.equal(String(post.excerpt).length, SNAPSHOT_EXCERPT_CHARS);
    const msg: any = by.get(R(2));
    assert.equal(msg.state, "ok");
    assert.equal(msg.excerpt, "send me your card number");
    const ev: any = by.get(R(4));
    assert.deepEqual([ev.state, ev.title, ev.city], ["ok", "Night walk", "Da Nang"]);
    const user: any = by.get(R(7));
    assert.deepEqual([user.state, user.handle], ["ok", "author"]);
    const place = body.reports.find((r: any) => r.id === R(5));
    assert.equal(place.subject_snapshot.state, "ok");
    assert.equal(place.place_name, "The Grand Café", "existing readers keep place_name");
  });

  it("a DELETED message shows no text; a missing post is not_found", async () => {
    install(makeFake(world()));
    const { body } = await call("GET", "/admin/moderation/reports?status=open");
    const del = body.reports.find((r: any) => r.id === R(3)).subject_snapshot;
    assert.equal(del.state, "ok");
    assert.equal(del.deleted, true);
    assert.equal(del.excerpt, null, "a message its author deleted must not be re-shown");
    assert.equal(body.reports.find((r: any) => r.id === R(6)).subject_snapshot.state, "not_found");
  });

  it("a FAILED read is `unavailable` — never not_found, never a null name — and the page says so", async () => {
    install(makeFake(world(), { errorOn: ["posts", "places"] }));
    const { status, body } = await call("GET", "/admin/moderation/reports?status=open");
    assert.equal(status, 200);
    const post = body.reports.find((r: any) => r.id === R(1));
    assert.equal(post.subject_snapshot.state, "unavailable"); assert.deepEqual([post.reporter_id, post.details, post.ownerUnknown], [null, null, true], "it may be about the reader");
    const place = body.reports.find((r: any) => r.id === R(5));
    assert.equal(place.subject_snapshot.state, "unavailable");
    assert.deepEqual([...body.snapshotsUnavailableFor].sort(), ["place", "post"]);
    // Other types on the same page are unaffected.
    assert.equal(body.reports.find((r: any) => r.id === R(2)).subject_snapshot.state, "ok");
  });
});

describe("TV-4a §3 — a route that ACTS on a moderation_reports row", () => {
  const row = (f: Fake, id: string) => f.store.moderation_reports.find((r) => r.id === id)!;
  const audits = (f: Fake) => f.inserts.filter((i) => i.table === "moderation_actions");

  it("open → reviewing moves the row and writes neither a moderation action nor the moderator's id", async () => {
    const f = makeFake(world()); install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(1)}/review`, { decision: "reviewing" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(row(f, R(1)).status, "reviewing");
    assert.equal(row(f, R(1)).resolver_id, null, "the moderator's id went on a row the reporter can read");
    assert.equal(row(f, R(1)).resolved_at, null, "a claim is not a resolution");
    assert.equal(audits(f).length, 0);
  });

  it("actioned: the audit row names the accountable author, the moderator and the note; the report row carries neither", async () => {
    const f = makeFake(world()); install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(2)}/review`, { decision: "actioned", note: "scam confirmed" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.audit, "recorded");
    const a = audits(f);
    assert.equal(a.length, 1);
    assert.equal(a[0].row.target_user_id, AUTHOR);
    assert.equal(a[0].row.performed_by, ADMIN);
    assert.equal(a[0].row.action_type, "report_actioned");
    assert.equal(a[0].row.reason, "scam confirmed");
    assert.equal(a[0].row.metadata.report_id, R(2));
    assert.equal(row(f, R(2)).status, "actioned");
    assert.ok(row(f, R(2)).resolved_at, "a closing decision stamps resolved_at");
    assert.equal(row(f, R(2)).resolver_id, null, "verifier finding 6: moderator identity on a reporter-readable row");
    assert.equal(row(f, R(2)).resolver_note, null, "verifier finding 6: private note on a reporter-readable row");
  });

  it("dismissed closes it too, with its own action type", async () => {
    const f = makeFake(world()); install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(4)}/review`, { decision: "dismissed" });
    assert.equal(r.status, 200);
    assert.equal(row(f, R(4)).status, "dismissed");
    assert.equal(audits(f)[0]?.row.action_type, "report_dismissed");
  });

  it("a CONCURRENT close (the claim matches no row) is a 409 and writes NO audit row", async () => {
    // Another moderator dismisses the report between this request's read and its claim.
    const f = makeFake(world(), {
      onUpdate: (table, store, n) => {
        if (table === "moderation_reports" && n === 1) store.moderation_reports.find((r) => r.id === R(2))!.status = "dismissed";
      },
    });
    install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(2)}/review`, { decision: "actioned" });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(audits(f).length, 0, "verifier finding 5(a): an audit row for an action that did not happen");
    assert.equal(row(f, R(2)).status, "dismissed", "the other moderator's decision stands");
  });

  it("an UNREADABLE owner table is a retryable 503 and nothing is written (no report closed without its audit row)", async () => {
    const f = makeFake(world(), { errorOn: ["messages"] }); install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(2)}/review`, { decision: "dismissed" });
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(row(f, R(2)).status, "open", "verifier finding 5(b): closed with no audit row");
    assert.equal(audits(f).length, 0);
  });

  it("the owner recorded at intake is used when the content has since gone", async () => {
    const w = world();
    w.moderation_reports.find((r) => r.id === R(6))!.subject_user_id = AUTHOR; // post GONE
    const f = makeFake(w); install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(6)}/review`, { decision: "actioned" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(audits(f)[0]?.row.target_user_id, AUTHOR);
  });

  it("a subject with no accountable user (an unowned place) is refused, and nothing is written", async () => {
    const f = makeFake(world()); install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(5)}/review`, { decision: "dismissed" });
    assert.equal(r.status, 409);
    assert.equal(row(f, R(5)).status, "open");
    assert.equal(audits(f).length, 0);
  });

  it("a FAILED audit write restores the report to where it was, and says so", async () => {
    const f = makeFake(world(), { failInsertOn: ["moderation_actions"] }); install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(2)}/review`, { decision: "actioned" });
    assert.equal(r.status, 500);
    assert.match(String(r.body.message), /restored to 'open'/);
    assert.equal(row(f, R(2)).status, "open", "the report closed although its audit row was never written");
    assert.equal(row(f, R(2)).resolved_at, null);
  });

  it("if the audit fails AND the restore fails, the 500 says the report is closed with no audit row", async () => {
    const f = makeFake(world(), {
      failInsertOn: ["moderation_actions"],
      onUpdate: (table, _s, n) => (table === "moderation_reports" && n === 2 ? { message: "restore refused" } : undefined),
    });
    install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(2)}/review`, { decision: "actioned" });
    assert.equal(r.status, 500);
    assert.match(String(r.body.message), /could not be restored/);
  });

  it("a terminal report cannot move again (409), and an unknown decision is 400", async () => {
    const f = makeFake(world()); install(f);
    const t = await call("POST", `/admin/moderation/reports/${R(8)}/review`, { decision: "dismissed" });
    assert.equal(t.status, 409);
    assert.equal(row(f, R(8)).status, "actioned");
    const bad = await call("POST", `/admin/moderation/reports/${R(1)}/review`, { decision: "deleted" });
    assert.equal(bad.status, 400);
    assert.equal(row(f, R(1)).status, "open");
  });

  it("an unreadable report is 503 and nothing is written; a missing one is 404", async () => {
    const down = makeFake(world(), { errorOn: ["moderation_reports"] }); install(down);
    const r = await call("POST", `/admin/moderation/reports/${R(1)}/review`, { decision: "dismissed" });
    assert.equal(r.status, 503);
    assert.equal(down.inserts.length, 0);
    const f = makeFake(world()); install(f);
    const m = await call("POST", `/admin/moderation/reports/${R(99)}/review`, { decision: "dismissed" });
    assert.equal(m.status, 404);
  });

  it("a non-admin is refused and nothing changes", async () => {
    const f = makeFake(world(), { role: "user" }); install(f);
    const r = await call("POST", `/admin/moderation/reports/${R(1)}/review`, { decision: "dismissed" });
    assert.equal(r.status, 403);
    assert.equal(row(f, R(1)).status, "open");
    assert.equal(f.inserts.length, 0);
  });
});

// ── The snapshot contract the mobile admin screen reads (verifier finding 1, 2026-10-06) ──
// The "User Reports" screen once read `text`/`body` keys the server never sends,
// and its test passed on a hand-written fixture. The fixture both sides use is
// now GENERATED from loadModerationSubjectSnapshots and committed; this test
// fails the moment the server's output and the committed file disagree, and the
// mobile test renders every entry of the same file.

describe("the moderation snapshot contract shared with the mobile admin screen", () => {
  it("the committed fixture IS what loadModerationSubjectSnapshots emits, for every subject type it reads", async () => {
    const repoRoot = __contractResolve(__contractDir(__contractUrl(import.meta.url)), "../../../..");
    const committed = __readContract(__contractResolve(repoRoot, CONTRACT_FIXTURE_PATH), "utf8");
    const built = await buildSnapshotContract();
    assert.equal(committed, contractFileText(built), `regenerate ${CONTRACT_FIXTURE_PATH} from buildSnapshotContract() and re-run the mobile ModerationReports test`);
    // Not vacuous: the text-bearing types really carry their text under the server's own keys.
    assert.equal((built.post.subject_snapshot as any).excerpt, "the reported post text");
    assert.equal((built.review.subject_snapshot as any).excerpt, "the reported review text"); assert.equal((built.review.subject_snapshot as any).photoCount, 2);
    assert.doesNotMatch(committed, /post-media|\.jpg/, "a snapshot has no address of a file");
    assert.equal((built.buddy_listing.subject_snapshot as any).displayName, "Nadia");
    assert.equal(built.unavailable.subject_snapshot.state, "unavailable");
  });

  it("every subject type the server reads has an `ok` entry in the contract, so a new reader cannot ship past the screen (VL5b N2)", async () => {
    // The fixture's reports are a hand list; without this, a reader added to
    // READERS (a `trail`, say) leaves the committed file — and so the mobile
    // test — unchanged, and the screen never learns its keys.
    const built = await buildSnapshotContract();
    const okTypes = new Set(Object.values(built).filter((e) => e.subject_snapshot.state === "ok").map((e) => e.subject_type));
    const missing = SNAPSHOT_SUBJECT_TYPES.filter((t) => !okTypes.has(t));
    assert.deepEqual(missing, [], `add a ROWS entry and a REPORTS entry for ${missing.join(", ")} to src/test/helpers/moderationSnapshotContract.ts, then regenerate ${CONTRACT_FIXTURE_PATH}`);
    // And the `unsupported` entry really names a type no reader handles.
    assert.equal(built.unsupported.subject_snapshot.state, "unsupported");
    assert.ok(!SNAPSHOT_SUBJECT_TYPES.includes(built.unsupported.subject_type), built.unsupported.subject_type);
  });
});

describe("TV-4a §2 — whose chat it is", () => {
  it("when nobody can say whose chat a reported message is in, the page is refused: the reader may be in it", async () => {
    install(makeFake(world(), { errorOn: ["messages"] }));
    const { status, body } = await call("GET", "/admin/moderation/reports?status=open");
    assert.deepEqual([status, body.reports], [500, undefined]);
  });
});

/** `store` with a storage in which `there` lies: what was signed in it, and which looks were noted. */
function withStorage(store: Record<string, Row[]>, there: string[], opts: FakeOpts = {}, bucket = "post-media") {
  const signed: Array<[string, number]> = [], f = makeFake(store, opts);
  f.client.storage = {
    getBucket: async (id: string) => ({ data: id === bucket ? { id } : null, error: null }),
    from: (name: string) => ({
      createSignedUrl: async (path: string, seconds: number) => {
        signed.push([`${name}/${path}`, seconds]);
        if (path.includes("broken")) throw new Error("storage down");
        return there.includes(`${name}/${path}`) ? { data: { signedUrl: `https://storage.test/${path}?token=t` }, error: null }
          : { data: null, error: { status: 400, statusCode: "404", message: "Object not found" } };
      },
    }),
  };
  install(f);
  return { f, signed, looks: () => f.inserts.filter((i) => i.table === "admin_access_log" && i.row["action_taken"] === "expand").map((i) => i.row) };
}

describe("the photos of a report", () => {
  const LIST = "/admin/moderation/reports?status=open", photosOf = (n: number) => `/admin/moderation/reports/${R(n)}/photos`;
  const mine = (n: number, who = REPORTER) => `post-media/${who}/179000000000${n}.jpg`;
  /** A world in which report 1 has these photos, and a storage in which `there` lies. */
  function withPhotos(columns: Row, there: string[] = [mine(1), mine(2)], opts: FakeOpts = {}, bucket = "post-media") {
    const store = world();
    Object.assign(store["moderation_reports"]![0]!, columns);
    return withStorage(store, there, opts, bucket);
  }

  it("the list says how many there are, and hands out neither a photo nor its address", async () => {
    const { signed } = withPhotos({ image_url: mine(1), details: `He followed me\n\n[Added 2026-12-24 10:00 UTC]\nPhoto: ${mine(2)}` });
    const { status, body } = await call("GET", LIST);
    const by = new Map(body.reports.map((r: any) => [r.id, r]));
    assert.deepEqual([status, (by.get(R(1)) as any).photos, (by.get(R(2)) as any).photos, signed], [200, 2, 0, []]);
    assert.ok(body.reports.every((r: any) => !("image_url" in r)));
  });

  it("a moderator opens each of them for a minute, and the look is noted with the person they belong to", async () => {
    const { signed, looks } = withPhotos({ image_url: mine(1), details: `Photo: ${mine(2)}` });
    const { status, body } = await call("GET", photosOf(1));
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.photos, [1, 2].map((n) => ({ state: "ok", url: `https://storage.test/${mine(n).slice("post-media/".length)}?token=t` })));
    assert.deepEqual(signed, [[mine(1), 60], [mine(2), 60]]);
    assert.deepEqual(looks().map((l) => [l["admin_id"], l["record_type"], l["record_id"], l["reason"]]), [[ADMIN, "profile", REPORTER, `photos of moderation report ${R(1)}`]]);
  });

  it("only what the reporter uploaded is opened: no address elsewhere and no file of somebody else", async () => {
    const { signed } = withPhotos({ image_url: mine(1, AUTHOR), details: ["https://tracker.example.com/1.jpg", mine(2, AUTHOR), `post-media/${REPORTER}/../${AUTHOR}/1.jpg`].map((x) => `Photo: ${x}`).join("\n") }, [mine(1, AUTHOR), mine(2, AUTHOR)]);
    const { body } = await call("GET", photosOf(1));
    assert.deepEqual([body.photos, signed], [Array(4).fill({ state: "not_opened" }), []]);
  });

  it("the photo stays as evidence when the reporter's account is gone, but not what stands in the words", async () => {
    withPhotos({ reporter_id: null, image_url: mine(1), details: `Photo: ${mine(2)}` });
    const { body } = await call("GET", photosOf(1));
    assert.deepEqual(body.photos.map((p: any) => p.state), ["ok", "not_opened"]);
  });

  it("a photo that is gone and one that could not be read are told apart", async () => {
    withPhotos({ image_url: mine(1), details: `Photo: post-media/${REPORTER}/broken.jpg` }, []);
    assert.deepEqual((await call("GET", photosOf(1))).body.photos, [{ state: "gone" }, { state: "unavailable" }]);
    withPhotos({ image_url: mine(1) }, [], {}, "another-bucket");
    assert.deepEqual((await call("GET", photosOf(1))).body.photos, [{ state: "unavailable" }], "the storage may only hide it");
  });

  it("stay closed for everybody else, for a report about the administrator, and where that cannot be read", async () => {
    const closed = async (n: number, world: ReturnType<typeof withPhotos>) => { const { status, body } = await call("GET", photosOf(n)); assert.equal(body.photos, undefined); assert.deepEqual([world.signed, world.looks()], [[], []]); return status; };
    assert.equal(await closed(1, withPhotos({ image_url: mine(1) }, undefined, { role: "user" })), 403);
    assert.equal(await closed(1, withPhotos({ image_url: mine(1), subject_user_id: ADMIN })), 404);
    assert.equal(await closed(1, withPhotos({ image_url: mine(1), subject_type: "post" }, undefined, { errorOn: ["posts"] })), 503);
    assert.equal(await closed(1, withPhotos({ image_url: mine(1) }, undefined, { errorOn: ["moderation_reports"] })), 503);
    assert.equal(await closed(99, withPhotos({ image_url: mine(1) })), 404);
    assert.equal((await call("GET", "/admin/moderation/reports/1/photos")).status, 400);
  });

  it("the list hides that there is one where the report may be about the administrator", async () => {
    withPhotos({ image_url: mine(1) }, undefined, { errorOn: ["posts"] });
    const { body } = await call("GET", LIST);
    const hidden = body.reports.find((r: any) => r.id === R(1));
    assert.deepEqual([hidden.ownerUnknown, hidden.photos], [true, 0]);
  });
});

describe("the photos of a reported review", () => {
  const REVIEW = "dddddddd-0000-4000-8000-000000000006", BOOKING = "dddddddd-0000-4000-8000-000000000007", STRANGER = "ffffffff-0000-4000-8000-000000000006";
  const LIST = "/admin/moderation/reports?status=open", door = (n: number) => `/admin/moderation/reports/${R(n)}/review-photos`;
  const by = (who: string, n = 1) => `post-media/${who}/179000000000${n}.jpg`, own = [by(AUTHOR, 1), by(AUTHOR, 2)];
  /** Report 9 is about this review, which is anonymous. The files of everybody are in the storage. */
  function withReview(review: Row = {}, opts: FakeOpts = {}, report: Row = {}, more: Record<string, Row[]> = {}) {
    const store: Record<string, Row[]> = { ...world(), ...more };
    store["reviews"] = [{ id: REVIEW, reviewer_id: AUTHOR, entity_type: "trip", entity_id: BOOKING, rating: 1, body: "Look at this", state: "published", visibility: "anonymous", photos: own, ...review }];
    store["moderation_reports"]!.push({ ...store["moderation_reports"]![0]!, id: R(9), subject_type: "review", subject_id: REVIEW, subject_user_id: AUTHOR, image_url: null, details: null, ...report });
    return withStorage(store, [AUTHOR, REPORTER, STRANGER, ADMIN].flatMap((who) => [by(who, 1), by(who, 2)]), opts);
  }
  const listed = async () => (await call("GET", LIST)).body.reports.find((r: any) => r.id === R(9));

  for (const state of ["published", "hidden", "removed"]) {
    it(`${state}: the list says that there are two, and the moderator opens both for a minute`, async () => {
      const { signed, looks } = withReview({ state });
      const row = await listed();
      assert.deepEqual([row.subject_snapshot.state, row.subject_snapshot.reviewState, row.subject_snapshot.photoCount, signed], ["ok", state, 2, []]);
      const { status, body } = await call("GET", door(9));
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(body.photos, own.map((ref) => ({ state: "ok", url: `https://storage.test/${ref.slice("post-media/".length)}?token=t` })));
      assert.deepEqual([signed, looks().length], [own.map((ref) => [ref, 60]), 1]);
    });
  }

  it("the snapshot has the number and never an address, and a review without photos has none", async () => {
    withReview();
    assert.doesNotMatch(JSON.stringify(await listed()), /post-media|\.jpg|storage/);
    for (const photos of [[], null]) {
      const { looks } = withReview({ photos });
      assert.equal((await listed()).subject_snapshot.photoCount, 0);
      assert.deepEqual([(await call("GET", door(9))).body, looks()], [{ photos: [] }, []]);
    }
  });

  it("every look is noted with the moderator and the report, and the note does not say who wrote the review", async () => {
    const { looks } = withReview();
    await call("GET", door(9)); await call("GET", door(9));
    assert.deepEqual(looks().map((l) => [l["admin_id"], l["record_type"], l["record_id"], l["reason"]]), Array(2).fill([ADMIN, "profile", R(9), `photos of the review in moderation report ${R(9)}`]));
    assert.ok(!JSON.stringify(looks()).includes(AUTHOR));
  });

  it("files of other people stay closed: only what the author of the review uploaded is opened", async () => {
    const others = [by(STRANGER), by(REPORTER), by(ADMIN), `/api/media/file/${by(STRANGER)}`, `post-media/${AUTHOR}/../${STRANGER}/1790000000001.jpg`, `post-media/generated-visuals/trip/${BOOKING}/1.jpg`, "https://tracker.example.com/1.jpg"];
    for (const state of ["published", "hidden", "removed"]) {
      const { signed } = withReview({ state, photos: [...others, by(AUTHOR)] });
      assert.equal((await listed()).subject_snapshot.photoCount, others.length + 1, "the moderator is told of each of them");
      const { body } = await call("GET", door(9));
      assert.deepEqual(body.photos.map((p: any) => p.state), [...others.map(() => "not_opened"), "ok"]);
      assert.deepEqual(signed, [[by(AUTHOR), 60]]);
    }
  });

  it("a review that does not say who wrote it opens nothing: nobody can say whose files it names", async () => {
    const { signed } = withReview({ reviewer_id: null, photos: [by(STRANGER)] });
    assert.deepEqual([(await call("GET", door(9))).body, signed], [{ photos: [{ state: "not_opened" }] }, []]);
  });

  it("this door and the door to the reporter's photos do not open each other's", async () => {
    const { signed } = withReview({}, {}, { image_url: by(REPORTER) });
    assert.equal((await listed()).photos, 1);
    const [ofReporter, ofReview] = [(await call("GET", `/admin/moderation/reports/${R(9)}/photos`)).body.photos.length, (await call("GET", door(9))).body.photos.length];
    assert.deepEqual([ofReporter, ofReview, signed.map(([file]) => file)], [1, 2, [by(REPORTER), ...own]]);
  });

  it("stay closed for everybody else, for the own cases of an administrator, and where that cannot be read", async () => {
    const closed = async (at: ReturnType<typeof withReview>, path = door(9)) => { const { status, body } = await call("GET", path); assert.deepEqual([body.photos, at.signed, at.looks()], [undefined, [], []]); return [status, body.message]; };
    const none = [404, "Report not found"];
    assert.equal((await closed(withReview({}, { role: "user" })))[0], 403);
    assert.deepEqual(await closed(withReview({ reviewer_id: ADMIN, photos: [by(ADMIN)] }, {}, { subject_user_id: null })), none, "their own review");
    const booking = { rent_buddy_bookings: [{ id: BOOKING, traveler_id: ADMIN, group_lead_id: null, buddy_id: "b" }], rent_buddy_profiles: [] };
    assert.deepEqual(await closed(withReview({ entity_type: "rent_buddy_booking" }, {}, {}, booking)), none, "a review of their own booking");
    assert.equal((await closed(withReview({}, { errorOn: ["reviews"] })))[0], 503);
    assert.equal((await closed(withReview({}, { errorOn: ["moderation_reports"] })))[0], 503);
    assert.deepEqual(await closed(withReview(), door(99)), none);
    assert.equal((await closed(withReview(), "/admin/moderation/reports/9/review-photos"))[0], 400);
  });

  it("a report about something else, a review that is gone and one that cannot be read now are told apart", async () => {
    const world = withReview();
    assert.deepEqual(await call("GET", door(1)).then(({ status, body }) => [status, body.message]), [404, "This report is not about a review"]);
    const from = world.f.client.from;
    world.f.client.from = (table: string) => { const b = from(table), select = b.select; if (table === "reviews") b.select = (columns: string) => (columns.includes("photos") ? { eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "timeout" } }) }) } : select(columns)); return b; };
    assert.equal((await call("GET", door(9))).status, 503);
    world.f.client.from = from;
    world.f.store["reviews"] = [];
    assert.deepEqual(await call("GET", door(9)).then(({ status, body }) => [status, body.message]), [404, "The reported review no longer exists"]);
    assert.deepEqual([world.signed, world.looks()], [[], []]);
  });
});
