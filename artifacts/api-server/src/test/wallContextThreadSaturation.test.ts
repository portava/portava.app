/**
 * attachContextThreads — a saturated annotation window reads nothing (PERF-001).
 *
 * WHAT IS BEING PINNED
 * ====================
 * `attachContextThreads` walks the page in order and caps how many Context
 * Threads a sliding window may carry (spec §15). Once the window is full, the
 * next item can carry no thread whatever its facts are: `selectContextThread`
 * folds `windowSaturated` into every candidate's `visualOverload`, and the §9
 * gate refuses all of them. Until PERF-001 the loop gathered those facts anyway
 * — up to four database reads per item, one item after another — and threw the
 * result away.
 *
 * Skipping that work is only correct if three things stay true, and each has a
 * test here that fails when it stops being true:
 *
 *   1. THE PAGE IS UNCHANGED. Every scenario is run twice, through the real
 *      `attachContextThreads` and through an ORACLE that gathers for every item
 *      (the loop exactly as it stood before the change, built on the exported
 *      `gatherContextThread`). The two outputs must be deep-equal: same items,
 *      same order, same threads, same references for untouched items.
 *   2. THE INVARIANT THE SKIP RELIES ON HOLDS. `selectContextThread` must return
 *      nothing for a saturated window, for any candidates. If a later change
 *      lets some kind of thread through a full window, the skip silently starts
 *      dropping it — and the test of that invariant fails first.
 *   3. THE WORK IS ACTUALLY AVOIDED, AND ONLY THAT WORK. No read may mention the
 *      place of an item whose window was full, and every item whose window was
 *      open must still be read for. Without the second half a loop that skipped
 *      everything would pass.
 *
 * Proved able to fail: at the commit before the change, (3) fails with reads for
 * every saturated item; with the skip condition loosened by one, (1) fails.
 *
 * Run: node --import tsx/esm --test src/test/wallContextThreadSaturation.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { _internal, attachContextThreads, type AttachContextThreadsOptions, type ProjectViewerContext } from "../services/wall/WallProjectionService.js";
import {
  gatherContextThread,
  selectContextThread,
  DEFAULT_CONTEXT_THREAD_POLICY,
  type ContextThreadCandidate,
  type ContextThreadViewerContext,
} from "../services/wall/ContextThreadService.js";
import type { ContextThreadKind, WallProjection } from "../lib/wallProjection.js";
import { _clearPromotedScopeCache } from "../lib/liveClaimRead.js";
import { DEFAULT_CHOICES, CLOSED_CHOICES } from "../lib/compassChoices.js";

const NOW = new Date("2026-09-01T12:00:00.000Z");
const VIEWER_ID = "viewer-1";
const HOME = "Bangkok";

// ── Fixtures ─────────────────────────────────────────────────────────────────

/** One feed item. `place: null` is an object with no place (a text post). */
function item(n: number, place: { city: string } | null = { city: HOME }, over: Partial<WallProjection> = {}): WallProjection {
  return {
    projectionId: `wall_social_post_p${n}`,
    objectType: "social_post",
    canonicalObjectId: `p${n}`,
    publishedAt: "2026-09-01T00:00:00.000Z",
    visibility: "public",
    actions: [],
    ...(place ? { place: { placeId: `place-${n}`, name: `Place ${n}`, city: place.city, country: "TH" } } : {}),
    ...over,
  } as WallProjection;
}

interface Read { table: string; filters: Record<string, unknown> }

/**
 * A table-routed fake that APPLIES equality filters on columns its rows carry,
 * and records every read with the filters it was given — so a read can be
 * attributed to the feed item whose place it asked about.
 *
 * `errorTables` answer `{ error }` the way PostgREST rejects; `throwTables`
 * throw from `.from()` itself, the way a dropped connection does.
 */
function recordingClient(
  rowsByTable: Record<string, any[]>,
  opts: { errorTables?: string[]; throwTables?: string[] } = {},
) {
  const reads: Read[] = [];
  const errorTables = new Set(opts.errorTables ?? []);
  const throwTables = new Set(opts.throwTables ?? []);
  function from(table: string) {
    if (throwTables.has(table)) throw new Error(`${table}: connection lost`);
    const filters: Record<string, unknown> = {};
    reads.push({ table, filters });
    const rows = () =>
      (rowsByTable[table] ?? []).filter((row) =>
        Object.entries(filters).every(([column, value]) => !(column in row) || row[column] === value),
      );
    const answer = (data: unknown) =>
      errorTables.has(table) ? { data: null, error: { message: "boom" } } : { data, error: null };
    const b: any = {
      select: () => b, in: () => b, gte: () => b, lte: () => b, gt: () => b, lt: () => b,
      neq: () => b, not: () => b, is: () => b, or: () => b, order: () => b, limit: () => b,
      eq(column: string, value: unknown) { filters[column] = value; return b; },
      maybeSingle: () => Promise.resolve(answer(rows()[0] ?? null)),
      then: (onF: any, onR: any) => Promise.resolve(answer(rows())).then(onF, onR),
    };
    return b;
  }
  return { sc: { from }, reads };
}

const FLAG_ON = [{ flag: "wall_context_threads_enabled", enabled: true }];

