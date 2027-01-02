/**
 * Story retention — the purge over the owner's archive.
 *
 * WHY THIS EXISTS
 * ---------------
 * This job deletes user content permanently, on a timer, with nobody watching.
 * The failure that matters is not "it crashed" — it is "it reported success and
 * did nothing", or "it reported nothing to do because it could not look". The
 * predecessor sweep (routes/stories.ts:973) was exactly the first shape: real
 * code, correct logic, no caller, and a tree that read as though expiry worked.
 *
 * So every assertion here is about the RESULTING STATE — what rows and objects
 * exist afterwards — never about what a call returned. supabase-js resolves on
 * database errors and `storage.remove()` resolves for a path it never touched,
 * so a return value proves nothing about the world.
 *
 * WHAT IS PINNED, AND THE TRAP EACH ONE GUARDS
 * --------------------------------------------
 *   - The ledger is written BEFORE anything is destroyed, and carries the
 *     storage path. Trap: deleting the row first loses the only record of
 *     where the bytes are, and the object becomes permanent and unfindable.
 *   - A read-back, not the remove() result, decides `object_deleted_at`. Trap:
 *     a remove that silently did nothing marks the object gone forever.
 *   - An unreadable reference table means KEEP THE BYTES. Trap: treating an
 *     outage as "no Highlight references this" deletes a live Highlight's
 *     media, which nothing can undo.
 *   - A pass with failures is never a success and never reports zero work, and
 *     the scheduler will not call itself healthy on the strength of having been
 *     attempted. Trap: the whole class of jobs that stop working quietly.
 *   - Repeated delete requests do not extend the recovery window. That one is
 *     enforced by migration 2998's trigger and rehearsed against real Postgres
 *     in src/scripts/rehearseStoryRetention.ts — a fake client cannot prove a
 *     database trigger, and pretending otherwise here would be the vacuous kind
 *     of green.
 *
 * Runtime: node:test + node:assert/strict (NOT vitest). The verdict is the exit code.
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/storyRetention.test.ts
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import {
  enqueueDueStories,
  processPurgeQueue,
  purgeExpiredEngagement,
  runStoryRetention,
  findSurvivingReferences,
  clientRoleClaim,
  derivedStoragePaths,
  splitStoragePath,
} from "../services/stories/storyRetention.js";
import {
  resolveStoryRetentionConfig,
  PUBLISHED_STORY_RETENTION,
  POLICY_ACK_TOKEN,
} from "../services/stories/storyRetentionPolicy.js";
import {
  runStoryRetentionTick,
  STORY_RETENTION_LEASE_MS,
  getStoryRetentionStatus,
  _resetStoryRetentionStatus,
} from "../lib/storyRetentionScheduler.js";

// ═══════════════════════════════════════════════════════════════════════════
// An in-memory stand-in for Supabase that applies the filters for real.
//
// Deliberately NOT a recorder of calls. A recorder would let a purge that
// filtered on the wrong column pass, because the assertion would be about the
// call rather than about which rows survived. This one holds rows, applies the
// operators the service actually uses, and is then queried for what is left.
// ═══════════════════════════════════════════════════════════════════════════

type Row = Record<string, any>;

class FakeDb {
  tables: Record<string, Row[]> = {};
  /** table -> error returned instead of rows, for the fail-closed cases. */
  readErrors: Record<string, any> = {};
  /**
   * table -> columns the database does NOT have. A query that NAMES one fails
   * with 42703; every other query on the same table still works.
   *
   * That distinction is the whole point. `readErrors` breaks a table outright,
   * which is indistinguishable from an outage and makes every caller fail
   * together. A migration that has not been applied is narrower and more
   * dangerous: most reads succeed, and only the ones mentioning the new column
   * fail. That is the shape production has today with 2998 unapplied, and it is
   * the only shape in which the order of the calls inside runStoryRetention can
   * be observed.
   */
  missingColumns: Record<string, string[]> = {};
  /** bucket -> the object paths that exist. */
  storage: Record<string, Set<string>> = {};
  /** When true, remove() resolves cleanly but leaves the object in place. */
  removeIsALie = false;
  /** When set, remove() resolves with this error. */
  removeError: any = null;

  rows(table: string): Row[] {
    this.tables[table] ??= [];
    return this.tables[table];
  }
  objects(bucket: string): Set<string> {
    this.storage[bucket] ??= new Set();
    return this.storage[bucket];
  }
}

function matches(row: Row, filters: Array<[string, string, any]>): boolean {
  return filters.every(([col, op, val]) => {
    const v = row[col];
    switch (op) {
      case "eq": return v === val;
      case "neq": return v !== val;
      case "in": return (val as any[]).includes(v);
      // No row of this file has a list or a text to look into: fileUses.test.ts asks those questions.
      case "ov": case "ilike": return false;
      case "isNull": return v === null || v === undefined;
      case "notNull": return v !== null && v !== undefined;
      case "lt": return v !== null && v !== undefined && String(v) < String(val);
      case "lte": return v !== null && v !== undefined && String(v) <= String(val);
      case "gt": return v !== null && v !== undefined && String(v) > String(val);
      // PostgREST's `.or("a.lt.X,b.lt.Y")`. Parsed and applied for real rather
      // than waved through: this fake exists to run the SELECT the service
      // actually issues, and an `or` that matched everything would make the
      // archive-deadline predicate untestable while looking tested.
      case "or": {
        const terms = String(val).split(",").map((t) => t.trim()).filter(Boolean);
        return terms.some((term) => {
          const firstDot = term.indexOf(".");
          const secondDot = term.indexOf(".", firstDot + 1);
          if (firstDot < 0 || secondDot < 0) throw new Error(`fake db: unparseable or() term ${term}`);
          const c = term.slice(0, firstDot);
          const o = term.slice(firstDot + 1, secondDot);
          const raw = term.slice(secondDot + 1);
          return matches(row, [[c, o, raw]]);
        });
      }
      default: throw new Error(`fake db: unsupported operator ${op}`);
    }
  });
}

