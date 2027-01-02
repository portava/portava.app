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
 * counts these rounds by releasing pending queries together. It adds the
 * modelled latency for those rounds to process CPU time. This estimates what
 * a page costs under the stated assumptions and shows what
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
const readTables: string[] = [];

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
    let withTags = false; // a joined table comes back as a list on every row, as PostgREST answers
    const b: any = {
      select: (columns?: string) => { withTags = /\bpulse_geo_tags\(/.test(columns ?? ""); return b; }, neq: () => b, in: (column: string, values: unknown[]) => { filters[`in:${column}`] = values; return b; }, not: () => b, is: () => b,
      or: () => b, gte: () => b, lte: () => b, gt: () => b, lt: () => b, order: () => b,
      eq(col: string, val: any) { filters[col] = val; return b; },
      limit(n: number) { if (Number.isFinite(n)) cap = n; return b; },
      insert: () => Promise.resolve({ error: null }),
      upsert: () => Promise.resolve({ error: null }),
      delete: () => ({ eq: () => Promise.resolve({ error: null }) }),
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
        const rows = rowsFor(table).filter(row => table !== "places" || !filters["in:id"] || filters["in:id"].includes(row.id)).map(row => table === "places" ? { moderation_status: "visible", merged_into_place_id: null, ...row } : withTags ? { ...row, pulse_geo_tags: [] } : row);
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

    // Scheduler waits belong in the elapsed p50/p95 above. This model adds its own latency.
    const before = process.cpuUsage();
    const cpuRes = await get("/api/wall?mode=for_you");
    const { user, system } = process.cpuUsage(before);
    const cpuOnly = (user + system) / 1000; // microseconds to milliseconds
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
        `${modelledMs.toFixed(0)}ms, over TABLE 4's ${FIRST_PAGE_TARGET_MS}ms ` +
        `(${cpuOnly.toFixed(1)}ms CPU plus ${depth} rounds).`,
    );
  });
});