function viewer(over: Partial<ProjectViewerContext> = {}): ProjectViewerContext {
  return { viewerId: VIEWER_ID, viewerTripIds: new Set(), currentCity: HOME, ...over };
}

/**
 * THE ORACLE — the loop as it stood before PERF-001: gather for EVERY item, the
 * saturated ones included, and let the selector refuse them. Kept here, not in
 * the service, so the two implementations cannot drift together.
 */
async function gatherForEveryItem(
  sc: any,
  items: WallProjection[],
  v: ProjectViewerContext,
  opts: AttachContextThreadsOptions = {},
): Promise<WallProjection[]> {
  const policy = opts.policy ?? DEFAULT_CONTEXT_THREAD_POLICY;
  const maxThreads = Math.max(0, opts.maxContextThreadsInWindow ?? 2);
  const windowSize = Math.max(2, opts.windowSize ?? 6);
  const out: WallProjection[] = [];
  for (const it of items) {
    const window = out.slice(Math.max(0, out.length - (windowSize - 1)));
    const windowSaturated = window.filter((w) => !!w.contextThread).length >= maxThreads;
    const ctViewer: ContextThreadViewerContext = {
      viewerId: v.viewerId, asked: v.asked,
      followedCreatorIds: v.followedCreatorIds,
      viewerTripIds: v.viewerTripIds,
      currentCity: v.currentCity ?? null,
      liveStripSubjectIds: opts.liveStripSubjectIds ?? new Set<string>(),
      liveStripSignals: opts.liveStripSignals ?? new Set<string>(),
      windowSaturated,
      rabEnabled: opts.rabEnabled === true,
      compassHandoffEnabled: v.compassHandoffEnabled === true,
      now: opts.now,
    };
    let thread;
    try { thread = await gatherContextThread(sc, it, ctViewer, policy); } catch { thread = undefined; }
    out.push(thread ? ({ ...it, contextThread: thread } as WallProjection) : it);
  }
  return out;
}

/** Positions that carry a thread, as `index:kind` — the shape of a page at a glance. */
const shape = (page: WallProjection[]) =>
  page.map((p, i) => (p.contextThread ? `${i}:${p.contextThread.kind}` : null)).filter(Boolean).join(" ");

/** Whether any recorded read asked about this item's place. */
const readFor = (reads: Read[], n: number) => reads.some((r) => Object.values(r.filters).includes(`place-${n}`));

// ── 1. The page is unchanged ─────────────────────────────────────────────────

interface Scenario {
  name: string;
  items: WallProjection[];
  rows?: Record<string, any[]>;
  client?: { errorTables?: string[]; throwTables?: string[] };
  viewer?: Partial<ProjectViewerContext>;
  opts?: AttachContextThreadsOptions;
  /** The page shape the scenario is MEANT to produce — so a scenario that
   *  quietly stopped exercising saturation cannot pass by producing nothing. */
  expectShape: string;
}

const dense = (count: number) => Array.from({ length: count }, (_, n) => item(n));
const memory = (n: number) => ({ id: `mem-${n}`, user_id: VIEWER_ID, place_id: `place-${n}`, status: "active", title: "t", earned_at: "2026-08-01T00:00:00.000Z", created_at: "2026-08-01T00:00:00.000Z" });

const SCENARIOS: Scenario[] = [
  {
    name: "a dense page at the default cap (2 per window of 6)",
    items: dense(14),
    expectShape: "0:map 1:map 6:map 7:map 12:map 13:map",
  },
  {
    name: "cap 0 — no thread may ever attach",
    items: dense(8),
    opts: { maxContextThreadsInWindow: 0 },
    expectShape: "",
  },
  {
    name: "cap 1 in the smallest window (2) — every other item",
    items: dense(7),
    opts: { maxContextThreadsInWindow: 1, windowSize: 2 },
    expectShape: "0:map 2:map 4:map 6:map",
  },
  {
    name: "cap 1 at the default window",
    items: dense(13),
    opts: { maxContextThreadsInWindow: 1 },
    expectShape: "0:map 6:map 12:map",
  },
  {
    name: "cap 3 at the default window",
    items: dense(13),
    opts: { maxContextThreadsInWindow: 3 },
    expectShape: "0:map 1:map 2:map 6:map 7:map 8:map 12:map",
  },
  {
    name: "a sparse page — the window fills, empties and reopens",
    // Only items in the viewer's city earn a (map) thread; the rest are read for and earn nothing.
    items: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => item(n, { city: [0, 1, 2, 9, 10, 11].includes(n) ? HOME : "Tokyo" })),
    expectShape: "0:map 1:map 9:map 10:map",
  },
  {
    name: "items with no place sit inside the window without filling it",
    items: [item(0), item(1, null), item(2), item(3, null), item(4), item(5), item(6, null), item(7), item(8)],
    expectShape: "0:map 2:map 7:map 8:map",
  },
  {
    name: "an item that ARRIVES annotated counts toward the window and keeps its thread",
    items: [
      item(0, null, { contextThread: { kind: "compass" as ContextThreadKind, label: "kept", freshness: "recent", confidence: 0.7, reason: "Ask Compass" } as any }),
      item(1), item(2), item(3), item(4), item(5), item(6), item(7),
    ],
    expectShape: "0:compass 1:map 6:map 7:map",
  },
  {
    name: "an item that arrives annotated in an OPEN window is gathered for like any other, and its thread replaced",
    items: [item(0, { city: HOME }, { contextThread: { kind: "compass" as ContextThreadKind, label: "kept", freshness: "recent", confidence: 0.7, reason: "Ask Compass" } as any }), item(1), item(2), item(3), item(4), item(5), item(6), item(7)],
    expectShape: "0:map 1:map 6:map 7:map",
  },
  {
    name: "an item that arrives annotated in a FULL window keeps its thread, is not read for, and still counts",
    items: [item(0), item(1), item(2, { city: HOME }, { contextThread: { kind: "compass" as ContextThreadKind, label: "kept", freshness: "recent", confidence: 0.7, reason: "Ask Compass" } as any }), item(3), item(4), item(5), item(6), item(7), item(8)],
    expectShape: "0:map 1:map 2:compass 7:map 8:map",
  },
  {
    name: "a fact read from the database outranks the map bridge and fills the window the same way",
    items: dense(9),
    rows: { passport_memories: [memory(0), memory(3), memory(7)] },
    expectShape: "0:memory 1:map 6:map 7:memory",
  },
  {
    name: "a reader that is rejected by the database (trips answers { error })",
    items: dense(8),
    rows: { passport_memories: [memory(6)] },
    client: { errorTables: ["trips"] },
    expectShape: "0:map 1:map 6:memory 7:map",
  },
  {
    name: "a reader whose connection throws (passport_memories)",
    items: dense(8),
    rows: { passport_memories: [memory(0)] },
    client: { throwTables: ["passport_memories"] },
    expectShape: "0:map 1:map 6:map 7:map",
  },
  {
    name: "the Compass bridge on — every placed item is eligible, the densest real case",
    items: [0, 1, 2, 3, 4, 5, 6, 7].map((n) => item(n, { city: "Tokyo" })),
    viewer: { compassHandoffEnabled: true },
    expectShape: "0:compass 1:compass 6:compass 7:compass",
  },
];