function makeClient(db: FakeDb): any {
  const from = (table: string) => {
    const filters: Array<[string, string, any]> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitN: number | null = null;
    let firstN = 0;
    let withStory = false;
    let mode: "select" | "update" | "delete" | "upsert" = "select";
    let patch: Row | null = null;
    let upsertRows: Row[] = [];
    let upsertOpts: any = {};
    let countMode = false;
    let headMode = false;

    const selected = (): Row[] => {
      // `stories!inner(…)`: a row beside its story, whose columns can be filtered on.
      const story = (r: Row) => db.rows("stories").find((s) => s.id === r.story_id);
      const joined = db.rows(table).flatMap((r) => (!withStory ? [r] : story(r) ? [{ ...r, "stories.expires_at": story(r)!.expires_at }] : []));
      let out = joined.filter((r) => matches(r, filters));
      if (orderCol) {
        out = [...out].sort((a, b) => {
          const av = String(a[orderCol!] ?? "");
          const bv = String(b[orderCol!] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitN !== null) out = out.slice(firstN, firstN + limitN);
      return out;
    };

    /** Every column this query names, including the ones inside an `or` term. */
    const namedColumns = (): string[] => {
      const out: string[] = [];
      for (const [col, op, val] of filters) {
        if (op !== "or") { out.push(col); continue; }
        for (const term of String(val).split(",").map((t) => t.trim()).filter(Boolean)) {
          const firstDot = term.indexOf(".");
          if (firstDot > 0) out.push(term.slice(0, firstDot));
        }
      }
      if (orderCol) out.push(orderCol);
      return out;
    };

    const run = (): any => {
      const err = db.readErrors[table];
      if (err) return { data: null, error: err, count: null };

      const absent = db.missingColumns[table] ?? [];
      const named = namedColumns().find((c) => absent.includes(c));
      if (named) {
        return {
          data: null,
          count: null,
          error: { code: "42703", message: `column ${table}.${named} does not exist` },
        };
      }

      if (mode === "select") {
        const rows = selected();
        if (countMode) return { data: headMode ? null : rows, error: null, count: rows.length };
        return { data: rows.map((r) => ({ ...r })), error: null, count: null };
      }
      if (mode === "update") {
        const hit = db.rows(table).filter((r) => matches(r, filters));
        for (const r of hit) Object.assign(r, patch);
        return { data: hit.map((r) => ({ ...r })), error: null, count: null };
      }
      if (mode === "delete") {
        const keep = db.rows(table).filter((r) => !matches(r, filters));
        const removed = db.rows(table).length - keep.length;
        db.tables[table] = keep;
        return { data: null, error: null, count: removed };
      }
      // upsert
      const key = upsertOpts.onConflict ?? "id";
      for (const r of upsertRows) {
        const existing = db.rows(table).find((x) => x[key] === r[key]);
        if (existing) {
          if (!upsertOpts.ignoreDuplicates) Object.assign(existing, r);
        } else {
          db.rows(table).push({ ...r });
        }
      }
      return { data: null, error: null, count: null };
    };

    const builder: any = {
      select(cols?: string, opts?: any) {
        if (cols?.includes("stories!inner(")) withStory = true;
        if (mode !== "update" && mode !== "delete" && mode !== "upsert") mode = "select";
        if (opts?.count) countMode = true;
        if (opts?.head) headMode = true;
        return builder;
      },
      update(p: Row) { mode = "update"; patch = p; return builder; },
      delete() { mode = "delete"; return builder; },
      upsert(rows: Row | Row[], opts: any = {}) {
        mode = "upsert";
        upsertRows = Array.isArray(rows) ? rows : [rows];
        upsertOpts = opts;
        return builder;
      },
      eq(c: string, v: any) { filters.push([c, "eq", v]); return builder; },
      in(c: string, v: any[]) { filters.push([c, "in", v]); return builder; },
      neq(c: string, v: any) { filters.push([c, "neq", v]); return builder; },
      overlaps(c: string, v: any) { filters.push([c, "ov", v]); return builder; },
      ilike(c: string, v: any) { filters.push([c, "ilike", v]); return builder; },
      is(c: string, v: any) { filters.push([c, v === null ? "isNull" : "eq", v]); return builder; },
      not(c: string, op: string, v: any) {
        if (op === "is" && v === null) filters.push([c, "notNull", null]);
        else throw new Error(`fake db: unsupported not(${op})`);
        return builder;
      },
      or(expr: string) { filters.push(["", "or", expr]); return builder; },
      lt(c: string, v: any) { filters.push([c, "lt", v]); return builder; },
      lte(c: string, v: any) { filters.push([c, "lte", v]); return builder; },
      gt(c: string, v: any) { filters.push([c, "gt", v]); return builder; },
      order(c: string, o: any = {}) { orderCol = c; orderAsc = o.ascending !== false; return builder; },
      limit(n: number) { limitN = n; return builder; },
      range(from: number, to: number) { firstN = from; limitN = to - from + 1; return builder; },
      maybeSingle() {
        const r = run();
        if (r.error) return Promise.resolve({ data: null, error: r.error });
        const rows = (r.data ?? []) as Row[];
        return Promise.resolve({ data: rows[0] ?? null, error: null });
      },
      then(res: any, rej: any) { return Promise.resolve(run()).then(res, rej); },
    };
    return builder;
  };

  return {
    from,
    storage: {
      from(bucket: string) {
        return {
          async remove(paths: string[]) {
            if (db.removeError) return { data: null, error: db.removeError };
            if (!db.removeIsALie) for (const p of paths) db.objects(bucket).delete(p);
            return { data: paths.map((p) => ({ name: p })), error: null };
          },
          async list(dir: string, opts: any = {}) {
            const prefix = dir ? `${dir}/` : "";
            const names = [...db.objects(bucket)]
              .filter((p) => p.startsWith(prefix))
              .map((p) => p.slice(prefix.length))
              .filter((n) => !n.includes("/"))
              .filter((n) => (opts.search ? n.startsWith(opts.search) : true));
            return { data: names.map((name) => ({ name })), error: null };
          },
        };
      },
    },
  };
}

// ── fixtures ────────────────────────────────────────────────────────────────

const OWNER = "11111111-1111-1111-1111-111111111111";
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-09-22T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function storyPath(id: string) { return `stories/${OWNER}/${id}.jpg`; }
/**
 * A key shaped like a Supabase JWT, carrying one `role` claim. Unsigned on
 * purpose: `clientRoleClaim` reads the claim back and verifies nothing, because
 * it decides no trust — it only refuses a client whose reads RLS would filter.
 */
function roleKey(role: string): string {
  const payload = Buffer.from(JSON.stringify({ role }), "utf8").toString("base64url");
  return `header.${payload}.signature`;
}
function storyUrl(id: string) { return `post-media/${storyPath(id)}`; }

function seedStory(db: FakeDb, id: string, over: Row = {}): Row {
  const row: Row = {
    id,
    owner_id: OWNER,
    media_url: storyUrl(id),
    state: "expired",
    expires_at: iso(NOW - 400 * DAY),
    deleted_at: null,
    saved_to_highlight_id: null,
    ...over,
  };
  db.rows("stories").push(row);
  db.objects("post-media").add(storyPath(id));
  return row;
}

function freshDb(): FakeDb {
  const db = new FakeDb();
  db.tables.stories = [];
  db.tables.story_purge_queue = [];
  db.tables.highlights = [];
  db.tables.memory_items = [];
  db.tables.passport_memories = [];
  db.tables.story_views = [];
  db.tables.story_reactions = [];
  db.tables.story_replies = [];
  db.tables.job_health = [];
  return db;
}

const CFG = { archiveRetentionDays: 365, deletedRecoveryDays: 30, engagementRetentionDays: 30, divergences: [] };

// ═══════════════════════════════════════════════════════════════════════════

describe("retention policy configuration", () => {
  it("enforces the published windows when the environment says nothing", () => {
    const cfg = resolveStoryRetentionConfig({});
    assert.equal(cfg.archiveRetentionDays, PUBLISHED_STORY_RETENTION.archiveRetentionDays);
    assert.equal(cfg.deletedRecoveryDays, PUBLISHED_STORY_RETENTION.deletedRecoveryDays);
    assert.equal(cfg.engagementRetentionDays, PUBLISHED_STORY_RETENTION.engagementRetentionDays);
    assert.deepEqual(cfg.divergences, [], "a default configuration diverges from nothing");
  });

  it("ignores an unparseable override and says so, rather than coercing it", () => {
    const cfg = resolveStoryRetentionConfig({ STORY_ARCHIVE_RETENTION_DAYS: "thirty" });
    assert.equal(cfg.archiveRetentionDays, 365, "a typo must not become a retention window");
    assert.equal(cfg.divergences.length, 1);
    assert.equal(cfg.divergences[0].reason, "unparseable");
  });

  it("refuses a valid override that nobody acknowledged", () => {
    const cfg = resolveStoryRetentionConfig({ STORY_ARCHIVE_RETENTION_DAYS: "30" });
    assert.equal(cfg.archiveRetentionDays, 365, "the published promise wins without an acknowledgement");
    assert.equal(cfg.divergences[0].reason, "override_refused_no_ack");
  });

  it("honours an acknowledged override and records that the policy text is now stale", () => {
    const cfg = resolveStoryRetentionConfig({
      STORY_ARCHIVE_RETENTION_DAYS: "30",
      STORY_RETENTION_POLICY_ACK: POLICY_ACK_TOKEN,
    });
    assert.equal(cfg.archiveRetentionDays, 30);
    assert.equal(cfg.divergences[0].reason, "override_accepted");
  });

  it("refuses zero and negative windows even with an acknowledgement", () => {
    for (const bad of ["0", "-1", "3.5"]) {
      const cfg = resolveStoryRetentionConfig({
        STORY_DELETED_RECOVERY_DAYS: bad,
        STORY_RETENTION_POLICY_ACK: POLICY_ACK_TOKEN,
      });
      assert.equal(cfg.deletedRecoveryDays, 30, `"${bad}" must not become a recovery window`);
      assert.equal(cfg.divergences[0].reason, "unparseable");
    }
  });
});

describe("what the purge selects", () => {
  let db: FakeDb; let sc: any;
  beforeEach(() => { db = freshDb(); sc = makeClient(db); });

  it("enqueues an expired story past 365 days and leaves one inside the window alone", async () => {
    seedStory(db, "old", { expires_at: iso(NOW - 366 * DAY) });
    seedStory(db, "recent", { expires_at: iso(NOW - 364 * DAY) });

    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const queued = db.rows("story_purge_queue").map((r) => r.story_id).sort();
    assert.deepEqual(queued, ["old"], "only the story past its archive window is queued");
  });

  it("never queues a story saved to a Highlight, however old", async () => {
    seedStory(db, "saved", { expires_at: iso(NOW - 900 * DAY), saved_to_highlight_id: "h-1", state: "saved" });
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    assert.equal(db.rows("story_purge_queue").length, 0, "a Highlight owns those bytes, not the archive");
  });

  it("never queues a moderator-removed story", async () => {
    seedStory(db, "removed", { state: "removed", expires_at: iso(NOW - 900 * DAY) });
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    assert.equal(db.rows("story_purge_queue").length, 0, "moderation records are retained, per the privacy policy");
  });

  it("queues an owner-deleted story only after its 30-day recovery window", async () => {
    seedStory(db, "justDeleted", { state: "deleted", deleted_at: iso(NOW - 29 * DAY), expires_at: iso(NOW - 40 * DAY) });
    seedStory(db, "lapsed", { state: "deleted", deleted_at: iso(NOW - 31 * DAY), expires_at: iso(NOW - 40 * DAY) });

    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const queued = db.rows("story_purge_queue").map((r) => r.story_id).sort();
    assert.deepEqual(queued, ["lapsed"], "a story still inside its recovery window is recoverable, so it stays");
  });

  it("queues a deleted story whose archive deadline passed, even though it was deleted yesterday", async () => {
    // Expired 400 days ago, deleted yesterday. Counting only from `deleted_at`
    // would hold it another 29 days — so deleting a story would be a way to
    // keep it LONGER than leaving it alone, and a delete/recover/delete cycle
    // would hold it forever. The recovery window is capped at the archive
    // deadline the story already had.
    seedStory(db, "pastArchiveCap", {
      state: "deleted",
      deleted_at: iso(NOW - 1 * DAY),
      expires_at: iso(NOW - 400 * DAY),
    });
    // The control: same fresh deletion, but well inside its archive deadline.
    // It must stay, or the cap has swallowed the ordinary recovery window.
    seedStory(db, "insideArchive", {
      state: "deleted",
      deleted_at: iso(NOW - 1 * DAY),
      expires_at: iso(NOW - 40 * DAY),
    });

    await enqueueDueStories(sc, CFG as any, NOW, 100);

    assert.deepEqual(
      db.rows("story_purge_queue").map((r) => r.story_id).sort(),
      ["pastArchiveCap"],
      "the cap must bind past the archive deadline and nowhere else",
    );
  });

  it("queues by the clock, not by the state flag, so an unswept story still ages out", async () => {
    // state='active' past its expiry: the row never got flipped because nothing
    // flipped it. Keying retention on the flag would retain it forever.
    seedStory(db, "unswept", { state: "active", expires_at: iso(NOW - 400 * DAY) });
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    assert.deepEqual(db.rows("story_purge_queue").map((r) => r.story_id), ["unswept"]);
  });

  it("throws rather than reporting an empty archive when the table cannot be read", async () => {
    db.readErrors.stories = { code: "57014", message: "canceling statement due to statement timeout" };
    await assert.rejects(() => enqueueDueStories(sc, CFG as any, NOW, 100));
  });
});

describe("the ledger is written before anything is destroyed", () => {
  let db: FakeDb; let sc: any;
  beforeEach(() => { db = freshDb(); sc = makeClient(db); });

  it("captures the storage path while the story still exists", async () => {
    seedStory(db, "s1");
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const entry = db.rows("story_purge_queue")[0];
    assert.equal(entry.storage_bucket, "post-media");
    assert.equal(entry.storage_path, storyPath("s1"));
    assert.equal(db.rows("stories").length, 1, "enqueueing destroys nothing");
    assert.ok(db.objects("post-media").has(storyPath("s1")), "the object is untouched at enqueue time");
  });

  it("does not reset a retrying entry's backoff when the story is seen again", async () => {
    seedStory(db, "s1");
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    const entry = db.rows("story_purge_queue")[0];
    entry.attempts = 4;
    entry.next_attempt_at = iso(NOW + 4 * 60 * 60 * 1000);

    await enqueueDueStories(sc, CFG as any, NOW + 60_000, 100);

    const after = db.rows("story_purge_queue")[0];
    assert.equal(after.attempts, 4, "a re-enqueue must not restart a failing entry's backoff");
    assert.equal(db.rows("story_purge_queue").length, 1);
  });
});

describe("executing a purge", () => {
  let db: FakeDb; let sc: any;
  beforeEach(() => { db = freshDb(); sc = makeClient(db); });

  it("deletes the object and the row, verifies both, and clears the ledger", async () => {
    seedStory(db, "s1");
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.completed, 1);
    assert.equal(out.deferred, 0);
    assert.deepEqual(out.failures, []);
    assert.equal(db.rows("stories").length, 0, "the row is gone");
    assert.ok(!db.objects("post-media").has(storyPath("s1")), "the bytes are gone");
    assert.equal(db.rows("story_purge_queue").length, 0, "the ledger entry is settled and removed");
  });

  it("does NOT mark an object deleted when the read-back still finds it", async () => {
    // remove() resolves cleanly and changes nothing — the exact failure a
    // return-value check cannot see.
    db.removeIsALie = true;
    seedStory(db, "s1");
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.completed, 0, "a lie must not be counted as a completed purge");
    assert.equal(out.deferred, 1);
    assert.equal(out.failures.length, 1);
    assert.match(out.failures[0], /still listed after remove/);
    const entry = db.rows("story_purge_queue")[0];
    assert.equal(entry.object_deleted_at, null, "nothing may claim the object was deleted");
    assert.equal(entry.row_deleted_at, null, "and the row must not be deleted on top of it");
    assert.equal(db.rows("stories").length, 1, "the archive entry survives so the bytes stay findable");
  });

  it("keeps the ledger entry and grows its backoff when storage rejects the delete", async () => {
    db.removeError = { message: "503 storage unavailable" };
    seedStory(db, "s1");
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    await processPurgeQueue(sc, NOW, 100);

    const entry = db.rows("story_purge_queue")[0];
    assert.equal(entry.attempts, 1);
    assert.ok(Date.parse(entry.next_attempt_at) > NOW, "the retry is scheduled into the future");
    assert.match(entry.last_error, /503 storage unavailable/);
    assert.equal(db.rows("stories").length, 1);
  });

  it("resumes a half-finished purge without repeating the half it did", async () => {
    seedStory(db, "s1");
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    // Simulate a crash after the object went but before the row did.
    db.objects("post-media").delete(storyPath("s1"));
    const entry = db.rows("story_purge_queue")[0];
    entry.object_deleted_at = iso(NOW - 60_000);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.completed, 1);
    assert.equal(db.rows("stories").length, 0);
    assert.equal(db.rows("story_purge_queue").length, 0);
  });
});

