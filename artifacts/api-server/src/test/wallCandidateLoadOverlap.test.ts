/**
 * loadCandidates — reads that need nothing from each other are issued together (PERF-006).
 *
 * The Wall's candidate load made six reads one after another: followed posts,
 * outside posts, authors, places, permitted gems, gem positions. The two post
 * reads take nothing from each other; the other four take only the posts' ids.
 * What must not change with the order of the waiting:
 *
 *   1. THE RESULT, in all 729 combinations of each read answering, being refused
 *      or throwing, in four kinds of page, with the answers arriving in varied
 *      order — against the previous loader, kept verbatim in helpers/.
 *   2. THE QUERIES. The same ones. Only a failed followed-posts read may cost one
 *      more: the outside posts, already asked for, and not used.
 *   3. NOTHING IS LEFT RUNNING when a loaded page is returned. (When one post read
 *      fails the empty, degraded page does not wait for the other.)
 *   4. THE OVERLAP IS REAL.
 *
 * Run: node --import tsx/esm --test src/test/wallCandidateLoadOverlap.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadCandidates, type WallViewerContext } from "../routes/wall.js";
import { loadCandidatesSequentially } from "./helpers/wallCandidateLoadSequential.js";

type Mode = "ok" | "error" | "throw";
const MODES: Mode[] = ["ok", "error", "throw"];
const READS = ["followed", "outside", "authors", "places", "permitted", "positions"] as const;
type ReadName = (typeof READS)[number];
type Plan = Record<ReadName, Mode>;
const ALL_OK = Object.fromEntries(READS.map((r) => [r, "ok"])) as Plan;

const place = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const post = (n: number, author: string, over: Record<string, unknown> = {}) => ({
  id: `post-${n}`, author_id: author, trip_id: null, content: `text ${n}`, post_reference_id: null, visibility: "public",
  status: "active", post_status: "published", created_at: `2026-09-01T12:${String(59 - n).padStart(2, "0")}:00.000Z`,
  published_at: `2026-09-01T12:${String(59 - n).padStart(2, "0")}:00.000Z`, original_language: "en", canonical_place_id: place(n),
  has_video: false, media_count: 1, category: "food", location_city: "Bangkok", location_country: "TH",
  like_count: 0, comment_count: 0, save_count: 0, location_privacy_mode: null, ...over,
});
const FOLLOWED = [post(1, "friend"), post(2, "friend", { has_video: true }), post(3, "friend", { canonical_place_id: null }), post(4, "nobody")];
// post-1 again (found by both reads), one explained only by its gem, one only by its city, one not at all, one unpublished.
const OUTSIDE = [
  post(1, "friend"), post(5, "far", { location_city: "Oslo" }), post(6, "far"), post(7, "far", { canonical_place_id: null, location_city: "Oslo" }),
  post(8, "far", { post_status: "pending_departure" }), post(9, "mutual", { location_city: "Oslo" }),
];
const CITY = new Map([[5, "Oslo"], [9, "Oslo"]]);
const WORLD: Record<ReadName, any[]> = {
  followed: FOLLOWED,
  outside: OUTSIDE,
  authors: ["friend", "nobody", "far", "mutual"].map((id) => ({ id, display_name: id, username: id, avatar_url: null, account_status: "active" })),
  places: [1, 2, 4, 5, 6, 9].map((n) => ({ id: place(n), name: `Place ${n}`, city: CITY.get(n) ?? "Bangkok", country_code: "TH" })),
  permitted: [{ canonical_place_id: place(5), sensitivity_level: "public", visibility: "public", status: "active" }],
  // post-2's place sits on a gem that may not be shown: its place must be marked withheld.
  positions: [{ id: "gem-1", canonical_place_id: place(2), sensitivity_level: "protected", status: "active", city: "Bangkok", latitude: 13.75, longitude: 100.5, approx_latitude: null, approx_longitude: null }],
};

/** A client that classifies each query, answers by plan after a varied number of turns, and records what is in flight. */
function client(plan: Plan, seed = 0, world = WORLD, slow: Partial<Record<ReadName, number>> = {}) {
  const issued: string[] = [], held = new Set<object>();
  let peak = 0, x = seed * 7919 + 13;
  const turns = () => (seed === 0 ? 0 : ((x = (x * 1103515245 + 12345) & 0x7fffffff) >> 8) % 6);
  const from = (table: string) => {
    const steps: unknown[] = [];
    let name: ReadName = "positions";
    const q: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "then") {
          return (ok: any, no: any) => (async () => {
            const me = {};
            issued.push(`${name} ${table} ${JSON.stringify(steps)}`);
            held.add(me); peak = Math.max(peak, held.size);
            if (slow[name] === Number.POSITIVE_INFINITY) await new Promise(() => {});
            for (let i = turns() + (slow[name] ?? 0); i >= 0; i--) await new Promise((r) => setImmediate(r));
            held.delete(me);
            if (plan[name] === "throw") throw new Error(`${name} threw`);
            if (plan[name] === "error") return { data: null, error: { message: `${name} refused`, code: "57014" } };
            if (table === "places" && name === "positions") {
              return { data: world.places.map((p: any) => ({ id: p.id, latitude: p.id === place(2) ? 13.75 : -60 + (Number(p.id.slice(-3)) * 7) % 120, longitude: p.id === place(2) ? 100.5 : -170 + Number(p.id.slice(-3)) * 2 })), error: null };
            }
            return { data: world[name], error: null, count: world[name].length };
          })().then(ok, no);
        }
        return (...args: unknown[]) => {
          steps.push([prop, ...args]);
          if (prop === "select") {
            const columns = String(args[0]);
            if (table === "posts") name = "followed";
            else if (table === "profiles") name = "authors";
            else if (table === "places") name = columns.includes("name") ? "places" : "positions";
            else if (table === "hidden_gems") name = columns.startsWith("canonical_place_id, sensitivity_level, visibility") ? "permitted" : "positions";
            else throw new Error(`unexpected table ${table}`);
          }
          if (table === "posts" && prop === "eq" && args[0] === "visibility") name = "outside";
          return q;
        };
      },
    });
    return q;
  };
  return { sc: { from }, issued, inFlight: () => held.size, peak: () => peak };
}

