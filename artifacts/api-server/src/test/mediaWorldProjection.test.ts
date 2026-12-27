/**
 * mediaWorldProjection — Media v2 Phase 2/3 World-first projection layer (§43).
 *
 * Proves, with fake Supabase clients only (no DB, no network, no HTTP listen):
 *   1. The precise-location detector is NOT vacuous and catches coordinate keys.
 *   2. toMediaProjection is COARSE — fed a row that HAS location_lat/location_lng
 *      it emits NO precise location (mutation-proof: a projector that copied a
 *      coord would make the "no precise location" assertion go red).
 *   3. Each §43 builder returns a well-formed projection with NO precise location
 *      anywhere in the response.
 *   4. A stale/absent live state yields NO live label — never fabricated.
 *   5. A blocked / private / ineligible-experience item is excluded.
 *   6. Empty data returns a valid, well-formed EMPTY projection.
 *
 * Run:
 *   node --import tsx/esm --test src/test/mediaWorldProjection.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  findPreciseLocation,
  isPreciseLocationKey,
  isLocationSafe,
  scrubPreciseLocation,
} from "../lib/media/mediaLocationSafety.js";
import {
  toMediaProjection,
  MEDIA_PROJECTION_PROFILE_COLUMNS,
  type MediaCandidateRow,
} from "../lib/media/mediaProjection.js";
import {
  resolveViewer,
  buildWorldProjection,
  buildPlaceProjection,
  buildPeopleProjection,
  buildMyWorldProjection,
  buildTimelineProjection,
  buildMediaMapProjection,
  readCurrentState,
} from "../services/media/MediaProjectionService.js";
import { resolveExperience } from "../services/media/MediaExperienceResolver.js";
import {
  rankMediaCandidates,
  scoreMediaCandidate,
} from "../services/media/MediaRankingService.js";

// ── A capable, filtering fake Supabase client ────────────────────────────────

type Dataset = Record<string, any[]>;

function makeSc(data: Dataset) {
  const resolveRows = (table: string, filters: any[]): any[] => {
    let rows = (data[table] ?? []).map((r) => table === "places"
      ? { moderation_status: "visible", merged_into_place_id: null, ...r } : { ...r });
    if (table === "hidden_gems")
      rows = rows.map(row => ({ ...row, roam_gem_place_key: row.canonical_place_id }));
    for (const f of filters) {
      if (f.op === "eq") rows = rows.filter((r) => String(r[f.col]) === String(f.val));
      else if (f.op === "in")
        rows = rows.filter((r) => (f.val as any[]).map(String).includes(String(r[f.col])));
      else if (f.op === "ilike") {
        const needle = String(f.val).replace(/%/g, "").toLowerCase();
        rows = rows.filter((r) => String(r[f.col] ?? "").toLowerCase().includes(needle));
      } else if (f.op === "gt") rows = rows.filter((r) => r[f.col] != null && r[f.col] > f.val);
    }
    return rows;
  };

  const builder = (table: string): any => {
    const filters: any[] = [];
    const b: any = {
      select() { return b; },
      eq(col: string, val: any) { filters.push({ op: "eq", col, val }); return b; },
      in(col: string, val: any) { filters.push({ op: "in", col, val }); return b; },
      ilike(col: string, val: any) { filters.push({ op: "ilike", col, val }); return b; },
      gt(col: string, val: any) { filters.push({ op: "gt", col, val }); return b; },
      not() { return b; },
      // `.or(...)` conditions are not modeled; treated as a no-op (tests that
      // rely on OR keep the relevant table empty, so the no-op is safe).
      or() { return b; },
      order() { return b; },
      limit() { return b; },
      range() { return b; },
      maybeSingle() { return Promise.resolve({ data: resolveRows(table, filters)[0] ?? null, error: null }); },
      single() { return Promise.resolve({ data: resolveRows(table, filters)[0] ?? null, error: null }); },
      then(onF: any, onR: any) {
        return Promise.resolve({ data: resolveRows(table, filters), error: null, count: resolveRows(table, filters).length }).then(onF, onR);
      },
    };
    return b;
  };

  return {
    from(table: string) { return builder(table); },
    rpc(name: string, args: any) {
      assert.equal(name, "roam_gem_ids");
      const keys = (data.hidden_gems ?? []).filter(g => args.wanted.includes(g.id) &&
        g.status === "active" && (g.submitted_by === args.actor || g.sensitivity_level === "public"));
      return Promise.resolve({ data: keys.map(g => g.id), error: null });
    },
  } as any;
}

const VIEWER = "11111111-1111-1111-1111-111111111111";
const AUTHOR_A = "22222222-2222-2222-2222-222222222222";
const AUTHOR_B = "33333333-3333-3333-3333-333333333333";
const PLACE_1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const EVENT_1 = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

describe("MediaRankingService — mutation-proof ranking signals", () => {
  const nowMs = Date.parse("2026-01-01T12:00:00.000Z");
  const row = (id: string, overrides: any = {}): any => ({
    id,
    author_id: AUTHOR_A,
    created_at: "2026-01-01T11:00:00.000Z",
    canonical_place_id: PLACE_1,
    category: "food",
    post_media: [{
      processing_status: "ready",
      moderation_status: "approved",
      public_url: `https://${id}.example/media`,
      width: 1200,
      height: 800,
    }],
    profiles: { id: AUTHOR_A, verified: false, is_official: false },
    ...overrides,
  });

  it("ranks authentic official material above generated/non-official material", () => {
    const authentic = row("authentic", { profiles: { id: AUTHOR_A, is_official: true, verified: false } });
    const generated = row("generated");
    const ranked = rankMediaCandidates([generated, authentic], { nowMs });
    assert.deepEqual(ranked.map((r) => r.id), ["authentic", "generated"]);
  });

  it("applies explicit intent and trip affinity without watch metrics", () => {
    const wanted = row("wanted", { trip_id: "trip-1" });
    const other = row("other", { trip_id: "trip-2" });
    const ranked = rankMediaCandidates([other, wanted], {
      nowMs,
      viewerTripIds: new Set(["trip-1"]),
      intentMediaIds: new Set(["wanted"]),
    });
    assert.equal(ranked[0].id, "wanted");
    assert.equal(scoreMediaCandidate(wanted, {
      nowMs,
      viewerTripIds: new Set(["trip-1"]),
      intentMediaIds: new Set(["wanted"]),
    }).intent, 1);
  });

  it("uses selected media metadata quality, not watch/completion fields", () => {
    const sized = row("sized");
    const unknown = row("unknown", {
      post_media: [{ processing_status: "ready", moderation_status: "approved", public_url: "https://x" }],
      watch_completion_rate: 1,
      view_count: 999999,
    });
    assert.ok(scoreMediaCandidate(sized, { nowMs }).quality > scoreMediaCandidate(unknown, { nowMs }).quality);
  });

  it("keeps exact ties stable and applies diversity penalties", () => {
    const a = row("a");
    const b = row("b");
    const c = row("c", { canonical_place_id: "place-2", category: "art" });
    assert.deepEqual(rankMediaCandidates([a, b], { nowMs }).map((r) => r.id), ["a", "b"]);
    const diverse = rankMediaCandidates([a, b, c], { nowMs });
    // c is a different place AND fills a coverage gap (§24 Contribution Value),
    // so it may lead; what the diversity pass must guarantee is that the REPEAT
    // of a's place, category and author — b — is the one pushed to the back.
    assert.equal(diverse[2].id, "b");
    assert.deepEqual(new Set(diverse.slice(0, 2).map((r) => r.id)), new Set(["a", "c"]));
  });

  /**
   * THE INVARIANT THAT LETS THIS RUN BEFORE THE PRIVACY CHOKE POINT.
   *
   * `rankAndProject` feeds the ranker RAW rows and then hands the result to
   * `projectCandidatesProtected`. That is only safe while the ranker is a pure
   * permutation: same rows, same objects, same count. If it ever filtered,
   * cloned or reshaped a row, it would be making a disclosure decision outside
   * the choke point.
   */
  it("is a pure permutation — same rows, same identities, nothing dropped or rewritten", () => {
    const rows = [
      row("r1"),
      row("r2", { canonical_place_id: "place-2" }),
      row("r3", { category: "art", trip_id: "trip-9" }),
      row("r4", { profiles: { id: AUTHOR_A, is_official: true } }),
    ];
    const snapshot = JSON.parse(JSON.stringify(rows));
    const ranked = rankMediaCandidates(rows, { nowMs, intentMediaIds: new Set(["r3"]) });
    assert.equal(ranked.length, rows.length);
    assert.deepEqual([...ranked].map((r) => r.id).sort(), ["r1", "r2", "r3", "r4"]);
    for (const r of ranked) assert.ok(rows.includes(r), "a ranked row must be the SAME object, not a copy");
    assert.deepEqual(rows, snapshot, "the ranker must not mutate the rows it is given");
  });

  it("scores missing signals neutrally rather than penalising them", () => {
    const bare: any = { id: "bare" };
    const score = scoreMediaCandidate(bare, { nowMs });
    assert.equal(score.provenance, 0.5, "an unknown contributor is neutral, not a penalty");
    assert.equal(score.quality, 0.5, "unknown dimensions are neutral, not a penalty");
    assert.equal(score.freshness, 0.5, "an unparseable created_at is neutral");
    assert.equal(score.intent, 0);
    assert.equal(score.tripAffinity, 0);
    assert.equal(rankMediaCandidates([bare], { nowMs }).length, 1);
  });
});

function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

interface PostOverrides {
  id?: string;
  author_id?: string;
  visibility?: string;
  status?: string;
  post_status?: string | null;
  city?: string | null;
  placeId?: string | null;
  category?: string | null;
  createdAt?: string;
  observedAt?: string;
  ready?: boolean;
  withCoords?: boolean;
  mediaType?: "image" | "video";
  tripId?: string | null;
  /** `profiles.is_private` on the AUTHOR — input to the private-account guard. */
  authorIsPrivate?: boolean;
  /** §38 search fixtures: the free-text haystack fields. */
  content?: string;
  locationName?: string;
  username?: string;
}

let seq = 0;
function makePost(o: PostOverrides = {}): any {
  const id = o.id ?? `post-${++seq}`;
  const author = o.author_id ?? AUTHOR_A;
  const row: any = {
    id,
    author_id: author,
    trip_id: o.tripId ?? null,
    content: o.content ?? "",
    visibility: o.visibility ?? "public",
    status: o.status ?? "active",
    post_status: o.post_status === undefined ? "published" : o.post_status,
    moderation_status: null,
    publish_at: null,
    expires_at: null,
    created_at: o.createdAt ?? isoAgo(10 * 60 * 1000),
    category: o.category ?? "nightlife",
    media_urls: [],
    has_video: o.mediaType === "video",
    location_name: o.locationName ?? "An Thuong Bar",
    location_city: o.city ?? "Da Nang",
    location_country: "Vietnam",
    canonical_place_id: o.placeId === undefined ? PLACE_1 : o.placeId,
    post_media: [
      {
        id: `${id}-m1`,
        media_type: o.mediaType ?? "image",
        public_url: `https://cdn.example/${id}.jpg`,
        thumbnail_url: null,
        duration_seconds: null,
        width: 1080,
        height: 1080,
        sort_order: 0,
        processing_status: o.ready === false ? "processing" : "ready",
        moderation_status: null,
      },
    ],
    profiles: {
      id: author,
      username: o.username ?? "maya",
      full_name: "Maya",
      name: "Maya",
      display_name: "Maya",
      avatar_url: null,
      verified: true,
      is_official: false,
      account_status: "active",
      is_private: o.authorIsPrivate ?? false,
    },
  };
  if (o.observedAt) {
    row.canonical_media = [{ ...row.post_media[0], captured_at: o.observedAt }];
  }
  // The posts table carries precise coordinates. The projection layer must
  // NEVER read them. We deliberately put them on the fixture rows so the
  // no-precise-location assertions are meaningful.
  if (o.withCoords !== false) {
    row.location_lat = 16.0544;
    row.location_lng = 108.2497;
  }
  return row;
}

/** Base dataset with the viewer profile present and everything else empty. */
function baseData(extra: Dataset = {}): Dataset {
  return {
    profiles: [{ id: VIEWER, location_country: "VN", date_of_birth: "1990-01-01", account_status: "active" }],
    blocks: [],
    user_mutes: [],
    user_follows: [],
    trip_members: [],
    trips: [],
    feature_flags: [], // all flags off → live is fail-closed OFF
    // A normal fixture post points at a real canonical catalog row. Individual
    // moderation/missing-row cases override places explicitly.
    places: [...new Set([PLACE_1, ...(extra.posts ?? []).map(r => r.canonical_place_id).filter(Boolean)])]
      .map(id => ({ id, moderation_status: "visible", merged_into_place_id: null })),
    ...extra,
  };
}

// ── 1. Detector is not vacuous ───────────────────────────────────────────────

describe("mediaLocationSafety — precise-location detector", () => {
  it("flags coordinate keys and passes coarse labels", () => {
    for (const k of ["lat", "lng", "latitude", "longitude", "location_lat", "location_lng", "coordinates", "geohash", "gps", "capture_lat"]) {
      assert.equal(isPreciseLocationKey(k), true, `${k} must be flagged`);
    }
    for (const k of ["city", "country", "neighborhood", "district", "placeLabel", "placeId", "label", "region", "name"]) {
      assert.equal(isPreciseLocationKey(k), false, `${k} must be allowed`);
    }
  });

  it("deep-scans nested structures and reports offending paths", () => {
    const leaky = { a: { b: [{ location_lat: 1, city: "X" }] }, ok: "fine" };
    const leaks = findPreciseLocation(leaky);
    assert.equal(leaks.length, 1);
    assert.match(leaks[0].path, /location_lat/);
    assert.equal(isLocationSafe({ city: "Da Nang", placeId: "x" }), true);
  });

  it("scrubPreciseLocation removes coordinate keys and counts them", () => {
    const { value, removed } = scrubPreciseLocation({ lat: 1, lng: 2, city: "Da Nang", nested: { longitude: 3, ok: 1 } });
    assert.equal(removed, 3);
    assert.equal(isLocationSafe(value), true);
    assert.equal((value as any).city, "Da Nang");
  });
});

// ── 2. Projector is coarse (mutation-proof) ──────────────────────────────────