describe("the reference guard", () => {
  let db: FakeDb; let sc: any;
  beforeEach(() => { db = freshDb(); sc = makeClient(db); });

  it("keeps the bytes when a Highlight still points at them, and still purges the story row", async () => {
    seedStory(db, "s1");
    db.rows("highlights").push({ id: "h1", owner_id: OWNER, media_url: storyUrl("s1") });
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.completed, 1);
    assert.equal(out.retained, 1);
    assert.ok(db.objects("post-media").has(storyPath("s1")), "a live Highlight's media must survive");
    assert.equal(db.rows("stories").length, 0, "the archive entry itself still ages out");
  });

  it("keeps the bytes for a Memory item and for a passport memory too", async () => {
    seedStory(db, "m1");
    seedStory(db, "p1");
    db.rows("memory_items").push({ id: "mi", media_url: storyUrl("m1") });
    db.rows("passport_memories").push({ id: "pm", photo_url: storyUrl("p1") });
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.retained, 2);
    assert.ok(db.objects("post-media").has(storyPath("m1")));
    assert.ok(db.objects("post-media").has(storyPath("p1")));
  });

  /**
   * THIS TEST USED TO PASS WHILE THE BEHAVIOUR IT NAMES WAS BROKEN, and the way
   * it did is worth keeping on the record. It asserted `out.retained +
   * out.deferred === 1` — true either way — and then guarded the only assertion
   * that could have caught the defect behind `if (surviving)`. The defect was
   * that the entry did NOT survive: an unreadable source was read as a
   * surviving reference, so the pass kept the bytes, deleted the Story row,
   * cleared the ledger entry and counted itself a success. `surviving` was
   * therefore undefined, the `if` skipped, and the test went green on exactly
   * the run it existed to redden.
   *
   * So every assertion below is unconditional, and each one names a separate
   * part of the state rather than a sum that several different outcomes satisfy.
   */
  it("FAILS CLOSED: an unreadable highlights table keeps the bytes AND the row AND the ledger entry", async () => {
    seedStory(db, "s1");
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    db.readErrors.highlights = { code: "57014", message: "statement timeout" };

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.ok(db.objects("post-media").has(storyPath("s1")), "an outage must never authorise a permanent delete");
    // The row is the only thing that points at the bytes. Keeping the bytes and
    // deleting the row is the unrecoverable combination decision 7 names: the
    // object becomes unreferenced, unfindable and permanent.
    assert.equal(db.rows("stories").length, 1, "the Story row must survive an outage");
    assert.equal(out.completed, 0, "an entry whose reference state is unknown is not settled");
    assert.equal(out.objectsDeleted, 0);
    assert.equal(out.retained, 0, "'could not read it' is not 'something references it'");
    assert.equal(out.external, 0);
    assert.equal(out.deferred, 1);

    const entry = db.rows("story_purge_queue")[0];
    assert.ok(entry, "the ledger entry must survive so a later pass can retry");
    assert.equal(entry.storage_path, storyPath("s1"), "and must keep the path to retry from");
    assert.equal(entry.object_retained_reason, null, "nothing was retained — this was a failure");
    assert.match(String(entry.last_error ?? ""), /cannot establish whether the bytes are still referenced/);
    assert.ok(
      out.failures.some((f) => /highlights\.media_url unreadable/.test(f)),
      `the pass must report the outage rather than zero work, got ${JSON.stringify(out.failures)}`,
    );
  });

  it("a real reference is still the approved outcome: bytes kept, row purged, counted as retained", async () => {
    seedStory(db, "h1");
    db.rows("highlights").push({ id: "h", media_url: storyUrl("h1") });
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.ok(db.objects("post-media").has(storyPath("h1")), "the bytes belong to the Highlight now");
    assert.equal(db.rows("stories").length, 0, "the Story row is still purged — decision 6");
    assert.equal(out.retained, 1);
    assert.equal(out.objectsDeleted, 0);
    assert.equal(out.external, 0);
    assert.equal(out.completed, 1);
    assert.deepEqual(out.failures, [], "a retention for a live reference is not a failure");
  });

  /**
   * DERIVATIVES. One upload writes up to three objects — the original, a
   * `.thumb.jpg` and a `.feed.jpg` — and only the original is ever stored in
   * `stories.media_url`. The purge used to delete that one, report success, and
   * leave the other two behind with the Story row gone, so nothing pointed at
   * them and nothing would ever look again.
   */
  it("deletes the thumbnail and the feed copy alongside the original", async () => {
    seedStory(db, "d1");
    db.objects("post-media").add(`stories/${OWNER}/d1.thumb.jpg`);
    db.objects("post-media").add(`stories/${OWNER}/d1.feed.jpg`);
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.ok(!db.objects("post-media").has(storyPath("d1")), "the original must go");
    assert.ok(!db.objects("post-media").has(`stories/${OWNER}/d1.thumb.jpg`), "and the thumbnail");
    assert.ok(!db.objects("post-media").has(`stories/${OWNER}/d1.feed.jpg`), "and the feed copy");
    assert.equal(out.objectsDeleted, 3, "three FILES went, and objectsDeleted counts files");
    assert.equal(out.completed, 1, "from one settled entry, which is what completed counts");
    assert.deepEqual(out.failures, []);
  });

  it("settles cleanly when an upload produced no derivatives at all", async () => {
    // The fail-soft upload path leaves a story with only its original, so a
    // derived name that was never created must not read as an unfinished
    // delete — absent is absent, however it got that way.
    seedStory(db, "d2");
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.completed, 1);
    assert.equal(out.objectsDeleted, 1, "one file existed and one went — never three");
    assert.deepEqual(out.failures, []);
  });

  it("DEFERS the whole entry when a sibling survives the delete", async () => {
    // removeIsALie: remove() resolves cleanly and the objects stay. The
    // original and both siblings are all still listed, so nothing may be
    // recorded as deleted — a partial delete that settled would strand the
    // survivors with the row gone.
    seedStory(db, "d3");
    db.objects("post-media").add(`stories/${OWNER}/d3.thumb.jpg`);
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    db.removeIsALie = true;

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.objectsDeleted, 0, "a remove() that changed nothing is not a delete");
    assert.equal(out.deferred, 1);
    assert.equal(db.rows("stories").length, 1, "and the row that points at them survives");
    const entry = db.rows("story_purge_queue")[0];
    assert.ok(entry, "the entry is kept for the retry");
    assert.equal(entry.object_deleted_at, null);
    assert.ok(
      out.failures.some((f) => /d3\.thumb\.jpg is still listed/.test(f)),
      `the surviving sibling must be named, got ${JSON.stringify(out.failures)}`,
    );
  });

  /**
   * The owner's rule, 2026-10-02: normal story expiry must preserve media that
   * a permanent Highlight still references.
   *
   * The three reference columns are all client-supplied strings —
   * `routes/highlights.ts` stores `d.mediaUrl`, `routes/memories.ts:2024`
   * stores `parsed.data.mediaUrl`, `PassportMemoryService.ts:115` stores
   * `input.photoUrl` — so nothing on the server constrains a saved reference to
   * the ORIGINAL path. A save made from the feed-sized render stores the
   * `.feed.jpg`. Deriving the sibling names and deleting them with the original
   * therefore took bytes a live reference was rendering: the fix for deleting
   * too little must not become a fix that deletes too much.
   *
   * A Story saved to a Highlight through its own route carries
   * `saved_to_highlight_id` and never enqueues at all, so the case that reaches
   * here is a reference created independently of the Story row.
   */
  it("keeps the derived copy a permanent Highlight points at, and deletes only what nothing claims", async () => {
    seedStory(db, "d4");
    db.objects("post-media").add(`stories/${OWNER}/d4.thumb.jpg`);
    db.objects("post-media").add(`stories/${OWNER}/d4.feed.jpg`);
    // Permanent: expires_at null. It points at the feed copy, NOT at the
    // original that `stories.media_url` carries.
    db.rows("highlights").push({
      id: "h",
      media_url: `post-media/stories/${OWNER}/d4.feed.jpg`,
      expires_at: null,
    });
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.ok(
      db.objects("post-media").has(`stories/${OWNER}/d4.feed.jpg`),
      "the permanent Highlight renders this file — expiry must not take it",
    );
    assert.ok(!db.objects("post-media").has(storyPath("d4")), "the original is claimed by nothing");
    assert.ok(!db.objects("post-media").has(`stories/${OWNER}/d4.thumb.jpg`), "nor is the thumbnail");
    assert.equal(out.objectsDeleted, 2, "two files went, and objectsDeleted counts files");
    assert.equal(out.retained, 1, "the kept file is reported as kept, never as deleted");
    assert.equal(out.completed, 1, "from one settled entry");
    assert.equal(db.rows("stories").length, 0, "the Story row is still purged — decision 6");
    assert.deepEqual(out.failures, [], "keeping a referenced file is the approved outcome, not a failure");
    assert.equal(db.rows("story_purge_queue").length, 0, "and the ledger entry settles");
  });

  /**
   * THE THREAD THE WHOLE GUARD HANGS BY. The reads above carry no visibility
   * filter — no `expires_at`, no `deleted_at`, no `archived_at` — which is
   * exactly why a PERMANENT Highlight's NULL expiry still counts as a surviving
   * reference. But RLS on `highlights` hides a private Highlight from everyone
   * but its owner, so the same read on a user key returns zero rows for a
   * Highlight it cannot see, and zero rows here does not mean "hidden", it
   * means "nothing references these bytes" — which deletes them.
   *
   * So the client is not assumed. A classifiable non-service key is refused
   * before any read, loudly, rather than answering "no references" from behind
   * a filter it cannot see.
   */
  it("refuses to decide what is safe to delete when handed a user-scoped client", async () => {
    const user: any = makeClient(db);
    user.supabaseKey = roleKey("authenticated");
    await assert.rejects(
      () => findSurvivingReferences(user, [storyUrl("r1")]),
      /were handed a "authenticated" client/,
      "a user key must stop the pass, not quietly report an empty reference set",
    );

    const anon: any = makeClient(db);
    anon.supabaseKey = roleKey("anon");
    await assert.rejects(() => findSurvivingReferences(anon, [storyUrl("r1")]), /"anon" client/);

    // CONTROL: the client the job actually runs on is not refused.
    const svc: any = makeClient(db);
    svc.supabaseKey = roleKey("service_role");
    const out = await findSurvivingReferences(svc, [storyUrl("r1")]);
    assert.equal(out.size, 0, "no references seeded, and service_role is allowed to say so");
  });

  it("classifies only the keys it can actually read, and says so by returning null", () => {
    assert.equal(clientRoleClaim({ supabaseKey: roleKey("service_role") } as any), "service_role");
    // Not classifiable, and allowed through rather than guessed at: the newer
    // key format carries no claims, a test double carries no key, and a
    // three-part string is not necessarily a JWT.
    assert.equal(clientRoleClaim({ supabaseKey: "sb_secret_not_a_jwt" } as any), null);
    assert.equal(clientRoleClaim({} as any), null);
    assert.equal(clientRoleClaim({ supabaseKey: "a.b.c" } as any), null);
    assert.equal(clientRoleClaim({ supabaseKey: roleKey("") } as any), null);
  });

  it("never derives a sibling name from a name that is already a sibling", () => {
    // `x.thumb.jpg` would give `x.thumb.thumb.jpg`, a path that has never
    // existed — and a listing that does not show it would read as a confirmed
    // delete of a file nobody ever made.
    assert.deepEqual(derivedStoragePaths("u/1.thumb.jpg"), []);
    assert.deepEqual(derivedStoragePaths("u/1.feed.jpg"), []);
    assert.deepEqual(derivedStoragePaths("u/1.jpg"), ["u/1.thumb.jpg", "u/1.feed.jpg"]);
    // A video has a still picture beside it, whose name keeps the whole name of
    // the video. The server makes none in a folder that an app could write to.
    assert.deepEqual(derivedStoragePaths("u/1.mp4"), ["u/1.thumb.jpg", "u/1.feed.jpg", "u/1.mp4.poster.jpg"]);
    assert.deepEqual(derivedStoragePaths("u/1.mp4.poster.jpg"), []);
    assert.deepEqual(derivedStoragePaths("stories/u/1.mp4"), ["stories/u/1.thumb.jpg", "stories/u/1.feed.jpg"]);
    // No extension, and a dot that belongs to a directory, both give no base.
    assert.deepEqual(derivedStoragePaths("u/1"), []);
    assert.deepEqual(derivedStoragePaths("u.v/1"), []);
  });

  it("counts 'never ours' apart from 'ours, kept on purpose'", async () => {
    // A media_url outside every app bucket: there is no object of ours to
    // delete, which is not the same answer as choosing to keep one.
    seedStory(db, "x1", { media_url: "https://images.example.com/not-ours.jpg" });
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.external, 1, "an URL claiming no app object is external, not retained");
    assert.equal(out.retained, 0);
    assert.equal(out.objectsDeleted, 0);
    assert.equal(out.completed, 1, "the entry still settles — there was nothing of ours to wait for");
  });

  it("treats a table that does not exist as an establishable absence of references", async () => {
    seedStory(db, "s1");
    db.readErrors.memory_items = { code: "42P01", message: 'relation "memory_items" does not exist' };
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    assert.equal(out.completed, 1);
    assert.equal(out.retained, 0, "a missing table holds no references — that is a result, not an outage");
    assert.ok(!db.objects("post-media").has(storyPath("s1")));
  });

  it("tags an outage as unverifiable, and names the table, rather than passing for a reference", async () => {
    db.readErrors.passport_memories = { code: "57014", message: "statement timeout" };
    const refs = await findSurvivingReferences(makeClient(db), [storyUrl("x")]);
    const verdict = refs.get(storyUrl("x"))!;
    // The tag is the whole point: a caller that only had the string could not
    // tell this apart from "referenced by highlights.media_url", and did not.
    assert.equal(verdict.kind, "unverifiable");
    assert.match(verdict.detail, /passport_memories\.photo_url unreadable/);
  });

  it("a real reference found in a later source outranks an earlier source's outage", async () => {
    // Order independence matters: `highlights` is read first and cannot answer,
    // `memory_items` is read second and says yes. The settled answer must win,
    // because retaining for a named reference lets the row be purged while an
    // unverifiable verdict must not.
    db.readErrors.highlights = { code: "57014", message: "statement timeout" };
    db.rows("memory_items").push({ id: "mi", media_url: storyUrl("x") });

    const refs = await findSurvivingReferences(makeClient(db), [storyUrl("x")]);

    assert.equal(refs.get(storyUrl("x"))!.kind, "referenced");
    assert.match(refs.get(storyUrl("x"))!.detail, /memory_items\.media_url/);
  });
});