const viewer = (follows: string[]): WallViewerContext => ({
  followedCreatorIds: new Set(follows), followGraphKnown: true, viewerTripIds: new Set<string>(),
  mutualFollowedAuthorIds: new Set(["mutual"]), upcomingTripCities: new Set<string>(), currentCity: "bangkok", currentCountry: null,
  preferredCities: new Set<string>(), interests: new Set<string>(),
} as unknown as WallViewerContext);

/** The same page when one followed author's profile is missing: that post goes, and the spine is marked failed. */
const NO_PROFILE = { ...WORLD, authors: WORLD.authors.filter((a) => a.id !== "nobody") };

type Page = [name: string, mode: "for_you" | "following", follows: string[], opts: any, world?: Record<ReadName, any[]>];
const PAGES: Page[] = [
  ["For You with discovery", "for_you", ["friend", "nobody"], { discoveryEnabled: true, viewerId: "me", snapshotAtIso: "2026-09-02T00:00:00.000Z" }],
  ["For You without discovery", "for_you", ["friend", "nobody"], { discoveryEnabled: false, viewerId: "me" }],
  ["Following", "following", ["friend", "nobody"], { discoveryEnabled: true, viewerId: "me", followingCursorPublishedAt: "2026-09-02T00:00:00.000Z" }],
  ["a wanted page", "for_you", ["friend"], { discoveryEnabled: true, viewerId: "me", wanted: ["post-1", "post-2"] }],
  ["For You, following nobody", "for_you", [], { discoveryEnabled: true }],
  ["For You, an author without a profile", "for_you", ["friend", "nobody"], { discoveryEnabled: true, viewerId: "me" }, NO_PROFILE],
  ["Following, an author without a profile", "following", ["friend", "nobody"], { discoveryEnabled: true, viewerId: "me" }, NO_PROFILE],
];

/** 1 when the place is marked withheld: the mark is a symbol key, so JSON does not show it. */
const marks = (ref: object | null | undefined) => (ref ? Object.getOwnPropertySymbols(ref).length : 0);

describe("loadCandidates — the same answer as one read at a time", () => {
  for (const [name, mode, follows, opts, world = WORLD] of PAGES) {
    it(`${name}: 729 combinations of answered, refused and thrown reads`, async () => {
      const seen = new Set<string>();
      for (let n = 0; n < 3 ** READS.length; n++) {
        const plan = Object.fromEntries(READS.map((r, i) => [r, MODES[Math.floor(n / 3 ** i) % 3]!])) as Plan;
        const now = client(plan, n + 1, world), before = client(plan, 0, world);
        const got = await loadCandidates(now.sc, mode, viewer(follows), opts);
        const left = now.inFlight();
        const want = await loadCandidatesSequentially(before.sc, mode, viewer(follows), opts);
        const at = JSON.stringify(plan);
        // The page everything answered must be a HEALTHY one, or the other 728 are compared with a failure.
        if (n === 0 && world === WORLD) {
          assert.equal(got.spineFailed, undefined);
          assert.ok(got.candidates.length > 0);
          assert.equal(got.followingReachedEnd, mode === "following" || opts.wanted ? true : undefined);
        } else if (n === 0) assert.equal(got.spineFailed, true);
        assert.deepStrictEqual(got, want, at);
        assert.deepEqual([...got.placeByObject.keys()], [...want.placeByObject.keys()], at);
        const extra = [...now.issued];
        for (const q of before.issued) { const i = extra.indexOf(q); assert.ok(i >= 0, `${at}: a query is missing: ${q}`); extra.splice(i, 1); }
        const asksOutside = mode === "for_you" && opts.discoveryEnabled && !opts.wanted;
        const spineFailed = plan.followed !== "ok" && asksOutside && follows.length > 0;
        if (spineFailed) assert.ok(extra.length === 1 && extra[0]!.startsWith("outside "), `${at}: ${extra}`);
        else { assert.deepEqual(extra, [], at); if (plan.outside === "ok" || !asksOutside) assert.equal(left, 0, `${at}: a read was left running`); }
        seen.add(JSON.stringify([got.candidates, got.candidates.map((c) => marks(c.place)), got.spineFailed, got.followingReachedEnd]));
      }
      assert.ok(seen.size >= 4, `only ${seen.size} different answers: the plans are not being exercised`);
    });
  }

  it("the page is worth comparing: followed first, one copy each, explanations, and a withheld place", async () => {
    const { candidates, placeByObject } = await loadCandidates(client(ALL_OK, 3).sc, "for_you", viewer(["friend", "nobody"]), PAGES[0]![3]);
    assert.deepEqual(candidates.map((c) => c.canonicalObjectId), ["post-1", "post-2", "post-3", "post-4", "post-5", "post-6", "post-9"]);
    assert.notEqual(candidates[0]!.objectType, "discovery", "a followed post found by both reads was served as outside");
    assert.equal(candidates[4]!.objectType, "discovery");
    assert.equal(marks(placeByObject.get("post-2")), 1, "the place on a hidden gem is not marked withheld");
    assert.equal(marks(placeByObject.get("post-1")), 0);
  });
});