describe("attachContextThreads — skipping a saturated window does not change the page", () => {
  for (const sc of SCENARIOS) {
    it(sc.name, async () => {
      const rows = { feature_flags: FLAG_ON, ...(sc.rows ?? {}) };
      const real = recordingClient(rows, sc.client);
      const oracle = recordingClient(rows, sc.client);
      const opts = { now: NOW, ...(sc.opts ?? {}) };
      const v = viewer(sc.viewer);

      const got = await attachContextThreads(real.sc, sc.items, v, opts);
      const want = await gatherForEveryItem(oracle.sc, sc.items, v, opts);

      assert.deepStrictEqual(got, want, "the page differs from the one built by gathering for every item");
      assert.equal(shape(got), sc.expectShape, "the scenario no longer produces the page it was written to exercise");
      // Which items come back as the SAME object and which as a copy must match
      // too: an item that earns nothing has always been passed through untouched,
      // and one that earns a thread — even one that arrived with a thread — is a
      // new object carrying it.
      got.forEach((p, i) => assert.equal(p === sc.items[i], want[i] === sc.items[i], `item ${i}: copied where the every-item loop passed it through, or the reverse`));
      got.forEach((p, i) => { if (!p.contextThread) assert.equal(p, sc.items[i], `item ${i} earned nothing but was copied`); });
    });
  }

  it("with the flag off the items come back untouched and nothing is gathered", async () => {
    const { sc, reads } = recordingClient({ feature_flags: [{ flag: "wall_context_threads_enabled", enabled: false }] });
    const items = dense(6);
    const got = await attachContextThreads(sc, items, viewer(), { now: NOW });
    assert.equal(got, items);
    assert.deepEqual(reads.map((r) => r.table), ["feature_flags"]);
  });
});

// ── 2. The invariant the skip relies on ──────────────────────────────────────

describe("selectContextThread — a saturated window yields no thread, whatever the candidates", () => {
  const KINDS: ContextThreadKind[] = ["live_place", "trip_relevance", "social_presence", "hidden_gem", "buddy", "map", "memory", "compass"];
  const best = (kind: ContextThreadKind): ContextThreadCandidate => ({
    thread: { kind, label: kind, freshness: "live", confidence: 1, reason: kind } as any,
    // The strongest candidate the gate can be handed: everything in its favour.
    gate: {
      viewerAuthorized: true, contextRelevant: true, confidence: 1, freshnessAgeMs: 0,
      sensitiveDisclosure: false, duplicatesLiveStrip: false, visualOverload: false, expectedUtility: 1,
    },
  });

  it("refuses every kind alone and all of them together", () => {
    for (const kind of KINDS) {
      assert.equal(selectContextThread([best(kind)], DEFAULT_CONTEXT_THREAD_POLICY, { windowSaturated: true }), undefined, `${kind} passed a saturated window`);
      // …and the same candidate DOES pass an open window, so the refusal above is the window's doing.
      assert.equal(selectContextThread([best(kind)], DEFAULT_CONTEXT_THREAD_POLICY, { windowSaturated: false })?.kind, kind);
    }
    assert.equal(selectContextThread(KINDS.map(best), DEFAULT_CONTEXT_THREAD_POLICY, { windowSaturated: true }), undefined);
    // A policy with no floors at all still cannot open a full window.
    assert.equal(selectContextThread(KINDS.map(best), { minConfidence: 0, maxAgeMs: Number.POSITIVE_INFINITY, minUtility: 0 }, { windowSaturated: true }), undefined);
  });

  it("gatherContextThread itself returns nothing for a saturated window that an open one would fill", async () => {
    const rows = { passport_memories: [memory(0)] };
    const open = await gatherContextThread(recordingClient(rows).sc, item(0), { viewerId: VIEWER_ID, currentCity: HOME, now: NOW, windowSaturated: false });
    const full = await gatherContextThread(recordingClient(rows).sc, item(0), { viewerId: VIEWER_ID, currentCity: HOME, now: NOW, windowSaturated: true });
    assert.equal(open?.kind, "memory");
    assert.equal(full, undefined);
  });
});