describe("a file belongs to the person its path names", () => {
  const SOMEONE_ELSE = "22222222-2222-2222-2222-222222222222";
  let db: FakeDb; let sc: any;
  beforeEach(() => { db = freshDb(); sc = makeClient(db); });

  it("keeps a file whose path names another person, with its copies, and settles the entry for good", async () => {
    for (const [id, bucket, path] of [
      ["a", "post-media", `${SOMEONE_ELSE}/photo.jpg`],
      ["b", "post-media", `stories/${SOMEONE_ELSE}/photo.jpg`],
      ["c", "profile-media", `avatars/${SOMEONE_ELSE}/photo.jpg`],
      ["d", "post-media", "covers/no-owner.jpg"],
    ] as const) {
      seedStory(db, id, { media_url: `${bucket}/${path}` });
      db.objects(bucket).add(path);
      db.objects(bucket).add(path.replace(".jpg", ".feed.jpg"));
    }
    await enqueueDueStories(sc, CFG as any, NOW, 100);

    const out = await processPurgeQueue(sc, NOW, 100);

    for (const [bucket, path] of [["post-media", `${SOMEONE_ELSE}/photo`], ["post-media", `stories/${SOMEONE_ELSE}/photo`], ["profile-media", `avatars/${SOMEONE_ELSE}/photo`], ["post-media", "covers/no-owner"]] as const) {
      assert.ok(db.objects(bucket).has(`${path}.jpg`), `${path} must stay`);
      assert.ok(db.objects(bucket).has(`${path}.feed.jpg`), `${path} feed copy must stay`);
    }
    assert.equal(out.objectsDeleted, 0);
    assert.equal(out.retained, 4, "counted as kept, not as deleted");
    assert.equal(out.completed, 4);
    assert.deepEqual(out.failures, [], "keeping the file is the outcome, not a failure");
    assert.equal(db.rows("stories").length, 0, "the Story itself still ends");
    assert.equal(db.rows("story_purge_queue").length, 0, "and nothing is left to try again");
    const again = await processPurgeQueue(sc, NOW + DAY, 100);
    assert.equal(again.completed + again.deferred, 0);
  });

  it("settles that entry even while the reference tables cannot be read, because nothing is removed", async () => {
    seedStory(db, "a", { media_url: `post-media/${SOMEONE_ELSE}/photo.jpg` });
    db.objects("post-media").add(`${SOMEONE_ELSE}/photo.jpg`);
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    db.readErrors.highlights = { code: "57014", message: "timeout" };
    const out = await processPurgeQueue(sc, NOW, 100);
    assert.equal(out.retained, 1);
    assert.ok(db.objects("post-media").has(`${SOMEONE_ELSE}/photo.jpg`));
    assert.equal(db.rows("story_purge_queue").length, 0);
  });

  it("removes the owner's own file in the flat form too", async () => {
    seedStory(db, "a", { media_url: `post-media/${OWNER}/a.jpg` });
    db.objects("post-media").add(`${OWNER}/a.jpg`);
    await enqueueDueStories(sc, CFG as any, NOW, 100);
    const out = await processPurgeQueue(sc, NOW, 100);
    assert.equal(out.completed, 1);
    assert.equal(out.retained, 0);
    assert.ok(!db.objects("post-media").has(`${OWNER}/a.jpg`));
  });
});