describe("toMediaProjection — coarse, mutation-proof", () => {
  it("drops precise coordinates from a row that has them", () => {
    const row = makePost({ withCoords: true }) as MediaCandidateRow;
    // Sanity: the INPUT really does carry precise coordinates.
    assert.ok(findPreciseLocation(row).length > 0, "fixture row must carry coords for the test to mean anything");

    const projection = toMediaProjection(row, Date.now());
    assert.ok(projection, "projects a row with ready media");
    // THE mutation-proof assertion: a projector that copied location_lat/lng
    // would put a coordinate key here and this goes red.
    assert.equal(findPreciseLocation(projection).length, 0, "projection must carry NO precise location");
    // Coarse labels survive.
    assert.equal(projection!.placeId, PLACE_1);
    assert.equal(projection!.city, "Da Nang");
    assert.equal(projection!.observedAt, null);
    assert.equal(projection!.freshness, "historical"); // a new upload has no verified capture time
  });

  it("returns null when there is no renderable media", () => {
    const row = makePost({ ready: false }) as MediaCandidateRow;
    assert.equal(toMediaProjection(row, Date.now()), null);
  });
});

// ── 3./6. World projection: shape, empty, no coords ──────────────────────────

describe("GET /media/world projection", () => {
  it("empty data → well-formed empty projection", async () => {
    const sc = makeSc(baseData());
    const viewer = await resolveViewer(sc, VIEWER);
    const w = await buildWorldProjection(sc, viewer, "Da Nang", Date.now());
    assert.deepEqual(w.cityVisualState, []);
    assert.deepEqual(w.forYouNow, []);
    assert.deepEqual(w.changingNow, []);
    assert.equal(w.totalPerspectives, 0);
    assert.equal(isLocationSafe(w), true);
  });

  it("with media → for-you-now counts, zones, and NO precise location", async () => {
    const sc = makeSc(baseData({ posts: [makePost({ category: "nightlife" }), makePost({ category: "food" }), makePost({ category: "nightlife" })] }));
    const viewer = await resolveViewer(sc, VIEWER);
    const w = await buildWorldProjection(sc, viewer, "Da Nang", Date.now());
    assert.equal(w.totalPerspectives, 3);
    assert.ok(w.forYouNow.length >= 2, "at least nightlife + food buckets");
    const nightlife = w.forYouNow.find((b) => b.category === "nightlife");
    assert.equal(nightlife?.totalPerspectives, 2);
    // Zones exist and carry no live label when live is off (see next block too).
    assert.ok(w.cityVisualState.length >= 1);
    for (const z of w.cityVisualState) {
      assert.deepEqual(z.liveClaims, [], "no gated live claims → empty");
      assert.equal(z.liveCrowdLabel, null, "no fabricated crowd label");
    }
    assert.equal(w.changingNow.length, 0, "changing-now is empty without live claims");
    assert.equal(isLocationSafe(w), true);
  });
});

// ── 4. Anti-fabrication: stale/absent live yields no live label ───────────────

describe("no fabricated live state", () => {
  it("readCurrentState returns empty when the gated live path is off", async () => {
    const sc = makeSc(baseData());
    const cs = await readCurrentState(sc, PLACE_1, Date.now());
    assert.equal(cs.live, false);
    assert.deepEqual(cs.claims, []);
    assert.equal(cs.crowdLabel, null);
  });

  it("place projection has media but NO live/'busy now' label", async () => {
    const sc = makeSc(baseData({ posts: [makePost({ placeId: PLACE_1 }), makePost({ placeId: PLACE_1, category: "food" })], places: [{ id: PLACE_1, name: "An Thuong", city: "Da Nang", country: "Vietnam" }] }));
    const viewer = await resolveViewer(sc, VIEWER);
    const p = await buildPlaceProjection(sc, viewer, PLACE_1, Date.now());
    assert.equal(p.currentState.live, false, "no live state fabricated");
    assert.deepEqual(p.currentState.claims, []);
    assert.equal(p.currentState.crowdLabel, null);
    assert.ok(p.perspectives.totalPerspectives >= 2, "media still projected");
    assert.equal(isLocationSafe(p), true);
    // Belt-and-braces: the serialized response contains no live/busy wording
    // in any state field (the labels only exist inside gated live claims).
    const json = JSON.stringify(p);
    assert.doesNotMatch(json, /"(live|busy)":true/i);
  });
});

// ── 5. Eligibility: blocked + private excluded ───────────────────────────────

describe("viewer eligibility before projection", () => {
  it("excludes a blocked author's media", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ author_id: AUTHOR_A, id: "keep" }), makePost({ author_id: AUTHOR_B, id: "drop" })],
        blocks: [{ blocker_id: VIEWER, blocked_id: AUTHOR_B }],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const w = await buildWorldProjection(sc, viewer, "Da Nang", Date.now());
    assert.equal(w.totalPerspectives, 1, "blocked author's post is dropped");
  });

  it("excludes a private post from the public world lens", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ visibility: "public", id: "pub" }), makePost({ visibility: "private", id: "priv" })],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const w = await buildWorldProjection(sc, viewer, "Da Nang", Date.now());
    assert.equal(w.totalPerspectives, 1, "private post excluded from for-you world");
  });
});

// ── 5b. The private-ACCOUNT guard at the shared candidate loader ─────────────
//
// Distinct from the private-POST case above. `visibility` is the post's own
// setting; `profiles.is_private` is the AUTHOR'S account setting, and the
// platform rule (lib/privacyFilter.excludePrivateAuthorPosts) is that a private
// account's posts are visible only to approved followers — whatever the post's
// own visibility says.
//
// filterEligibleMediaCandidates does not implement that rule and never has. Both
// LEGACY media feeds call excludePrivateAuthorPosts separately; every net-new
// Media v2 surface loads its candidates through loadEligibleCandidates, which
// did not. So a private account's visibility='public' post was projected —
// media, place label, and contributor credit — into the World shell, the
// experience/action rails and the Wall's Quick Media, while being correctly
// hidden by the two feeds it sat next to.
//
// These tests bite at the choke point: revert the guard in
// MediaProjectionService.loadEligibleCandidates and the first one goes red.

describe("private-ACCOUNT guard — applied at loadEligibleCandidates, not per caller", () => {
  it("a private account's PUBLIC post is not projected to a non-follower", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "open", author_id: AUTHOR_A, visibility: "public", authorIsPrivate: false }),
          makePost({ id: "locked", author_id: AUTHOR_B, visibility: "public", authorIsPrivate: true }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const w = await buildWorldProjection(sc, viewer, "Da Nang", Date.now());
    assert.equal(
      w.totalPerspectives,
      1,
      "only the public account's post may be projected; a private account's post " +
        "is for approved followers, whatever its own visibility says",
    );
  });

  it("an approved follower still sees it — the guard is not a blanket exclusion", async () => {
    // Positive control: without it, a loader that returned [] unconditionally
    // would satisfy the test above.
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: "locked", author_id: AUTHOR_B, visibility: "public", authorIsPrivate: true })],
        user_follows: [{ follower_id: VIEWER, following_id: AUTHOR_B }],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const w = await buildWorldProjection(sc, viewer, "Da Nang", Date.now());
    assert.equal(w.totalPerspectives, 1, "an approved follower must still be projected the item");
  });

  it("a public account's post is untouched", async () => {
    // Second positive control: proves the guard keys on is_private rather than
    // having become "drop everything".
    const sc = makeSc(
      baseData({ posts: [makePost({ id: "open", author_id: AUTHOR_A, authorIsPrivate: false })] }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const w = await buildWorldProjection(sc, viewer, "Da Nang", Date.now());
    assert.equal(w.totalPerspectives, 1);
  });

  it("My World still returns the owner's own media when the OWNER is private", async () => {
    // The guard must never hide a user's library from themselves. buildMyWorldProjection
    // reads the owner's rows directly (`author_id = viewer`) rather than through
    // loadEligibleCandidates, so this is a REGRESSION guard: it pins that the
    // private-account rule stays a non-owner rule, and would catch a future
    // refactor routing My World through the choke point with an owner-blind guard.
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: "mine", author_id: VIEWER, visibility: "public", authorIsPrivate: true })],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const me = await buildMyWorldProjection(sc, viewer, Date.now());
    const ownIds = me.buckets.flatMap((b) => b.media.map((m) => m.id));
    assert.ok(
      ownIds.includes("mine"),
      `the owner must still see their own media in My World; buckets held ${JSON.stringify(ownIds)}`,
    );
  });

  it("the profiles SELECT carries is_private — the guard's input, not a display field", () => {
    // The fake client above hands back whole fixture objects, so it cannot
    // notice a column missing from the SELECT string. In production the guard
    // reads `row.profiles.is_private` through `{ profilesKey: "profiles" }`, and
    // excludePrivateAuthorPosts is FAIL-OPEN on a missing value: drop the column
    // from the projection SELECT and every private account silently reads as
    // public again, with the guard still sitting there looking correct.
    const cols = MEDIA_PROJECTION_PROFILE_COLUMNS.split(",").map((c) => c.trim());
    assert.ok(
      cols.includes("is_private"),
      "loadEligibleCandidates' private-account guard reads profiles.is_private; " +
        "without it in the SELECT the guard is fail-open and inert",
    );
  });

  it("is_private is NOT projected onto the contributor credit", () => {
    // It is a gate input. Reading it must not turn it into an output field.
    const row = makePost({ id: "shape", author_id: AUTHOR_A, authorIsPrivate: true });
    const projection = toMediaProjection(row as MediaCandidateRow, Date.now());
    assert.equal(
      JSON.stringify(projection).includes("is_private"),
      false,
      "the account-privacy flag must not leave the server on a projection",
    );
    assert.equal(
      JSON.stringify(projection).includes("isPrivate"),
      false,
      "the account-privacy flag must not leave the server on a projection",
    );
  });
});

// ── People / My World / Timeline / Map shapes ────────────────────────────────

describe("GET /media/people projection", () => {
  it("groups followed authors' media, no coords", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ author_id: AUTHOR_A }), makePost({ author_id: AUTHOR_A })],
        user_follows: [{ follower_id: VIEWER, following_id: AUTHOR_A }],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: true });
    const p = await buildPeopleProjection(sc, viewer, Date.now());
    assert.equal(p.people.length, 1);
    assert.equal(p.people[0].perspectiveCount, 2);
    assert.equal(isLocationSafe(p), true);
  });

  it("empty follow graph → empty people projection", async () => {
    const sc = makeSc(baseData({ posts: [makePost({ author_id: AUTHOR_A })] }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: true });
    const p = await buildPeopleProjection(sc, viewer, Date.now());
    assert.deepEqual(p.people, []);
    assert.equal(p.totalPerspectives, 0);
  });
});

describe("GET /media/me projection", () => {
  it("owner library buckets incl owner-only, no coords", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ author_id: VIEWER, id: "pub", post_status: "published" }),
          makePost({ author_id: VIEWER, id: "draft", post_status: "draft" }),
          makePost({ author_id: VIEWER, id: "proc", ready: false }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const me = await buildMyWorldProjection(sc, viewer, Date.now());
    const keys = me.buckets.map((b) => b.key);
    for (const k of ["all", "posts", "trips", "drafts", "archived", "processing", "postcards", "memories", "tagged", "gems"]) {
      assert.ok(keys.includes(k), `bucket ${k} present`);
    }
    const drafts = me.buckets.find((b) => b.key === "drafts");
    assert.equal(drafts?.ownerOnly, true);
    assert.equal(drafts?.count, 1);
    const processing = me.buckets.find((b) => b.key === "processing");
    assert.equal(processing?.count, 1);
    assert.equal(isLocationSafe(me), true);
  });
});

describe("GET /media/timeline projection", () => {
  it("rails observed-only, forecast never fabricated, no coords", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ author_id: AUTHOR_A, observedAt: isoAgo(5 * 60 * 1000) }), // now
          makePost({ author_id: AUTHOR_A, observedAt: isoAgo(5 * 60 * 60 * 1000) }), // earlier
          makePost({ author_id: AUTHOR_A, observedAt: isoAgo(50 * 60 * 60 * 1000) }), // historical
        ],
        user_follows: [{ follower_id: VIEWER, following_id: AUTHOR_A }],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: true });
    const t = await buildTimelineProjection(sc, viewer, { placeId: null, nowMs: Date.now() });
    assert.equal(t.forecastAvailable, false, "forecast must never be fabricated from media");
    const byKey = Object.fromEntries(t.rails.map((r) => [r.key, r.count]));
    assert.equal(byKey.now, 1);
    assert.equal(byKey.earlier, 1);
    assert.equal(byKey.historical, 1);
    assert.equal(isLocationSafe(t), true);
  });
});

describe("GET /media/map projection", () => {
  it("clusters keyed by placeId carry counts but NO geometry/coords", async () => {
    const sc = makeSc(baseData({ posts: [makePost({ placeId: PLACE_1 }), makePost({ placeId: PLACE_1 })] }));
    const viewer = await resolveViewer(sc, VIEWER);
    const m = await buildMediaMapProjection(sc, viewer, "Da Nang", Date.now());
    assert.equal(m.clusters.length, 1);
    assert.equal(m.clusters[0].placeId, PLACE_1);
    assert.equal(m.clusters[0].perspectiveCount, 2);
    assert.equal(isLocationSafe(m), true, "no coordinates emitted by the media map");
  });
});

// ── Experience resolver: private event excluded ──────────────────────────────