// ── 3. The work is avoided, and only that work ───────────────────────────────
// By place (which item was read for) and by exact count (every table).

describe("attachContextThreads — reads are issued for open windows only", () => {
  it("no read mentions the place of an item whose window was full", async () => {
    const { sc, reads } = recordingClient({ feature_flags: FLAG_ON });
    const items = dense(14);
    const got = await attachContextThreads(sc, items, viewer(), { now: NOW });
    assert.equal(shape(got), "0:map 1:map 6:map 7:map 12:map 13:map");

    const open = [0, 1, 6, 7, 12, 13];
    const full = [2, 3, 4, 5, 8, 9, 10, 11];
    for (const n of full) {
      assert.equal(readFor(reads, n), false, `item ${n} sits in a saturated window but was still read for`);
    }
    // The other half: an open window IS read for. A loop that skipped
    // everything would satisfy the assertion above and fail here.
    for (const n of open) {
      assert.equal(readFor(reads, n), true, `item ${n} had an open window but nothing was read for it`);
    }
  });

  it("the page costs exactly one gather per open-window item — no read of ANY table for the others", async () => {
    // The case above can only see reads that name a place. Some of a gather's
    // reads name the viewer or a city instead (the viewer's trips, the flags),
    // and a loop that still issued those for saturated items would pass it. So
    // count everything: one item's gather, measured alone, times the six items
    // whose window is open, plus the one flag read that opens the stage.
    const tally = (reads: Read[]) => reads.reduce<Record<string, number>>((n, r) => ({ ...n, [r.table]: (n[r.table] ?? 0) + 1 }), {});
    const one = recordingClient({ feature_flags: FLAG_ON });
    await attachContextThreads(one.sc, [item(0)], viewer(), { now: NOW });
    const perGather = tally(one.reads);
    perGather.feature_flags -= 1; // the stage's own flag read, issued once per page
    assert.ok(Object.values(perGather).reduce((a, b) => a + b, 0) >= 3, "one gather reads almost nothing — this fixture no longer exercises the readers");

    const page = recordingClient({ feature_flags: FLAG_ON });
    const got = await attachContextThreads(page.sc, dense(14), viewer(), { now: NOW });
    assert.equal(shape(got), "0:map 1:map 6:map 7:map 12:map 13:map");
    const expected = Object.fromEntries(Object.entries(perGather).map(([table, n]) => [table, n * 6 + (table === "feature_flags" ? 1 : 0)]).filter(([, n]) => n !== 0));
    assert.deepEqual(tally(page.reads), expected, "the 14-item page did not cost exactly six gathers");
  });

  it("an item read for and found to earn nothing does not close the window behind it", async () => {
    // Nothing here earns a thread (wrong city, no facts), so the window never
    // fills and every item must be read for — the skip must not fire on "no
    // thread yet", only on "window full".
    const { sc, reads } = recordingClient({ feature_flags: FLAG_ON });
    const items = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => item(n, { city: "Tokyo" }));
    const got = await attachContextThreads(sc, items, viewer(), { now: NOW });
    assert.equal(shape(got), "");
    for (let n = 0; n < items.length; n++) assert.equal(readFor(reads, n), true, `item ${n} was skipped although its window was open`);
  });

  it("cap 0 reads the flag and nothing else", async () => {
    const { sc, reads } = recordingClient({ feature_flags: FLAG_ON });
    await attachContextThreads(sc, dense(6), viewer(), { now: NOW, maxContextThreadsInWindow: 0 });
    assert.deepEqual(reads.map((r) => r.table), ["feature_flags"]);
  });
});

// ── 4. Random pages, every thread kind ───────────────────────────────────────
//
// The scenarios in (1) are written by hand and only ever earn `map`, `memory`
// and `compass` threads. This generator — taken from the independent review of
// PERF-001, which wrote it to try to break the change — builds pages over a
// database that earns all eight kinds and the §21 cluster thread, and varies
// the cap, the window, the policy, the strip sets, the viewer's Compass
// choices, Rent-a-Buddy, pre-annotated items, and reads that are refused or
// throw. It is seeded, so a failure names a page that fails every time.

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const CITIES = ["Bangkok", "Tokyo", "Lisbon"];
const WRITE_METHODS = new Set(["insert", "update", "upsert", "delete", "rpc"]);

interface Call { table: string; kind: "read" | "write"; method?: string; sig: string }