describe("engagement purge", () => {
  let db: FakeDb; let sc: any;
  beforeEach(() => { db = freshDb(); sc = makeClient(db); });

  it("purges viewers, reactions and replies at 30 days while the story itself stays", async () => {
    seedStory(db, "s1", { expires_at: iso(NOW - 31 * DAY) });
    db.rows("story_views").push({ story_id: "s1", viewer_id: "v1" });
    db.rows("story_reactions").push({ story_id: "s1", user_id: "v1", emoji: "🔥" });
    db.rows("story_replies").push({ id: "r1", story_id: "s1", user_id: "v1", message: "nice" });

    const out = await purgeExpiredEngagement(sc, CFG as any, NOW, 100);

    assert.deepEqual(out.failures, []);
    assert.equal(db.rows("story_views").length, 0);
    assert.equal(db.rows("story_reactions").length, 0);
    assert.equal(db.rows("story_replies").length, 0);
    assert.equal(db.rows("stories").length, 1, "the archive keeps the story for its full 365 days");
  });

  it("leaves engagement alone inside the 30-day window", async () => {
    seedStory(db, "s1", { expires_at: iso(NOW - 29 * DAY) });
    db.rows("story_views").push({ story_id: "s1", viewer_id: "v1" });

    await purgeExpiredEngagement(sc, CFG as any, NOW, 100);

    assert.equal(db.rows("story_views").length, 1);
  });

  it("reports a failure when rows survive the purge instead of counting it done", async () => {
    seedStory(db, "s1", { expires_at: iso(NOW - 31 * DAY) });
    db.rows("story_views").push({ story_id: "s1", viewer_id: "v1" });
    // A delete that resolves and changes nothing: the shape supabase-js gives
    // for a rejected statement.
    const sc2 = makeClient(db);
    const realFrom = sc2.from.bind(sc2);
    sc2.from = (t: string) => {
      const b = realFrom(t);
      if (t === "story_views") b.delete = () => ({ ...b, then: (r: any) => Promise.resolve({ error: null }).then(r) });
      return b;
    };

    const out = await purgeExpiredEngagement(sc2, CFG as any, NOW, 100);

    assert.ok(out.failures.some((f) => /story_views rows survived/.test(f)), `expected a survival failure, got ${JSON.stringify(out.failures)}`);
  });
});

