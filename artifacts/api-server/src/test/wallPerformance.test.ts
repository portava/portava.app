/**
 * Wall §33 / TABLE 4 — the first-page performance guard.
 *
 * TABLE 4's backend row is "First server page: aim < 500 ms backend excluding
 * network". Until now nothing in the repo measured it, so the only way to learn
 * that a change had made the first page four times more expensive was to ship
 * it. This is the in-repo half of that target.
 *
 * WHAT THIS MEASURES
 * ==================
 * The REAL /wall router, over a real HTTP round-trip on loopback, against a
 * seeded fixture corpus served by a fake supabase client with no I/O latency.
 * So the number is the cost of OUR work on the first page: candidate loading,
 * the eligibility/block/visibility gate, projection, For You ranking, the
 * diversity controller, the multi-kind Live For You strip, context threads and
 * JSON serialization. It is NOT the production number: it excludes network,
 * real database latency and cold starts, and the runner is slower and noisier
 * than production. The ceiling below is therefore GENEROUS — a healthy tree
 * clears it by a wide margin, so a failure means somebody added real work.
 *
 * WHY THERE IS ALSO A READ BUDGET
 * ===============================
 * A wall-clock ceiling on a fake client is hardware-sensitive; a QUERY COUNT is
 * not. The read budget is the part of this guard that actually catches the
 * regression that matters — an N+1 introduced into a per-item loop, or an
 * unbounded fan-out — on any machine, at any speed. The timing number tells you
 * how bad it is; the read count tells you that it happened.
 *
 * AND WHY THERE IS NOW A THIRD MEASUREMENT
 * ========================================
 * Neither of the two above can fail because the page got slow against a REAL
 * database, which is what TABLE 4's 500 ms is about. A read COUNT does not
 * become milliseconds on its own: 343 reads issued concurrently cost one round
 * trip and 343 issued in single file cost 343. The last block in this file
 * measures which — the SERIALIZED round-trip depth — by giving every fake query
 * a known latency and differencing two runs. It is still not a production
 * number, and it does not claim to be; it is the number that says what
 * per-round-trip latency the 500 ms target implies. See the census entry for
 * W146 for what a real-Postgres benchmark would take.
 *
 * WHAT STILL NEEDS A DEVICE
 * =========================
 * TABLE 4's other rows — 60 fps scroll, immediate first paint, mode-switch
 * reuse — are device measurements and cannot be made here. The client half of
 * this unit (WallFeed.renderCost.component.test.tsx) bounds RENDER COST, which
 * is the input to frame time, but frame time itself needs a real device.
 *
 * Run: node --import tsx/esm --test src/test/wallPerformance.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _clearPromotedScopeCache } from "../lib/liveClaimRead.js";
import wallRouter from "../routes/wall.js";
import { benchmark, formatBenchmark, seededRandom } from "./helpers/benchmark.js";

// ── The budget ───────────────────────────────────────────────────────────────

/**
 * Wall-clock ceiling for the p95 first page, in milliseconds — TABLE 4's own
 * production number.
 *
 * HOW MUCH HEADROOM THERE ACTUALLY IS. Measured on two developer Macs at the
 * commit that introduced this file: p50 3–8 ms, p95 4–38 ms. So the real margin
 * under this ceiling is roughly 13–100x depending on the machine, and the p95
 * spread is an order of magnitude wider than the p50 spread — a tail of a few
 * tens of milliseconds is ordinary here, because a single GC pause or a busy
 * runner lands in a 20-sample p95. Quote a range, never one machine's number:
 * an earlier draft of this comment claimed "two orders of magnitude" from the
 * fastest run alone and overstated the margin by about 10x on slower hardware.
 * The ceiling is sized for the SLOW end of that spread, so it does not fail
 * because a runner was busy, and does fail when the page gets an order of
 * magnitude more expensive. The read ratchets below are the hardware-independent
 * half and are what actually catch a regression.
 */
const FIRST_PAGE_P95_CEILING_MS = 500;
/** The same for the median, where noise has less room to hide (measured 3–8 ms,
 *  so ~40x under this line even on the slower machine). */
const FIRST_PAGE_P50_CEILING_MS = 300;

/**
 * Supabase calls issued while building ONE 20-item first page.
 *
 * THIS IS A SHRINK-ONLY RATCHET, NOT A CLEAN BUDGET. The tree currently issues
 * ~362, which is far more than a first page should cost, and this harness is
 * what made that visible. The three contributors, measured with WALL_BENCH_DIAG=1:
 *
 *   ~150  rank_events  — DiscoveryRankingService writes one fire-and-forget
 *                        analytics row per SCORED CANDIDATE. Deliberate, shared
 *                        by every ranked surface, and batchable.
 *   ~85   context      — ContextThreadService gathers its candidate facts
 *                        PER FEED ITEM: trips, hidden_gems, rent_buddy_profiles,
 *                        passport_memories and posts are each read once per
 *                        item rather than once per page. This is the per-item
 *                        read the slope test below pins.
 *   ~80   feature_flags — isFlagEnabled does an uncached read every call.
 *
 * None of those are this unit's to fix — each is a separate change with its own
 * correctness surface (batched analytics, a page-level context fact loader, a
 * flag cache whose staleness has kill-switch consequences). What this unit owes
 * them is a number that cannot drift upward unnoticed. Lower it when one is
 * fixed; raise it only with a reason, never to make a red build green.
 *
 * The recorded figures are DETERMINISTIC — they depend on the seeded corpus and
 * the code path, not on the machine — so the margins here are small on purpose.
 */
const FIRST_PAGE_READ_RATCHET = 375;
/**
 * Supabase calls added per EXTRA item on the page (the slope between a 5-item
 * and a 40-item page). Recorded at 8.3, and the margin is deliberately under one
 * call: adding a SINGLE read per item moves it to 9.3 and fails here. Removing
 * the context-thread fan-out drops it to ~0 and this can be ratcheted down.
 */
const READS_PER_EXTRA_ITEM_RATCHET = 9;

// ── Seeded fixture corpus ────────────────────────────────────────────────────

const TOKEN = "tok";
const VIEWER = "viewer-1";
const AUTHORS = 24;
const POSTS = 150; // CANDIDATE_FETCH — a full first-page candidate window
const PLACES = 30;
const CITIES = ["Da Nang", "Bangkok", "Tokyo", "Manila", "Miami"];
const CATEGORIES = ["food", "nightlife", "nature", "culture", "beach"];