function fuzzClient(db: Record<string, any[]>, fail: { error: Set<string>; throws: Set<string> }, turns: () => number = () => 0) {
  const calls: Call[] = [];
  let open = 0, peak = 0;
  function from(table: string) {
    const f: any[] = [];
    let wrote: string | null = null;
    const key = () => `${table}?${JSON.stringify(f)}`;
    const failKey = () => { const pl = f.find((x) => typeof x[2] === "string" && String(x[2]).startsWith("place-")); return `${table}@${pl ? pl[2] : "*"}`; };
    const rows = () => (db[table] ?? []).filter((row) => f.every(([op, col, val]) => {
      if (!(col in row)) return true;
      if (op === "eq") return row[col] === val;
      if (op === "in") return (val as any[]).includes(row[col]);
      if (op === "gt") return String(row[col]) > String(val);
      if (op === "gte") return String(row[col]) >= String(val);
      return true;
    }));
    /** The answer, after `turns()` turns; counted as in flight until then. */
    const settle = (single: boolean) => {
      const answer = settled(single), wait = turns();
      if (wait === 0) return answer;
      answer.catch(() => {}); open += 1; peak = Math.max(peak, open);
      return (async () => { for (let i = 0; i < wait; i++) await new Promise((r) => setImmediate(r)); open -= 1; return answer; })();
    };
    const settled = (single: boolean) => {
      calls.push({ table, kind: wrote ? "write" : "read", method: wrote ?? undefined, sig: key() });
      if (fail.throws.has(failKey()) || fail.throws.has(`${table}@*`)) return Promise.reject(new Error(`${table}: connection lost`));
      if (fail.error.has(failKey()) || fail.error.has(`${table}@*`)) return Promise.resolve({ data: null, error: { message: "boom", code: "XX000" } });
      const r = rows();
      return Promise.resolve({ data: single ? (r[0] ?? null) : r, error: null });
    };
    const b: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "then") return (a: any, c: any) => settle(false).then(a, c);
        if (prop === "maybeSingle" || prop === "single") return () => settle(true);
        if (WRITE_METHODS.has(prop)) return (..._a: any[]) => { wrote = prop; return b; };
        if (prop === "eq" || prop === "in" || prop === "gt" || prop === "gte") return (col: string, val: unknown) => { f.push([prop, col, val]); return b; };
        return (..._a: any[]) => b; // select, order, limit, neq, not, is, or, lte, lt …
      },
    });
    return b;
  }
  const sc: any = { from, rpc: (name: string) => { calls.push({ table: `rpc:${name}`, kind: "write", method: "rpc", sig: name }); return Promise.resolve({ data: null, error: null }); } };
  return { sc, calls, peak: () => peak };
}

const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

