/**
 * loadViewerContext — its four independent reads are issued together (PERF-003).
 *
 * WHAT IS BEING PINNED
 * ====================
 * `loadViewerContext` (routes/wall.ts) opens every Wall request with five reads:
 * the follow graph, trip membership, the viewer's location row, their upcoming
 * trips, and the second-degree follows. The first four take nothing from one
 * another — each reads a different table by the viewer's id and fills a
 * different field — yet they were awaited one after another, so the request
 * waited on four database round trips where one would do. PERF-003 starts the
 * four together. The fifth needs the follow set and still waits for it.
 *
 * Reordering work is only correct if three things stay true:
 *
 *   1. THE CONTEXT IS UNCHANGED, in all 81 combinations of each of the four
 *      reads succeeding, being rejected by the database (`{ error }`), or
 *      throwing. Each is compared twice: with `sequentialOracle` below — the
 *      loader as it stood before the change, the same reads awaited one after
 *      another — and with a context written out from the contract, so the two
 *      cannot agree by sharing a mistake. In particular `followGraphKnown` is
 *      false exactly when the follow-graph read failed, and a failed
 *      trip-membership read still withholds trip-only posts.
 *   2. THE DEPENDENT READ STILL WAITS. The second-degree read must be issued
 *      with the COMPLETE follow set even when the follow graph is the last of
 *      the four to answer, and even when the graph takes two pages to read —
 *      never with an empty or half-read set because it started early.
 *   3. EVERY ONE OF THE FOUR IS WAITED FOR. Starting reads together makes it
 *      possible to return before one of them has answered — with an empty
 *      `viewerTripIds`, which withholds trip-only posts from a member, or no
 *      city. The loader must not settle while any of the four is unanswered.
 *      (Found by the independent review of PERF-003: four such mutants passed
 *      an earlier version of this file.)
 *   4. THE OVERLAP IS REAL. With every query held, all four reads must have
 *      been issued before any is answered. At the commit before the change only
 *      the first is, and this test fails there.
 *
 * Run: node --import tsx/esm --test src/test/wallViewerContextOverlap.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadViewerContext } from "../routes/wall.js";
import { readWholeFollowGraph } from "../services/wall/wallFollowGraph.js";
import { tripHasEnded } from "../domain/trips/invariants/tripStatus.js";

const VIEWER = "viewer-1";

type Mode = "ok" | "error" | "throw";
interface Plan { follows: Mode; tripMembers: Mode; profile: Mode; trips: Mode }
const MODES: Mode[] = ["ok", "error", "throw"];

const ROWS = {
  follows: [{ following_id: "f1" }, { following_id: "f2" }],
  // The viewer themself and someone they already follow are not "second degree".
  secondDegree: [{ following_id: "m1" }, { following_id: "f1" }, { following_id: VIEWER }],
  tripMembers: [
    { trip_id: "t-accepted", status: "accepted", role: "member" },
    { trip_id: "t-pending", status: "pending", role: "member" },
    { trip_id: "t-legacy", status: null, role: "owner" },
  ],
  profile: { current_city: "Bangkok", home_city: "Manila", interests: ["Food", "  "] },
  trips: [
    { destination_city: "Tokyo", status: "upcoming", end_date: null, timezone: null },
    { destination_city: "Lisbon", status: "completed", end_date: null, timezone: null },
  ],
};

/** The context each plan must produce — stated from the contract, not copied from the code. */
function expected(plan: Plan) {
  const graph = plan.follows === "ok";
  const location = plan.profile === "ok";
  return {
    followedCreatorIds: new Set(graph ? ["f1", "f2"] : []),
    followGraphKnown: graph,
    viewerTripIds: new Set(plan.tripMembers === "ok" ? ["t-accepted", "t-legacy"] : []),
    currentCity: location ? "Bangkok" : null,
    currentCountry: null,
    mutualFollowedAuthorIds: new Set(graph ? ["m1"] : []),
    upcomingTripCities: new Set(plan.trips === "ok" ? ["tokyo"] : []),
    preferredCities: new Set(location ? ["bangkok", "manila"] : []),
    interests: new Set(location ? ["food"] : []),
  };
}

/**
 * A fake that answers each of the five reads by `plan`, records the order in
 * which they were ISSUED, and — when `hold` is set — keeps every answer back
 * until `release()` is called, so a test can see which reads are in flight
 * together.
 */