/** The whole corpus, built once from a fixed seed so every run measures the
 *  same world and a failure is reproducible. */
function buildCorpus() {
  const rnd = seededRandom(20260905);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];

  const places = Array.from({ length: PLACES }, (_, i) => ({
    id: `place-${i}`,
    name: `Place ${i}`,
    city: pick(CITIES),
    country_code: "VN",
    latitude: 16 + rnd(),
    longitude: 108 + rnd(),
    status: "active",
    merged_into_place_id: null,
  }));

  const profiles: Record<string, any> = {
    [VIEWER]: {
      id: VIEWER, display_name: "Viewer", username: "viewer", avatar_url: null,
      account_status: "active", current_city: "Da Nang", home_city: "Bangkok",
      interests: ["food", "nightlife"],
    },
  };
  for (let i = 0; i < AUTHORS; i++) {
    profiles[`author-${i}`] = {
      id: `author-${i}`, display_name: `Author ${i}`, username: `a${i}`,
      avatar_url: null, account_status: "active",
    };
  }

  const base = Date.parse("2026-09-01T12:00:00.000Z");
  const posts = Array.from({ length: POSTS }, (_, i) => {
    const place = places[Math.floor(rnd() * places.length)];
    const at = new Date(base - i * 60_000).toISOString();
    return {
      id: `post-${i}`,
      author_id: `author-${i % AUTHORS}`,
      trip_id: null,
      content: `Post ${i} about ${pick(CATEGORIES)} in ${place.city}`,
      visibility: "public",
      status: "active",
      post_status: "published",
      created_at: at,
      published_at: at,
      canonical_place_id: place.id,
      has_video: i % 7 === 0,
      media_count: i % 3 === 0 ? 0 : 2,
      category: pick(CATEGORIES),
      location_city: place.city,
      location_country: "VN",
      like_count: Math.floor(rnd() * 200),
      comment_count: Math.floor(rnd() * 40),
      save_count: Math.floor(rnd() * 60),
    };
  });

  const follows = Array.from({ length: AUTHORS }, (_, i) => ({ following_id: `author-${i}` }));

  return { places, profiles, posts, follows };
}

const CORPUS = buildCorpus();

const FLAGS: Record<string, boolean> = {
  // Everything the first page can do, ON — the guard must bound the WORST
  // realistic page, not the cheapest one.
  wall_enabled: true,
  wall_live_for_you_enabled: true,
  wall_input_intelligence_enabled: true,
  wall_discovery_insertions_enabled: true,
  wall_compass_handoff_enabled: true,
  wall_context_threads_enabled: true,
  wall_rab_integration_enabled: true,
  intel_live_label_crowd: true,
  intel_claim_projection_crowd: true,
  intel_limited_live: true,
  disable_intel_live_labels: false,
};

/** Supabase calls issued since the last reset — the hardware-independent half. */
let readCount = 0;
/**
 * ROUND-TRIP MODE, used only by the depth test at the end of the file (the
 * `W146` block). Null for the benchmarks above, which measure our own CPU work
 * with a zero-latency client. When it is an array, every supabase call the page
 * makes is HELD: its release is queued here instead of resolving. The depth
 * test's driver waits until the process has gone quiet, then releases the whole
 * queue at once — that is one database round trip. A call issued while others
 * are held lands in the SAME round (it ran concurrently); a call that can only
 * be issued once an earlier result has arrived lands in a LATER round (it was
 * serialized behind it). So the number of releases one page needs IS its
 * serialized round-trip depth, counted exactly and with no clock involved.
 */
let heldCalls: Array<() => void> | null = null;

/** Resolve a fake query: at once, or — in round-trip mode — when its round is released. */
function settle<T>(value: T): Promise<T> {
  const held = heldCalls;
  if (!held) return Promise.resolve(value);
  return new Promise<T>((resolve) => held.push(() => resolve(value)));
}
/** Which tables those calls hit. Printed only under WALL_BENCH_DIAG=1, so a
 *  failure can be attributed to a table without re-instrumenting anything. */
const readTables: string[] = [], writeTables: string[] = [], writtenRows: Array<{ table: string; rows: unknown }> = []; // PERF-000: which of those calls were WRITES (insert/upsert/delete); a `.from()` is counted above either way

/**
 * A table-routed fake with no latency. Filters are accepted and ignored (the
 * point is to measure OUR work over a realistic row count, not to reimplement
 * PostgREST), but `.limit(n)` IS honoured so a bound the code applies actually
 * shrinks what it then has to process.
 */
function corpusClient() {
  function rowsFor(table: string): any[] {
    switch (table) {
      case "posts": return CORPUS.posts;
      case "places": return CORPUS.places;
      case "profiles": return Object.values(CORPUS.profiles);
      case "user_follows": return CORPUS.follows;
      default: return [];
    }
  }
  function builder(table: string) {
    readCount += 1;
    readTables.push(table);
    let cap = Number.POSITIVE_INFINITY;
    const filters: Record<string, any> = {};
    const b: any = {
      select: () => b, neq: () => b, in: (column: string, values: unknown[]) => { filters[`in:${column}`] = values; return b; }, not: () => b, is: () => b,
      or: () => b, gte: () => b, lte: () => b, gt: () => b, lt: () => b, order: () => b,
      eq(col: string, val: any) { filters[col] = val; return b; },
      limit(n: number) { if (Number.isFinite(n)) cap = n; return b; },
      insert: (rows: unknown) => { writeTables.push(table); writtenRows.push({ table, rows }); return Promise.resolve({ error: null }); },
      upsert: (rows: unknown) => { writeTables.push(table); writtenRows.push({ table, rows }); return Promise.resolve({ error: null }); },
      delete: () => { writeTables.push(table); return { eq: () => Promise.resolve({ error: null }) }; },
      maybeSingle() {
        if (table === "feature_flags") {
          return settle({ data: { enabled: !!FLAGS[String(filters["flag"])] }, error: null });
        }
        if (table === "profiles") {
          return settle({ data: CORPUS.profiles[String(filters["id"])] ?? null, error: null });
        }
        return settle({ data: null, error: null });
      },
      then(onF: any, onR: any) {
        const rows = rowsFor(table).filter(row => table !== "places" || !filters["in:id"] || filters["in:id"].includes(row.id)).map(row => table === "places" ? { moderation_status: "visible", merged_into_place_id: null, ...row } : row);
        const data = rows.length > cap ? rows.slice(0, cap) : rows;
        return settle({ data, error: null, count: rows.length }).then(onF, onR);
      },
    };
    return b;
  }
  return {
    from: builder,
    auth: {
      getUser: async (token: string) =>
        token === TOKEN
          ? { data: { user: { id: VIEWER } }, error: null }
          : { data: { user: null }, error: { message: "invalid" } },
    },
  };
}