function randomPage(seed: number) {
  const r = seeded(seed);
  const nPlaces = 1 + Math.floor(r() * 12);
  const places = Array.from({ length: nPlaces }, (_, i) => ({ placeId: `place-${i}`, name: `Place ${i}`, city: r() < 0.1 ? undefined : pick(r, CITIES), country: "TH" }));
  const n = 1 + Math.floor(r() * 30);
  const items = Array.from({ length: n }, (_, i) => {
    const base: any = { projectionId: `w${i}`, objectType: "social_post", canonicalObjectId: `p${i}`, publishedAt: "2026-09-01T00:00:00.000Z", visibility: "public", actions: [] };
    if (r() < 0.8) base.place = { ...pick(r, places) };
    if (r() < 0.06) base.contextThread = { kind: "compass", label: "pre", freshness: "recent", confidence: 0.7, reason: "pre" };
    return base;
  });

  const followed = r() < 0.6 ? new Set(["a1", "a2", "a3", "a4"].filter(() => r() < 0.8)) : undefined;
  const allFlagsOn = r() < 0.7;
  const flag = (name: string, p = 0.85) => ({ flag: name, enabled: allFlagsOn ? true : r() < p });
  const db: Record<string, any[]> = {
    feature_flags: [
      flag("wall_context_threads_enabled", 0.95), flag("rent_buddy_enabled"), flag("intel_live_label_crowd"),
      flag("intel_claim_projection_crowd"), flag("intel_capture_quick_signal"), flag("intel_limited_live"),
      { flag: "disable_intel_live_labels", enabled: r() < 0.05 },
    ],
    intel_live_promoted_scopes: [{ scope_key: "z1|crowd.level", expires_at: null, withdrawn_at: null }],
    intel_state_snapshots: places.filter(() => r() < 0.4).map((p, i) => ({
      id: `s${i}`, subject_id: p.placeId, zone_id: "z1", claim_type: "crowd.level", value: { level: pick(r, ["busy", "quiet", "moderate"]) },
      confidence: pick(r, [0.95, 0.9, 0.7, 0.5, 0.3]), source_count: 6, observed_at: new Date(NOW.getTime() - Math.floor(r() * 3) * 3600_000).toISOString(),
      expires_at: "2026-09-02T00:00:00.000Z", privacy_eligible: true, conflict_state: pick(r, ["none", "none", "material"]),
      source_class: pick(r, ["firsthand_unverified", "firsthand_verified", "sponsored", "portava_prediction"]), computed_at: NOW.toISOString(),
    })),
    trips: CITIES.filter(() => r() < 0.4).map((c, i) => ({ id: `t${i}`, owner_id: VIEWER_ID, destination_city: c, destination_country: "TH", start_date: pick(r, ["2026-09-05", "2026-08-30", "2026-11-01", null]), status: pick(r, ["planning", "upcoming", "active"]), end_date: null, timezone: "UTC" })),
    posts: places.flatMap((p) => r() < 0.4 ? ["a1", "a2", "a3"].filter(() => r() < 0.75).map((a) => ({ author_id: a, created_at: new Date(NOW.getTime() - 3600_000).toISOString(), location_privacy_mode: null, post_status: "published", published_at: new Date(NOW.getTime() - 3600_000).toISOString(), canonical_place_id: p.placeId, visibility: "public", status: "active" })) : []),
    hidden_gems: places.filter(() => r() < 0.35).map((p, i) => ({ id: `g${i}`, name: pick(r, ["Quiet Garden", "Rooftop Bar", "Old Market"]), category: pick(r, ["park", "bar", "market"]), vibe_tags: [], price_range: pick(r, ["$", "$$", "$$$"]), submitted_by: pick(r, ["a1", "u9"]), moderation_status: "approved", sensitivity_level: "public", visibility: "public", verification_level: pick(r, ["verified", "community", "unverified"]), status: "active", crowd_level: "low", save_count: 3, visit_count: 4, updated_at: new Date(NOW.getTime() - Math.floor(r() * 10) * 3600_000).toISOString(), canonical_place_id: p.placeId, latitude: 1, longitude: 1, approx_latitude: 1, approx_longitude: 1, image_url: "x" })),
    hidden_gem_verifications: [], hidden_gem_visits: [], hidden_gem_contributions: [],
    rent_buddy_profiles: CITIES.filter(() => r() < 0.5).map((c, i) => ({ id: `b${i}`, user_id: `bu${i}`, categories: pick(r, [["nightlife"], ["food"], []]), status: "active", admin_status: "active", available_now: true, city: c })),
    compass_user_preferences: r() < 0.3 ? [{ user_id: "bu0", buddy_discoverable: false }] : [],
    passport_memories: places.filter(() => r() < 0.25).map((p, i) => ({ id: `m${i}`, title: "t", earned_at: "2026-08-01T00:00:00.000Z", created_at: "2026-08-01T00:00:00.000Z", user_id: VIEWER_ID, place_id: p.placeId, status: "active" })),
    profiles: ["a1", "u9", "bu0", "bu1", "bu2"].map((id) => ({ id, is_official: false, verified: r() < 0.5, verification_level: null, verification_status: null, id_verified_at: null })),
    trust_profiles: ["a1", "u9", "bu0", "bu1", "bu2"].map((id) => ({ user_id: id, overall_score: pick(r, [10, 50, 90]) })),
  };
  for (const g of db.hidden_gems!) {
    const k = Math.floor(r() * 5);
    for (let j = 0; j < k; j++) db.hidden_gem_verifications!.push({ gem_id: g.id, user_id: `c${j}`, result: "approved", created_at: new Date(NOW.getTime() - j * 3600_000).toISOString() });
    for (let j = 0; j < k; j++) db.hidden_gem_visits!.push({ gem_id: g.id, is_suspicious: false });
  }
  const fail = { error: new Set<string>(), throws: new Set<string>() };
  const TABLES = ["trips", "posts", "hidden_gems", "passport_memories", "rent_buddy_profiles", "intel_state_snapshots", "intel_live_promoted_scopes", "hidden_gem_verifications", "compass_user_preferences", "trust_profiles", "profiles"];
  if (r() < 0.25) for (const t of TABLES) { if (r() < 0.15) (r() < 0.5 ? fail.error : fail.throws).add(`${t}@${r() < 0.5 ? "*" : pick(r, places).placeId}`); }

  const choices = pick(r, [undefined, DEFAULT_CHOICES, CLOSED_CHOICES, { ...DEFAULT_CHOICES, safety: "cautious" }, { ...DEFAULT_CHOICES, avoid: ["alcohol"] }, { ...DEFAULT_CHOICES, hiddenCategories: ["park"] }]);
  const viewerBase = { viewerId: VIEWER_ID, viewerTripIds: new Set<string>(), followedCreatorIds: followed, currentCity: pick(r, [...CITIES, null, undefined]), compassHandoffEnabled: r() < 0.5 };
  const subj = new Set(places.filter(() => r() < 0.2).map((p) => p.placeId));
  const sig = new Set(places.flatMap((p) => ["hidden_gem", "social_presence", "buddy", "trip_signal"].filter(() => r() < 0.1).map((k) => `${p.placeId}::${k}`)));
  const opts: any = {
    now: NOW,
    maxContextThreadsInWindow: pick(r, [undefined, undefined, 2, 0, 1, 3, 5, NaN, -1, 1.5]),
    windowSize: pick(r, [undefined, undefined, 6, 1, 2, 3, 10, 0]),
    rabEnabled: r() < 0.6,
    policy: pick(r, [undefined, undefined, { minConfidence: 0, maxAgeMs: Number.POSITIVE_INFINITY, minUtility: 0 }, { minConfidence: 0.9, maxAgeMs: 3600_000, minUtility: 0.7 }]),
  };
  if (r() < 0.6) opts.liveStripSubjectIds = subj;
  if (r() < 0.6) opts.liveStripSignals = sig;
  return { items, db, fail, viewerBase, choices, opts };
}

