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
import { attachContextThreads, type AttachContextThreadsOptions, type ProjectViewerContext } from "../services/wall/WallProjectionService.js";
import {
  gatherContextThread,
  selectContextThread,
  DEFAULT_CONTEXT_THREAD_POLICY,
  type ContextThreadCandidate,
  type ContextThreadViewerContext,
} from "../services/wall/ContextThreadService.js";
import type { ContextThreadKind, WallProjection } from "../lib/wallProjection.js";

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
      // An item that gets no thread must be the SAME object, not a copy — the
      // loop has always passed those through untouched.
      got.forEach((p, i) => { if (!p.contextThread || sc.items[i].contextThread) assert.equal(p, sc.items[i], `item ${i} was copied`); });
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