describe("loadCandidates — what waits for what", () => {
  it("both post reads are issued before either answers, then all four lookups before any answers", async () => {
    const c = client(ALL_OK);
    const kinds = () => c.issued.map((q) => q.split(" ")[0]);
    const done = loadCandidates(c.sc, "for_you", viewer(["friend"]), PAGES[0]![3]);
    await Promise.resolve();
    assert.deepEqual(kinds().sort(), ["followed", "outside"]);
    while (c.issued.length === 2) await new Promise((r) => setImmediate(r));
    assert.deepEqual(kinds().slice(2).sort(), ["authors", "permitted", "places", "positions"]);
    await done;
  });

  it("a failed followed read is reported at once, not after the outside read that hangs", async () => {
    // (The other way round it waits, as it always did: a refusal arrives as a value.)
    const c = client({ ...ALL_OK, followed: "error" }, 0, WORLD, { outside: Number.POSITIVE_INFINITY });
    let got: any;
    void loadCandidates(c.sc, "for_you", viewer(["friend"]), PAGES[0]![3]).then((v) => { got = v; });
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    assert.deepEqual([got?.spineFailed, got?.candidates], [true, []]);
  });

  it("a second query that cannot even be built leaves no unhandled rejection behind the failed first", async () => {
    const c = client({ ...ALL_OK, followed: "error" }), stray: unknown[] = [];
    const note = (e: unknown) => { stray.push(e); };
    process.on("unhandledRejection", note);
    try {
      let posts = 0;
      const sc = { from: (t: string) => { if (t === "posts" && ++posts === 2) throw new Error("client closed"); return c.sc.from(t); } };
      const got = await loadCandidates(sc, "for_you", viewer(["friend"]), PAGES[0]![3]);
      assert.equal(got.spineFailed, true);
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      assert.deepEqual(stray, []);
    } finally { process.off("unhandledRejection", note); }
  });

  it("four waits fewer, and at most three more reads in flight, whatever the number of places", async () => {
    // Every query takes one turn, so the turns until the answer are the waits. The
    // gem positions alone are several reads at once when a page has many places.
    // The three plain lookups run beside them, so the most in flight can grow by
    // three and by no more; `slow` holds those three open while the gems are read.
    const pageOf = (count: number) => {
      const many = Array.from({ length: count }, (_, i) => post(i + 100, "friend", { canonical_place_id: place(i + 1), created_at: "2026-09-01T12:00:00.000Z" }));
      return { ...WORLD, followed: many, outside: [], places: many.map((p) => ({ id: p.canonical_place_id, name: "P", city: "Bangkok", country_code: "TH" })) };
    };
    const measure = async (load: any, world: any, slow = {}) => {
      const c = client(ALL_OK, 0, world, slow);
      let waves = 0, finished = false;
      const done = load(c.sc, "for_you", viewer(["friend"]), PAGES[0]![3]).then(() => { finished = true; });
      while (!finished) { await new Promise((r) => setImmediate(r)); waves += 1; }
      await done;
      return { waves, peak: c.peak(), queries: c.issued.length };
    };
    const seen: unknown[] = [];
    for (const places of [1, 20, 100, 150]) {
      const now = await measure(loadCandidates, pageOf(places)), before = await measure(loadCandidatesSequentially, pageOf(places));
      const held = await measure(loadCandidates, pageOf(places), { authors: 5, places: 5, permitted: 5 });
      seen.push({ places, before: before.peak, now: now.peak, held: held.peak });
      assert.equal(before.waves - now.waves, 4, `${places} places`);
      assert.equal(now.queries, before.queries);
      assert.ok(Math.max(now.peak, held.peak) <= before.peak + 3, JSON.stringify(seen));
    }
    if (process.env.WALL_BENCH_DIAG) console.log("[load]", JSON.stringify(seen));
  });
});