describe("GET /media/experiences/:id resolver", () => {
  it("private event the viewer cannot see → null (excluded)", async () => {
    const sc = makeSc(
      baseData({
        events: [{ id: EVENT_1, title: "Secret", visibility: "invite_only", host_id: AUTHOR_B, place_id: "x" }],
        event_rsvps: [],
        event_roles: [],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const exp = await resolveExperience(sc, viewer, EVENT_1, Date.now());
    assert.equal(exp, null, "private event excluded for a non-participant");
  });

  it("public event → resolved projection with no coords", async () => {
    const sc = makeSc(
      baseData({
        events: [{ id: EVENT_1, title: "Beach Festival", visibility: "public", host_id: AUTHOR_A, place_id: "not-a-uuid" }],
        post_event_links: [{ post_id: "linked", event_id: EVENT_1 }],
        posts: [makePost({ id: "linked", author_id: AUTHOR_A })],
        feature_flags: [],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const exp = await resolveExperience(sc, viewer, EVENT_1, Date.now());
    assert.ok(exp, "public event resolves");
    assert.equal(exp!.kind, "event");
    assert.equal(exp!.title, "Beach Festival");
    assert.equal(exp!.currentState.live, false, "no fabricated live for the experience");
    assert.equal(isLocationSafe(exp), true);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// §38 SEARCH — census-media MD349 (MediaSearchService) / MD367 (GET /media/search)
// ═════════════════════════════════════════════════════════════════════════════
/**
 * Both rows read **N** on "absent": *"No `MediaSearchScreen`, no `mediaSearch`
 * service, no `/media/search` route"* (MD27/MD324/MD349/MD367). The server half
 * is what these tests cover — the client half stays unbuilt and the census rows
 * for it stay N.
 *
 * THE POINT OF THESE TESTS IS THAT SEARCH IS NOT A SECOND READ PATH.
 * A search endpoint is the classic way a privacy gate gets forked: someone
 * writes a new query against `posts`, and blocks / mutes / private accounts /
 * moderation / gem ceilings are re-implemented or forgotten. So the assertions
 * below are mostly NEGATIVE — a blocked author, a private account, an
 * unprojectable coordinate and an undisclosable hidden gem must each be absent
 * from results — and they pass only because the service goes through
 * `loadEligibleCandidates` + `projectCandidatesProtected`, the same two choke
 * points every other §43 surface uses.
 *
 * WHAT THESE TESTS DO NOT CLAIM. There is no visual-similarity search here
 * ("Find places that look like this"), and text recall is bounded by the shared
 * candidate loader's page. Both are stated in the service header and in the
 * census rows; neither is papered over by a test.
 */
import {
  searchMedia,
  MEDIA_SEARCH_UNSUPPORTED,
  type MediaSearchResults,
} from "../services/media/MediaSearchService.js";

const GEM_PLACE = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const MEDIA_ID_1 = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";

describe("MD349 — MediaSearchService: text recall", () => {
  it("matches free text in the caption and excludes what does not match", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "p-roof", content: "sunset from the rooftop bar" }),
          makePost({ id: "p-beach", content: "a quiet morning on the sand" }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r: MediaSearchResults = await searchMedia(sc, viewer, { q: "rooftop" }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["p-roof"]);
  });

  it("matches the venue label too — 'Show my Bangkok rooftop photos' is a place word plus a caption word", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "p1", locationName: "Vertigo Rooftop", content: "" }),
          makePost({ id: "p2", locationName: "An Thuong Bar", content: "" }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "rooftop" }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["p1"]);
  });

  it("a search with NO criteria returns nothing — it must not dump the feed", async () => {
    const sc = makeSc(baseData({ posts: [makePost({ id: "p1" }), makePost({ id: "p2" })] }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, {}, Date.now());
    assert.deepEqual(r.criteriaUsed, []);
    assert.equal(r.media.length, 0);
    assert.equal(r.places.length, 0);
    assert.equal(r.people.length, 0);
  });

  it("scope=me returns only the viewer's own media", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "mine", author_id: VIEWER, content: "rooftop" }),
          makePost({ id: "theirs", author_id: AUTHOR_B, content: "rooftop" }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "rooftop", scope: "me" }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["mine"]);
  });

  it("category narrows — 'Nightlife that looks social tonight' is a category plus freshness", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "night", category: "nightlife", observedAt: isoAgo(5 * 60 * 1000), createdAt: isoAgo(5 * 60 * 1000) }),
          makePost({ id: "food", category: "food", observedAt: isoAgo(5 * 60 * 1000), createdAt: isoAgo(5 * 60 * 1000) }),
          makePost({ id: "recent-upload-only", category: "nightlife", createdAt: isoAgo(1000) }),
          makePost({ id: "future-observation", category: "nightlife", observedAt: new Date(Date.now() + 60000).toISOString() }),
          makePost({ id: "old-night", category: "nightlife", observedAt: isoAgo(10 * 60 * 60 * 1000), createdAt: isoAgo(10 * 60 * 60 * 1000) }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { category: "nightlife", freshOnly: true }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["night"]);
  });
});

describe("MD349 — search is NOT a second read path: every gate still binds", () => {
  it("a PRIVATE account's public post never appears in results", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "open", content: "rooftop" }),
          makePost({ id: "hidden", author_id: AUTHOR_B, content: "rooftop", authorIsPrivate: true }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "rooftop" }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["open"], "the private-account guard must bind on search too");
    assert.equal(r.people.some((p) => p.id === AUTHOR_B), false, "nor may they surface as a person result");
  });

  it("a BLOCKED author's post never appears in results", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: "open" , content: "rooftop"}), makePost({ id: "blocked", author_id: AUTHOR_B, content: "rooftop" })],
        blocks: [{ blocker_id: VIEWER, blocked_id: AUTHOR_B }],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "rooftop" }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["open"]);
  });

  it("no precise location leaves a search response, on any result kind", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: "p1", content: "rooftop", withCoords: true })],
        places: [{ id: PLACE_1, name: "An Thuong Bar", city: "Da Nang", country_code: "VN", neighborhood: null }],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "rooftop" }, Date.now());
    assert.ok(r.media.length > 0, "the fixture must actually return a result, or the leak check is vacuous");
    assert.ok(r.places.length > 0, "and a place result, which is where a coordinate would ride");
    assert.equal(findPreciseLocation(r).length, 0, "a search result carried a coordinate");
    assert.equal(isLocationSafe(r), true);
  });
});

describe("MD294 — the result kinds this search actually produces", () => {
  it("places are distinct canonical places with a perspective count", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "p1", content: "rooftop", placeId: PLACE_1 }),
          makePost({ id: "p2", content: "rooftop", placeId: PLACE_1 }),
          makePost({ id: "p3", content: "rooftop", placeId: GEM_PLACE }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "rooftop" }, Date.now());
    const ids = r.places.map((p) => p.placeId).sort();
    assert.deepEqual(ids, [GEM_PLACE, PLACE_1].sort());
    const first = r.places.find((p) => p.placeId === PLACE_1)!;
    assert.equal(first.perspectiveCount, 2, "two perspectives at one place is one place result");
  });

  it("people are distinct contributors, deduplicated", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "p1", content: "rooftop", author_id: AUTHOR_A }),
          makePost({ id: "p2", content: "rooftop", author_id: AUTHOR_A }),
          makePost({ id: "p3", content: "rooftop", author_id: AUTHOR_B, username: "kai" }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "rooftop" }, Date.now());
    assert.deepEqual(r.people.map((p) => p.id).sort(), [AUTHOR_A, AUTHOR_B].sort());
    assert.equal(r.people.find((p) => p.id === AUTHOR_A)!.perspectiveCount, 2);
  });

  it("a hidden gem result appears ONLY for a gem the viewer may be told exists", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: "p1", content: "beach", placeId: GEM_PLACE })],
        hidden_gems: [
          {
            id: "gem-open",
            canonical_place_id: GEM_PLACE,
            name: "Secret Cove",
            status: "active",
            visibility: "public", sensitivity_level: "public",
            submitted_by: AUTHOR_B,
          },
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "beach" }, Date.now());
    assert.deepEqual(r.hiddenGems.map((g) => g.gemId), ["gem-open"]);
  });

  /**
   * A PROTECTED gem never reaches `mayDiscloseGemIdentity` at all: the location
   * choke point upstream (loadRestrictiveGems → disclosureForRow) withholds the
   * place id itself, so the gem lookup is handed no place to look under. That is
   * a real second defence and it is asserted below — but it means the protected
   * case does NOT exercise the gem predicate. The ARCHIVED case after it does:
   * `archived` is not in LIVE_GEM_STATUSES so the gem is not restrictive and the
   * place stays disclosable, while `mayDiscloseGemIdentity` still refuses to name
   * a non-active gem. Removing the predicate leaves the protected test green and
   * turns the archived one red, which is why both are here.
   */
  it("a PROTECTED hidden gem yields no gem result — not its id, not its name", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: "p1", content: "beach", placeId: GEM_PLACE })],
        hidden_gems: [
          {
            id: "gem-secret",
            canonical_place_id: GEM_PLACE,
            name: "Truly Secret Cove",
            status: "active",
            visibility: "public", sensitivity_level: "protected",
            submitted_by: AUTHOR_B,
          },
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "beach" }, Date.now());
    assert.deepEqual(r.hiddenGems, []);
    assert.equal(JSON.stringify(r).includes("Truly Secret Cove"), false);
    assert.equal(JSON.stringify(r).includes("gem-secret"), false);
  });

  it("an ARCHIVED but public gem is not named, even though its place stays disclosable", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: "p1", content: "beach", placeId: GEM_PLACE })],
        hidden_gems: [
          {
            id: "gem-archived",
            canonical_place_id: GEM_PLACE,
            name: "Closed Cove",
            status: "archived",
            visibility: "public", sensitivity_level: "public",
            submitted_by: AUTHOR_B,
          },
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "beach" }, Date.now());
    assert.deepEqual(
      r.places.map((p) => p.placeId),
      [GEM_PLACE],
      "the place must still be disclosable, or this case does not reach the gem predicate",
    );
    assert.deepEqual(r.hiddenGems, [], "mayDiscloseGemIdentity refuses a non-active gem");
    assert.equal(JSON.stringify(r).includes("Closed Cove"), false);
  });

  it("the unsupported list names what this search cannot do, rather than implying it can", () => {
    assert.ok(MEDIA_SEARCH_UNSUPPORTED.length > 0);
    assert.ok(
      MEDIA_SEARCH_UNSUPPORTED.some((u) => /visual/i.test(u)),
      "visual similarity is absent and must say so",
    );
  });
});

describe("MD291 — 'Where was this photo taken?' resolves a media id to its coarse place", () => {
  it("returns the place for a media the viewer may see", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: MEDIA_ID_1, placeId: PLACE_1 })],
        places: [{ id: PLACE_1, name: "An Thuong Bar", city: "Da Nang", country_code: "VN", neighborhood: null }],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { mediaId: MEDIA_ID_1 }, Date.now());
    assert.deepEqual(r.places.map((p) => p.placeId), [PLACE_1]);
    assert.deepEqual(r.media.map((m) => m.id), [MEDIA_ID_1]);
    assert.equal(findPreciseLocation(r).length, 0, "answering 'where' must stay coarse");
  });

  it("returns nothing for a media the viewer may NOT see", async () => {
    const sc = makeSc(
      baseData({
        posts: [makePost({ id: MEDIA_ID_1, author_id: AUTHOR_B, placeId: PLACE_1 })],
        blocks: [{ blocker_id: VIEWER, blocked_id: AUTHOR_B }],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { mediaId: MEDIA_ID_1 }, Date.now());
    assert.deepEqual(r.media, []);
    assert.deepEqual(r.places, []);
  });
});

// ── MD367: the endpoint is REGISTERED, auth-gated, and not shadowed ──────────
/**
 * A service nobody can call is not a build. These three assertions are the
 * cheapest complete proof that `GET /media/search` is reachable:
 *
 *   1. It answers 401/403 rather than 404 — an unregistered path 404s, so this
 *      distinguishes "the route exists" from "the file exists".
 *   2. A path that really is unregistered still 404s, so (1) is not vacuous.
 *   3. `routes/index.ts` mounts mediaWorldRouter BEFORE mediaFeedRouter. That
 *      ordering is the whole reason `/media/search` is not swallowed by
 *      mediaFeed's `/media/:id`, and it is one line away from silently
 *      regressing into "search returns the media item whose id is 'search'".
 */