// ── HTTP harness ─────────────────────────────────────────────────────────────

let server: http.Server;
let baseUrl = "";

function get(path: string): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(baseUrl + path);
    const req = http.request(
      {
        hostname: url.hostname, port: url.port, path: url.pathname + url.search,
        method: "GET", headers: { authorization: `Bearer ${TOKEN}` },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c as Buffer));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, json: raw ? JSON.parse(raw) : null });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("Wall first-page performance (spec §33 / TABLE 4)", () => {
  before(async () => {
    _setTestClient(corpusClient(), true);
    const app = express();
    app.use(express.json());
    app.use("/api", wallRouter);
    await new Promise<void>((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        server.unref();
        resolve();
      });
    });
  });

  after(async () => {
    _clearTestClient();
    await new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  });

  it("the benchmark measures a REAL first page, not an error path", async () => {
    _clearPromotedScopeCache();
    const res = await get("/api/wall?mode=for_you");
    assert.equal(res.status, 200, "the fixture corpus must produce a servable page");
    assert.equal(res.json.mode, "for_you");
    assert.ok(Array.isArray(res.json.items), "items must be an array");
    // A benchmark over an empty feed would measure nothing. Pin a full page.
    assert.equal(res.json.items.length, 20, "the first page is a full DEFAULT_LIMIT page");
    assert.ok(typeof res.json.nextCursor === "string", "a full page carries a cursor");
    assert.ok(Array.isArray(res.json.liveForYou));
  });

  it("For You first page stays inside the p50/p95 ceiling", async () => {
    const result = await benchmark(
      "GET /wall?mode=for_you (first page, 150-post corpus)",
      async () => {
        const res = await get("/api/wall?mode=for_you");
        if (res.status !== 200) throw new Error(`unexpected status ${res.status}`);
      },
      { warmup: 5, iterations: 20 },
    );
    console.log(formatBenchmark(result));
    // Print the margin THIS machine actually has, so the headroom is read off a
    // run rather than remembered from someone else's laptop.
    console.log(
      `[bench] headroom on this machine: p50 ${(FIRST_PAGE_P50_CEILING_MS / Math.max(result.p50, 0.001)).toFixed(0)}x, ` +
        `p95 ${(FIRST_PAGE_P95_CEILING_MS / Math.max(result.p95, 0.001)).toFixed(0)}x`,
    );
    assert.ok(
      result.p50 <= FIRST_PAGE_P50_CEILING_MS,
      `first-page p50 ${result.p50.toFixed(1)}ms exceeds ${FIRST_PAGE_P50_CEILING_MS}ms — ` +
        `something on the first page got materially more expensive`,
    );
    assert.ok(
      result.p95 <= FIRST_PAGE_P95_CEILING_MS,
      `first-page p95 ${result.p95.toFixed(1)}ms exceeds ${FIRST_PAGE_P95_CEILING_MS}ms`,
    );
  });

  it("Following first page stays inside the same ceiling", async () => {
    const result = await benchmark(
      "GET /wall?mode=following (first page, 150-post corpus)",
      async () => {
        const res = await get("/api/wall?mode=following");
        if (res.status !== 200) throw new Error(`unexpected status ${res.status}`);
      },
      { warmup: 3, iterations: 12 },
    );
    console.log(formatBenchmark(result));
    assert.ok(
      result.p95 <= FIRST_PAGE_P95_CEILING_MS,
      `following first-page p95 ${result.p95.toFixed(1)}ms exceeds ${FIRST_PAGE_P95_CEILING_MS}ms`,
    );
  });

  it("one first page stays inside its recorded read ratchet", async () => {
    _clearPromotedScopeCache();
    await get("/api/wall?mode=for_you"); // warm any per-process cache first
    readCount = 0;
    readTables.length = 0;
    await get("/api/wall?mode=for_you");
    const used = readCount;
    if (process.env.WALL_BENCH_DIAG) {
      const counts = new Map<string, number>();
      for (const t of readTables) counts.set(t, (counts.get(t) ?? 0) + 1);
      console.log("[diag]", [...counts].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}=${n}`).join(" "));
    }
    console.log(`[bench] GET /wall?mode=for_you: ${used} supabase calls (ratchet ${FIRST_PAGE_READ_RATCHET})`);
    assert.ok(
      used <= FIRST_PAGE_READ_RATCHET,
      `one first page issued ${used} supabase calls, over the recorded ratchet of ` +
        `${FIRST_PAGE_READ_RATCHET}. Re-run with WALL_BENCH_DIAG=1 to see which table grew. ` +
        `Raise the ratchet only with a reason, never to make a red build green.`,
    );
    // And the guard must not be measuring nothing.
    assert.ok(used > 5, `only ${used} calls observed — the counter is not wired to the page`);
  });

  it("the per-item read slope stays at its recorded ratchet", async () => {
    _clearPromotedScopeCache();
    await get("/api/wall?mode=for_you&limit=5");
    readCount = 0;
    await get("/api/wall?mode=for_you&limit=5");
    const small = readCount;
    readCount = 0;
    await get("/api/wall?mode=for_you&limit=40");
    const large = readCount;
    const slope = (large - small) / 35;
    console.log(
      `[bench] supabase calls: limit=5 → ${small}, limit=40 → ${large} ` +
        `(${slope.toFixed(1)}/item, ratchet ${READS_PER_EXTRA_ITEM_RATCHET})`,
    );
    // Most of the page's reads are batched over the CANDIDATE window and do not
    // move with `limit`. What DOES move is the per-item context-thread fan-out.
    // Pinning the slope means a NEW per-item read fails here immediately, and
    // removing the existing one shows up as a number that can be ratcheted down.
    assert.ok(
      slope <= READS_PER_EXTRA_ITEM_RATCHET,
      `each extra feed item now costs ${slope.toFixed(1)} supabase calls, over the ` +
        `recorded ${READS_PER_EXTRA_ITEM_RATCHET}. Something reads per item.`,
    );
    assert.ok(
      large > small,
      "the two page sizes cost the same — the counter is not observing page-size work",
    );
  });

  // ── W146: the 500 ms target as LATENCY, not as a quantity of work ──────────
  //
  // Everything above measures the page with a zero-latency client, so it bounds
  // OUR CPU work and the NUMBER of reads. Neither can fail because the page got
  // slow against a real database — the thing TABLE 4's 500 ms is actually about.
  // What decides that number is not how many reads the page issues (343 issued
  // concurrently cost one round trip) but how many of them are SERIALIZED: the
  // depth of the longest await-chain of database calls on the critical path.
  // Elapsed ≈ cpu + depth × round-trip-latency, so the depth is the number that
  // turns a per-round-trip latency into a page time.
  //
  // HOW THE DEPTH IS COUNTED — AND WHY IT IS NO LONGER TIMED. The first version
  // of this test gave every fake query a real `setTimeout` latency and read the
  // depth off the difference of two wall-clock runs. On a shared, loaded machine
  // that difference wandered from 74 to 109 for an unchanged tree — a 110 line
  // it was one busy second away from crossing, and a regression it could just as
  // easily have hidden. It now holds every query (see `heldCalls`) and releases
  // them one ROUND at a time, only once the process has gone quiet. Ordering on
  // the event loop does not depend on load, only timing does, so the count is
  // the same integer on every machine at every speed — and it is the exact
  // quantity the old slope was estimating.
  //
  // This is a measurement that CAN fail on a slow path: awaiting one more query
  // inside a per-item loop adds ~21 to the depth and moves both numbers below.
  // It is NOT a substitute for a benchmark against real Postgres — see the census
  // entry for W146 for exactly what that would take and why it is not available
  // here — and it deliberately does not claim the target is met in production.

  /**
   * Per-round-trip latency the model is evaluated at, in milliseconds. A
   * same-region PostgREST call is a few milliseconds; 4 ms is the round number
   * inside that band and is the figure the ceiling below is quoted at. Changing
   * it changes what the test means, so it is named rather than inlined.
   */
  const MODELLED_RTT_MS = 4;
  /** TABLE 4's own number: "First server page: aim < 500 ms backend". */
  const FIRST_PAGE_TARGET_MS = 500;
  /**
   * Serialized supabase round trips on the critical path of ONE first page.
   *
   * MEASURED at the commit that introduced this block: 92-93 by the old timed
   * slope. The ratchet is 110, and it was SIZED AGAINST THE
   * REGRESSION rather than guessed: adding ONE awaited read per feed item to
   * `routes/wall.ts` was measured to move the depth to ~113 and the modelled
   * time from ~378 ms to ~459 ms — a change the 375-read ratchet (363 reads) and
   * the 9-per-item slope ratchet (8.3) both still PASS. This line is the only
   * guard in the file that catches it, which is the reason it exists. The
   * counted depth, and the same mutation re-measured under counting, are
   * recorded in census-wall §19.
   *
   * WHAT THIS NUMBER MEANS. At depth ~92 the first page can only clear 500 ms if
   * the average database round trip is under ~5.4 ms. That is achievable in-region
   * and is NOT achievable across a region boundary or through a saturated pooler.
   * The 343-read ratchet above says the page does a lot of work; this says how
   * much of that work the page waits for in single file, which is the half that
   * turns into milliseconds. Lower it when a fan-out is batched; raise it only
   * with a reason, never to make a red build green.
   */
  const ROUND_TRIP_DEPTH_RATCHET = 110;

  /**
   * Wait until the process is QUIET: nothing left that could still issue a
   * query in the current round. Microtasks (every `await` continuation) drain
   * before any macrotask, a `setImmediate` runs after the poll phase, and a
   * 0 ms timer queued now fires after any ≤1 ms timer the page queued earlier —
   * so two consecutive passes in which the held queue does not grow mean every
   * query this round can issue has been issued. Event-loop ORDER, not elapsed
   * time, is what this relies on, which is why load cannot move the count.
   */
  async function quiesce(): Promise<void> {
    let stable = 0;
    let seen = heldCalls?.length ?? 0;
    while (stable < 2) {
      await new Promise<void>((r) => setImmediate(r));
      await new Promise<void>((r) => setTimeout(r, 0));
      await new Promise<void>((r) => setImmediate(r));
      const now = heldCalls?.length ?? 0;
      if (now === seen) stable += 1;
      else { seen = now; stable = 0; }
    }
  }

  /** Serve one page in round-trip mode; return its status, body and counted depth. */
  async function countRounds(path: string): Promise<{ status: number; json: any; rounds: number; calls: number }> {
    const queue: Array<() => void> = [];
    heldCalls = queue;
    let rounds = 0;
    let calls = 0;
    let settled = false;
    let outcome: { status: number; json: any } | null = null;
    let failure: unknown = null;
    const request = get(path).then(
      (r) => { outcome = r; settled = true; },
      (e) => { failure = e; settled = true; },
    );
    try {
      // A bound on idle passes, so a page that hangs fails rather than spins.
      let idlePasses = 0;
      while (!settled) {
        await quiesce();
        if (settled) break;
        if (queue.length === 0) {
          // Nothing held and no response yet: loopback I/O is still in flight.
          if (++idlePasses > 2_000) throw new Error(`${path} neither queried nor answered`);
          continue;
        }
        idlePasses = 0;
        const batch = queue.splice(0, queue.length);
        rounds += 1;
        calls += batch.length;
        for (const release of batch) release();
      }
      await request;
    } finally {
      heldCalls = null;
      // Anything still held (a fire-and-forget read the response did not wait
      // for) is released so it cannot leak into the next test.
      for (const release of queue.splice(0, queue.length)) release();
    }
    if (failure) throw failure;
    return { ...(outcome as unknown as { status: number; json: any }), rounds, calls };
  }

  it("the first page's serialized round-trip depth stays inside its ratchet", async () => {
    _clearPromotedScopeCache();
    await get("/api/wall?mode=for_you"); // warm any per-process cache first

    // CPU time with a zero-latency client: the only clock left in this test,
    // and it only feeds the modelled figure, where it is a few ms against 500.
    const t0 = performance.now();
    const cpuRes = await get("/api/wall?mode=for_you");
    const cpuOnly = performance.now() - t0;
    assert.equal(cpuRes.status, 200);

    const counted = await countRounds("/api/wall?mode=for_you");
    // A 500 error path would be shallow and would measure nothing.
    assert.equal(counted.status, 200, "the counted page must be a real page");
    assert.equal(counted.json?.items?.length, 20, "the counted page must be a full first page");
    const depth = counted.rounds;

    // DETERMINISM, checked rather than asserted in a comment: the same page
    // counted again must give the same integer. If it ever does not, something
    // on the page is racing a real clock and the count above is not exact.
    const again = await countRounds("/api/wall?mode=for_you");
    assert.equal(
      again.rounds,
      depth,
      `the round-trip count is not deterministic (${depth} then ${again.rounds}) — something on ` +
        `the first page races a real timer, so this guard would flake`,
    );

    const modelledMs = cpuOnly + depth * MODELLED_RTT_MS;

    console.log(
      `[bench] first page modelled at ${MODELLED_RTT_MS}ms/round-trip: ${modelledMs.toFixed(0)}ms ` +
        `(cpu ${cpuOnly.toFixed(1)}ms + ${depth} serialized round trips, counted; ` +
        `ratchet ${ROUND_TRIP_DEPTH_RATCHET}) — implies a per-round-trip budget of ` +
        `${(FIRST_PAGE_TARGET_MS / Math.max(depth, 1)).toFixed(1)}ms to hold ${FIRST_PAGE_TARGET_MS}ms. ` +
        `[${counted.calls} calls released over the ${depth} rounds]`,
    );

    // Vacuity guard: if the holding ever stops reaching the page, the count
    // collapses and every assertion below becomes free.
    assert.ok(
      depth > 20,
      `only ${depth} serialized round trips observed — the held queries are ` +
        `not reaching the page, so this test is measuring nothing`,
    );
    assert.ok(
      counted.calls > 5,
      `only ${counted.calls} calls were held — the round-trip mode is not wired to the page`,
    );

    assert.ok(
      depth <= ROUND_TRIP_DEPTH_RATCHET,
      `the first page now waits on ${depth} serialized database round trips, over ` +
        `the recorded ratchet of ${ROUND_TRIP_DEPTH_RATCHET}. Something new is awaited in a ` +
        `loop. At this depth the ${FIRST_PAGE_TARGET_MS}ms target needs every round trip to ` +
        `land inside ${(FIRST_PAGE_TARGET_MS / Math.max(depth, 1)).toFixed(1)}ms.`,
    );

    // …and the same run, stated as the spec states it. This is the MODELLED
    // number, not the production number: it excludes network, real query time and
    // cold starts, and assumes every round trip costs exactly MODELLED_RTT_MS.
    // It is quoted because TABLE 4's requirement is a millisecond figure and a
    // depth count alone never has to answer it.
    assert.ok(
      modelledMs <= FIRST_PAGE_TARGET_MS,
      `modelled at ${MODELLED_RTT_MS}ms per round trip the first page takes ` +
        `${modelledMs.toFixed(0)}ms, over TABLE 4's ${FIRST_PAGE_TARGET_MS}ms — the serialized ` +
        `depth grew to ${depth}.`,
    );
  });
  // ── PERF-000: the same page, split and attributed ──────────────────────────
  //
  // Everything above counts `.from()` calls and calls the total "reads". 151 of
  // the 353 are rank_events INSERTS, and 81 are feature_flags reads this fake is
  // not opted into caching — production remembers a flag row for 15 s
  // (lib/hotPathCache.ts), so a warm production process issues none of them.
  // Neither fact was wrong above; both made the totals easy to misquote. The
  // cases below state the same page three more ways and ASSERT nothing about
  // speed: reads apart from writes, the flag-row cache cold / warm / under
  // concurrent identical misses, and the serialized depth with the flag cache
  // warm and the context-thread stage on and off. That last pair is what says
  // which stage OWNS the depth, which the single integer above cannot.
  //
  // Evidence class: STRUCTURAL (in-memory fake). Counts and depths are exact for
  // this corpus and this commit; none of them is a latency. WALL_BENCH_LEDGER=<file>
  // writes them as JSON so a baseline and a candidate run can be diffed.

  // Shrink-only, like every ratchet in this file, and with the same small
  // margins because the figures are exact. They sit HERE rather than in the
  // constants at the top because docs/architecture/census-wall.md cites those
  // lines by their literal text; the older, looser bounds (375 calls, 9 per
  // item, depth 110) are left standing as they were and still hold.
  /** READS (not writes) for one 20-item first page on the uncached fake. Recorded 119. */
  const FIRST_PAGE_READS_ONLY_RATCHET = 125;
  /** Serialized round trips for one 20-item first page with the flag-row cache warm. Recorded 23 (35 before the viewer's opening reads were issued together, 31 before the candidate load's were and context items were gathered two at a time). */
  const WARM_ROUND_TRIP_DEPTH_RATCHET = 23;
  /** Of those, the rounds the context-thread stage owns (depth with the stage on minus off). Recorded 4 (8 before PERF-002 A). */
  const CONTEXT_THREAD_STAGE_DEPTH_RATCHET = 4;
  /** WRITE statements for one 20-item first page. Recorded 2 (150 before PERF-004: one per scored candidate). */
  const FIRST_PAGE_WRITE_STATEMENTS_RATCHET = 2;

  const ledger: Record<string, unknown> = {};
  const tally = (xs: readonly string[]): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const t of xs) out[t] = (out[t] ?? 0) + 1;
    return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
  };
  /** What a page SAID, in a form two runs can be compared by: where the threads are and what they say. */
  function pageRecord(json: any) {
    const items: any[] = Array.isArray(json?.items) ? json.items : [];
    const threads = items.map((it, i) => (it?.contextThread ? `${i}:${it.contextThread.kind}:${it.contextThread.label}` : null)).filter(Boolean);
    return {
      items: items.length,
      threadCount: threads.length,
      threads,
      // `ranking.session` is a fresh uuid per request and nothing else on an item
      // varies between two requests for the same page, so it alone is left out.
      itemsSha256: createHash("sha256")
        .update(JSON.stringify(items.map((it) => (it?.ranking ? { ...it, ranking: { ...it.ranking, session: null } } : it))))
        .digest("hex"),
      hasCursor: typeof json?.nextCursor === "string",
      envelope: envelopeRecord(json),
    };
  }
  /**
   * Everything the response says OUTSIDE `items`, so two pages compared by
   * pageRecord are compared whole (the independent review of PERF-001 found
   * that `items` alone would not notice a changed mode, live strip or cursor).
   * Three things are fresh on every request and are kept only as "present and
   * well-formed": the cursor's session and snapshot instant, and generatedAt.
   */
  function envelopeRecord(json: any) {
    const { items: _items, nextCursor, generatedAt, ...rest } = (json ?? {}) as Record<string, unknown>;
    let cursor: unknown = null;
    if (typeof nextCursor === "string") {
      try {
        const c = JSON.parse(Buffer.from(nextCursor, "base64url").toString("utf8"));
        cursor = {
          version: c.version, offset: c.offset,
          hasSession: typeof c.session === "string" && c.session.length > 0,
          snapshotAtIsIso: typeof c.snapshotAt === "string" && !Number.isNaN(Date.parse(c.snapshotAt)),
          otherKeys: Object.keys(c).filter((k) => !["session", "version", "offset", "snapshotAt"].includes(k)).sort(),
        };
      } catch { cursor = "UNREADABLE"; }
    }
    return {
      keys: Object.keys(json ?? {}).sort(),
      cursor,
      generatedAtIsIso: typeof generatedAt === "string" && !Number.isNaN(Date.parse(generatedAt)),
      restSha256: createHash("sha256").update(JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))).digest("hex"),
    };
  }
  /**
   * What one page WROTE to rank_events: how many statements carried how many
   * rows, and the rows themselves as a hash two runs can be compared by. A
   * change that sends the same rows in fewer statements keeps `rows`,
   * `byEventType` and `rowsSha256` and lowers only `statements`. Left out of
   * the hash because they are fresh per request: served_at (a clock reading)
   * and session_id (a new uuid). The number of distinct sessions is kept; the
   * number of distinct served_at values depends on how many milliseconds the
   * scoring loop happened to cross, so it is printed and not put in the ledger,
   * which stays byte-identical from run to run.
   */
  function rankEventsRecord() {
    const statements = writtenRows.filter((w) => w.table === "rank_events");
    const rows = statements.flatMap((w) => (Array.isArray(w.rows) ? w.rows : [w.rows]) as Array<Record<string, unknown>>);
    if (process.env.WALL_BENCH_DIAG) console.log(`[perf004] rank_events: ${rows.length} rows in ${statements.length} statements carried ${new Set(rows.map((r) => r.served_at)).size} distinct served_at value(s)`);
    const stable = rows.map((r) => JSON.stringify(Object.entries({ ...r, served_at: null, session_id: null }).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))).sort();
    return {
      statements: statements.length, rows: rows.length,
      largestStatement: statements.reduce((m, w) => Math.max(m, Array.isArray(w.rows) ? w.rows.length : 1), 0),
      byEventType: tally(rows.map((r) => String(r.event_type))),
      distinctItems: new Set(rows.map((r) => r.item_id)).size,
      distinctSessions: new Set(rows.map((r) => r.session_id)).size,
      columns: [...new Set(rows.flatMap((r) => Object.keys(r)))].sort(),
      rowsSha256: createHash("sha256").update(JSON.stringify(stable)).digest("hex"),
    };
  }
  /** A few turns of the loop, so work dispatched but not awaited by the response is seen too. */
  async function drain(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await new Promise<void>((r) => setImmediate(r));
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }
  /**
   * What the ledger leaves out because it is fresh per request is checked here
   * instead: the page's cursor, its items and the rows it wrote name ONE session,
   * and the instants are instants. Without this a wrong session leaves an
   * identical ledger (independent review of PERF-004, T4).
   */
  function assertOneSession(json: any): void {
    if (typeof json?.nextCursor !== "string" || json?.mode !== "for_you") return;
    const c = JSON.parse(Buffer.from(json.nextCursor, "base64url").toString("utf8"));
    assert.ok(typeof c.session === "string" && c.session.length > 0, "the cursor names no session");
    assert.ok(Math.abs(Date.now() - Date.parse(c.snapshotAt)) < 120_000, `the cursor's snapshot ${c.snapshotAt} is not this request's`);
    for (const it of json.items) assert.equal(it.ranking?.session, c.session, "an item carries another session than the cursor");
    const rows = writtenRows.filter((w) => w.table === "rank_events").flatMap((w) => (Array.isArray(w.rows) ? w.rows : [w.rows]) as any[]);
    assert.ok(rows.length > 0, "the page recorded no ranking rows");
    for (const r of rows) {
      assert.equal(r.session_id, c.session, "a ranking row carries another session than the page");
      assert.equal(new Date(r.served_at).toISOString(), r.served_at, "served_at is not an instant");
    }
  }
  /** One zero-latency page: its calls, split, and whatever was still issued after the response. */
  async function countCalls(path: string) {
    readCount = 0; readTables.length = 0; writeTables.length = 0; writtenRows.length = 0;
    const res = await get(path);
    const atResponse = readCount;
    await drain();
    assertOneSession(res.json);
    const calls = readCount;
    const writes = writeTables.length;
    return {
      status: res.status, page: pageRecord(res.json),
      calls, reads: calls - writes, writes, issuedAfterResponse: calls - atResponse,
      callsByTable: tally(readTables), writesByTable: tally(writeTables),
      rankEvents: rankEventsRecord(),
    };
  }
  /** countRounds, for SEVERAL requests started together: the rounds until all have answered. */
  async function countRoundsTogether(paths: readonly string[]) {
    const queue: Array<() => void> = [];
    heldCalls = queue;
    readCount = 0; readTables.length = 0; writeTables.length = 0;
    let rounds = 0;
    let settled = false;
    let failure: unknown = null;
    let answers: Array<{ status: number; json: any }> = [];
    /** For each round, the tables of the calls issued since the round before it. */
    const trace: string[] = [];
    let traced = 0;
    const request = Promise.all(paths.map((p) => get(p))).then(
      (r) => { answers = r; settled = true; },
      (e) => { failure = e; settled = true; },
    );
    try {
      let idlePasses = 0;
      while (!settled) {
        await quiesce();
        if (settled) break;
        if (queue.length === 0) {
          if (++idlePasses > 2_000) throw new Error(`${paths[0]} neither queried nor answered`);
          continue;
        }
        idlePasses = 0;
        const batch = queue.splice(0, queue.length);
        rounds += 1;
        trace.push(Object.entries(tally(readTables.slice(traced))).map(([t, n]) => (n > 1 ? `${t}×${n}` : t)).join(" "));
        traced = readTables.length;
        for (const release of batch) release();
      }
      await request;
    } finally {
      heldCalls = null;
      for (const release of queue.splice(0, queue.length)) release();
    }
    if (failure) throw failure;
    return { answers, rounds, calls: readCount, callsByTable: tally(readTables), trace };
  }
  /** Swap in a fake that IS opted into the production hot-path caches; hand back the way to undo it. */
  function useCachingClient(): () => void {
    const caching = corpusClient();
    _markHotPathCacheableForTest(caching);
    _setTestClient(caching, true);
    _resetHotPathCachesForTest();
    return () => { _setTestClient(corpusClient(), true); _resetHotPathCachesForTest(); };
  }

  it("PERF-000: one first page, reads counted apart from writes", async () => {
    _clearPromotedScopeCache();
    await get("/api/wall?mode=for_you"); // warm any per-process cache first, as the ratchet above does
    const page = await countCalls("/api/wall?mode=for_you");
    ledger.uncached = page;
    console.log(
      `[perf000] uncached fake: ${page.calls} calls = ${page.reads} reads + ${page.writes} writes ` +
        `(${page.issuedAfterResponse} issued after the response); writes ${JSON.stringify(page.writesByTable)}; ` +
        `threads on ${page.page.threadCount}/${page.page.items} items`,
    );
    assert.equal(page.status, 200);
    assert.equal(page.page.items, 20, "the split must describe a full first page, not an error path");
    assert.equal(page.reads + page.writes, page.calls);
    // The split is only worth stating if both halves are real: a page that
    // wrote nothing or read nothing means a counter came unwired.
    assert.ok(page.writes > 0, "no write was observed — the write counter is not wired to the fake");
    assert.ok(page.reads > 5, `only ${page.reads} reads observed — the read side is not wired to the page`);
    assert.equal(page.rankEvents.statements, page.writesByTable.rank_events ?? 0, "the row recorder and the write counter disagree about rank_events");
    assert.ok(page.rankEvents.rows >= page.rankEvents.statements && page.rankEvents.rows > 0, "no rank_events row was captured — the row recorder is not wired to the fake");
    assert.equal(page.rankEvents.distinctSessions, 1, "one page's analytics rows must all carry that page's one session");
    assert.deepStrictEqual(page.page.envelope.keys, ["generatedAt", "items", "liveForYou", "mode", "nextCursor"], "the response has a top-level field the page record does not know how to compare");
    // PERF-004: the ranker scores the whole candidate pool for every page and
    // records each candidate. Those rows travel 128 to a statement now, so the
    // page writes 2 statements where it wrote 150 — and must still write every row.
    assert.ok(
      page.writes <= FIRST_PAGE_WRITE_STATEMENTS_RATCHET,
      `one first page issued ${page.writes} write statements, over the recorded ratchet of ${FIRST_PAGE_WRITE_STATEMENTS_RATCHET} ` +
        `(${JSON.stringify(page.writesByTable)}). The ranking analytics are going out one row to a statement again.`,
    );
    assert.equal(page.rankEvents.rows, POSTS, `the page recorded ${page.rankEvents.rows} analytics rows for a pool of ${POSTS} candidates — batching must not drop or repeat a row`);
    assert.equal(page.rankEvents.distinctItems, POSTS, "an analytics row is repeated, or a candidate has none");
    assert.ok(
      page.calls <= FIRST_PAGE_READ_RATCHET,
      `${page.calls} calls here but the ratchet above holds ${FIRST_PAGE_READ_RATCHET} — the two counts disagree`,
    );
    // PERF-001 (recorded 119 reads, down from 203): the loop no longer gathers
    // context facts for an item whose annotation window is already full.
    assert.ok(
      page.reads <= FIRST_PAGE_READS_ONLY_RATCHET,
      `one first page issued ${page.reads} READS (writes apart), over the recorded ratchet of ` +
        `${FIRST_PAGE_READS_ONLY_RATCHET}. See callsByTable in the ledger for which table grew.`,
    );
  });

  /** Flag reads one first page still issues with the flag-row cache warm (see the case below). */
  const WARM_FLAG_READS_RATCHET = 1;
  /** Flag reads eight first pages issue when started together on an empty cache. */
  const CONCURRENT_MISS_FLAG_READS_RATCHET = 30;

  it("PERF-000: the flag-row cache, cold, warm and under concurrent identical misses", async () => {
    const restore = useCachingClient();
    try {
      _clearPromotedScopeCache();
      const cold = await countCalls("/api/wall?mode=for_you");
      const warm = await countCalls("/api/wall?mode=for_you");
      const coldFlags = cold.callsByTable.feature_flags ?? 0;
      const warmFlags = warm.callsByTable.feature_flags ?? 0;

      // Concurrent identical misses: K pages started together against an empty
      // cache, every query HELD so the requests genuinely overlap (a zero-latency
      // fake would let the first page finish before the second began).
      const K = 8;
      _resetHotPathCachesForTest();
      const together = await countRoundsTogether(Array.from({ length: K }, () => "/api/wall?mode=for_you"));
      const togetherFlags = together.callsByTable.feature_flags ?? 0;
      for (const a of together.answers) assert.equal(a.status, 200, "every concurrent page must be a real page");

      ledger.flagCache = {
        cold: { calls: cold.calls, reads: cold.reads, writes: cold.writes, flagReads: coldFlags },
        warm: { calls: warm.calls, reads: warm.reads, writes: warm.writes, flagReads: warmFlags, page: warm.page, rankEvents: warm.rankEvents },
        concurrentMiss: { pages: K, flagReads: togetherFlags, flagReadsPerPage: togetherFlags / K, rounds: together.rounds },
      };
      console.log(
        `[perf000] flag cache: cold ${cold.calls} calls (${coldFlags} flag reads), warm ${warm.calls} calls ` +
          `(${warmFlags} flag reads); ${K} pages together on an empty cache: ${togetherFlags} flag reads ` +
          `(${(togetherFlags / K).toFixed(1)}/page — ${coldFlags} would mean no page shared another's read)`,
      );

      assert.equal(cold.status, 200);
      assert.equal(warm.status, 200);
      assert.equal(warm.page.itemsSha256, cold.page.itemsSha256, "a warm flag cache must not change what the page says");
      assert.deepStrictEqual(warm.page.envelope, cold.page.envelope, "a warm flag cache must not change the response outside its items either");
      assert.equal(warm.rankEvents.rowsSha256, cold.rankEvents.rowsSha256, "a warm flag cache must not change which analytics rows are written");
      // The cache is real only if it both FILLS and SERVES: a cold page must read
      // flags, and the page straight after it must read almost none. "Almost":
      // DiscoveryRankingService.loadRankingFlags reads its six ranking flags in
      // one `.in("flag", …)` query per ranking call and is not behind the row
      // cache, so one flag read survives a warm cache — and it is awaited on the
      // critical path (a round of its own in the trace below). Shrink-only.
      assert.ok(coldFlags > 0, "a cold cache read no flags — the caching fake is not reaching isFlagEnabled");
      assert.ok(warmFlags < coldFlags, `warm (${warmFlags}) is not below cold (${coldFlags}) — the fake is not opted into the cache`);
      assert.ok(
        warmFlags <= WARM_FLAG_READS_RATCHET,
        `a warm flag cache still issued ${warmFlags} flag reads, over the recorded ${WARM_FLAG_READS_RATCHET} — a flag read has left the cached helper`,
      );
      // PERF-005: pages that miss together share the read. Recorded 27 for eight
      // pages (160 before): 19 rows read once, plus the uncached ranking query a page.
      assert.ok(
        togetherFlags <= CONCURRENT_MISS_FLAG_READS_RATCHET,
        `${K} pages together on an empty cache issued ${togetherFlags} flag reads, over the recorded ratchet of ${CONCURRENT_MISS_FLAG_READS_RATCHET} — simultaneous misses are no longer shared`,
      );
    } finally {
      restore();
    }
  });

  it("PERF-000: serialized depth with the flag cache warm, context threads on and off", async () => {
    const restore = useCachingClient();
    const depthAt: Record<string, { rounds: number; calls: number; items: number; threads: number }> = {};
    let tracedPage: { rounds: number; trace: string[] } = { rounds: -1, trace: [] };
    try {
      for (const threads of [true, false]) {
        FLAGS.wall_context_threads_enabled = threads;
        invalidateFeatureFlagCache();
        _clearPromotedScopeCache();
        for (const limit of [5, 20, 40]) {
          const path = `/api/wall?mode=for_you&limit=${limit}`;
          await get(path); // warm: the flag rows are now remembered, so none is a round trip below
          const counted = await countRounds(path);
          assert.equal(counted.status, 200, "the counted page must be a real page");
          const again = await countRounds(path);
          assert.equal(again.rounds, counted.rounds, `depth at limit=${limit} is not deterministic (${counted.rounds} then ${again.rounds})`);
          const rec = pageRecord(counted.json);
          depthAt[`threads=${threads ? "on" : "off"},limit=${limit}`] = {
            rounds: counted.rounds, calls: counted.calls, items: rec.items, threads: rec.threadCount,
          };
        }
      }
      // The same warm 20-item page once more, this time keeping WHICH tables each
      // round waited on: the critical path, in order.
      FLAGS.wall_context_threads_enabled = true;
      invalidateFeatureFlagCache();
      _clearPromotedScopeCache();
      await get("/api/wall?mode=for_you");
      tracedPage = await countRoundsTogether(["/api/wall?mode=for_you"]);
    } finally {
      FLAGS.wall_context_threads_enabled = true;
      restore();
    }
    ledger.depthWarmFlags = depthAt;
    const on = depthAt["threads=on,limit=20"], off = depthAt["threads=off,limit=20"];
    assert.equal(tracedPage.rounds, on.rounds, "the traced page and the counted page must be the same page");
    ledger.roundTraceWarmFlags = tracedPage.trace;
    if (process.env.WALL_BENCH_DIAG) tracedPage.trace.forEach((tables, i) => console.log(`[perf000] round ${String(i + 1).padStart(2)}: ${tables}`));
    console.log(
      `[perf000] depth, flags warm: 20-item page ${on.rounds} rounds with context threads, ${off.rounds} without ` +
        `(the stage owns ${on.rounds - off.rounds}); by limit 5/20/40 on: ` +
        `${depthAt["threads=on,limit=5"].rounds}/${on.rounds}/${depthAt["threads=on,limit=40"].rounds}, off: ` +
        `${depthAt["threads=off,limit=5"].rounds}/${off.rounds}/${depthAt["threads=off,limit=40"].rounds}`,
    );
    assert.equal(on.items, 20, "the attributed page must be a full first page");
    assert.equal(off.items, 20, "turning the stage off must not shorten the page");
    assert.equal(off.threads, 0, "with the stage off no item may carry a thread");
    // The attribution only means something if the stage is actually doing work
    // on this corpus when it is on.
    assert.ok(on.threads > 0, "no item carries a thread with the stage on — this corpus does not exercise it");
    assert.ok(on.rounds >= off.rounds, "the page got SHALLOWER with the stage on — the two runs are not comparable");
    assert.ok(
      on.rounds <= WARM_ROUND_TRIP_DEPTH_RATCHET,
      `with the flag cache warm the first page now waits on ${on.rounds} serialized round trips, over the ` +
        `recorded ratchet of ${WARM_ROUND_TRIP_DEPTH_RATCHET}. Re-run with WALL_BENCH_DIAG=1 for the round-by-round trace.`,
    );
    // The request opens with five reads that take nothing from one another: the
    // viewer's follow graph, trip membership, location and upcoming trips, and
    // their Compass choices. They are one round, not five (PERF-003). The depth
    // ratchet above has two rounds of slack, so this is asserted on its own.
    const opening = String(tracedPage.trace[0] ?? "").split(" ").map((t) => t.replace(/×\d+$/, ""));
    for (const table of ["user_follows", "trip_members", "profiles", "trips", "compass_user_preferences"]) {
      assert.ok(opening.includes(table), `the first round no longer includes the ${table} read (it waits on: ${tracedPage.trace[0]}) — the request's opening reads are queued behind one another again`);
    }
    assert.ok(
      on.rounds - off.rounds <= CONTEXT_THREAD_STAGE_DEPTH_RATCHET,
      `the context-thread stage now owns ${on.rounds - off.rounds} serialized round trips of a 20-item page, over the ` +
        `recorded ${CONTEXT_THREAD_STAGE_DEPTH_RATCHET} — it is gathering for items whose window is already full, or reading in more steps.`,
    );

    if (process.env.WALL_BENCH_LEDGER) {
      writeFileSync(process.env.WALL_BENCH_LEDGER, JSON.stringify({ evidenceClass: "structural-fake-client", ...ledger }, null, 2) + "\n");
    }
  });
});

// PERF-000 — appended at the tail so no cited line above moves; ESM hoists imports.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { _markHotPathCacheableForTest, _resetHotPathCachesForTest, invalidateFeatureFlagCache } from "../lib/hotPathCache.js";