function client(plan: Plan, opts: { hold?: boolean; followPages?: Array<Array<{ following_id: string }>> } = {}) {
  const issued: string[] = [];
  let followPage = 0;
  const held: Array<{ label: string; go: () => void }> = [];
  let secondDegreeSeeds: string[] | null = null;

  const modeOf = (table: string): Mode =>
    table === "user_follows" ? plan.follows
      : table === "trip_members" ? plan.tripMembers
        : table === "profiles" ? plan.profile
          : table === "trips" ? plan.trips : "ok";

  function from(table: string) {
    if (modeOf(table) === "throw") {
      issued.push(table);
      throw new Error(`${table}: connection lost`);
    }
    let label = table;
    const answer = (rows: unknown) =>
      modeOf(table) === "error" && label !== "user_follows:second-degree"
        ? { data: null, error: { message: "boom", code: "XX000" } }
        : { data: rows, error: null };
    const rowsFor = () =>
      label === "user_follows:second-degree" ? ROWS.secondDegree
        : table === "user_follows" ? (opts.followPages ? opts.followPages[followPage++] ?? [] : ROWS.follows)
          : table === "trip_members" ? ROWS.tripMembers
            : table === "trips" ? ROWS.trips : [];
    const run = (value: () => unknown): Promise<any> => {
      issued.push(label);
      // Not held: answer on a LATER turn of the event loop, as a database does.
      // An already-resolved promise would let a read nobody waits for finish a
      // few microtasks before the loader returns, and hide that it was dropped.
      if (!opts.hold) return new Promise((resolve) => setImmediate(() => resolve(value())));
      return new Promise((resolve) => held.push({ label, go: () => resolve(value()) }));
    };
    const b: any = {
      select: () => b, eq: () => b, order: () => b, gt: () => b, limit: () => b,
      in(column: string, values: string[]) {
        if (table === "user_follows" && column === "follower_id") {
          label = "user_follows:second-degree";
          secondDegreeSeeds = [...values];
        }
        return b;
      },
      maybeSingle: () => run(() => answer(table === "profiles" ? ROWS.profile : null)),
      then: (onF: any, onR: any) => run(() => answer(rowsFor())).then(onF, onR),
    };
    return b;
  }

  return {
    sc: { from },
    issued,
    inFlight: () => held.map((h) => h.label),
    seeds: () => secondDegreeSeeds,
    /** Answer the held reads with these labels (all of them when none is named). */
    release(...labels: string[]) {
      const take = held.filter((h) => labels.length === 0 || labels.includes(h.label));
      for (const h of take) held.splice(held.indexOf(h), 1);
      for (const h of take) h.go();
    },
  };
}

/** Let every continuation that can run, run. */
async function quiet(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise<void>((r) => setImmediate(r));
    await new Promise<void>((r) => setTimeout(r, 0));
  }
}

/** Answer every held read except those named, as often as it takes for nothing else to be waiting. */
async function answerAllBut(c: ReturnType<typeof client>, ...keep: string[]): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await quiet();
    const ready = c.inFlight().filter((label) => !keep.includes(label));
    if (ready.length === 0) return;
    c.release(...ready);
  }
}

/**
 * The loader as it stood before PERF-003, without its logging: the same five
 * reads with the same select lists and filters, awaited one after another.
 */