describe("the scheduler never launders an attempt into health", () => {
  let db: FakeDb; let sc: any;
  beforeEach(() => { db = freshDb(); sc = makeClient(db); _resetStoryRetentionStatus(); });

  it("records a success only when the pass had no failures at all", async () => {
    seedStory(db, "s1");
    await runStoryRetentionTick(sc);

    const st = getStoryRetentionStatus();
    assert.ok(st.lastAttemptAt, "the attempt is recorded");
    assert.ok(st.lastSuccessAt, "and so is the success");
    assert.equal(st.consecutiveFailures, 0);
    assert.equal(db.rows("job_health")[0].last_success_at, st.lastSuccessAt);
  });

  it("records the attempt but NOT a success when the archive cannot be read", async () => {
    db.readErrors.stories = { code: "57014", message: "statement timeout" };

    await runStoryRetentionTick(sc);

    const st = getStoryRetentionStatus();
    assert.ok(st.lastAttemptAt, "the attempt happened and is visible");
    assert.equal(st.lastSuccessAt, null, "a pass that could not look is not a success");
    assert.equal(st.consecutiveFailures, 1);
    assert.ok(st.lastFailures.length > 0, "and it reports the failure rather than zero work");
    assert.equal(db.rows("job_health")[0].last_success_at, undefined, "no success is persisted");
  });

  /**
   * THE LEASE. The cadence no longer lives only in this process's timer: an
   * Autoscale host suspends an idle container, so the schedule has to come from
   * outside and two callers can now overlap. These cases are about the skip
   * being its OWN outcome — a skip counted as a failure would make an ordinary
   * overlap look like a broken purge, and a skip counted as an attempt would
   * hide a missed hour.
   */
  it("a second concurrent tick does no work and is not a failure", async () => {
    seedStory(db, "s1");
    await runStoryRetentionTick(sc);
    const afterFirst = getStoryRetentionStatus();
    seedStory(db, "s2");

    const st = await runStoryRetentionTick(sc);

    assert.ok(st.lastSkippedAt, "the skip is recorded as itself");
    assert.equal(st.consecutiveFailures, 0, "an overlap is not a failure");
    assert.deepEqual(st.lastFailures, [], "and reports no failure text");
    assert.equal(
      st.lastAttemptAt, afterFirst.lastAttemptAt,
      "a skipped tick must not claim an attempt it did not make",
    );
    assert.equal(
      st.lastSuccessAt, afterFirst.lastSuccessAt,
      "and must not move the success timestamp either",
    );
  });

  it("claims the job once the lease has aged out, so a late trigger is never dropped", async () => {
    seedStory(db, "s1");
    await runStoryRetentionTick(sc);
    // Age the claim past the lease window without touching the success stamp.
    const stale = new Date(Date.now() - (STORY_RETENTION_LEASE_MS + 60_000)).toISOString();
    db.rows("job_health")[0].last_run_at = stale;
    seedStory(db, "s2");

    const st = await runStoryRetentionTick(sc);

    assert.notEqual(st.lastAttemptAt, stale, "an aged lease is claimable");
    assert.equal(st.consecutiveFailures, 0);
    assert.equal(db.rows("stories").length, 0, "and the second Story was actually purged");
  });

  it("runs anyway when the lease itself cannot be read — a broken ledger must not stop retention", async () => {
    // Deliberately the opposite choice from the purge's own fail-closed rule:
    // a purge that cannot establish a reference must not delete, but a
    // scheduler that cannot read its own bookkeeping must still run, because a
    // skipped hour is absorbed by nothing while a duplicate pass is absorbed by
    // the ledger.
    seedStory(db, "s1");
    db.readErrors.job_health = { code: "57014", message: "statement timeout" };

    const st = await runStoryRetentionTick(sc);

    assert.ok(st.lastAttemptAt, "the pass ran");
    assert.equal(st.lastSkippedAt, null, "an unreadable lease is not a held lease");
    assert.equal(db.rows("stories").length, 0, "and it purged");
  });

  it("counts a configuration divergence as a failed pass, not a quiet substitution", async () => {
    seedStory(db, "s1");
    await runStoryRetentionTick(sc);
    _resetStoryRetentionStatus();

    const db2 = freshDb();
    seedStory(db2, "s1");
    const sc2 = makeClient(db2);
    const prev = process.env.STORY_ARCHIVE_RETENTION_DAYS;
    process.env.STORY_ARCHIVE_RETENTION_DAYS = "30";
    try {
      await runStoryRetentionTick(sc2);
    } finally {
      if (prev === undefined) delete process.env.STORY_ARCHIVE_RETENTION_DAYS;
      else process.env.STORY_ARCHIVE_RETENTION_DAYS = prev;
    }

    const st = getStoryRetentionStatus();
    assert.equal(st.lastSuccessAt, null, "an ignored override must not pass silently");
    assert.ok(st.lastFailures.some((f) => /STORY_ARCHIVE_RETENTION_DAYS/.test(f)));
  });
});

