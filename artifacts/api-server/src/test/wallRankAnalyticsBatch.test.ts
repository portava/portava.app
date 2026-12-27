/**
 * PERF-004 — the Wall's scored-candidate analytics go out in batches.
 *
 * WHAT CHANGED
 *   rankForYou ranks its whole candidate pool on every page, and the ranker
 *   records one `ranking_item_scored` row in rank_events per candidate. On the
 *   ordinary For You path each row was a request of its own: 150 of the 224
 *   calls one first page issued on the benchmark corpus. The ranker already
 *   knew how to send them up to 128 at a time (`batchScoredAnalytics`), and
 *   the Roam catalog path already asked for it. Now every For You ranking does.
 *
 * WHAT MUST NOT CHANGE, AND WHERE EACH IS HELD
 *
 *   1. THE ROWS. Batching may change how many statements carry the rows, never
 *      which rows are written. Group 1 runs the ranker twice on the same input,
 *      once each way, and compares every rank_events row of every event type as
 *      a multiset — and the ranking output with it. Group 2 states the Wall's
 *      rows from the contract: one per distinct candidate, on the `wall`
 *      surface, for this viewer and this session.
 *
 *   2. A REFUSED ROW COSTS ONLY ITSELF. One statement is one transaction, so a
 *      row the database refuses takes its whole statement with it. The ranker
 *      answers a data rejection (SQLSTATE class 22 or 23) by halving the batch
 *      until the refused row stands alone. Group 3 uses a fake that refuses a
 *      statement WHOLE, as PostgreSQL does, and checks every other row lands
 *      exactly once.
 *
 *   3. A LOST REQUEST IS LOGGED AND NOT REPLAYED. A timeout or a dropped
 *      connection is not evidence about any row, and the outcome on the server
 *      is unknown, so the batch is not sent again. That loses up to 128 rows
 *      where the per-candidate writes lost one. Group 3 pins the size of that
 *      loss so it cannot grow unnoticed.
 *
 *   4. THE RESPONSE NEVER WAITS. The writes are not awaited: a database that
 *      never answers an insert, or throws on one, must not delay or change the
 *      page. Group 2.
 *
 * The fake answers on a LATER turn of the event loop, like a database, so a
 * write that was wrongly awaited would be visible as a wait.
 *
 * Pure and offline.
 */