async function sequentialOracle(sc: any, viewerId: string) {
  const ctx = {
    followedCreatorIds: new Set<string>(), followGraphKnown: true, viewerTripIds: new Set<string>(),
    currentCity: null as string | null, currentCountry: null as string | null,
    mutualFollowedAuthorIds: new Set<string>(), upcomingTripCities: new Set<string>(),
    preferredCities: new Set<string>(), interests: new Set<string>(),
  };
  try {
    const { data, error } = await readWholeFollowGraph(sc, viewerId);
    if (error) ctx.followGraphKnown = false;
    if (Array.isArray(data)) for (const r of data) ctx.followedCreatorIds.add(String(r.following_id));
  } catch { ctx.followGraphKnown = false; }
  try {
    const { data } = await sc.from("trip_members").select("trip_id, status, role").eq("user_id", viewerId);
    for (const r of (data as any[]) ?? []) if (r.status == null || r.status === "accepted") ctx.viewerTripIds.add(String(r.trip_id));
  } catch { /* trip-only posts withheld */ }
  try {
    const { data } = await sc.from("profiles").select("current_city, home_city, interests").eq("id", viewerId).maybeSingle();
    ctx.currentCity = data?.current_city ?? null;
    for (const c of [data?.current_city, data?.home_city]) if (c) ctx.preferredCities.add(String(c).trim().toLowerCase());
    for (const i of (data?.interests as unknown[] | undefined) ?? []) if (typeof i === "string" && i.trim()) ctx.interests.add(i.trim().toLowerCase());
  } catch { /* no city */ }
  try {
    const { data } = await sc.from("trips").select("destination_city, status, end_date, timezone")
      .eq("owner_id", viewerId).in("status", ["planning", "upcoming", "active"]).limit(50);
    for (const r of (data as any[]) ?? []) {
      if (tripHasEnded(r)) continue;
      if (r.destination_city) ctx.upcomingTripCities.add(String(r.destination_city).trim().toLowerCase());
    }
  } catch { /* no destination boost */ }
  try {
    const seeds = [...ctx.followedCreatorIds].slice(0, 200);
    if (seeds.length > 0) {
      const { data } = await sc.from("user_follows").select("following_id").in("follower_id", seeds).limit(1000);
      for (const r of (data as any[]) ?? []) {
        const id = String(r.following_id);
        if (id === viewerId || ctx.followedCreatorIds.has(id)) continue;
        ctx.mutualFollowedAuthorIds.add(id);
      }
    }
  } catch { /* no mutual-follow explanations */ }
  return ctx;
}

// ── 1. The context is unchanged ──────────────────────────────────────────────

describe("loadViewerContext — the same context whichever reads fail", () => {
  for (const follows of MODES) for (const tripMembers of MODES) for (const profile of MODES) for (const trips of MODES) {
    const plan: Plan = { follows, tripMembers, profile, trips };
    it(`follow graph ${follows} · trip membership ${tripMembers} · location ${profile} · upcoming trips ${trips}`, async () => {
      const c = client(plan), oracle = client(plan);
      const ctx = await loadViewerContext(c.sc, VIEWER);
      assert.deepStrictEqual(ctx, await sequentialOracle(oracle.sc, VIEWER), "differs from the reads awaited one after another");
      assert.deepStrictEqual(ctx, expected(plan), "differs from the stated contract");
      assert.deepEqual([...c.issued].sort(), [...oracle.issued].sort(), "the overlap must not add or drop a read");
      // The second-degree read is issued only when there is a graph to seed it.
      assert.equal(c.issued.includes("user_follows:second-degree"), follows === "ok");
      if (follows === "ok") assert.deepEqual(c.seeds(), ["f1", "f2"]);
    });
  }
});

// ── 2. The dependent read still waits ────────────────────────────────────────

describe("loadViewerContext — the second-degree read waits for the whole follow graph", () => {
  const ALL_OK: Plan = { follows: "ok", tripMembers: "ok", profile: "ok", trips: "ok" };

  it("is not issued while the follow graph is still in flight, whatever else has answered", async () => {
    const c = client(ALL_OK, { hold: true });
    const pending = loadViewerContext(c.sc, VIEWER);
    await answerAllBut(c, "user_follows");
    assert.deepEqual(c.inFlight(), ["user_follows"]);
    assert.equal(c.issued.includes("user_follows:second-degree"), false, "the second-degree read started before the follow graph answered");

    c.release("user_follows");
    await answerAllBut(c, "user_follows:second-degree");
    assert.deepEqual(c.seeds(), ["f1", "f2"], "the second-degree read must be seeded with the complete follow set");
    c.release();
    assert.deepStrictEqual(await pending, expected(ALL_OK));
  });

  it("is seeded with the complete set when the follow graph answers first and the others are slow", async () => {
    const c = client(ALL_OK, { hold: true });
    const pending = loadViewerContext(c.sc, VIEWER);
    await quiet();
    c.release("user_follows");
    await answerAllBut(c, "user_follows:second-degree");
    assert.deepEqual(c.seeds(), ["f1", "f2"]);
    c.release();
    assert.deepStrictEqual(await pending, expected(ALL_OK));
  });

  it("waits for the LAST page of a follow graph that takes two reads", async () => {
    // 1,000 follows fill the first page; the 1,001st arrives on the second. It
    // is also someone a followed account follows. Read after page one alone,
    // the second-degree pass would call them a discovery; they are a follow.
    const pageOne = Array.from({ length: 1000 }, (_, i) => ({ following_id: `a${String(i).padStart(4, "0")}` }));
    const c = client(ALL_OK, { hold: true, followPages: [pageOne, [{ following_id: "f1" }]] });
    const pending = loadViewerContext(c.sc, VIEWER);
    await answerAllBut(c, "user_follows");
    c.release("user_follows"); // page one
    await answerAllBut(c, "user_follows");
    assert.equal(c.issued.includes("user_follows:second-degree"), false, "the second-degree read started on a half-read graph");
    assert.equal(c.issued.filter((l) => l === "user_follows").length, 2, "the second page must have been asked for");
    c.release("user_follows"); // page two
    await answerAllBut(c);
    const ctx = await pending;
    assert.equal(ctx.followedCreatorIds.size, 1001);
    assert.deepEqual([...ctx.mutualFollowedAuthorIds], ["m1"], "someone the viewer follows was offered as a second-degree discovery");
  });
});