describe("one full pass", () => {
  it("reports every number an operator needs and destroys exactly what it should", async () => {
    const db = freshDb();
    const sc = makeClient(db);
    seedStory(db, "purgeMe");
    seedStory(db, "keepBytes");
    db.rows("highlights").push({ id: "h", media_url: storyUrl("keepBytes") });
    seedStory(db, "tooYoung", { expires_at: iso(NOW - 10 * DAY) });
    db.rows("story_views").push({ story_id: "purgeMe", viewer_id: "v" });

    const report = await runStoryRetention(sc, { now: NOW });

    assert.deepEqual(report.failures, []);
    assert.equal(report.enqueuedArchive, 2);
    assert.equal(report.completed, 2);
    assert.equal(report.retained, 1);
    assert.equal(report.backlog, 0);
    assert.deepEqual(db.rows("stories").map((r) => r.id), ["tooYoung"], "only the young story survives");
    assert.ok(!db.objects("post-media").has(storyPath("purgeMe")), "unreferenced bytes go");
    assert.ok(db.objects("post-media").has(storyPath("keepBytes")), "referenced bytes stay");
    assert.ok(db.objects("post-media").has(storyPath("tooYoung")), "in-window bytes stay");
  });

  // The ORDER of the two calls inside runStoryRetention is load-bearing, and
  // nothing but the order enforces it. This is the state production is in right
  // now: 2998 is not applied there, so `stories.deleted_at` does not exist.
  //
  // enqueueDueStories runs first and its second query names that column, so
  // PostgREST answers 42703 and the pass throws before purgeExpiredEngagement
  // is reached. Nothing is deleted. That is exactly why index.ts is allowed to
  // start this scheduler on a deployment whose database has not had 2998.
  //
  // The surviving rows are the assertion, not the rejection. The engagement
  // purge selects stories on `expires_at` alone, which still WORKS on such a
  // database — so if it ran first it would delete viewers, reactions and
  // replies with no purge ledger behind them, and runStoryRetention would still
  // reject afterwards. Asserting only the rejection would pass either way.
  // Mutation-tested by swapping the two calls: this case then fails on all
  // three counts, and with `readErrors.stories` instead of `missingColumns` it
  // did NOT — which is how the weaker first version of this test was caught.
  it("aborts before deleting any engagement row when deleted_at is not in the database", async () => {
    const db = freshDb();
    const sc = makeClient(db);
    seedStory(db, "old");
    db.rows("story_views").push({ story_id: "old", viewer_id: "v" });
    db.rows("story_reactions").push({ story_id: "old", user_id: "v" });
    db.rows("story_replies").push({ story_id: "old", user_id: "v", message: "hi" });

    db.missingColumns.stories = ["deleted_at"];

    // supabase-js hands back a plain object, not an Error, so match on its
    // fields rather than a message regex — and on the CODE, so this case cannot
    // pass on some unrelated rejection.
    await assert.rejects(
      () => runStoryRetention(sc, { now: NOW }),
      (err: any) => err?.code === "42703" && String(err?.message).includes("deleted_at"),
    );

    assert.equal(db.rows("story_views").length, 1, "viewers survive a database without 2998");
    assert.equal(db.rows("story_reactions").length, 1, "reactions survive a database without 2998");
    assert.equal(db.rows("story_replies").length, 1, "replies survive a database without 2998");
  });
});

describe("storage path splitting", () => {
  it("lists the directory, not the object — a full path returns an empty listing", () => {
    assert.deepEqual(splitStoragePath("stories/uid/abc.jpg"), { dir: "stories/uid", base: "abc.jpg" });
    assert.deepEqual(splitStoragePath("flat.jpg"), { dir: "", base: "flat.jpg" });
  });
});