describe("attachContextThreads — 400 seeded random pages against the every-item loop", () => {
  it("the same page, the same objects, never a write, and never a read the every-item loop did not issue", async () => {
    const kinds: Record<string, number> = {};
    let clusterThreads = 0, pagesWithFewerReads = 0, withThreads = 0, stageOff = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const s = randomPage(seed);
      const run = async (attach: typeof attachContextThreads) => {
        _clearPromotedScopeCache(); // a 30 s module-level cache; without this the second loop would read less than the first
        const c = fuzzClient(s.db, s.fail);
        const v: any = { ...s.viewerBase, ...(s.choices ? { asked: { db: c.sc, viewerId: VIEWER_ID, choices: s.choices } } : {}) };
        const before = JSON.stringify(s.items);
        const out = await attach(c.sc, s.items, v, s.opts);
        assert.equal(JSON.stringify(s.items), before, `seed ${seed}: the input items were changed in place`);
        return { out, calls: c.calls };
      };
      const got = await run(attachContextThreads);
      // The oracle is the loop alone; the flag that opens the stage is the
      // service's own first read. With the flag off the page is the input.
      const stageOn = (s.db.feature_flags ?? []).some((f) => f.flag === "wall_context_threads_enabled" && f.enabled === true);
      const want = stageOn ? await run(gatherForEveryItem) : { out: s.items, calls: [] as Call[] };
      if (!stageOn) { stageOff += 1; assert.equal(got.out, s.items, `seed ${seed}: the stage is off but the page is not the input`); }

      assert.deepStrictEqual(got.out, want.out, `seed ${seed}: the page differs from the one built by gathering for every item`);
      got.out.forEach((p, i) => assert.equal(p === s.items[i], want.out[i] === s.items[i], `seed ${seed}: item ${i} copied in one loop and passed through in the other`));

      assert.deepEqual(got.calls.filter((c) => c.kind === "write"), [], `seed ${seed}: the stage wrote to the database`);
      // Reads: everything issued must be something the every-item loop issued
      // too, no more often — apart from the one flag read that opens the stage,
      // which the oracle above does not make.
      const left = new Map<string, number>();
      for (const c of want.calls) left.set(c.sig, (left.get(c.sig) ?? 0) + 1);
      let stageFlagReads = 0;
      for (const c of got.calls) {
        const n = left.get(c.sig) ?? 0;
        if (n > 0) { left.set(c.sig, n - 1); continue; }
        assert.equal(c.table, "feature_flags", `seed ${seed}: a read the every-item loop never issued: ${c.sig}`);
        stageFlagReads += 1;
      }
      assert.ok(stageFlagReads <= 1, `seed ${seed}: ${stageFlagReads} flag reads beyond the every-item loop's`);
      if (want.calls.length + 1 > got.calls.length) pagesWithFewerReads += 1;

      for (const p of got.out) {
        if (!p.contextThread) continue;
        withThreads += 1;
        kinds[p.contextThread.kind] = (kinds[p.contextThread.kind] ?? 0) + 1;
        if (/ask Compass what it means/.test(p.contextThread.label)) clusterThreads += 1;
      }
    }
    // The comparison above is only worth something if the pages were varied.
    for (const kind of ["live_place", "trip_relevance", "social_presence", "hidden_gem", "buddy", "map", "memory", "compass"]) {
      assert.ok((kinds[kind] ?? 0) > 0, `no random page earned a ${kind} thread — the generator no longer covers it (${JSON.stringify(kinds)})`);
    }
    assert.ok(clusterThreads > 0, "no random page earned a cluster thread");
    assert.ok(pagesWithFewerReads > 50, `only ${pagesWithFewerReads} of 400 pages saved a read — saturation is barely exercised`);
    assert.ok(withThreads > 400, `only ${withThreads} threads over 400 pages`);
    assert.ok(stageOff > 0 && stageOff < 40, `${stageOff} of 400 pages had the stage off — expected a few, not most`);
    if (process.env.WALL_BENCH_DIAG) console.log(`[fuzz] 400 pages: ${withThreads} threads ${JSON.stringify(kinds)}, ${clusterThreads} cluster, ${pagesWithFewerReads} pages saved reads, ${stageOff} with the stage off`);
  });
});

// ── 5. Items gathered together (PERF-002 A) ──────────────────────────────────