// ── 3. Every one of the four is waited for ───────────────────────────────────

describe("loadViewerContext — does not return while any of its reads is unanswered", () => {
  const ALL_OK: Plan = { follows: "ok", tripMembers: "ok", profile: "ok", trips: "ok" };

  for (const slow of ["user_follows", "trip_members", "profiles", "trips"]) {
    it(`waits for ${slow} when it is the last to answer`, async () => {
      const c = client(ALL_OK, { hold: true });
      let settled = false;
      const pending = loadViewerContext(c.sc, VIEWER);
      void pending.then(() => { settled = true; }, () => { settled = true; });

      await answerAllBut(c, slow);
      assert.deepEqual(c.inFlight(), [slow], `expected only ${slow} to be unanswered`);
      await quiet();
      assert.equal(settled, false, `the context was returned while ${slow} had not answered`);

      c.release(slow);
      await answerAllBut(c);
      assert.deepStrictEqual(await pending, expected(ALL_OK));
    });
  }

  it("with nobody followed there is no later read to hide behind: all four are still waited for", async () => {
    // No follows means no second-degree read, so nothing after the four keeps
    // the loader busy. A loader that waited only for the follow graph would
    // return here with no trips and no city.
    const c = client(ALL_OK, { followPages: [[]] });
    const ctx = await loadViewerContext(c.sc, VIEWER);
    assert.deepStrictEqual(ctx, { ...expected(ALL_OK), followedCreatorIds: new Set(), mutualFollowedAuthorIds: new Set() });
    assert.equal(c.issued.includes("user_follows:second-degree"), false);
  });
});

// ── 4. The overlap is real ───────────────────────────────────────────────────

describe("loadViewerContext — the four independent reads are in flight together", () => {
  it("issues all four before any is answered, then the second-degree read: two round trips, not five", async () => {
    const c = client({ follows: "ok", tripMembers: "ok", profile: "ok", trips: "ok" }, { hold: true });
    const pending = loadViewerContext(c.sc, VIEWER);
    await quiet();
    assert.deepEqual(
      [...c.inFlight()].sort(),
      ["profiles", "trip_members", "trips", "user_follows"],
      "the four independent reads must all be issued before the first one is answered",
    );
    c.release();
    await quiet();
    assert.deepEqual(c.inFlight(), ["user_follows:second-degree"]);
    c.release();
    await pending;
    assert.equal(c.issued.length, 5, "the overlap must not add or drop a read");
  });

  it("a read that throws does not hold the others back or stop them", async () => {
    const c = client({ follows: "ok", tripMembers: "throw", profile: "ok", trips: "ok" }, { hold: true });
    const pending = loadViewerContext(c.sc, VIEWER);
    await quiet();
    assert.deepEqual([...c.inFlight()].sort(), ["profiles", "trips", "user_follows"]);
    c.release();
    await quiet();
    c.release();
    assert.deepStrictEqual(await pending, expected({ follows: "ok", tripMembers: "throw", profile: "ok", trips: "ok" }));
  });
});