describe("MD367 — GET /media/search is a reachable, auth-gated endpoint", () => {
  it("is registered (401/403, not 404) and an unregistered sibling still 404s", async () => {
    const express = (await import("express")).default;
    const { createServer } = await import("node:http");
    const { default: mediaWorldRouter } = await import("../routes/mediaWorld.js");
    const app = express();
    app.use((req: any, _res: any, next: any) => {
      req.log = { info() {}, error() {}, warn() {}, debug() {} };
      next();
    });
    app.use("/api", mediaWorldRouter);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    try {
      const hit = await fetch(`http://127.0.0.1:${port}/api/media/search?q=rooftop`);
      assert.notEqual(hit.status, 404, "GET /media/search must be registered on the media world router");
      assert.ok(
        hit.status === 401 || hit.status === 403,
        `search must refuse an unauthenticated caller; got ${hit.status}`,
      );
      const miss = await fetch(`http://127.0.0.1:${port}/api/media/definitely-not-a-route`);
      assert.equal(miss.status, 404, "the 404 control must really 404, or assertion 1 proves nothing");
    } finally {
      server.close();
    }
  });

  it("routes/index.ts mounts the world router BEFORE the feed router", async () => {
    const { readFileSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const code = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "routes", "index.ts"),
      "utf8",
    );
    const world = code.indexOf("router.use(mediaWorldRouter)");
    const feed = code.indexOf("router.use(mediaFeedRouter)");
    assert.ok(world >= 0 && feed >= 0, "both routers must still be mounted");
    assert.ok(
      world < feed,
      "mediaWorldRouter must mount first, or mediaFeed's /media/:id swallows /media/search",
    );
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// §23.1 EXPERIENCE CHAINS — census-media MD171
// ═════════════════════════════════════════════════════════════════════════════
/**
 * MD171 read **N**: *"No chain type, no ordered multi-place experience anywhere
 * in `services/media/`. `MediaExperienceProjection` carries `placeIds: string[]`
 * with no ordering semantics and no traversal."* Both halves were true —
 * `placeIds` came out of a `Set` over the projected media, which is insertion
 * order over a created_at-descending page, i.e. no order at all.
 *
 * THE ORDER IS OBSERVED, NOT ASSERTED. "Dinner → Rooftop → Nightclub" is a claim
 * about a sequence, and the only honest evidence Media holds for one is WHEN
 * each place was photographed. So a chain stop's position is the FIRST observed
 * perspective at that place inside the experience, and `derivedFrom` says so on
 * the object. Nothing here infers a route, a traveller's path, or an intention:
 * a place with no perspective is not a stop, and one place is not a chain.
 */
describe("MD171 — an experience carries an ORDERED chain derived from observed capture times", () => {
  const P_A = "11111111-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const P_B = "22222222-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const P_C = "33333333-cccc-cccc-cccc-cccccccccccc";
  const TRIP_C = "44444444-dddd-dddd-dddd-dddddddddddd";

  function chainData(): Dataset {
    return baseData({
      trips: [{ id: TRIP_C, owner_id: VIEWER, visibility: "public", title: "Friday night", start_date: null, end_date: null }],
      posts: [
        // Deliberately inserted NEWEST-first, the order the loader returns, so an
        // implementation that just kept insertion order would emit C → B → A.
        makePost({ id: "c1", placeId: P_C, locationName: "Nightclub", tripId: TRIP_C, createdAt: isoAgo(30 * 60 * 1000) }),
        makePost({ id: "b1", placeId: P_B, locationName: "Rooftop", tripId: TRIP_C, createdAt: isoAgo(90 * 60 * 1000) }),
        makePost({ id: "a1", placeId: P_A, locationName: "Dinner", tripId: TRIP_C, createdAt: isoAgo(180 * 60 * 1000) }),
        makePost({ id: "a2", placeId: P_A, locationName: "Dinner", tripId: TRIP_C, createdAt: isoAgo(170 * 60 * 1000) }),
      ],
    });
  }

  it("orders the stops by first observed perspective — Dinner → Rooftop → Nightclub", async () => {
    const sc = makeSc(chainData());
    const viewer = await resolveViewer(sc, VIEWER);
    const exp = await resolveExperience(sc, viewer, TRIP_C, Date.now());
    assert.ok(exp, "the trip experience resolves");
    assert.deepEqual(exp!.chain.stops.map((s) => s.placeId), [P_A, P_B, P_C]);
    assert.deepEqual(exp!.chain.stops.map((s) => s.label), ["Dinner", "Rooftop", "Nightclub"]);
    assert.equal(exp!.chain.isChain, true);
    assert.equal(exp!.chain.derivedFrom, "observed_capture_times");
  });

  it("a place with several perspectives is ONE stop, positioned by its FIRST", async () => {
    // The order key must be the FIRST perspective, not the last. Dinner is shot
    // at −180m and again at −20m (the party came back); Rooftop only at −90m. By
    // first-perspective the night is Dinner → Rooftop; by LAST it would invert,
    // so this fixture is what makes the choice of key load-bearing.
    const sc = makeSc(
      baseData({
        trips: [{ id: TRIP_C, owner_id: VIEWER, visibility: "public", title: "Returned to dinner" }],
        posts: [
          makePost({ id: "a1", placeId: P_A, locationName: "Dinner", tripId: TRIP_C, createdAt: isoAgo(180 * 60 * 1000) }),
          makePost({ id: "b1", placeId: P_B, locationName: "Rooftop", tripId: TRIP_C, createdAt: isoAgo(90 * 60 * 1000) }),
          makePost({ id: "a2", placeId: P_A, locationName: "Dinner", tripId: TRIP_C, createdAt: isoAgo(20 * 60 * 1000) }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const exp = await resolveExperience(sc, viewer, TRIP_C, Date.now());
    assert.deepEqual(exp!.chain.stops.map((st) => st.placeId), [P_A, P_B], "ordered by FIRST perspective");
    const first = exp!.chain.stops[0];
    assert.equal(first.perspectiveCount, 2);
    assert.ok(
      Date.parse(first.firstPerspectiveAt) < Date.parse(first.lastPerspectiveAt),
      "a stop spanning two captures must report a real span, not the same instant twice",
    );
  });

  it("ONE place is not a chain", async () => {
    const sc = makeSc(
      baseData({
        trips: [{ id: TRIP_C, owner_id: VIEWER, visibility: "public", title: "One stop" }],
        posts: [makePost({ id: "only", placeId: P_A, tripId: TRIP_C })],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const exp = await resolveExperience(sc, viewer, TRIP_C, Date.now());
    assert.equal(exp!.chain.stops.length, 1);
    assert.equal(exp!.chain.isChain, false, "a single place is a place, not a night");
  });

  it("an experience with no perspectives has an empty chain, not a fabricated one", async () => {
    const sc = makeSc(
      baseData({ trips: [{ id: TRIP_C, owner_id: VIEWER, visibility: "public", title: "Nothing yet" }], posts: [] }),
    );
    const viewer = await resolveViewer(sc, VIEWER);
    const exp = await resolveExperience(sc, viewer, TRIP_C, Date.now());
    assert.deepEqual(exp!.chain.stops, []);
    assert.equal(exp!.chain.isChain, false);
    assert.equal(exp!.chain.startedAt, null);
  });

  it("a chain carries no coordinate", async () => {
    const sc = makeSc(chainData());
    const viewer = await resolveViewer(sc, VIEWER);
    const exp = await resolveExperience(sc, viewer, TRIP_C, Date.now());
    assert.equal(findPreciseLocation(exp!.chain).length, 0);
  });

  it("a place the disclosure choke point withheld is not a chain stop", async () => {
    // A protected hidden gem at P_B: the place id is withheld from the
    // projection, so the chain must skip it rather than name it as a stop.
    const sc = makeSc({
      ...chainData(),
      hidden_gems: [
        {
          id: "gem-x",
          canonical_place_id: P_B,
          name: "Secret Rooftop",
          status: "active",
          visibility: "public", sensitivity_level: "protected",
          submitted_by: AUTHOR_B,
        },
      ],
    });
    const viewer = await resolveViewer(sc, VIEWER);
    const exp = await resolveExperience(sc, viewer, TRIP_C, Date.now());
    assert.equal(exp!.chain.stops.some((s) => s.placeId === P_B), false);
    assert.equal(JSON.stringify(exp!.chain).includes("Secret Rooftop"), false);
    // And the withheld item must not become an ANONYMOUS stop either: a chain
    // entry whose placeId is null/empty is a stop nobody can navigate to, and it
    // still tells the reader "there was another place on this night".
    for (const st of exp!.chain.stops) {
      assert.equal(typeof st.placeId, "string", "every chain stop must carry a real canonical place id");
      assert.ok(st.placeId.length > 0);
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// A FAILED CANDIDATE READ IS NOT AN EMPTY WORLD
// ═════════════════════════════════════════════════════════════════════════════
/**
 * `loadEligibleCandidates` is the shared candidate source for EVERY §43 surface
 * — all six World-shell builders, the experience resolver and §38 search — and
 * its own docstring promised the defect: *"Returns the eligible raw rows … or []
 * on any failure / empty result."*
 *
 * supabase-js RESOLVES on a database error. `{ data: null, error: {...} }` and
 * `{ data: [], error: null }` are two different facts that both became `[]`, so
 * an unreadable `posts` table was served to the client as a 200 carrying a
 * well-formed, confident, EMPTY world. "There is no media anywhere near you" is
 * a claim, and it was being assembled out of a query that did not answer.
 *
 * The router's stated invariant — *"Empty data yields a well-formed empty
 * projection, never an error (pre-launch = empty is normal)"* — is correct for
 * emptiness and was being applied to unreadability. These tests hold BOTH
 * halves: a healthy-but-empty read must still be a 200 empty projection, and an
 * unreadable read must be a retryable 503.
 *
 * VACUITY TRAPS AVOIDED, deliberately, both of which produce false green here:
 *   1. Never a bare `assert.notEqual(status, 200)` — a fixture that fails auth
 *      or validation never reaches the loader and would satisfy it. Every case
 *      names the exact envelope code, and each is paired with a HEALTHY control
 *      that must still be 200 on the same fixture and the same token.
 *   2. The `req.log` shim and `globalErrorHandler` the real server installs are
 *      both present. Without the shim these handlers crash and a 500-from-crash
 *      masquerades as a refusal; without the handler a thrown refusal becomes
 *      Express's default HTML 500 and the envelope is never exercised.
 */
describe("a failed candidate read refuses; an empty one does not", () => {
  const TOKEN = "tok-media-viewer";
  const READ_FAIL = { message: "server closed the connection unexpectedly", code: "08006" };
  /** Seeded and visible — the experience the refusal case resolves. */
  const EXPERIENCE_TRIP = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  /** Never seeded — the experience the control case legitimately cannot find. */
  const ABSENT_EXPERIENCE = "cccccccc-cccc-cccc-cccc-cccccccccc99";

  function spec(failPosts: boolean) {
    return {
      users: { [TOKEN]: VIEWER },
      rows: {
        profiles: [{ id: VIEWER, location_country: "VN", date_of_birth: "1990-01-01", account_status: "active" }],
        posts: [] as any[],
        // A REAL, viewer-visible trip. Without it `resolveTrip` returns null at
        // "no such trip" and never reaches the hero-media `posts` read, so the
        // experience case below would be asserting against a code path the
        // request never enters.
        trips: [{ id: EXPERIENCE_TRIP, title: "Vietnam", visibility: "public", owner_id: AUTHOR_A }],
        blocks: [], user_mutes: [], trip_members: [], feature_flags: [],
        // The viewer FOLLOWS someone on purpose. `loadEligibleCandidatesOrRefuse`
        // short-circuits a `following` feed with an empty follow graph BEFORE it
        // reads `posts` — correctly, since there is provably nothing to fetch —
        // so with no follows the People lens answers 200-empty having attempted
        // no read at all, and asserting 503 there would be asserting a refusal
        // for a read that never happened.
        user_follows: [{ follower_id: VIEWER, following_id: AUTHOR_A }],
      },
      failOn: (ctx: any) => (failPosts && ctx.table === "posts" ? READ_FAIL : null),
    };
  }

  async function withServer<T>(failPosts: boolean, run: (base: string) => Promise<T>): Promise<T> {
    const express = (await import("express")).default;
    const { createServer } = await import("node:http");
    const { default: mediaWorldRouter } = await import("../routes/mediaWorld.js");
    const { globalErrorHandler } = await import("../lib/errorEnvelope.js");
    const { _setTestClient, _setTestServiceClient } = await import("../lib/http.js");
    const { makeFailClosedClient, noopLog } = await import("./helpers/failClosedSupabase.js");

    const client = makeFailClosedClient(spec(failPosts) as any);
    _setTestClient(client, true);
    _setTestServiceClient(client);

    const app = express();
    app.use((req: any, _res: any, next: any) => { req.log = noopLog; next(); });
    app.use("/api", mediaWorldRouter);
    app.use(globalErrorHandler);
    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;
    try {
      return await run(`http://127.0.0.1:${port}`);
    } finally {
      server.close();
      _setTestClient(null, false);
      _setTestServiceClient(null);
    }
  }

  const get = (base: string, path: string) =>
    fetch(`${base}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } }).then(async (r) => ({
      status: r.status,
      body: (await r.json().catch(() => null)) as unknown,
    }));

  /**
   * Read the parsed body, ASSERTING it was JSON at all.
   *
   * `r.json()` is typed `Promise<unknown>`, so `r.body.error` does not compile —
   * and the tempting fixes are the two this repository's test-typecheck gate
   * exists to stop: `any`, or a `.catch(() => ({}))` that makes "the body was
   * not JSON" indistinguishable from "the body was an empty object". A refusal
   * test whose whole subject is the envelope must not silently accept a
   * response that carried no envelope.
   *
   * So the narrowing is a real runtime check with its own failure message, and
   * the cast below is to a structural record rather than to `any`.
   */
  const body = (r: { status: number; body: unknown }): Record<string, unknown> => {
    assert.ok(
      r.body !== null && typeof r.body === "object",
      `the response carried no JSON body to assert on (status ${r.status})`,
    );
    return r.body as Record<string, unknown>;
  };

  it("CONTROL — a healthy but EMPTY posts table is still a 200 empty projection", async () => {
    await withServer(false, async (base) => {
      const r = await get(base, "/api/media/world");
      assert.equal(r.status, 200, `pre-launch emptiness must stay a 200; got ${r.status} ${JSON.stringify(r.body)}`);
      assert.equal(body(r).totalPerspectives, 0);
      assert.deepEqual(body(r).cityVisualState, []);
    });
  });

  it("GET /media/world refuses with a retryable 503 when the candidate read fails", async () => {
    await withServer(true, async (base) => {
      const r = await get(base, "/api/media/world");
      assert.equal(r.status, 503, `an unreadable posts table must not be served as an empty world; got ${r.status}`);
      assert.equal(body(r).error, "degraded_unavailable");
      assert.equal(body(r).retryable, true);
    });
  });

  it("the refusal binds on the other §43 read surfaces too, not just /world", async () => {
    await withServer(true, async (base) => {
      for (const path of ["/api/media/people", "/api/media/me", "/api/media/timeline", "/api/media/search?q=rooftop"]) {
        const r = await get(base, path);
        assert.equal(r.status, 503, `${path} served an unreadable posts table as a settled answer (${r.status})`);
        assert.equal(body(r).error, "degraded_unavailable", `${path} envelope`);
      }
    });
  });

  it("GET /media/experiences/:id refuses instead of answering available:false", async () => {
    // The worst-shaped instance of this defect: `resolveExperience` returned
    // null on a refused read and the route renders null as a 200 carrying
    // `available: false`, which reads as an AUTHORIZATION outcome ("not visible
    // to you") rather than an outage. A client cannot distinguish it from a
    // genuinely private trip and will not retry.
    await withServer(true, async (base) => {
      const r = await get(base, `/api/media/experiences/${EXPERIENCE_TRIP}`);
      assert.notEqual(
        r.status, 200,
        `a refused read must not be served as an availability verdict; got 200 ${JSON.stringify(r.body)}`,
      );
      assert.equal(r.status, 503);
      assert.equal(body(r).error, "degraded_unavailable");
      assert.equal(body(r).retryable, true);
    });
  });

  it("CONTROL — a genuinely absent experience still answers 200 available:false", async () => {
    // Without this the case above would also pass if the route had started
    // refusing every experience request, which is a different bug.
    await withServer(false, async (base) => {
      const r = await get(base, `/api/media/experiences/${ABSENT_EXPERIENCE}`);
      assert.equal(r.status, 200, `absence is not an outage; got ${r.status}`);
      assert.equal(body(r).available, false);
    });
  });

  it("buildWorldProjection REFUSES rather than returning a confident empty projection", async () => {
    const { makeFailClosedClient } = await import("./helpers/failClosedSupabase.js");
    const client = makeFailClosedClient(spec(true) as any);
    const viewer = await resolveViewer(client, VIEWER, { needFollows: false });
    await assert.rejects(
      () => buildWorldProjection(client, viewer, null, Date.now()),
      /unavailable/i,
      "an unreadable candidate read must propagate a refusal, not resolve to an empty world",
    );
  });

  it("CONTROL — buildWorldProjection still RESOLVES, empty, on a healthy empty read", async () => {
    const { makeFailClosedClient } = await import("./helpers/failClosedSupabase.js");
    const client = makeFailClosedClient(spec(false) as any);
    const viewer = await resolveViewer(client, VIEWER, { needFollows: false });
    const p = await buildWorldProjection(client, viewer, null, Date.now());
    assert.equal(p.totalPerspectives, 0);
  });

  // ── Survivors found by mutation, and closed ────────────────────────────────
  //
  // Both cases below were added because a mutation SURVIVED the suite: the
  // behaviour was implemented and nothing asserted it, which is the same as not
  // having it. Recorded here so the reason the tests exist is not lost.

  it("SURVIVOR M2 — an unreadable BLOCK list refuses; it does not quietly empty the feed", async () => {
    // Mutation that survived: `if (blockFetchFailed) throw …` → `return []`.
    // The old fail-closed empty withheld exactly the right content and told the
    // viewer the wrong thing about why. `posts` reads FINE here — only `blocks`
    // fails — so a refusal cannot be coming from the candidate read.
    const { makeFailClosedClient } = await import("./helpers/failClosedSupabase.js");
    const client = makeFailClosedClient({
      rows: {
        profiles: [{ id: VIEWER, location_country: "VN", date_of_birth: "1990-01-01", account_status: "active" }],
      places: [{ id: PLACE_1, moderation_status: "visible", merged_into_place_id: null }],
        posts: [makePost({ id: "p-visible", content: "rooftop" })],
        blocks: [], user_mutes: [], user_follows: [], trip_members: [], trips: [], feature_flags: [],
      },
      failOn: (ctx: any) => (ctx.table === "blocks" ? { message: "deadlock detected", code: "40P01" } : null),
    } as any);
    const viewer = await resolveViewer(client, VIEWER, { needFollows: false });
    await assert.rejects(
      () => buildWorldProjection(client, viewer, null, Date.now()),
      /eligibility/i,
      "an unprovable block list must refuse, naming the eligibility input",
    );
  });

  it("CONTROL for M2 — the same fixture with a READABLE block list projects the post", async () => {
    // Without this, the case above passes for any reason at all, including a
    // fixture that never produced a candidate in the first place.
    const { makeFailClosedClient } = await import("./helpers/failClosedSupabase.js");
    const client = makeFailClosedClient({
      rows: {
        profiles: [{ id: VIEWER, location_country: "VN", date_of_birth: "1990-01-01", account_status: "active" }],
      places: [{ id: PLACE_1, moderation_status: "visible", merged_into_place_id: null }],
        posts: [makePost({ id: "p-visible", content: "rooftop" })],
        blocks: [], user_mutes: [], user_follows: [], trip_members: [], trips: [], feature_flags: [],
      },
    } as any);
    const viewer = await resolveViewer(client, VIEWER, { needFollows: false });
    const p = await buildWorldProjection(client, viewer, null, Date.now());
    assert.equal(p.totalPerspectives, 1, "the fixture must really yield a candidate, or M2 proves nothing");
  });

  it("SURVIVOR M4 — an unreadable gem table is reported UNDETERMINED, not as 'no gems'", async () => {
    // Mutation that survived: `determined: false` → `determined: true` on the
    // error branch. Withholding the gems is the privacy decision and is
    // unchanged; claiming they do not exist is the separate false statement.
    const { makeFailClosedClient } = await import("./helpers/failClosedSupabase.js");
    const rows = {
      profiles: [{ id: VIEWER, location_country: "VN", date_of_birth: "1990-01-01", account_status: "active" }],
      places: [{ id: PLACE_1, moderation_status: "visible", merged_into_place_id: null }],
      posts: [makePost({ id: "p-roof", content: "rooftop" })],
      blocks: [], user_mutes: [], user_follows: [], trip_members: [], trips: [], feature_flags: [], hidden_gems: [],
    };
    // TWO DIFFERENT READS HIT `hidden_gems` on this path and only one is under
    // test here. `lib/mediaLocationVisibility.loadRestrictiveGems` reads it to
    // compute the GEM CEILING, filtering on `status` + `sensitivity_level`;
    // when that read fails the projection already coarsens every item
    // defensively and strips `placeId`, so `places` comes back empty and the
    // gem roll-up is never reached — which is correct, and is why failing the
    // whole table made this test vacuously pass its own premise.
    //
    // So the failure is targeted at the ROLL-UP's read specifically, which is
    // the only one of the two that carries no `status` filter. Two reads of one
    // table succeeding and failing independently is ordinary (a statement
    // timeout on the wider scan, a dropped connection between them); here it is
    // an isolation device, stated rather than disguised.
    const failing = makeFailClosedClient({
      rows,
      failOn: (ctx: any) =>
        ctx.table === "hidden_gems" && !ctx.filters.some((f: any) => f.col === "status")
          ? { message: "relation unavailable", code: "57P01" }
          : null,
    } as any);
    const viewer = await resolveViewer(failing, VIEWER, { needFollows: false });
    const bad = await searchMedia(failing, viewer, { q: "rooftop" }, Date.now());
    assert.deepEqual(bad.media.map((m) => m.id), ["p-roof"], "the search itself must still answer");
    assert.deepEqual(bad.hiddenGems, [], "and must still withhold the gems");
    assert.ok(
      bad.undetermined.includes("hiddenGems"),
      "but it must say the gem list was not determined rather than implying there are none",
    );

    // CONTROL: the same query with a READABLE (and genuinely empty) gem table
    // must NOT be marked undetermined, or the marker means nothing.
    const healthy = makeFailClosedClient({ rows } as any);
    const viewer2 = await resolveViewer(healthy, VIEWER, { needFollows: false });
    const good = await searchMedia(healthy, viewer2, { q: "rooftop" }, Date.now());
    assert.deepEqual(good.hiddenGems, []);
    assert.deepEqual(good.undetermined, [], "a genuinely empty gem table is determined, and must read as such");
  });

  it("SURVIVOR M7 — an experience whose own read refused marks experiences UNDETERMINED", async () => {
    // Mutation that survived: the `catch` around `resolveExperience` swallowed
    // the refusal and `continue`d, putting this list straight back into the
    // state the rest of this change removes. A `null` from the resolver is a
    // DECISION (not visible to you / no perspectives) and is still skipped
    // silently; a REJECTION is not a decision.
    //
    // Isolation: only the posts read that carries a `trip_id` filter fails —
    // that is the resolver's own hero-media read (MediaExperienceResolver
    // line ~287). The search's primary read carries no trip filter and stays
    // healthy, so a refusal cannot be leaking from there.
    const TRIP = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    const { makeFailClosedClient } = await import("./helpers/failClosedSupabase.js");
    const rows = {
      profiles: [{ id: VIEWER, location_country: "VN", date_of_birth: "1990-01-01", account_status: "active" }],
      places: [{ id: PLACE_1, moderation_status: "visible", merged_into_place_id: null }],
      posts: [makePost({ id: "p-trip", content: "rooftop", tripId: TRIP })],
      trips: [{ id: TRIP, title: "Vietnam", visibility: "public", show_in_discovery: true, owner_id: AUTHOR_A }],
      blocks: [], user_mutes: [], user_follows: [], trip_members: [], feature_flags: [], hidden_gems: [],
    };
    const tripReadFails = (ctx: any) =>
      ctx.table === "posts" && ctx.filters.some((f: any) => f.col === "trip_id")
        ? { message: "canceling statement due to statement timeout", code: "57014" }
        : null;

    const failing = makeFailClosedClient({ rows, failOn: tripReadFails } as any);
    const viewer = await resolveViewer(failing, VIEWER, { needFollows: false });
    const bad = await searchMedia(failing, viewer, { q: "rooftop" }, Date.now());
    assert.deepEqual(bad.media.map((m) => m.id), ["p-trip"], "the search itself must still answer");
    assert.deepEqual(bad.experiences, [], "and must not invent an experience it could not resolve");
    assert.ok(
      bad.undetermined.includes("experiences"),
      "but it must say the experience list was not determined",
    );

    // CONTROL: same fixture, every read healthy — the experience resolves and
    // nothing is marked undetermined, so the marker is not unconditional.
    const healthy = makeFailClosedClient({ rows } as any);
    const viewer2 = await resolveViewer(healthy, VIEWER, { needFollows: false });
    const good = await searchMedia(healthy, viewer2, { q: "rooftop" }, Date.now());
    assert.deepEqual(good.undetermined, [], "a healthy search determines every list");
    assert.deepEqual(good.experiences.map((e) => e.id), [TRIP], "the fixture must really resolve an experience");
  });

  it("SURVIVOR M8 — a non-array payload with NO error is unknown, not empty", async () => {
    // Mutation that survived: `if (!Array.isArray(settled.data)) return []`.
    // PostgREST can answer 200 with a body this code cannot read (a single
    // object where a page was asked for, an error document shaped as JSON). No
    // `error` is set, so the old guard filed it under "no rows" — a confident
    // claim built on a payload nobody understood. It is the same unknown as a
    // failed read and must refuse alike.
    const nonArray: any = {
      from(table: string) {
        const b: any = new Proxy({}, {
          get(_t, prop: string) {
            if (prop === "then") {
              return (onF: any, onR: any) =>
                Promise.resolve(
                  table === "posts"
                    ? { data: { unexpected: "object" }, error: null, count: null }
                    : { data: [], error: null, count: null },
                ).then(onF, onR);
            }
            if (prop === "maybeSingle" || prop === "single") {
              return () => Promise.resolve({ data: null, error: null, count: null });
            }
            return () => b;
          },
        });
        return b;
      },
    };
    const viewer = await resolveViewer(nonArray, VIEWER, { needFollows: false });
    await assert.rejects(
      () => buildWorldProjection(nonArray, viewer, null, Date.now()),
      /non-array payload/i,
      "an unreadable payload shape must refuse, not be filed as an empty world",
    );
  });

  it("searchMedia REFUSES rather than reporting zero hits it never looked for", async () => {
    const { makeFailClosedClient } = await import("./helpers/failClosedSupabase.js");
    const client = makeFailClosedClient(spec(true) as any);
    const viewer = await resolveViewer(client, VIEWER, { needFollows: false });
    await assert.rejects(
      () => searchMedia(client, viewer, { q: "rooftop" }, Date.now()),
      /unavailable/i,
      "a search that could not read is not a search that found nothing",
    );
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// §38 result types EVENTS and TRIPS — census-media MD294 (§19 of that document)
// ═════════════════════════════════════════════════════════════════════════════
/**
 * MD294's falsifier: "an `events` and a `trips` array on `MediaSearchResults`,
 * each populated from the canonical event/trip surfaces through their own
 * eligibility gates … a search that finds the Beach Festival because it is
 * called Beach Festival, not because somebody photographed it."
 *
 * So the first case has NO media at all, and the rest are negative: an event or
 * trip the viewer may not see must not appear — not its id, not its title.
 */
import {
  searchCanonicalEventsAndTrips,
  withCanonicalKinds,
  canonicalTitleTerm,
} from "../services/media/MediaSearchService.js";

const EVENT_PUBLIC = "c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1";
const EVENT_PRIVATE = "c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c2c2";
const TRIP_MINE = "d1d1d1d1-d1d1-d1d1-d1d1-d1d1d1d1d1d1";
const TRIP_THEIRS = "d2d2d2d2-d2d2-d2d2-d2d2-d2d2d2d2d2d2";

function canonicalData(): Dataset {
  return baseData({
    posts: [],
    post_event_links: [],
    event_rsvps: [],
    event_roles: [],
    events: [
      { id: EVENT_PUBLIC, title: "Beach Festival", visibility: "public", host_id: AUTHOR_A, state: "published", place_id: null },
      { id: EVENT_PRIVATE, title: "Beach Festival afterparty", visibility: "invite_only", host_id: AUTHOR_B, state: "published", place_id: null },
    ],
    trips: [
      { id: TRIP_MINE, title: "Vietnam beach week", owner_id: AUTHOR_A, visibility: "members", start_date: null, end_date: null },
      { id: TRIP_THEIRS, title: "Secret beach retreat", owner_id: AUTHOR_B, visibility: "members", start_date: null, end_date: null },
    ],
    trip_members: [{ trip_id: TRIP_MINE, user_id: VIEWER, role: "member", status:"accepted" }],
  });
}

describe("MD294 — §38 finds EVENTS and TRIPS by what they are, through their own gates", () => {
  it("finds a public event BY NAME although not one photograph is attached to it", async () => {
    const sc = makeSc(canonicalData());
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const kinds = await searchCanonicalEventsAndTrips(sc, viewer, { q: "beach festival", scope: "all" }, Date.now());
    assert.deepEqual(kinds.events.map((e) => e.id), [EVENT_PUBLIC]);
    assert.equal(kinds.events[0]!.title, "Beach Festival");
    assert.equal(kinds.events[0]!.perspectiveCount, 0, "found by its name, not by a photo of it");
    assert.deepEqual(kinds.undetermined, []);
  });

  it("an event the viewer may not see is dropped WHOLE — no id and no title leave", async () => {
    const sc = makeSc(canonicalData());
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const kinds = await searchCanonicalEventsAndTrips(sc, viewer, { q: "afterparty", scope: "all" }, Date.now());
    assert.deepEqual(kinds.events, []);
    const blob = JSON.stringify(kinds);
    assert.equal(blob.includes(EVENT_PRIVATE), false);
    assert.equal(blob.toLowerCase().includes("afterparty"), false);
  });

  it("finds a trip the viewer is a MEMBER of by name; a stranger's members-only trip never appears", async () => {
    const sc = makeSc(canonicalData());
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const kinds = await searchCanonicalEventsAndTrips(sc, viewer, { q: "beach", scope: "all" }, Date.now());
    assert.deepEqual(kinds.trips.map((t) => t.id), [TRIP_MINE]);
    assert.equal(kinds.trips[0]!.kind, "trip");
    const blob = JSON.stringify(kinds);
    assert.equal(blob.includes(TRIP_THEIRS), false, "the trip gate must bind on search");
    assert.equal(blob.includes("Secret beach retreat"), false);
  });

  it("a My World (scope=me) search does not reach into the world's events and trips", async () => {
    const sc = makeSc(canonicalData());
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const kinds = await searchCanonicalEventsAndTrips(sc, viewer, { q: "beach", scope: "me" }, Date.now());
    assert.deepEqual(kinds.events, []);
    assert.deepEqual(kinds.trips, []);
  });

  it("an UNREADABLE events table is reported undetermined — never as 'no events'", async () => {
    const base = makeSc(canonicalData());
    const failing = {
      from(table: string) {
        if (table !== "events") return base.from(table);
        const b: any = {
          select: () => b, not: () => b, ilike: () => b, eq: () => b, limit: () => b,
          maybeSingle: () => Promise.resolve({ data: null, error: { message: "boom", code: "57P01" } }),
          then: (onF: any, onR: any) =>
            Promise.resolve({ data: null, error: { message: "boom", code: "57P01" } }).then(onF, onR),
        };
        return b;
      },
    } as any;
    const viewer = await resolveViewer(failing, VIEWER, { needFollows: false });
    const kinds = await searchCanonicalEventsAndTrips(failing, viewer, { q: "beach", scope: "all" }, Date.now());
    assert.deepEqual(kinds.events, []);
    assert.ok(kinds.undetermined.includes("events"), "the caller must be able to tell 'not looked at' from 'none'");
    assert.equal(kinds.undetermined.includes("trips"), false, "the trips read still answered");
  });

  it("withCanonicalKinds ADDS events/trips and their totals without touching the five media-derived lists", async () => {
    const sc = makeSc(canonicalData());
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const base = await searchMedia(sc, viewer, { q: "beach" }, Date.now());
    const kinds = await searchCanonicalEventsAndTrips(sc, viewer, { q: "beach", scope: "all" }, Date.now());
    const merged = withCanonicalKinds(base, kinds);
    assert.deepEqual(merged.media, base.media);
    assert.deepEqual(merged.experiences, base.experiences);
    assert.equal(merged.totals.events, merged.events.length);
    assert.equal(merged.totals.trips, merged.trips.length);
    assert.ok(merged.events.length + merged.trips.length > 0, "the fixture must actually produce canonical hits");
  });

  it("GET /media/search actually SENDS the canonical kinds — the wiring, checked in the router source", async () => {
    // The HTTP-level MD367 case needs a configured service client and cannot
    // reach this handler's body in an unconfigured run, so the route's use of
    // the fold is asserted structurally: inside the `/media/search` handler, the
    // terminal send must carry `withCanonicalKinds(…searchCanonicalEventsAndTrips…)`.
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(fileURLToPath(new URL("../routes/mediaWorld.ts", import.meta.url)), "utf8");
    const start = src.indexOf('"/media/search"');
    const end = src.indexOf('"/media/map"', start);
    assert.ok(start > 0 && end > start, "the search handler must be locatable in the router source");
    const handler = src.slice(start, end);
    assert.match(
      handler,
      /sendProjection\(res, "search", withCanonicalKinds\(results, await searchCanonicalEventsAndTrips\(/,
      "the search response must fold in events and trips found by name",
    );
  });

  it("a title term cannot smuggle ilike wildcards or PostgREST list syntax", () => {
    assert.equal(canonicalTitleTerm("100%_off,(x)"), "100 off x");
    assert.equal(canonicalTitleTerm("%"), null, "a bare wildcard is not a search term");
    assert.equal(canonicalTitleTerm(null), null);
  });
});

describe("MD287 · MD292 — §38 'right now' and 'from my trip' are real narrowings, and every gate still binds", () => {
  const TRIP_VN = "dddddddd-dddd-dddd-dddd-dddddddddddd";

  it("'Show festival media from my Vietnam Trip' returns ONLY that trip's matching media", async () => {
    const sc = makeSc(
      baseData({
        trips: [{id:TRIP_VN, owner_id:VIEWER, visibility:"private"}],
        posts: [
          makePost({ id: "vn-fest", content: "festival lanterns", tripId: TRIP_VN }),
          makePost({ id: "vn-beach", content: "beach day", tripId: TRIP_VN }),
          makePost({ id: "other-fest", content: "festival crowd", tripId: null }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "festival", scope: "trip", tripId: TRIP_VN }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["vn-fest"]);
    assert.ok(r.criteriaUsed.includes("tripId"));
  });

  it("a trip scope does not open a gate: a private account's post in that trip still never appears", async () => {
    const sc = makeSc(
      baseData({
        trips: [{id:TRIP_VN, owner_id:VIEWER, visibility:"private"}],
        posts: [
          makePost({ id: "vn-open", content: "festival", tripId: TRIP_VN }),
          makePost({ id: "vn-private", author_id: AUTHOR_B, content: "festival", tripId: TRIP_VN, authorIsPrivate: true }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "festival", scope: "trip", tripId: TRIP_VN }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["vn-open"]);
  });

  it("'What does An Thuong look like right now?' is the term inside the FRESH window only", async () => {
    const sc = makeSc(
      baseData({
        posts: [
          makePost({ id: "now", locationName: "An Thuong Bar", observedAt: isoAgo(5 * 60 * 1000), createdAt: isoAgo(5 * 60 * 1000) }),
          makePost({ id: "last-night", locationName: "An Thuong Bar", observedAt: isoAgo(10 * 60 * 60 * 1000), createdAt: isoAgo(10 * 60 * 60 * 1000) }),
          makePost({ id: "elsewhere-now", locationName: "My Khe Beach", observedAt: isoAgo(5 * 60 * 1000), createdAt: isoAgo(5 * 60 * 1000) }),
        ],
      }),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMedia(sc, viewer, { q: "an thuong", freshOnly: true }, Date.now());
    assert.deepEqual(r.media.map((m) => m.id), ["now"]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// census-media §24 (Lane E)
//   MD300 — every `/media/map` cluster carries ONE cover image the viewer may open.
//   MD288 — §38 "near X" is a bounded radius resolved through the canonical Map.
// ═════════════════════════════════════════════════════════════════════════════
import { beforeEach } from "node:test";
import { sendProjection } from "../routes/mediaWorld.js";
import { clearProtectedZoneCache } from "../lib/protectedZoneStore.js";
import {
  parseMediaSearchNear,
  MediaSearchNearUnavailableError,
  NEAR_RADIUS_MAX_M,
  NEAR_RADIUS_MIN_M,
  type MediaSearchNear,
} from "../services/media/MediaSearchService.js";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";

const uid = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TRIP_T = "f0000000-0000-4000-8000-000000000001";
const PLACE_2 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const PLACE_3 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000003";

/** makeSc, with the reads `fails` names answering a PostgREST error instead of rows. */
function makeScFailing(data: Dataset, fails: (table: string, columns: string) => boolean) {
  const base = makeSc(data);
  return {
    from(table: string) {
      const b = base.from(table);
      let columns = "";
      const select = b.select;
      b.select = (cols?: string) => {
        columns = String(cols ?? "");
        select.call(b);
        return b;
      };
      const then = b.then;
      b.then = (onF: any, onR: any) =>
        fails(table, columns)
          ? Promise.resolve({ data: null, error: { message: "simulated read failure" } }).then(onF, onR)
          : then.call(b, onF, onR);
      return b;
    },
  } as any;
}

/** A post whose only media is a video — with, or without, its server-derived poster. */
function videoPost(o: PostOverrides & { poster: boolean }): any {
  const row = makePost({ ...o, mediaType: "video" });
  row.post_media[0].public_url = `https://cdn.example/${row.id}.mp4`;
  row.post_media[0].thumbnail_url = o.poster ? `https://cdn.example/${row.id}.mp4.poster.jpg` : null;
  return row;
}

/** A response double for `sendProjection` (json / status / setHeader). */
function fakeRes() {
  const r: any = { statusCode: 200, body: undefined };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (v: unknown) => { r.body = v; return r; };
  r.setHeader = () => r;
  return r;
}

describe("MD300 — each /media/map cluster carries ONE cover image the viewer may open", () => {
  const clustersOf = async (sc: any) => {
    const viewer = await resolveViewer(sc, VIEWER);
    const m = await buildMediaMapProjection(sc, viewer, "Da Nang", Date.now());
    return { m, byPlace: new Map(m.clusters.map((c) => [c.placeId, c])) };
  };

  it("a cluster's cover is one of its OWN items — slim, in an array, with no coordinates", async () => {
    const { m, byPlace } = await clustersOf(makeSc(baseData({ posts: [
      makePost({ id: uid(1), placeId: PLACE_1, createdAt: isoAgo(5 * 60_000) }),
      makePost({ id: uid(2), placeId: PLACE_1, createdAt: isoAgo(50 * 60_000) }),
      makePost({ id: uid(3), placeId: PLACE_2, locationName: "My Khe Beach" }),
    ] })));
    const c1 = byPlace.get(PLACE_1)!;
    assert.ok(Array.isArray(c1.coverMedia), "an ARRAY, so the router's directional filter can prune it");
    assert.equal(c1.coverMedia.length, 1, "ONE image per cluster");
    assert.ok([uid(1), uid(2)].includes(c1.coverMedia[0]!.id), "the cover is one of this cluster's items");
    assert.deepEqual(byPlace.get(PLACE_2)!.coverMedia.map((x) => x.id), [uid(3)], "never another cluster's item");
    assert.equal(c1.perspectiveCount, 2, "the counts are unchanged");
    assert.deepEqual(
      Object.keys(c1.coverMedia[0]!).sort(),
      ["capturedAt", "freshness", "height", "id", "mediaType", "thumbnailUrl", "url", "width"],
      "slim: no contributor, no place labels, no provenance",
    );
    assert.match(c1.coverMedia[0]!.url, /^https:\/\/cdn\.example\/c0000000/);
    assert.equal(isLocationSafe(m), true, "no coordinate anywhere in the map projection");
  });

  it("a video is a cover ONLY through its server-derived poster — the video file is never a thumbnail", async () => {
    const { byPlace } = await clustersOf(makeSc(baseData({ posts: [
      videoPost({ id: uid(11), placeId: PLACE_2, poster: false }),
      videoPost({ id: uid(12), placeId: PLACE_3, poster: true }),
    ] })));
    assert.equal(byPlace.get(PLACE_2)?.perspectiveCount, 1, "the posterless video is still counted");
    assert.deepEqual(byPlace.get(PLACE_2)!.coverMedia, [], "no poster ⇒ no cover, never the .mp4");
    const c3 = byPlace.get(PLACE_3)!.coverMedia;
    assert.equal(c3.length, 1);
    assert.equal(c3[0]!.mediaType, "video");
    assert.match(String(c3[0]!.thumbnailUrl), /\.mp4\.poster\.jpg$/);
  });

  it("an item a gate withholds is never a cover: a private ACCOUNT's post, though it is the newer one", async () => {
    const { m, byPlace } = await clustersOf(makeSc(baseData({ posts: [
      makePost({ id: uid(21), author_id: AUTHOR_B, placeId: PLACE_1, authorIsPrivate: true, createdAt: isoAgo(60_000) }),
      makePost({ id: uid(22), author_id: AUTHOR_A, placeId: PLACE_1, createdAt: isoAgo(90 * 60_000) }),
    ] })));
    assert.deepEqual(byPlace.get(PLACE_1)!.coverMedia.map((x) => x.id), [uid(22)]);
    assert.equal(JSON.stringify(m).includes(uid(21)), false, "the withheld item is nowhere in the projection");
  });

  const hideMeFrom = {
    id: "ov-1", user_id: AUTHOR_B, target_user_id: VIEWER, context_type: "trip",
    context_id: TRIP_T, direction: "hide_me_from", hidden: true,
  };
  const crewPosts = () => [
    makePost({ id: uid(31), author_id: AUTHOR_B, placeId: PLACE_1, tripId: TRIP_T, createdAt: isoAgo(60_000) }),
    makePost({ id: uid(32), author_id: AUTHOR_A, placeId: PLACE_1, createdAt: isoAgo(90 * 60_000) }),
  ];

  it("CONTROL: with no override, the crew member's higher-ranked item IS the cover", async () => {
    const { byPlace } = await clustersOf(makeSc(baseData({ posts: crewPosts() })));
    assert.deepEqual(byPlace.get(PLACE_1)!.coverMedia.map((x) => x.id), [uid(31)]);
  });

  it("a crew member who hid themselves from this viewer in that trip is never the cover — the next item is", async () => {
    const { byPlace } = await clustersOf(
      makeSc(baseData({ posts: crewPosts(), circle_member_visibility_overrides: [hideMeFrom] })),
    );
    assert.deepEqual(
      byPlace.get(PLACE_1)!.coverMedia.map((x) => x.id),
      [uid(32)],
      "chosen AFTER the directional filter, so the cluster keeps an image it may show",
    );
  });

  it("…and after the router's own boundary filter the served cover is still the permitted item", async () => {
    const sc = makeSc(baseData({ posts: crewPosts(), circle_member_visibility_overrides: [hideMeFrom] }));
    const viewer = await resolveViewer(sc, VIEWER);
    const m = await buildMediaMapProjection(sc, viewer, "Da Nang", Date.now());
    const res = fakeRes();
    await sendProjection(res, "map", m, { sc, viewerId: VIEWER });
    const served = (res.body as any).clusters.find((c: any) => c.placeId === PLACE_1);
    assert.deepEqual(served.coverMedia.map((x: any) => x.id), [uid(32)]);
    assert.equal(JSON.stringify(res.body).includes(uid(31)), false, "the hidden item's id is nowhere in the body");
  });

  it("the boundary is a SECOND line: a hidden cover that reached it inside the array is pruned there", async () => {
    const sc = makeSc(baseData({ posts: crewPosts(), circle_member_visibility_overrides: [hideMeFrom] }));
    const res = fakeRes();
    await sendProjection(res, "map", {
      generatedAt: new Date().toISOString(),
      clusters: [{
        placeId: PLACE_1, label: "An Thuong Bar", perspectiveCount: 1, freshness: "fresh",
        coverMedia: [{ id: uid(31), mediaType: "image", url: "https://cdn.example/x.jpg", thumbnailUrl: null, width: 1, height: 1, capturedAt: isoAgo(60_000), freshness: "fresh" }],
      }],
      totalPerspectives: 1,
    }, { sc, viewerId: VIEWER });
    assert.deepEqual((res.body as any).clusters[0].coverMedia, []);
  });

  it("a directional read that cannot be completed refuses the page — neither its counts nor its covers can be decided", async () => {
    // CHANGED at integration (census-media §28.1). Lane E wrote this case when
    // the counts were taken before the directional filter, so "serve the counts,
    // drop the covers" was the fail-closed choice for IMAGES. Once the counts
    // are taken from what the viewer may see, a page whose visibility cannot be
    // decided has no counts that can be served either: it is refused (503),
    // exactly as an unreadable candidate read is. No image and no number leaks.
    const sc = makeScFailing(
      baseData({ posts: crewPosts() }),
      (table, cols) => table === "posts" && cols === "id, author_id, trip_id",
    );
    await assert.rejects(clustersOf(sc), (e: any) => e?.name === "MediaCandidatesUnavailableError" && e?.input === "visibility");
  });
});

// ── MD288 ─────────────────────────────────────────────────────────────────────

const C = { lat: 16.06, lng: 108.22 };
const P_CENTER = "bbbbbbbb-0000-4000-8000-000000000001"; // at C
const P_NEAR = "bbbbbbbb-0000-4000-8000-000000000002"; // ~500 m north of C
const P_FAR = "bbbbbbbb-0000-4000-8000-000000000003"; // ~8 km north of C
const P_SHELTER = "bbbbbbbb-0000-4000-8000-000000000004"; // ~220 m north, inside a suppress zone

function placeRow(id: string, lat: number, lng: number, over: Record<string, unknown> = {}) {
  return {
    id, name: `Place ${id.slice(-1)}`, primary_category: "beach", city: "Da Nang", neighborhood: null,
    country_code: "VN", latitude: lat, longitude: lng, status: "active", merged_into_place_id: null, ...over,
  };
}
const PLACES = [
  placeRow(P_CENTER, C.lat, C.lng),
  placeRow(P_NEAR, C.lat + 0.0045, C.lng),
  placeRow(P_FAR, C.lat + 0.072, C.lng),
  placeRow(P_SHELTER, C.lat + 0.002, C.lng),
];
function zone(id: string, action: "suppress" | "coarsen", lat: number, lng: number, radius: number) {
  return {
    id, category: "policy_defined", action, privacy_floor: action === "coarsen" ? "approximate" : null,
    shape: "circle", center_lat: lat, center_lng: lng, radius_meters: radius, ring: null,
    jurisdiction: null, policy_ref: null, active: true,
  };
}
const beachPosts = () => [
  makePost({ id: uid(41), placeId: P_CENTER, content: "beach at the centre" }),
  makePost({ id: uid(42), placeId: P_NEAR, content: "beach just up the road" }),
  makePost({ id: uid(43), placeId: P_FAR, content: "beach across the bay" }),
];
const nearPoint = (radiusM = 1000): MediaSearchNear => ({ center: "point", lat: C.lat, lng: C.lng, radiusM });

describe("MD288 — parseMediaSearchNear: one center and a bounded radius, or the request is refused", () => {
  it("no near parameter is not a criterion", () => {
    assert.deepEqual(parseMediaSearchNear({ q: "beach" }), { ok: true, near: null });
  });

  it("accepts a canonical place center, or a point, each with a radius", () => {
    assert.deepEqual(parseMediaSearchNear({ nearPlaceId: P_CENTER, radiusM: "1500" }), {
      ok: true, near: { center: "place", placeId: P_CENTER, radiusM: 1500 },
    });
    assert.deepEqual(parseMediaSearchNear({ nearLat: "16.06", nearLng: "108.22", radiusM: "800" }), {
      ok: true, near: { center: "point", lat: 16.06, lng: 108.22, radiusM: 800 },
    });
  });

  it("refuses — never clamps, never guesses — a radius past either bound, a half center, two centers, or none", () => {
    const bad: Record<string, unknown>[] = [
      { nearPlaceId: P_CENTER, radiusM: String(NEAR_RADIUS_MAX_M + 1) },
      { nearPlaceId: P_CENTER, radiusM: String(NEAR_RADIUS_MIN_M - 1) },
      { nearPlaceId: P_CENTER, radiusM: "1000.5" },
      { nearPlaceId: P_CENTER },
      { radiusM: "1000" },
      { nearLat: "16.06", radiusM: "1000" },
      { nearPlaceId: P_CENTER, nearLat: "16.06", nearLng: "108.22", radiusM: "1000" },
      { nearPlaceId: "not-a-uuid", radiusM: "1000" },
      { nearLat: "91", nearLng: "108.22", radiusM: "1000" },
      { nearLat: ["16.06", "16.07"], nearLng: "108.22", radiusM: "1000" },
    ];
    for (const q of bad) assert.equal(parseMediaSearchNear(q).ok, false, JSON.stringify(q));
  });
});

describe("MD288 — §38 'near X' is a radius resolved through the canonical Map's own place contract", () => {
  beforeEach(() => clearProtectedZoneCache());
  const run = async (data: Dataset, near: MediaSearchNear | null, q = "beach") => {
    const sc = makeSc(baseData(data));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    return searchMedia(sc, viewer, { q, near }, Date.now());
  };

  it("CONTROL: without 'near', the term alone finds all three beaches", async () => {
    const r = await run({ posts: beachPosts(), places: PLACES, protected_zones: [] }, null);
    assert.deepEqual(r.media.map((m) => m.id).sort(), [uid(41), uid(42), uid(43)]);
    assert.equal(r.near, null);
  });

  it("a point and a radius keep only media whose place the Map positions inside it — and say so without a coordinate", async () => {
    const r = await run({ posts: beachPosts(), places: PLACES, protected_zones: [] }, nearPoint(1000));
    assert.deepEqual(r.media.map((m) => m.id).sort(), [uid(41), uid(42)]);
    assert.deepEqual(r.places.map((p) => p.placeId).sort(), [P_CENTER, P_NEAR].sort(), "roll-ups follow the radius");
    assert.ok(r.criteriaUsed.includes("near"));
    assert.deepEqual(r.near, { center: "point", radiusM: 1000, refusal: null });
    assert.equal(isLocationSafe(r), true);
    assert.equal(JSON.stringify(r).includes("108.22"), false, "the center point is never echoed");
  });

  it("a canonical place as the center resolves through the same contract", async () => {
    const r = await run(
      { posts: beachPosts(), places: PLACES, protected_zones: [] },
      { center: "place", placeId: P_CENTER, radiusM: 1000 },
    );
    assert.deepEqual(r.media.map((m) => m.id).sort(), [uid(41), uid(42)]);
    assert.deepEqual(r.near, { center: "place", radiusM: 1000, refusal: null });
  });

  it("§24: a place inside a SUPPRESS zone has no position, so it is never near anything (control: no zone, it is)", async () => {
    const posts = [makePost({ id: uid(51), placeId: P_SHELTER, content: "beach by the shelter" })];
    const open = await run({ posts, places: PLACES, protected_zones: [] }, nearPoint(1000));
    assert.deepEqual(open.media.map((m) => m.id), [uid(51)], "control");
    clearProtectedZoneCache();
    const shut = await run(
      { posts, places: PLACES, protected_zones: [zone("z-s", "suppress", C.lat + 0.002, C.lng, 60)] },
      nearPoint(1000),
    );
    assert.deepEqual(shut.media, []);
    assert.deepEqual(shut.places, []);
  });

  it("§24: a place inside a COARSEN zone sits at the zone's anchor, where the Map would draw it (control: no zone)", async () => {
    // P_NEAR is ~500 m from C; the zone covering it is anchored ~3 km from C.
    const posts = [makePost({ id: uid(52), placeId: P_NEAR, content: "beach up the road" })];
    const open = await run({ posts, places: PLACES, protected_zones: [] }, nearPoint(1000));
    assert.deepEqual(open.media.map((m) => m.id), [uid(52)], "control: its true position is inside");
    clearProtectedZoneCache();
    const coarse = await run(
      { posts, places: PLACES, protected_zones: [zone("z-c", "coarsen", C.lat + 0.027, C.lng, 3500)] },
      nearPoint(1000),
    );
    assert.deepEqual(coarse.media, [], "distance is taken from the anchor the Map publishes, not the row");
  });

  it("a place the viewer may not be told about is never a radius result — a protected Hidden Gem's place (control: no gem)", async () => {
    const posts = [makePost({ id: uid(53), placeId: P_NEAR, content: "beach at the cove" })];
    const gem = {
      id: "gem-1", canonical_place_id: P_NEAR, visibility: "public", sensitivity_level: "protected", status: "active",
      latitude: C.lat + 0.0045, longitude: C.lng, approx_latitude: null, approx_longitude: null,
      name: "Secret cove", submitted_by: AUTHOR_B, city: "Da Nang",
    };
    const open = await run({ posts, places: PLACES, protected_zones: [] }, nearPoint(1000));
    assert.deepEqual(open.media.map((m) => m.id), [uid(53)], "control");
    const hidden = await run({ posts, places: PLACES, protected_zones: [], hidden_gems: [gem] }, nearPoint(1000));
    assert.deepEqual(hidden.media, [], "the gem's ceiling withheld the place id, so the radius cannot name it");
    assert.equal(JSON.stringify(hidden).includes(P_NEAR), false);
  });

  it("a center the Map would not place is an EMPTY answer that says so — not an unfiltered one", async () => {
    const suppressed = await run(
      { posts: beachPosts(), places: PLACES, protected_zones: [zone("z-c0", "suppress", C.lat, C.lng, 60)] },
      { center: "place", placeId: P_CENTER, radiusM: 5000 },
    );
    assert.deepEqual(suppressed.media, []);
    assert.deepEqual(suppressed.near, { center: "place", radiusM: 5000, refusal: "center_unpositioned" });
    clearProtectedZoneCache();
    const unknown = await run(
      { posts: beachPosts(), places: PLACES, protected_zones: [] },
      { center: "place", placeId: "bbbbbbbb-0000-4000-8000-0000000000ff", radiusM: 5000 },
    );
    assert.deepEqual(unknown.media, []);
    assert.equal(unknown.near?.refusal, "center_unpositioned");
  });

  it("an unreadable §24 policy REFUSES (503), never answers as if there were no protected places", async () => {
    const sc = makeScFailing(
      baseData({ posts: beachPosts(), places: PLACES, protected_zones: [] }),
      (table) => table === "protected_zones",
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    await assert.rejects(
      searchMedia(sc, viewer, { q: "beach", near: nearPoint(1000) }, Date.now()),
      (e: unknown) => e instanceof MediaSearchNearUnavailableError && e.status === 503 && e.input === "protected_zones",
    );
  });

  it("an unreadable place read REFUSES (503), never answers 'nothing near'", async () => {
    const sc = makeScFailing(
      baseData({ posts: beachPosts(), places: PLACES, protected_zones: [] }),
      (table, cols) => table === "places" && cols.includes("latitude"),
    );
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    await assert.rejects(
      searchMedia(sc, viewer, { q: "beach", near: nearPoint(1000) }, Date.now()),
      (e: unknown) => e instanceof MediaSearchNearUnavailableError && e.input === "places",
    );
  });

  it("an event found BY NAME is near only through a place of its own inside the radius (control: no near)", async () => {
    const data = baseData({
      events: [{ id: EVENT_1, title: "Beach Festival", visibility: "public", host_id: AUTHOR_A, place_id: "not-a-uuid" }],
      post_event_links: [{ post_id: uid(61), event_id: EVENT_1 }],
      posts: [makePost({ id: uid(61), placeId: P_FAR, content: "festival" })],
      places: PLACES,
      protected_zones: [],
    });
    const sc = makeSc(data);
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const all = await searchCanonicalEventsAndTrips(sc, viewer, { q: "festival", scope: "all" }, Date.now());
    assert.deepEqual(all.events.map((e) => e.id), [EVENT_1], "control");
    const near = await searchCanonicalEventsAndTrips(
      sc, viewer, { q: "festival", scope: "all", near: nearPoint(1000) }, Date.now(),
    );
    assert.deepEqual(near.events, [], "its only place is ~8 km away");
  });
});

describe("MD288 · MD300 — over HTTP", () => {
  const serve = async (data: Dataset) => {
    const express = (await import("express")).default;
    const { createServer } = await import("node:http");
    const { default: mediaWorldRouter } = await import("../routes/mediaWorld.js");
    const client = makeSc(baseData(data));
    client.auth = {
      getUser: async (t: string) =>
        t === "tok" ? { data: { user: { id: VIEWER } }, error: null } : { data: { user: null }, error: { message: "bad" } },
    };
    _setTestClient(client, true);
    const app = express();
    app.use((req: any, _res: any, next: any) => { req.log = { info() {}, error() {}, warn() {}, debug() {} }; next(); });
    app.use("/api", mediaWorldRouter);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    const get = async (path: string) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: "Bearer tok" } });
      return { status: r.status, text: await r.text() };
    };
    const close = () => {
      server.close();
      _clearTestClient();
      _setTestServiceClient(null);
    };
    return { get, close };
  };
  beforeEach(() => clearProtectedZoneCache());

  it("GET /media/search refuses a radius past the bound with 400, and answers a bounded one", async () => {
    const { get, close } = await serve({ posts: beachPosts(), places: PLACES, protected_zones: [] });
    try {
      const wide = await get(`/api/media/search?q=beach&nearLat=16.06&nearLng=108.22&radiusM=${NEAR_RADIUS_MAX_M + 1}`);
      assert.equal(wide.status, 400);
      assert.equal(JSON.parse(wide.text).error, "invalid_payload");
      const ok = await get("/api/media/search?q=beach&nearLat=16.06&nearLng=108.22&radiusM=1000");
      assert.equal(ok.status, 200);
      const body = JSON.parse(ok.text);
      assert.deepEqual(body.media.map((m: any) => m.id).sort(), [uid(41), uid(42)]);
      assert.deepEqual(body.near, { center: "point", radiusM: 1000, refusal: null });
      assert.equal(ok.text.includes("108.22"), false, "the center never comes back");
    } finally {
      close();
    }
  });

  it("GET /media/map serves each cluster's cover, and not a hidden crew member's", async () => {
    const { get, close } = await serve({
      posts: [
        makePost({ id: uid(71), author_id: AUTHOR_B, placeId: PLACE_1, tripId: TRIP_T, createdAt: isoAgo(60_000) }),
        makePost({ id: uid(72), author_id: AUTHOR_A, placeId: PLACE_1, createdAt: isoAgo(90 * 60_000) }),
      ],
      circle_member_visibility_overrides: [{
        id: "ov-2", user_id: AUTHOR_B, target_user_id: VIEWER, context_type: "trip",
        context_id: TRIP_T, direction: "hide_me_from", hidden: true,
      }],
    });
    try {
      const r = await get("/api/media/map?city=Da%20Nang");
      assert.equal(r.status, 200);
      const cluster = JSON.parse(r.text).clusters.find((c: any) => c.placeId === PLACE_1);
      assert.deepEqual(cluster.coverMedia.map((x: any) => x.id), [uid(72)]);
      assert.equal(r.text.includes(uid(71)), false);
    } finally {
      close();
    }
  });
});

// ── census-media §28.5: the "near" place read names exactly the Map's columns ──
// MediaSearchService writes the select list as a LITERAL so that
// check:write-path-columns can verify it against the live schema (an imported
// identifier is a blind spot to that check). This pins the literal to
// mapProjectPlace's PLACE_SELECT_COLUMNS, so the two cannot drift: projectPlace
// reads what that constant names.
describe("census-media §28.5 — the near-search place read is the Map's PLACE_SELECT_COLUMNS, as a literal", () => {
  it("the literal in MediaSearchService equals PLACE_SELECT_COLUMNS", async () => {
    const { readFileSync } = await import("node:fs");
    const { PLACE_SELECT_COLUMNS: cols } = await import("../lib/mapProjectPlace.js");
    const src = readFileSync(new URL("../services/media/MediaSearchService.ts", import.meta.url), "utf8");
    const m = src.match(/\.from\("places"\)\s*\.select\("([^"]+)"\)/);
    assert.ok(m, "the places read must pass a string literal to .select");
    const norm = (s: string) => s.split(",").map((c) => c.trim()).join(",");
    assert.equal(norm(m![1]!), norm(cols));
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// census-media §37 — §38's two VISUAL queries through the vision seam
// (MD289 "looks social", MD293 "look like this", MD63's candidate stage).
// The provider is a TEST DOUBLE throughout: these prove the seam refuses by
// name, validates what a provider says, and re-gates every proposal — not that
// any vendor can see anything.
// ═════════════════════════════════════════════════════════════════════════════
import {
  searchMediaVisual,
  parseMediaSearchVisual,
} from "../services/media/MediaSearchService.js";
import type { MediaVisionProvider, CrowdLevel } from "../lib/media/vendors/mediaVisionProvider.js";

function fakeVision(
  levels: Record<string, [CrowdLevel, number]>,
  similar: Array<[string, number]>,
  calls: string[],
  extraSignals: unknown[] = [],
): MediaVisionProvider {
  return {
    name: "fake-vision",
    capabilities: { sceneSignals: true, similarMedia: true, ingest: false },
    async sceneSignals({ items }) {
      calls.push(`scene:${items.map((i) => i.mediaId).sort().join(",")}`);
      return {
        ok: true,
        value: [
          ...items.filter((i) => levels[i.mediaId]).map((i) => ({ mediaId: i.mediaId, kind: "crowd_level" as const, value: levels[i.mediaId]![0], confidence: levels[i.mediaId]![1] })),
          ...(extraSignals as any[]),
        ],
      };
    },
    async similarMedia({ seed }) {
      calls.push(`similar:${seed.mediaId}`);
      return { ok: true, value: similar.map(([mediaId, score]) => ({ mediaId, score })) };
    },
    async ingest() { return { ok: false, reason: "unsupported" }; },
  };
}
const stageOn = async () => true;
const stageOff = async () => false;

describe("MD289 — 'Nightlife that looks social tonight': the criterion is applied or refused BY NAME, never dropped", () => {
  const nightlife = () => [
    makePost({ id: uid(81), category: "nightlife", observedAt: isoAgo(5 * 60_000), createdAt: isoAgo(5 * 60_000) }),
    makePost({ id: uid(82), category: "nightlife", observedAt: isoAgo(5 * 60_000), createdAt: isoAgo(5 * 60_000) }),
    makePost({ id: uid(83), category: "nightlife", observedAt: isoAgo(5 * 60_000), createdAt: isoAgo(5 * 60_000) }),
  ];

  it("no visual criterion → exactly searchMedia, `visual: null`", async () => {
    const sc = makeSc(baseData({ posts: nightlife() }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMediaVisual(sc, viewer, { category: "nightlife", freshOnly: true }, Date.now(), { stageEnabled: stageOff });
    assert.equal(r.visual, null);
    assert.equal(r.media.length, 3);
  });

  it("stage OFF (the seed): an EMPTY answer naming `stage_off` — not 'all nightlife tonight' — and the provider is never asked", async () => {
    const sc = makeSc(baseData({ posts: nightlife() }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const calls: string[] = [];
    const r = await searchMediaVisual(sc, viewer, { category: "nightlife", freshOnly: true, looksSocial: true }, Date.now(), {
      stageEnabled: stageOff, provider: fakeVision({}, [], calls),
    });
    assert.deepEqual(r.visual, { criteria: ["looksSocial"], state: "stage_off", provider: null });
    assert.deepEqual(r.media, []);
    assert.deepEqual(r.criteriaUsed, ["category", "freshOnly", "looksSocial"]);
    assert.deepEqual(calls, []);
  });

  it("stage ON with no provider configured: `no_provider`, empty", async () => {
    const sc = makeSc(baseData({ posts: nightlife() }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const r = await searchMediaVisual(sc, viewer, { category: "nightlife", looksSocial: true }, Date.now(), { stageEnabled: stageOn });
    assert.equal(r.visual?.state, "no_provider");
    assert.deepEqual(r.media, []);
  });

  it("stage ON with a provider: keeps only what looks social at the owner's threshold; an injected id is ignored", async () => {
    const sc = makeSc(baseData({ posts: nightlife() }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const calls: string[] = [];
    const provider = fakeVision(
      { [uid(81)]: ["social", 0.9], [uid(82)]: ["quiet", 0.95], [uid(83)]: ["busy", 0.4] },
      [],
      calls,
      [{ mediaId: uid(99), kind: "crowd_level", value: "social", confidence: 0.99 }],
    );
    const r = await searchMediaVisual(sc, viewer, { category: "nightlife", freshOnly: true, looksSocial: true }, Date.now(), { stageEnabled: stageOn, provider });
    assert.equal(r.visual?.state, "answered");
    assert.deepEqual(r.media.map((m) => m.id), [uid(81)]);
    assert.equal(r.totals.media, 1);
    assert.deepEqual(r.people.map((p) => p.perspectiveCount), [1], "roll-ups are recomputed from what was kept");
    assert.equal(JSON.stringify(r).includes(uid(99)), false);
  });

  it("'looks social' alone narrows nothing — EMPTY MEANS EMPTY, and the provider is never asked", async () => {
    const sc = makeSc(baseData({ posts: nightlife() }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const calls: string[] = [];
    const r = await searchMediaVisual(sc, viewer, { looksSocial: true }, Date.now(), { stageEnabled: stageOn, provider: fakeVision({}, [], calls) });
    assert.equal(r.visual?.state, "nothing_to_narrow");
    assert.deepEqual(r.media, []);
    assert.deepEqual(calls, []);
  });

  it("a provider that throws is `provider_failed` and returns nothing", async () => {
    const sc = makeSc(baseData({ posts: nightlife() }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const provider = fakeVision({}, [], []);
    provider.sceneSignals = async () => { throw new Error("vendor down"); };
    const r = await searchMediaVisual(sc, viewer, { category: "nightlife", looksSocial: true }, Date.now(), { stageEnabled: stageOn, provider });
    assert.equal(r.visual?.state, "provider_failed");
    assert.deepEqual(r.media, []);
  });
});

describe("MD293 — 'Find places that look like this': the seed is gated, the index only PROPOSES", () => {
  const SEED = uid(90);

  it("a seed the viewer cannot see never reaches the index (`seed_not_visible`)", async () => {
    const sc = makeSc(baseData({
      posts: [makePost({ id: SEED, author_id: AUTHOR_B })],
      blocks: [{ blocker_id: VIEWER, blocked_id: AUTHOR_B }],
    }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const calls: string[] = [];
    const r = await searchMediaVisual(sc, viewer, { lookLike: SEED }, Date.now(), { stageEnabled: stageOn, provider: fakeVision({}, [[uid(91), 0.9]], calls) });
    assert.equal(r.visual?.state, "seed_not_visible");
    assert.deepEqual(calls, [], "the index must not be an oracle for media the viewer cannot see");
    assert.deepEqual(r.media, []);
  });

  it("every proposal goes back through the gate: a blocked author's and a private account's media are dropped; order is the index's", async () => {
    const sc = makeSc(baseData({
      posts: [
        makePost({ id: SEED }),
        makePost({ id: uid(91), placeId: PLACE_1 }),
        makePost({ id: uid(92), placeId: GEM_PLACE }),
        makePost({ id: uid(93), author_id: AUTHOR_B }),
        makePost({ id: uid(94), author_id: "44444444-4444-4444-4444-444444444444", authorIsPrivate: true }),
      ],
      blocks: [{ blocker_id: VIEWER, blocked_id: AUTHOR_B }],
    }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const calls: string[] = [];
    const provider = fakeVision({}, [[uid(93), 0.99], [uid(92), 0.9], [uid(94), 0.85], [uid(91), 0.5], [SEED, 1]], calls);
    const r = await searchMediaVisual(sc, viewer, { lookLike: SEED }, Date.now(), { stageEnabled: stageOn, provider });
    assert.deepEqual(calls, [`similar:${SEED}`]);
    assert.equal(r.visual?.state, "answered");
    assert.deepEqual(r.media.map((m) => m.id), [uid(92), uid(91)], "the gate decides; the index only orders");
    assert.deepEqual(r.places.map((p) => p.placeId).sort(), [GEM_PLACE, PLACE_1].sort());
    assert.equal(r.unsupported.some((u) => u.startsWith("visual similarity")), false, "answered — so no longer listed as unsupported");
  });

  it("both criteria at once apply both: 'look like this' AND 'looks social'", async () => {
    const sc = makeSc(baseData({ posts: [makePost({ id: SEED }), makePost({ id: uid(91) }), makePost({ id: uid(92) })] }));
    const viewer = await resolveViewer(sc, VIEWER, { needFollows: false });
    const provider = fakeVision({ [uid(91)]: ["quiet", 0.9], [uid(92)]: ["social", 0.9] }, [[uid(91), 0.9], [uid(92), 0.8]], []);
    const r = await searchMediaVisual(sc, viewer, { lookLike: SEED, looksSocial: true }, Date.now(), { stageEnabled: stageOn, provider });
    assert.deepEqual(r.media.map((m) => m.id), [uid(92)]);
    assert.deepEqual(r.visual?.criteria, ["looksSocial", "lookLike"]);
  });

  it("parseMediaSearchVisual: a present lookLike that is not a media id is a 400, not an ignored field", () => {
    assert.deepEqual(parseMediaSearchVisual({ looksSocial: "true" }), { ok: true, visual: { looksSocial: true, lookLike: null } });
    assert.equal(parseMediaSearchVisual({ lookLike: "../../etc" }).ok, false);
    assert.deepEqual(parseMediaSearchVisual({ lookLike: SEED.toUpperCase() }), { ok: true, visual: { looksSocial: false, lookLike: SEED } });
  });
});

describe("MD289 · MD293 — over HTTP: GET /media/search refuses a visual criterion by name while the stage is off", () => {
  const serveVisual = async (data: Dataset) => {
    const express = (await import("express")).default;
    const { createServer } = await import("node:http");
    const { default: mediaWorldRouter } = await import("../routes/mediaWorld.js");
    const client = makeSc(data);
    client.auth = { getUser: async () => ({ data: { user: { id: VIEWER } }, error: null }) };
    _setTestClient(client, true);
    const app = express();
    app.use((req: any, _res: any, next: any) => { req.log = { info() {}, error() {}, warn() {}, debug() {} }; next(); });
    app.use("/api", mediaWorldRouter);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    const get = async (p: string) => {
      const r = await fetch(`http://127.0.0.1:${port}${p}`, { headers: { Authorization: "Bearer tok" } });
      return { status: r.status, body: await r.json() as any };
    };
    const close = () => { server.close(); _clearTestClient(); _setTestServiceClient(null); };
    return { get, close };
  };

  it("an event found BY NAME is not served beside a refused visual criterion — a name cannot satisfy 'looks social'", async () => {
    const { get, close } = await serveVisual({ ...canonicalData(), posts: [makePost({ id: uid(85), content: "beach festival" })] });
    try {
      const control = await get("/api/media/search?q=beach%20festival");
      assert.deepEqual(control.body.events.map((e: any) => e.id), [EVENT_PUBLIC], "control: the event IS found by name");
      const social = await get("/api/media/search?q=beach%20festival&looksSocial=true");
      assert.equal(social.body.visual.state, "stage_off");
      assert.deepEqual(social.body.events, []);
      assert.deepEqual(social.body.media, []);
    } finally {
      close();
    }
  });

  it("with the seeded flag off, looksSocial answers stage_off and an empty list (control: without it, the nightlife is there)", async () => {
    const { get, close } = await serveVisual(baseData({ posts: [makePost({ id: uid(81), category: "nightlife", observedAt: isoAgo(60_000), createdAt: isoAgo(60_000) })] }));
    try {
      const control = await get("/api/media/search?category=nightlife&freshOnly=true");
      assert.equal(control.status, 200);
      assert.deepEqual(control.body.media.map((m: any) => m.id), [uid(81)]);
      assert.equal(control.body.visual, null);
      const social = await get("/api/media/search?category=nightlife&freshOnly=true&looksSocial=true");
      assert.equal(social.status, 200);
      assert.deepEqual(social.body.visual, { criteria: ["looksSocial"], state: "stage_off", provider: null });
      assert.deepEqual(social.body.media, []);
      const bad = await get("/api/media/search?lookLike=not-an-id");
      assert.equal(bad.status, 400);
    } finally {
      close();
    }
  });
});

describe("GET /media/me: the Archived shelf", () => {
  // POST /posts/:postId/archive writes `hidden`; the database has no post status "archived".
  const mine = (id: string, status: string) => makePost({ author_id: VIEWER, id, status });
  const decision = (id: string, action_type: string, created_at: string) =>
    ({ target_user_id: VIEWER, action_type, created_at, metadata: { target_type: "post", target_id: id }, "metadata->>target_type": "post", "metadata->>target_id": id });
  const world = (over: Dataset = {}) => baseData({
    posts: [mine("shown", "active"), mine("put away", "hidden"), mine("gone", "deleted"), makePost({ author_id: AUTHOR_A, id: "theirs", status: "hidden" })],
    ...over,
  });
  const shelves = async (sc: any) => {
    const me = await buildMyWorldProjection(sc, await resolveViewer(sc, VIEWER), Date.now());
    const ids = (key: string) => me.buckets.find((b) => b.key === key)!.media.map((m) => m.id);
    return { all: ids("all"), archived: ids("archived"), count: me.buckets.find((b) => b.key === "archived")!.count };
  };

  it("shows what its owner archived, and no other shelf does", async () => {
    assert.deepEqual(await shelves(makeSc(world())), { all: ["shown"], archived: ["put away"], count: 1 });
  });

  it("shows it as well when the ids of the library come from the catalog, which names active posts only", async () => {
    const sc = makeSc(world({ feature_flags: [{ flag: "roam_v2_for_you_enabled", enabled: true }] })), rpc = sc.rpc;
    sc.rpc = (name: string, args: any) => (name === "roam_library_ids" ? Promise.resolve({ data: ["shown"], error: null }) : rpc(name, args));
    assert.deepEqual(await shelves(sc), { all: ["shown"], archived: ["put away"], count: 1 });
  });

  it("a post that a moderator hid was not archived; one that a moderator let out again and its owner archived was", async () => {
    const moderation_actions = [ // the newest first
      decision("put away", "content_approved", "2026-12-03T00:00:00Z"), decision("put away", "content_removed", "2026-12-02T00:00:00Z"),
      decision("taken down", "content_removed", "2026-12-01T00:00:00Z"),
    ];
    const posts = [mine("put away", "hidden"), mine("taken down", "hidden")];
    assert.deepEqual(await shelves(makeSc(world({ posts, moderation_actions }))), { all: [], archived: ["put away"], count: 1 });
  });

  it("who hid a post cannot be read: the library is unavailable, not a shorter one", async () => {
    const sc = makeSc(world()), from = sc.from, failed = { data: null, error: { message: "timeout" } };
    const broken: any = new Proxy({}, { get: (_t, key) => (key === "then" ? (ok: any, no: any) => Promise.resolve(failed).then(ok, no) : () => broken) });
    sc.from = (table: string) => (table === "moderation_actions" ? broken : from(table));
    await assert.rejects(shelves(sc), { name: "MediaCandidatesUnavailableError" });
  });
});