describe("attachContextThreads — gathering certain items together", () => {
  /** The loop as it stood before PERF-002: one item at a time, a full window skipped. */
  const oneAtATime = async (sc: any, items: WallProjection[], v: ProjectViewerContext, opts: AttachContextThreadsOptions = {}) => {
    const cap = Math.max(0, opts.maxContextThreadsInWindow ?? 2), size = Math.max(2, opts.windowSize ?? 6);
    const out: WallProjection[] = [];
    for (const it of items) {
      const full = out.slice(Math.max(0, out.length - (size - 1))).filter((w) => !!w.contextThread).length >= cap;
      const [done] = full ? [it] : await gatherForEveryItem(sc, [it], v, { ...opts, maxContextThreadsInWindow: Number.POSITIVE_INFINITY });
      out.push(done!);
    }
    return out;
  };

  it("400 random pages: exactly the reads of the one-at-a-time loop, and never more than two items at once", async () => {
    let compared = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const s = randomPage(seed);
      if (!s.db.feature_flags!.some((f) => f.flag === "wall_context_threads_enabled" && f.enabled)) continue;
      const run = async (attach: any) => {
        _clearPromotedScopeCache();
        const c = fuzzClient(s.db, s.fail);
        const v: any = { ...s.viewerBase, ...(s.choices ? { asked: { db: c.sc, viewerId: VIEWER_ID, choices: s.choices } } : {}) };
        const out = await attach(c.sc, s.items, v, s.opts);
        return { out, reads: c.calls.map((x) => x.sig).sort() };
      };
      const got = await run(attachContextThreads), want = await run(oneAtATime);
      assert.deepStrictEqual(got.out, want.out, `seed ${seed}`);
      // The service's own first read is the flag that opens the stage.
      const stage = got.reads.findIndex((r) => r.includes("wall_context_threads_enabled"));
      assert.ok(stage >= 0);
      got.reads.splice(stage, 1);
      assert.deepEqual(got.reads, want.reads, `seed ${seed}: not the reads the one-at-a-time loop issues`);
      compared += 1;
    }
    assert.ok(compared > 350);
  });

  it("an item whose gather throws stays on the page without a thread, and its partner keeps its own", async () => {
    const good = pairedPage();
    const want = await attachContextThreads(fuzzClient(good.db, good.fail).sc, good.items, good.viewer, good.opts);
    assert.ok(want[1]!.contextThread, "the partner earns no thread, so this proves nothing");
    const broken = Object.defineProperty({ ...good.items[0]! }, "place", { enumerable: false, get() { throw new Error("unreadable place"); } });
    const got = await attachContextThreads(fuzzClient(good.db, good.fail).sc, [broken, good.items[1]!], good.viewer, good.opts);
    assert.equal(got.length, 2);
    assert.equal(got[0], broken);
    assert.deepStrictEqual(got[1], want[1]);
  });

  it("reads in flight: at most twice the one-at-a-time loop's, over random pages and latencies", async () => {
    // The owner accepted this cost of PERF-002 A, quoted then as 13 to 14 where the
    // card had promised 8. This test then found 16: exactly double the old 8. Raising it is the owner's call.
    const IN_FLIGHT_RATCHET = 16;
    let most = 0, mostBefore = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const s = randomPage(seed);
      const run = async (attach: any) => {
        _clearPromotedScopeCache();
        const r = seeded(seed * 31), c = fuzzClient(s.db, s.fail, () => 1 + Math.floor(r() * 4));
        const v: any = { ...s.viewerBase, ...(s.choices ? { asked: { db: c.sc, viewerId: VIEWER_ID, choices: s.choices } } : {}) };
        await attach(c.sc, s.items, v, s.opts);
        return c.peak();
      };
      most = Math.max(most, await run(attachContextThreads)); mostBefore = Math.max(mostBefore, await run(oneAtATime));
    }
    if (process.env.WALL_BENCH_DIAG) console.log(`[in flight] ${mostBefore} one at a time, ${most} together`);
    assert.ok(most > mostBefore, "nothing overlapped, so this proves nothing");
    assert.ok(most <= 2 * mostBefore, `${most} reads in flight, over twice the ${mostBefore} of one gather`);
    assert.ok(most <= IN_FLIGHT_RATCHET, `${most} reads in flight, over the accepted ${IN_FLIGHT_RATCHET}`);
  });

  it("an item joins a run only if its window is open under EVERY outcome of the items before it", () => {
    const { contextGatherRun } = _internal;
    const bits = (n: number, len: number) => Array.from({ length: len }, (_, i) => Boolean(n & (1 << i)));
    let pairs = 0, alone = 0;
    for (let len = 0; len <= 8; len++) for (let n = 0; n < 1 << len; n++) for (let cap = 0; cap <= 4; cap++) for (let size = 2; size <= 8; size++) {
      const placed = bits(n, len);
      const full = (marks: boolean[]) => marks.slice(Math.max(0, marks.length - (size - 1))).filter(Boolean).length >= cap;
      const run = contextGatherRun(placed, 10, cap, size);
      assert.ok(run <= 2, "more than two items gathered at once: the stage's reads in flight are no longer bounded by two gathers");
      assert.equal(run === 0, full(placed), "a full window was gathered for, or an open one was not");
      for (let k = 1; k < run; k++) for (let o = 0; o < 1 << k; o++) assert.equal(full([...placed, ...bits(o, k)]), false, "an item was gathered that might have been refused");
      if (run === 1) { alone += 1; assert.ok(full([...placed, true]), "an item that was certain waited anyway"); }
      if (run === 2) pairs += 1;
    }
    assert.ok(pairs > 500 && alone > 500, `barely exercised: ${pairs} pairs, ${alone} alone`);
    assert.equal(contextGatherRun([], 1, 2, 6), 1, "past the end of the page");
    assert.equal(contextGatherRun([], 0, 2, 6), 0);
  });
});

/** Two items gathered together, each of which earns a memory thread. */
function pairedPage() {
  const db = { feature_flags: FLAG_ON, passport_memories: [memory(0), memory(1)] };
  return { db: db as Record<string, any[]>, fail: { error: new Set<string>(), throws: new Set<string>() }, items: [item(0), item(1)], viewer: viewer(), opts: {} as AttachContextThreadsOptions };
}