import { describe, it, before, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { rankItems } from "../services/ranking/DiscoveryRankingService.js";
import type { RankingInput, RankingViewerContext } from "../services/ranking/DiscoveryRankingService.js";
import { RankingEvent } from "../services/ranking/rankingAnalytics.js";
import {
  rankForYou, FOR_YOU_ANALYTICS_SURFACE, FOR_YOU_WEIGHT_PROFILE, WALL_RANK_VERSION,
} from "../services/wall/WallRankingService.js";
import { logger } from "../lib/logger.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";

// This file mocks setTimeout, and the logger's transport starts on a real one.
before(async () => { await awaitLoggerTransportReady(); });

const VIEWER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const FATIGUED_CREATOR = "cccccccc-cccc-4ccc-8ccc-000000000009";
const SESSION = "perf004-session";
const SNAPSHOT = "2026-12-01T12:00:00.000Z";
const NOW_MS = Date.parse(SNAPSHOT);
/** The ranker's batch size. Stated here, not imported: a change to it should be a decision. */
const BATCH = 128;

const FLAGS = {
  rankingEnabled: true, explorationEnabled: false, activityBoostEnabled: false,
  experimentEnabled: false, shadowMode: false,
} as any;
const overrides = () => ({ activityScores: new Map(), fatiguedCreators: new Set([FATIGUED_CREATOR]), flags: FLAGS }) as any;

// ── The fake database ────────────────────────────────────────────────────────

type Row = Record<string, any>;
interface Statement { table: string; rows: Row[]; outcome: "landed" | "refused" | "failed" | "threw" | "unanswered" }
interface FakeOptions {
  /** A SQLSTATE if the database would refuse this row, else null. */
  refuse?: (row: Row) => string | null;
  /** What happens to the n-th rank_events statement (0-based) regardless of its rows. */
  transport?: (n: number, rows: Row[]) => "timeout" | "throw" | "never" | null;
}

function fakeDb(opts: FakeOptions = {}) {
  const statements: Statement[] = [];
  const landed: Row[] = [];
  let reads = 0;
  const later = <T>(value: T) => new Promise<T>((resolve) => setImmediate(() => resolve(value)));
  const from = (table: string) => {
    const read: any = {
      select: () => read, eq: () => read, neq: () => read, in: () => read, gte: () => read, lte: () => read,
      gt: () => read, lt: () => read, is: () => read, not: () => read, or: () => read, order: () => read,
      limit: () => read, maybeSingle: () => later({ data: null, error: null }),
      then: (ok: any, no: any) => { reads++; return later({ data: [], error: null }).then(ok, no); },
      insert(payload: Row | Row[]) {
        const rows = Array.isArray(payload) ? payload : [payload];
        const n = statements.filter((s) => s.table === table).length;
        const how = table === "rank_events" ? opts.transport?.(n, rows) ?? null : null;
        if (how === "throw") { statements.push({ table, rows, outcome: "threw" }); throw new Error("connection reset"); }
        if (how === "never") { statements.push({ table, rows, outcome: "unanswered" }); return new Promise(() => {}); }
        if (how === "timeout") {
          statements.push({ table, rows, outcome: "failed" });
          return later({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
        }
        // One statement is one transaction: a single refused row refuses them all.
        const sqlstate = rows.map((r) => opts.refuse?.(r) ?? null).find((c) => c !== null) ?? null;
        if (sqlstate) {
          statements.push({ table, rows, outcome: "refused" });
          return later({ data: null, error: { code: sqlstate, message: `refused (${sqlstate})` } });
        }
        statements.push({ table, rows, outcome: "landed" });
        landed.push(...rows.map((r) => ({ ...r, __table: table })));
        return later({ data: null, error: null });
      },
    };
    return read;
  };
  return {
    sc: { from } as any, statements, landed,
    readCount: () => reads,
    events: () => statements.filter((s) => s.table === "rank_events"),
    scored: () => statements.filter((s) => s.table === "rank_events" && s.rows[0]?.event_type === RankingEvent.ITEM_SCORED),
    landedEvents: () => landed.filter((r) => r.__table === "rank_events"),
  };
}

/** Let every fire-and-forget write, and every split it leads to, run out. */
async function quiet(db: ReturnType<typeof fakeDb>): Promise<void> {
  let seen = -1;
  while (seen !== db.statements.length) {
    seen = db.statements.length;
    for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r));
  }
}

/** A row without the one field that is a clock reading. */
const identity = (r: Row) => JSON.stringify([r.event_type, r.item_id, r.content_type, r.surface, r.user_id, r.session_id, r.outcome]);
const multiset = (rows: Row[]) => rows.map(identity).sort();
/** The rows a pool of Wall objects must leave behind, whole, whatever route they took. */
const rowsFor = (pool: any[], session = SESSION) => multiset(pool.map((p) => ({
  event_type: RankingEvent.ITEM_SCORED, item_id: p.canonicalObjectId, content_type: p.objectType,
  surface: "wall", user_id: VIEWER_ID, session_id: session, outcome: "analytics",
})));
const COLUMNS = ["content_type", "event_type", "item_id", "outcome", "served_at", "session_id", "surface", "user_id"];

// ── Fixtures ─────────────────────────────────────────────────────────────────

function viewer(): RankingViewerContext {
  return {
    viewerId: VIEWER_ID, travelStyles: ["adventure"], preferredLanguages: ["en"], preferredCities: ["paris"],
    currentCity: "paris", currentCountry: "FR", lat: 48.85, lng: 2.35, viewerAge: null,
    followedCreatorIds: new Set<string>(), mutedCreatorIds: new Set<string>(), blockedCreatorIds: new Set<string>(),
    seenItemIds: new Set<string>(), sessionId: SESSION, lastActiveAt: null,
  } as RankingViewerContext;
}

/**
 * n candidates that do not all behave alike: every 11th is refused by the
 * eligibility gate (an INELIGIBLE row and no SCORED row), every 5th is by a
 * creator the viewer is tired of (a FATIGUE row as well as a SCORED row), and
 * kinds, ages and distances vary so the scores do.
 */
function candidates(n: number): RankingInput[] {
  return Array.from({ length: n }, (_, i) => ({
    itemId: `item-${String(i).padStart(4, "0")}`,
    itemType: i % 3 === 0 ? "hidden_gem" : "post",
    creatorId: i % 5 === 4 ? FATIGUED_CREATOR : `creator-${i % 13}`,
    createdAt: new Date(NOW_MS - (1 + (i % 40)) * 3_600_000).toISOString(),
    city: i % 2 ? "paris" : "lyon", country: "FR",
    tags: i % 2 ? ["adventure"] : ["food"], category: i % 2 ? "adventure" : "food",
    languageCode: "en", hasMedia: i % 4 !== 0, distanceKm: 1 + (i % 9),
    isDeleted: i % 11 === 10,
  }) as RankingInput);
}

function projections(n: number): any[] {
  return Array.from({ length: n }, (_, i) => ({
    canonicalObjectId: `obj-${String(i).padStart(4, "0")}`,
    objectType: i % 3 === 0 ? "hidden_gem" : "post",
    actor: { userId: `creator-${i % 13}` },
    publishedAt: new Date(NOW_MS - (1 + (i % 40)) * 3_600_000).toISOString(),
    place: i % 2 ? { placeId: `place-${i % 7}`, city: "paris", country: "FR", lat: 48.85, lng: 2.35 } : null,
    media: i % 4 ? [{ url: "x" }] : [],
    text: i % 2 ? "words" : null,
  }));
}
const wallViewer = () => ({ viewerId: VIEWER_ID, travelStyles: ["adventure"], currentCity: "paris", currentCountry: "FR" });
/** A cursor fixes the session and the scoring instant, so two rankings can be compared. */
const firstPage = () => ({ session: SESSION, version: WALL_RANK_VERSION, offset: 0, snapshotAt: SNAPSHOT });

let warnings: Array<{ msg: string; ctx: any }>;
let originalWarn: typeof logger.warn;
beforeEach(() => {
  warnings = [];
  originalWarn = logger.warn.bind(logger);
  (logger as any).warn = (ctx: any, msg?: string) => { warnings.push({ msg: msg ?? String(ctx), ctx }); };
});
afterEach(() => { (logger as any).warn = originalWarn; });
const rejections = () => warnings.filter((w) => w.msg.includes("rank_events insert rejected"));
const throws = () => warnings.filter((w) => w.msg.includes("rank_events insert threw"));

// ── 1. The same rows, in fewer statements ────────────────────────────────────

describe("ranker — batching the scored rows changes how they travel, not what they are", () => {
  for (const n of [1, 2, 127, 128, 129, 150, 256, 300]) {
    it(`${n} candidates: the same rows and the same ranking, one statement per ${BATCH} scored`, async () => {
      const one = fakeDb(), batched = fakeDb();
      const options = { nowMs: NOW_MS, analyticsSurface: FOR_YOU_ANALYTICS_SURFACE };
      const before = Date.now();
      const a = await rankItems(candidates(n), FOR_YOU_WEIGHT_PROFILE, viewer(), one.sc, overrides(), options);
      const b = await rankItems(candidates(n), FOR_YOU_WEIGHT_PROFILE, viewer(), batched.sc, overrides(), { ...options, batchScoredAnalytics: true });
      await quiet(one); await quiet(batched);
      const after = Date.now();

      // The ranking itself.
      assert.deepStrictEqual(b, a, "batching the analytics changed the ranking output");

      // The rows: every event type, as a multiset.
      const scored = a.filter((o) => o.eligibilityPassed).length;
      assert.equal(one.scored().length, scored, "the per-candidate oracle must write one statement per scored candidate");
      assert.deepStrictEqual(multiset(batched.landedEvents()), multiset(one.landedEvents()), "batching changed which rows are written");
      assert.equal(batched.landedEvents().length, one.landedEvents().length);
      for (const row of batched.landedEvents()) {
        assert.deepStrictEqual(Object.keys(row).filter((k) => k !== "__table").sort(), COLUMNS, "a batched row has different columns");
        const at = Date.parse(row.served_at);
        assert.ok(at >= before && at <= after, `served_at ${row.served_at} is not when the ranking ran`);
      }

      // The fixture must actually contain the kinds of row it claims to compare.
      const kinds = new Set(one.landedEvents().map((r) => r.event_type));
      assert.ok(kinds.has(RankingEvent.ITEM_SCORED));
      if (n >= 11) assert.ok(kinds.has(RankingEvent.ITEM_INELIGIBLE), "no candidate was refused by the gate — the fixture is too tame");
      if (n >= 5) assert.ok(kinds.has(RankingEvent.FATIGUE_PENALTY_APPLIED), "no fatigue row — the fixture is too tame");

      // The statements.
      assert.equal(batched.scored().length, Math.ceil(scored / BATCH), `${scored} scored rows should travel in ${Math.ceil(scored / BATCH)} statement(s)`);
      for (const s of batched.scored()) {
        assert.ok(s.rows.length <= BATCH);
        assert.equal(new Set(s.rows.map((r) => r.served_at)).size, 1, "the rows of one statement share one served_at");
        assert.ok(s.rows.every((r) => r.event_type === RankingEvent.ITEM_SCORED), "a scored batch carries another event type");
      }
      // Every other event type still travels exactly as before.
      const others = (db: ReturnType<typeof fakeDb>) => db.events().filter((s) => s.rows[0]?.event_type !== RankingEvent.ITEM_SCORED).map((s) => s.rows.map(identity));
      assert.deepStrictEqual(others(batched).sort(), others(one).sort(), "batching touched an event that is not ITEM_SCORED");
    });
  }
});

// ── 2. The Wall asks for it, and never waits for it ──────────────────────────

describe("rankForYou — every For You ranking batches its scored rows", () => {
  for (const n of [1, 2, 20, 21, 128, 129, 150, 300]) {
    it(`${n} candidates: one row per distinct candidate on the wall surface, in ${Math.ceil(n / BATCH)} statement(s)`, async () => {
      const db = fakeDb();
      const pool = projections(n);
      const withDuplicate = [...pool, { ...pool[0] }]; // the same object twice is ranked, and recorded, once
      const result = await rankForYou(db.sc, withDuplicate, wallViewer(), { limit: 20, cursor: firstPage(), rankOverrides: overrides() });
      await quiet(db);

      assert.equal(result.items.length, Math.min(20, n));
      assert.deepStrictEqual(
        multiset(db.landedEvents()),
        multiset(pool.map((p) => ({
          event_type: RankingEvent.ITEM_SCORED, item_id: p.canonicalObjectId, content_type: p.objectType,
          surface: "wall", user_id: VIEWER_ID, session_id: SESSION, outcome: "analytics",
        }))),
        "the rows written are not one per distinct candidate, on the wall surface, for this viewer and session",
      );
      assert.equal(db.scored().length, Math.ceil(n / BATCH), `${n} candidates took ${db.scored().length} statements`);
      assert.equal(rejections().length + throws().length, 0);
    });
  }

  // The two shapes the route really sends: a first page has signals and no cursor
  // (so the ranker makes the session), and the Roam catalog asks for the whole slate.
  for (const [what, fullSlate, n] of [["a fresh first page", false, 150], ["the Roam catalog", true, 150], ["the Roam catalog, past two batches", true, 300]] as const) {
    it(`${what}: signals, no cursor, limit 50, ${n} candidates — batched, in the session the page carries`, async () => {
      const db = fakeDb();
      const pool = projections(n);
      const signals = new Map(pool.map((p) => [p.canonicalObjectId, {}])) as any;
      const result = await rankForYou(db.sc, pool, wallViewer(), { limit: 50, signals, fullSlate, rankOverrides: overrides() });
      await quiet(db);
      assert.equal(result.items.length, fullSlate ? n : 50);
      assert.equal(db.scored().length, Math.ceil(n / BATCH));
      assert.ok(result.session, "the page has no session");
      assert.deepStrictEqual(multiset(db.landedEvents()), rowsFor(pool, result.session));
      assert.deepEqual([...new Set(result.items.map((p) => p.ranking?.session))], [result.session]);
    });
  }

  it("a later page of the same session records the pool again, batched the same way", async () => {
    const db = fakeDb();
    const pool = projections(150);
    const first = await rankForYou(db.sc, pool, wallViewer(), { limit: 20, cursor: firstPage(), rankOverrides: overrides() });
    await quiet(db);
    assert.equal(db.scored().length, 2);
    const second = await rankForYou(db.sc, pool, wallViewer(), { limit: 20, cursor: first.nextCursor, rankOverrides: overrides() });
    await quiet(db);
    assert.equal(db.scored().length, 4, "the second page should cost two more statements, not 150");
    assert.equal(db.landedEvents().length, 300);
    const ids = (r: typeof first) => r.items.map((p) => p.canonicalObjectId);
    assert.equal(new Set([...ids(first), ...ids(second)]).size, 40, "the two pages overlap");
  });

  it("the page is the same whether the rows are written, unanswered, thrown, or not written at all", async () => {
    const pool = projections(150);
    const opts = () => ({ limit: 20, cursor: firstPage(), rankOverrides: overrides() });
    const page = (r: Awaited<ReturnType<typeof rankForYou>>) => JSON.stringify([r.items, r.nextCursor, r.session, r.version, r.snapshotAt]);

    const written = page(await rankForYou(fakeDb().sc, pool, wallViewer(), opts()));
    const none = page(await rankForYou(null, pool, wallViewer(), opts()));
    assert.equal(written, none, "writing the analytics changed the page");

    // A database that never answers an insert: awaiting the write would hang here.
    const silent = fakeDb({ transport: () => "never" });
    // Timers are stopped, so a wait bounded by a timer hangs too and is seen.
    mock.timers.enable({ apis: ["setTimeout"] });
    let hung: string;
    try {
      hung = await Promise.race([
        rankForYou(silent.sc, pool, wallViewer(), opts()).then(page),
        (async () => { for (let i = 0; i < 5_000; i++) await new Promise<void>((r) => setImmediate(r)); return "WAITED"; })(),
      ]);
    } finally { mock.timers.reset(); }
    assert.equal(hung, none, "the ranking waited for an analytics write that never answered");
    assert.equal(silent.scored().length, 2, "the writes were not even issued");

    const broken = fakeDb({ transport: () => "throw" });
    assert.equal(page(await rankForYou(broken.sc, pool, wallViewer(), opts())), none, "a throwing insert changed the page");
    await quiet(broken);
    assert.equal(throws().length, 2, "each lost statement must be logged once");
    assert.ok(!warnings.some((w) => w.msg.includes("falling back to input order")), "a throwing analytics write made the Wall abandon its ranking");
  });
});

// ── 3. What a refusal and a lost request cost ────────────────────────────────

describe("rankForYou — a refused row costs only itself; a lost request is logged and not replayed", () => {
  const rank = async (db: ReturnType<typeof fakeDb>, n = 150) => {
    const pool = projections(n);
    await rankForYou(db.sc, pool, wallViewer(), { limit: 20, cursor: firstPage(), rankOverrides: overrides() });
    await quiet(db);
    return pool.map((p) => p.canonicalObjectId as string);
  };
  /** Every row but these landed exactly once, and landed WHOLE: same viewer, session, surface and kind. */
  const assertAllButLanded = (db: ReturnType<typeof fakeDb>, n: number, lost: Set<string>) =>
    assert.deepStrictEqual(multiset(db.landedEvents()), rowsFor(projections(n).filter((p) => !lost.has(p.canonicalObjectId))));
  const landedIds = (db: ReturnType<typeof fakeDb>) => db.landedEvents().map((r) => r.item_id as string).sort();

  for (const [what, sqlstate] of [["a check constraint (23514)", "23514"], ["an invalid value (22P02)", "22P02"]] as const) {
    it(`one row refused by ${what}: the other 149 land exactly once`, async () => {
      const bad = "obj-0077";
      const db = fakeDb({ refuse: (r) => (r.item_id === bad ? sqlstate : null) });
      const ids = await rank(db);
      assert.deepStrictEqual(landedIds(db), ids.filter((id) => id !== bad).sort(), "an acceptable row was lost with the refused one, or landed twice");
      assertAllButLanded(db, 150, new Set([bad]));
      assert.equal(rejections().length, 1, "the refused row must be reported once");
      // 1 whole batch + two halves at each of seven levels, plus the untouched second batch.
      assert.ok(db.scored().length <= 16, `isolating one refused row took ${db.scored().length} statements`);
    });
  }

  it("rows sent again after a split keep the time they were first sent with", async () => {
    // Every answer moves the clock on, so a re-send that read it afresh would show.
    mock.timers.enable({ apis: ["Date"], now: NOW_MS });
    try {
      const db = fakeDb({ refuse: (r) => { mock.timers.setTime(Date.now() + 1_000); return r.item_id === "obj-0077" ? "23514" : null; } });
      await rank(db, BATCH);
      assert.ok(db.scored().length > 2, "the batch was never split, so nothing was sent again");
      const times = new Set(db.scored().flatMap((x) => x.rows.map((r) => r.served_at)));
      assert.deepEqual([...times], [SNAPSHOT], "a re-sent row carries a later served_at than its siblings");
    } finally { mock.timers.reset(); }
  });

  it("small batches: whichever row is refused, every other row lands once and whole", async () => {
    for (let n = 1; n <= 9; n++) for (let at = 0; at < n; at++) {
      const bad = projections(n)[at].canonicalObjectId as string;
      const db = fakeDb({ refuse: (r) => (r.item_id === bad ? "23514" : null) });
      await rank(db, n);
      assertAllButLanded(db, n, new Set([bad]));
    }
  });

  it("a refused row, then a lost request in one half: the other half still goes out", async () => {
    // Statement 0 is the whole batch (refused); statement 1 is its first half, which times out.
    const db = fakeDb({ refuse: (r) => (r.item_id === "obj-0077" ? "23514" : null), transport: (n) => (n === 1 ? "timeout" : null) });
    await rank(db, BATCH);
    const lost = new Set([...projections(64).map((p) => p.canonicalObjectId as string), "obj-0077"]);
    assertAllButLanded(db, BATCH, lost);
  });

  it("only a data rejection splits a batch: class 21, 25 and 28 do not", async () => {
    for (const code of ["21000", "25006", "28000"]) {
      const db = fakeDb({ refuse: () => code });
      await rank(db, BATCH);
      assert.equal(db.scored().length, 1, `${code} was treated as evidence about a row`);
    }
  });

  it("refused rows in both batches, three in all: every other row lands exactly once", async () => {
    const bad = new Set(["obj-0000", "obj-0127", "obj-0149"]);
    const db = fakeDb({ refuse: (r) => (bad.has(r.item_id) ? "23514" : null) });
    const ids = await rank(db);
    assert.deepStrictEqual(landedIds(db), ids.filter((id) => !bad.has(id)).sort());
    assert.equal(rejections().length, 3);
  });

  it("a statement that times out loses its own rows and no others, and is not sent again", async () => {
    // The first statement (128 rows) is lost; the second (22 rows) is fine.
    const db = fakeDb({ transport: (n) => (n === 0 ? "timeout" : null) });
    const ids = await rank(db);
    assert.equal(db.scored().length, 2, "a timed-out batch was replayed — its outcome on the server is unknown, so this can duplicate rows");
    assert.deepStrictEqual(landedIds(db), ids.slice(BATCH).sort());
    assert.equal(rejections().length, 1, "the lost statement must be reported once");
    // THE COST THIS EXPERIMENT ACCEPTED: one lost request used to lose one row.
    assert.ok(ids.length - db.landedEvents().length <= BATCH, "one lost request lost more than one batch of rows");
  });

  it("a statement that throws is logged once and not sent again", async () => {
    const db = fakeDb({ transport: (n) => (n === 1 ? "throw" : null) });
    const ids = await rank(db);
    assert.equal(db.scored().length, 2);
    assert.deepStrictEqual(landedIds(db), ids.slice(0, BATCH).sort());
    assert.equal(throws().length, 1);
  });

  it("when the database refuses EVERY row, nothing lands, every row is reported, and the work is bounded", async () => {
    // What happens if the surface label is ever not admitted by
    // rank_events_surface_check again (it was, once: wallFirstPageLiveDb.test.ts).
    // Halving cannot help, and costs 2n − 1 statements per batch, one after
    // another, where the per-candidate writes cost n at once. Recorded today:
    // 298 for 150 candidates. The bound below may only be lowered.
    const db = fakeDb({ refuse: () => "23514" });
    const ids = await rank(db);
    assert.equal(db.landedEvents().length, 0);
    assert.equal(rejections().length, ids.length, "every refused row must be reported");
    assert.ok(db.scored().length <= 2 * ids.length, `refusing all ${ids.length} rows took ${db.scored().length} statements`);
  });
});
