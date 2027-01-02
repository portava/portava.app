/**
 * §19 GET /v1/experiences/:id/live-state — the spec-literal read model.
 *
 * The property under test is ALIASING, not re-implementation: the endpoint must
 * agree, claim for claim, with lib/liveClaimRead.resolvePlaceIntelState (the
 * reader routes/placeLiving.ts serves the place card from) for every state, and
 * must inherit that reader's gates rather than carry a second copy of them. So
 * each gate case below is asserted TWICE — once through the reader and once
 * through the route, against the same fixture — which is what makes "no second
 * source of truth" a checkable property instead of a comment.
 *
 * Also covered: the §19 envelope (schema_version / source_label / generated_at /
 * valid_until / state_version), ETag revalidation (304 on If-None-Match, and never
 * for an answer that has changed: the last block), the auth gate, and the privacy floor — no contributor id, no coordinate and no
 * exact k-anonymity cohort size may appear anywhere in the body.
 *
 * Runtime: node:test + node:assert/strict (no vitest / no supertest).
 * Run: node --import tsx/esm --test src/test/intelLiveStateEndpoint.test.ts
 */
import { describe, it, before, beforeEach, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express, { type Express } from "express";
import { _setTestClient } from "../lib/http.js";
import { _clearPromotedScopeCache, resolvePlaceIntelState } from "../lib/liveClaimRead.js";
import { CLAIM_TYPES, PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { truthOfEnvelope, truthOfEnvelopes } from "../lib/liveEnvelopeTruth.js";
import { TRUTH_CLASSES } from "../lib/truthClass.js";
import { makeFakeClient } from "./telegraphCertificationHarness.js";
import intelReadModelsRouter from "../routes/intelReadModels.js";
import { projectAndStore } from "../lib/intelProjection.js";
import { deriveComponents } from "../lib/intelProjectionAggregator.js";
import { invalidateFreshnessPolicyCache } from "../lib/freshnessPolicy.js";
import { mountRouterApp, type ProjectionApp } from "./helpers/fakeMapDb.js";
import { makeOracle, type OracleHandle, type Row } from "./helpers/postgrestOracle.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const PLACE_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date();
const FUTURE = new Date(NOW.getTime() + 30 * 60_000).toISOString();
const PAST = new Date(NOW.getTime() - 30 * 60_000).toISOString();

interface FixtureOpts {
  /** intel_live_label_crowd + its upstream chain. */
  flag?: boolean;
  kill?: boolean;
  pilot?: boolean;
  promoted?: string[];
  snapshots?: any[];
  patterns?: any[];
  /** places rows, for the merged-place (canonical subject) resolution. */
  places?: any[];
  placesError?: boolean;
}

/**
 * One fake client shared by the reader assertions and the route assertions, so
 * a divergence between them can only come from the code under test.
 */
function makeClient(opts: FixtureOpts) {
  _clearPromotedScopeCache();
  const promoted = opts.promoted ?? ["|crowd.level"];
  // Use the same counted PostgREST query semantics as the canonical-visibility
  // tests. An empty catalog is distinct from an unreadable one.
  const catalog = makeFakeClient(
    { places: opts.places ?? [{ id: PLACE_ID, moderation_status: "visible", merged_into_place_id: null }] },
    opts.placesError ? { errors: { places: { message: "Catalog unavailable" } } } : {},
  );
  return {
    auth: {
      // eslint-disable-next-line @typescript-eslint/require-await
      async getUser(token: string) {
        if (token === "valid-token") return { data: { user: { id: USER_ID } }, error: null };
        return { data: { user: null }, error: { message: "bad token" } };
      },
    },
    from(table: string) {
      if (table === "profiles") {
        // requireUser's account ban/suspend gate.
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { account_status: "active" }, error: null }) };
        return q;
      }
      if (table === "intel_live_promoted_scopes") {
        const q: any = { select: () => q };
        return Object.assign(q, {
          then: (res: any) => res({ data: promoted.map((k) => ({ scope_key: k })), error: null }),
        });
      }
      if (table === "feature_flags") {
        let flagName = "";
        const q: any = {
          select: () => q,
          eq: (k: string, v: unknown) => { if (k === "flag") flagName = String(v); return q; },
          maybeSingle: async () => {
            if (flagName === "disable_intel_live_labels") return { data: { enabled: opts.kill ?? false }, error: null };
            if (flagName === "intel_limited_live") return { data: { enabled: opts.pilot ?? true }, error: null };
            return { data: { enabled: opts.flag ?? true }, error: null };
          },
        };
        return q;
      }
      if (table === "places") return catalog.from("places");
      if (table === "intel_state_snapshots") {
        // The privacy_eligible and expires_at gates are enforced IN THE QUERY, so
        // the fixture applies them here — otherwise those two cases would prove
        // nothing about the route.
        const eqs: [string, unknown][] = [];
        const gts: [string, string][] = [];
        const q: any = {
          select: () => q,
          eq: (k: string, v: unknown) => { eqs.push([k, v]); return q; },
          gt: (k: string, v: string) => { gts.push([k, v]); return q; },
          in: () => q,
        };
        const rows = () => (opts.snapshots ?? []).filter((r) =>
          eqs.every(([k, v]) => (r as any)[k] === v)
          && gts.every(([k, v]) => typeof (r as any)[k] === "string" && (r as any)[k] > v));
        return Object.assign(q, { then: (res: any) => res({ data: rows(), error: null }) });
      }
      if (table === "intel_historical_patterns") {
        const q: any = {
          select: () => q, eq: () => q, order: () => q, in: () => q,
        };
        return Object.assign(q, { then: (res: any) => res({ data: opts.patterns ?? [], error: null }) });
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
}

/** A privacy-eligible, unexpired crowd snapshot in the promoted scope. */
const liveSnapshot = {
  id: "5c5c5c5c-5555-4555-8555-555555555555",
  subject_id: PLACE_ID,
  zone_id: null,
  claim_type: "crowd.level",
  value: { level: "busy" },
  confidence: 0.8,           // ≥ 0.75 ⇒ band 'live'
  source_count: 30,
  observed_at: PAST,
  expires_at: FUTURE,
  privacy_eligible: true,
  conflict_state: "none",
  computed_at: PAST,
};

/** A §12 pattern for the current UTC weekday/hour — the 'typical' rung. */
function patternForNow() {
  return {
    id: "6d6d6d6d-6666-4666-8666-666666666666",
    zone_id: null,
    claim_family: "crowd.level",
    pattern_kind: "median",
    time_band: `hour_${String(NOW.getUTCHours()).padStart(2, "0")}`,
    dow: NOW.getUTCDay(),
    value_json: { level: "quiet" },
    confidence: 0.6,
    cohort_size: 40,
    // The typical rung enforces the SAME k-anonymity floor as the live rung
    // (lib/liveClaimRead: meetsKAnonymity(distinct_contributors,
    // PRIVACY_THRESHOLD_V1.minUniqueActors)), and a row with no contributor
    // count reads as 0 and is withheld. A fixture that is meant to SERVE must
    // therefore declare a cohort AT the floor — derived from the constant, never
    // a literal, so a future floor change moves the fixture with it instead of
    // silently turning this case into an 'unknown' that proves nothing.
    distinct_contributors: PRIVACY_THRESHOLD_V1.minUniqueActors,
    window_days: 30,
    is_invalidation: false,
    computed_at: PAST,
  };
}

async function makeApp(): Promise<Express> {
  const { default: readModelsRouter } = await import("../routes/intelReadModels.js");
  const app = express();
  app.use(express.json());
  app.use("/api", readModelsRouter);
  return app;
}

async function req(
  app: Express,
  path: string,
  opts: { token?: string; ifNoneMatch?: string } = {},
): Promise<{ status: number; body: any; etag: string | null }> {
  const server = createServer(app);
  // Bind loopback explicitly — a host-less listen(0) binds [::] and a foreign
  // IPv4 listener can steal the request (see check on the test harness).
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as any).port as number;
  try {
    const headers: Record<string, string> = {};
    const token = opts.token === undefined ? "valid-token" : opts.token;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (opts.ifNoneMatch) headers["If-None-Match"] = opts.ifNoneMatch;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body, etag: res.headers.get("etag") };
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const PATH = `/api/v1/experiences/${PLACE_ID}/live-state`;

let app: Express;

describe("§19 GET /v1/experiences/:id/live-state — envelope + auth", () => {
  before(async () => { app = await makeApp(); });
  after(() => { _setTestClient(null, false); });

  it("requires a bearer token", async () => {
    _setTestClient(makeClient({ snapshots: [liveSnapshot] }), true);
    const { status } = await req(app, PATH, { token: "" });
    assert.equal(status, 401);
  });

  it("rejects a non-uuid experience id", async () => {
    _setTestClient(makeClient({}), true);
    const { status, body } = await req(app, "/api/v1/experiences/not-a-uuid/live-state");
    assert.equal(status, 400);
    assert.equal(body.error, "invalid_payload");
  });

  it("carries the §19 contract fields on a live answer", async () => {
    _setTestClient(makeClient({ snapshots: [liveSnapshot] }), true);
    const { status, body, etag } = await req(app, PATH);
    assert.equal(status, 200);
    assert.equal(body.schema_version, 1);
    assert.equal(body.source_label, "consensus");
    assert.equal(body.subject_id, PLACE_ID);
    assert.equal(body.state, "live");
    assert.ok(typeof body.generated_at === "string" && !Number.isNaN(Date.parse(body.generated_at)));
    // valid_until is the earliest horizon in the served set — when this answer
    // first stops being wholly current.
    assert.equal(body.valid_until, FUTURE);
    assert.ok(typeof body.state_version === "string" && body.state_version.length > 0);
    assert.equal(etag, `W/"${body.state_version}"`);
  });

  it("answers 304 to a matching If-None-Match and re-serves when the set changes", async () => {
    _setTestClient(makeClient({ snapshots: [liveSnapshot] }), true);
    const first = await req(app, PATH);
    const notMod = await req(app, PATH, { ifNoneMatch: first.etag ?? "" });
    assert.equal(notMod.status, 304);

    // A second claim changes the set ⇒ a different state_version ⇒ 200, not 304.
    const second = { ...liveSnapshot, id: "7e7e7e7e-7777-4777-8777-777777777777", claim_type: "queue.wait" };
    _setTestClient(makeClient({ snapshots: [liveSnapshot, second], promoted: ["|crowd.level", "|queue.wait"] }), true);
    const changed = await req(app, PATH, { ifNoneMatch: first.etag ?? "" });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.body.state_version, first.body.state_version);
  });
});

describe("§19 live-state — the SAME reader, gate for gate (no second source of truth)", () => {
  before(async () => { app = await makeApp(); });
  after(() => { _setTestClient(null, false); });

  /** Assert the route body agrees with the reader run over the same fixture. */
  async function bothAgree(opts: FixtureOpts, expectState: string) {
    const viaReader = await resolvePlaceIntelState(makeClient(opts), PLACE_ID, { now: new Date() });
    assert.equal(viaReader.state, expectState, "reader state");

    _setTestClient(makeClient(opts), true);
    const { status, body } = await req(app, PATH);
    assert.equal(status, 200);
    assert.equal(body.state, expectState, "route state");
    assert.equal(body.claims.length, viaReader.claims.length, "claim count");
    assert.deepEqual(
      body.claims.map((c: any) => c.claimType).sort(),
      viaReader.claims.map((c) => c.claimType).sort(),
    );
  }

  it("live: a promoted, privacy-eligible, unexpired snapshot", async () => {
    await bothAgree({ snapshots: [liveSnapshot] }, "live");
  });

  it("emerging: the same snapshot below the live band but above the serve floor", async () => {
    await bothAgree({ snapshots: [{ ...liveSnapshot, confidence: 0.6 }] }, "emerging");
  });

  it("unknown: the intel_live_label_crowd chain is off", async () => {
    await bothAgree({ flag: false, snapshots: [liveSnapshot] }, "unknown");
  });

  it("unknown: the emergency kill switch is engaged", async () => {
    await bothAgree({ kill: true, snapshots: [liveSnapshot] }, "unknown");
  });

  it("unknown: the IG-09 pilot master switch is off", async () => {
    await bothAgree({ pilot: false, snapshots: [liveSnapshot] }, "unknown");
  });

  it("unknown: the (zone × claim) scope is not promoted", async () => {
    await bothAgree({ promoted: [], snapshots: [liveSnapshot] }, "unknown");
  });

  it("unknown: the snapshot failed the k-anonymity privacy gate", async () => {
    await bothAgree({ snapshots: [{ ...liveSnapshot, privacy_eligible: false }] }, "unknown");
  });

  it("unknown: the snapshot is past its TTL (AT-01 — expiry is not a stale Live label)", async () => {
    await bothAgree({ snapshots: [{ ...liveSnapshot, expires_at: PAST }] }, "unknown");
  });

  it("typical: no live evidence, a §12 pattern answers instead — labelled historical_pattern", async () => {
    await bothAgree({ snapshots: [], patterns: [patternForNow()] }, "typical");
    _setTestClient(makeClient({ snapshots: [], patterns: [patternForNow()] }), true);
    const { body } = await req(app, PATH);
    assert.equal(body.source_label, "historical_pattern");
    // §37: a Typical answer must never be dressed as a current observation.
    assert.equal(body.claims[0].sourceClass, "historical_pattern");
    assert.equal(body.claims[0].state, "typical");
  });

  it("a live answer OUTRANKS a pattern — typical is never returned over live", async () => {
    await bothAgree({ snapshots: [liveSnapshot], patterns: [patternForNow()] }, "live");
  });

  it("unknown: nothing at all ⇒ empty claims and source_label 'none'", async () => {
    _setTestClient(makeClient({ snapshots: [], patterns: [] }), true);
    const { body } = await req(app, PATH);
    assert.equal(body.state, "unknown");
    assert.deepEqual(body.claims, []);
    assert.equal(body.source_label, "none");
    assert.equal(body.valid_until, null);
  });
});

describe("§19 live-state — a merged place id resolves to the survivor, like the place card", () => {
  before(async () => { app = await makeApp(); });
  after(() => { _setTestClient(null, false); });

  // routes/placeLiving.ts (loadPlaceGroup) resolves merged_into_place_id before
  // calling this same reader, because the projection writes snapshots for the
  // CANONICAL subject. An alias that skipped that step answered 'unknown' for a
  // merged id while the place card showed Live for the same experience — the one
  // disagreement a gate-free alias can still produce.
  const MERGED_ID = "33333333-3333-4333-8333-333333333333";
  const MERGED_PATH = `/api/v1/experiences/${MERGED_ID}/live-state`;
  const mergedPlaces = [
    { id: MERGED_ID, merged_into_place_id: PLACE_ID },
    { id: PLACE_ID, merged_into_place_id: null },
  ];

  it("serves the survivor's live state for a merged id — and names the canonical subject", async () => {
    const opts: FixtureOpts = { snapshots: [liveSnapshot], places: mergedPlaces };

    // The reader alone, entered with the RAW merged id, finds nothing: the
    // snapshot belongs to the survivor. That is exactly the stale answer the
    // route must no longer serve.
    const rawReader = await resolvePlaceIntelState(makeClient(opts), MERGED_ID, { now: new Date() });
    assert.equal(rawReader.state, "unknown", "the snapshot is keyed to the survivor, not the merged id");

    // The place card's path: resolve first, then read.
    const cardReader = await resolvePlaceIntelState(makeClient(opts), PLACE_ID, { now: new Date() });
    assert.equal(cardReader.state, "live");

    _setTestClient(makeClient(opts), true);
    const { status, body } = await req(app, MERGED_PATH);
    assert.equal(status, 200);
    assert.equal(body.state, "live", "the alias must agree with the place card, not with the raw read");
    assert.equal(body.subject_id, PLACE_ID, "the canonical subject the claims actually describe");
    assert.equal(body.claims.length, cardReader.claims.length);
    assert.deepEqual(
      body.claims.map((c: any) => c.claimType).sort(),
      cardReader.claims.map((c) => c.claimType).sort(),
    );
  });

  it("distinguishes the merged id from the survivor in state_version, so a cached 304 cannot outlive a merge", async () => {
    const opts: FixtureOpts = { snapshots: [liveSnapshot], places: mergedPlaces };
    _setTestClient(makeClient(opts), true);
    const viaMerged = await req(app, MERGED_PATH);
    _setTestClient(makeClient(opts), true);
    const viaSurvivor = await req(app, PATH);
    // Same subject, so the SAME version — a client holding either etag is current.
    assert.equal(viaMerged.body.state_version, viaSurvivor.body.state_version);
    assert.ok(viaMerged.body.state_version.startsWith(`${PLACE_ID}:`), "the resolved subject is part of the version");

    // An UNMERGED place with an identically-shaped answer must not share it.
    _setTestClient(makeClient({ snapshots: [], places: [{ id: MERGED_ID, merged_into_place_id: null }] }), true);
    const unmerged = await req(app, MERGED_PATH);
    assert.equal(unmerged.body.state, "unknown");
    assert.notEqual(unmerged.body.state_version, viaMerged.body.state_version);
  });

  it("serves an unmerged public place, then refuses a vanished subject even with its old ETag", async () => {
    _setTestClient(makeClient({ snapshots: [liveSnapshot] }), true);
    const live = await req(app, PATH);
    assert.equal(live.status, 200);
    assert.equal(live.body.state, "live");
    assert.equal(live.body.subject_id, PLACE_ID);
    assert.ok(live.etag);

    _setTestClient(makeClient({ snapshots: [liveSnapshot], places: [] }), true);
    const missing = await req(app, PATH, { ifNoneMatch: live.etag });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "not_found");
    assert.equal(missing.body.claims, undefined);
  });

  it("checks both ends of the merge and catalog availability before revalidating a live answer", async () => {
    _setTestClient(makeClient({ snapshots: [liveSnapshot], places: mergedPlaces }), true);
    const visible = await req(app, MERGED_PATH);
    assert.equal(visible.status, 200);
    assert.ok(visible.etag);
    for (const id of [MERGED_ID, PLACE_ID]) {
      const places = mergedPlaces.map(row => ({
        ...row, moderation_status: row.id === id ? "withheld" : "visible",
      }));
      _setTestClient(makeClient({ snapshots: [liveSnapshot], places }), true);
      const hidden = await req(app, MERGED_PATH, { ifNoneMatch: visible.etag });
      assert.equal(hidden.status, 404);
      assert.equal(hidden.body.error, "not_found");
      assert.equal(hidden.body.claims, undefined);
      assert.equal(hidden.body.subject_id, undefined);
    }
    _setTestClient(makeClient({ snapshots: [liveSnapshot], places: mergedPlaces, placesError: true }), true);
    const unreadable = await req(app, MERGED_PATH, { ifNoneMatch: visible.etag });
    assert.equal(unreadable.status, 503);
    assert.equal(unreadable.body.error, "degraded_unavailable");
    assert.equal(unreadable.body.claims, undefined);
    assert.equal(unreadable.body.subject_id, undefined);
  });

  it("does not leak a coordinate or an actor id through the merged path either", async () => {
    _setTestClient(makeClient({
      snapshots: [{ ...liveSnapshot, distinct_actors: 31, actor_id: USER_ID, lat: 16.05, lng: 108.2 }],
      places: mergedPlaces,
    }), true);
    const { body } = await req(app, MERGED_PATH);
    assert.equal(body.state, "live");
    assert.equal(body.claims[0].sourceCountBucket, "several");
    const serialized = JSON.stringify(body);
    for (const forbidden of ["distinct_actors", "actor_id", "\"lat\"", "\"lng\"", "sourceCount\":", USER_ID]) {
      assert.ok(!serialized.includes(forbidden), `body must not carry ${forbidden}`);
    }
  });
});

describe("§19 live-state — privacy floor of the served body", () => {
  before(async () => { app = await makeApp(); });
  after(() => { _setTestClient(null, false); });

  it("serves a coarse cohort bucket and never the exact k-anonymity cohort, an actor id or a coordinate", async () => {
    _setTestClient(makeClient({
      snapshots: [{
        ...liveSnapshot,
        // Columns the reader must not project into the envelope even if present.
        distinct_actors: 31,
        actor_id: USER_ID,
        lat: 16.05,
        lng: 108.2,
      }],
    }), true);
    const { body } = await req(app, PATH);
    assert.equal(body.state, "live");
    assert.equal(body.claims[0].sourceCountBucket, "several"); // 30 ⇒ 25..99
    const serialized = JSON.stringify(body);
    for (const forbidden of ["distinct_actors", "actor_id", "\"lat\"", "\"lng\"", "sourceCount\":", USER_ID]) {
      assert.ok(!serialized.includes(forbidden), `body must not carry ${forbidden}`);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Sensing §5.1 / census S49 — the truth block on the spec-literal read model.
//
// S49: "Every server-built state consumed by Map / Discovery / Wall / Compass
// carries truth class, confidence, freshness AND coverage." census-sensing §8
// recorded ONE remaining gap (DiscoveryCandidate's missing coverage) and did not
// examine the §19 read models. This endpoint IS the spec-literal "what is true
// at this experience right now?" surface and served none of the four in the
// §5.1 vocabulary: `band` and `sourceCountBucket` are the intel vocabulary, not
// the truth vocabulary, and there was no truth class at all.
//
// THE PROPERTY UNDER TEST IS AGREEMENT, NOT PRESENCE. A second derivation that
// happened to produce plausible values would be exactly the "four unrelated
// vocabularies" defect S48 was opened for, so every assertion below compares the
// served block against lib/liveEnvelopeTruth — the ONE derivation seven other
// production modules already use (compassDecision, crowdState, safetyCandidate,
// liveReference, wallMoments, contextKernelRead, telegraphLiveReferences) —
// evaluated at the response's
// own `generated_at`. Presence alone would pass against a hand-rolled copy;
// equality cannot.
//
// PUBLISHES NOTHING NEW (the §24 objection §8 raised for Discovery, answered
// here): `coverage` is coverageFromBucket(sourceCountBucket), and
// sourceCountBucket is ALREADY in every served claim. The bucket is restated in
// the truth vocabulary, not disclosed for the first time — which is why the
// protected-zone argument that blocks copying coverage onto DiscoveryCandidate
// does not apply to this surface.
// ─────────────────────────────────────────────────────────────────────────────
describe("§19 live-state — §5.1 truth block (census S49)", () => {
  before(async () => { app = await makeApp(); });
  after(() => { _setTestClient(null, false); });

  it("every served claim carries the four §5.1 fields, value-for-value from lib/liveEnvelopeTruth", async () => {
    const opts: FixtureOpts = { snapshots: [liveSnapshot] };
    const reader = await resolvePlaceIntelState(makeClient(opts), PLACE_ID, { now: new Date() });
    assert.equal(reader.state, "live");
    assert.equal(reader.claims.length, 1, "premise: the fixture serves exactly one claim");

    _setTestClient(makeClient(opts), true);
    const { status, body } = await req(app, PATH);
    assert.equal(status, 200);

    const nowMs = Date.parse(body.generated_at);
    assert.ok(!Number.isNaN(nowMs), "premise: generated_at is the instant the block was derived at");

    for (const served of body.claims) {
      const source = reader.claims.find((c) => c.claimType === served.claimType);
      assert.ok(source, `the route served a claim the reader did not: ${served.claimType}`);
      assert.deepEqual(
        served.truth,
        truthOfEnvelope(source, nowMs),
        "the served truth block must BE lib/liveEnvelopeTruth's, not a second derivation of it",
      );
      // The four §5.1 axes, named, so a block that drops one is a red test and
      // not a silently narrower object.
      for (const axis of ["truthClass", "confidence", "freshness", "coverage"]) {
        assert.ok(axis in served.truth, `the §5.1 block is missing ${axis}`);
      }
      assert.ok(
        TRUTH_CLASSES.includes(served.truth.truthClass),
        `${served.truth.truthClass} is not one of the spec's seven truth classes`,
      );
    }
  });

  it("the served class is the SPEC's vocabulary — seven values, CORROBORATED among them", () => {
    // Checked against the spec's list (Sensing §5.1, the .txt at line 107), not
    // against a list this endpoint declares about itself.
    assert.deepEqual(
      [...TRUTH_CLASSES],
      ["observed", "corroborated", "inferred", "predicted", "conflicting", "stale", "unknown"],
      "the truth vocabulary drifted from the spec's seven",
    );
  });

  it("a many-source firsthand cohort reads CORROBORATED and carries the cohort as coverage", async () => {
    _setTestClient(makeClient({ snapshots: [liveSnapshot] }), true);
    const { body } = await req(app, PATH);
    assert.equal(body.claims[0].truth.truthClass, "corroborated");
    // The same bucket the envelope already served, restated in the truth
    // vocabulary — never a new disclosure.
    assert.equal(body.claims[0].truth.coverage, body.claims[0].sourceCountBucket);
  });

  it("the response carries the composite truth, weakest on every axis", async () => {
    const second = {
      ...liveSnapshot,
      id: "7e7e7e7e-7777-4777-8777-777777777777",
      claim_type: "queue.wait",
      value: { minutes_bucket: "5_15" },
      source_count: 1,            // ⇒ bucket 'few' ⇒ coverage 'few', class 'observed'
    };
    const opts: FixtureOpts = { snapshots: [liveSnapshot, second], promoted: ["|crowd.level", "|queue.wait"] };
    const reader = await resolvePlaceIntelState(makeClient(opts), PLACE_ID, { now: new Date() });
    assert.equal(reader.claims.length, 2, "premise: both claims are served");

    _setTestClient(makeClient(opts), true);
    const { body } = await req(app, PATH);
    const nowMs = Date.parse(body.generated_at);
    assert.deepEqual(body.truth, truthOfEnvelopes(reader.claims, nowMs));
    // The weak member decides: 'few' coverage and 'observed' cannot be lifted by
    // the corroborated one sitting next to it.
    assert.equal(body.truth.coverage, "few");
    assert.equal(body.truth.truthClass, "observed");
  });

  it("no coverage is not quiet — an 'unknown' answer says unknown on every axis", async () => {
    _setTestClient(makeClient({ snapshots: [] }), true);
    const { body } = await req(app, PATH);
    assert.equal(body.state, "unknown");
    assert.deepEqual(body.claims, []);
    assert.equal(body.truth.truthClass, "unknown");
    assert.equal(body.truth.coverage, "unknown");
  });

  it("the truth block adds no contributor id, coordinate or exact cohort", async () => {
    _setTestClient(makeClient({
      snapshots: [{ ...liveSnapshot, distinct_actors: 31, actor_id: USER_ID, lat: 16.05, lng: 108.2 }],
    }), true);
    const { body } = await req(app, PATH);
    const serialized = JSON.stringify(body.claims.map((c: any) => c.truth)) + JSON.stringify(body.truth);
    for (const forbidden of ["distinct_actors", "actor_id", "\"lat\"", "\"lng\"", "sourceCount\":", USER_ID, "31"]) {
      assert.ok(!serialized.includes(forbidden), `the truth block must not carry ${forbidden}`);
    }
  });
});

// ── Two answers never share a version, and one answer never has two ───────────
//
// The version used to be the state, the number of claims, their newest observedAt
// and their earliest validUntil. Answers that differ can share all four, and a
// client that asked with If-None-Match then got a 304 and kept the old one:
//   • the nightly job stores the patterns of every weekday and hour with the same
//     dates, so 21:00 looked like 20:00;
//   • the projection rewrites a live claim every five minutes under the same id,
//     and with the same dates unless somebody new reported.
// Here the real route and the real projection writer run with the installed
// supabase-js client over helpers/postgrestOracle, and the clock moves. Each case
// also holds what must still be a 304: a version that always moved would pass the
// other half.
describe("§19 live-state — the version stands for the claims that are served", () => {
  const CROWD = "7c7c7c7c-7777-4777-8777-777777777777";
  const QUEUE = "8c8c8c8c-8888-4888-8888-888888888888";

  /** A time of day in UTC, counted in days from Friday 4 September 2026. */
  const at = (day: number, time: string): string => {
    const [hour, minute, second = "0"] = time.split(":");
    return new Date(Date.UTC(2026, 8, 4 + day, Number(hour), Number(minute), Number(second))).toISOString();
  };
  const goTo = (day: number, time: string): void => mock.timers.setTime(Date.parse(at(day, time)));

  let running: ProjectionApp | null = null;
  beforeEach(() => { mock.timers.enable({ apis: ["Date"], now: new Date(at(0, "20:30")) }); });
  afterEach(() => { mock.timers.reset(); });
  after(async () => { await running?.close(); _setTestClient(null, false); });

  /** Start the route over a world that holds these rows; the previous world is closed. */
  async function serve(tables: Record<string, Row[]>): Promise<OracleHandle> {
    await running?.close();
    _clearPromotedScopeCache();
    invalidateFreshnessPolicyCache();
    const on = ["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live"];
    const oracle = makeOracle({
      tables: {
        profiles: [{ id: USER_ID, account_status: "active" }],
        user_account_states: [],
        places: [{ id: PLACE_ID, moderation_status: "visible", merged_into_place_id: null }],
        feature_flags: [...on.map((flag) => ({ flag, enabled: true })), { flag: "disable_intel_live_labels", enabled: false }],
        intel_live_promoted_scopes: ["|crowd.level", "|queue.wait"].map((scope_key) => ({ scope_key, expires_at: null, withdrawn_at: null })),
        freshness_policies: CLAIM_TYPES.map((c) => ({ claim_type: c.claimType, ttl_seconds: c.ttlSeconds, note: c.note })),
        intel_historical_patterns: [],
        intel_state_snapshots: [],
        intel_state_snapshot_versions: [],
        ...tables,
      },
      // The projection upserts on this key, so a claim keeps its row and its id.
      unique: { intel_state_snapshots: ["subject_id", "zone_id", "claim_type"] },
    });
    oracle.client.auth.getUser = async () => ({ data: { user: { id: USER_ID } }, error: null });
    running = await mountRouterApp(intelReadModelsRouter, oracle.client, { token: "valid-token", userId: USER_ID });
    return oracle;
  }

  async function get(ifNoneMatch?: string | null) {
    const res = await fetch(`${running!.baseUrl}${PATH}`, {
      headers: { Authorization: "Bearer valid-token", ...(ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {}) },
    });
    const text = await res.text();
    const body = text === "" ? null : JSON.parse(text);
    return { status: res.status, etag: res.headers.get("etag"), body, claims: (body?.claims ?? []) as Row[] };
  }
  type Answer = Awaited<ReturnType<typeof get>>;
  const levels = (answer: Answer): unknown[] => [answer.status, answer.claims.map((c) => c.value.level).sort()];
  const NOT_MODIFIED = [304, []];

  it("typical: gives the next hour's and the next day's pattern to a client that holds this hour's", async () => {
    const pattern = (n: number, dow: number, hour: number, zone_id: string | null, level: string): Row => ({
      id: `7d7d7d7d-0000-4000-8000-00000000000${n}`, subject_id: PLACE_ID, zone_id,
      claim_family: "crowd.level", pattern_kind: "typical_crowd_by_weekday_hour", time_band: `hour_${hour}`, dow,
      value_json: { level }, confidence: 0.6, cohort_size: 40, distinct_contributors: PRIVACY_THRESHOLD_V1.minUniqueActors, distinct_dates: 8,
      window_days: 120, source_label: "historical_pattern", is_invalidation: false, computed_at: at(0, "03:00"),
    });
    const db = await serve({
      intel_historical_patterns: [
        pattern(1, 5, 20, null, "busy"), pattern(2, 5, 20, "terrace", "packed"),
        pattern(3, 5, 21, null, "quiet"), pattern(4, 5, 21, "terrace", "moderate"),
        pattern(5, 6, 20, null, "dead"), pattern(6, 6, 20, "terrace", "quiet"),
      ],
    });
    const friday20 = await get();
    assert.deepEqual(levels(friday20), [200, ["busy", "packed"]]);

    goTo(0, "20:59:59");
    assert.deepEqual(levels(await get(friday20.etag)), NOT_MODIFIED, "still the same hour");
    db.rows("intel_historical_patterns").reverse(); // nothing orders the rows of one night
    assert.deepEqual(levels(await get(friday20.etag)), NOT_MODIFIED, "still the same patterns, read the other way round");

    goTo(0, "21:00");
    assert.deepEqual(levels(await get(friday20.etag)), [200, ["moderate", "quiet"]]);
    goTo(1, "20:30");
    assert.deepEqual(levels(await get(friday20.etag)), [200, ["dead", "quiet"]]);

    goTo(7, "20:30");
    assert.deepEqual(levels(await get(friday20.etag)), NOT_MODIFIED, "a week later the same patterns answer again");
  });

  it("live: gives a claim that the projection has rewritten to a client that holds it, though nobody has reported since", async () => {
    // The row exists, so every pass updates it and the id stays.
    const db = await serve({ intel_state_snapshots: [{ id: CROWD, subject_id: PLACE_ID, zone_id: "", claim_type: "crowd.level" }] });
    const observedAt = at(0, "20:20");
    const ttl = CLAIM_TYPES.find((c) => c.claimType === "crowd.level")!.ttlSeconds * 1000;
    const pass = () => projectAndStore(db.client, PLACE_ID, [{
      claimType: "crowd.level", value: { level: "busy" }, observedAt, publicationAnchorAt: at(0, "20:00"),
      distinctActors: PRIVACY_THRESHOLD_V1.minUniqueActors, distinctGroups: PRIVACY_THRESHOLD_V1.minIndependentGroups,
      maxGroupShare: PRIVACY_THRESHOLD_V1.maxSingleGroupShare,
      // The same evidence every time. Only its age moves, and the confidence with it.
      components: deriveComponents({
        distinctActors: PRIVACY_THRESHOLD_V1.minUniqueActors, agrees: 3, disagrees: 0, maxPresenceLevel: "P4", hasEvidence: true,
        sourceClass: "verified_firsthand", ageRatio: (Date.now() - Date.parse(observedAt)) / ttl, conflicting: false,
      }),
    }], { now: new Date() });

    goTo(0, "20:24");
    await pass();
    const first = await get();
    assert.deepEqual(levels(first), [200, ["busy"]]);

    // The clock alone moves `truth`, which describes the answer at `generated_at`. It must not move the version.
    goTo(0, "20:28");
    assert.deepEqual(levels(await get(first.etag)), NOT_MODIFIED, "no pass in between");
    assert.notEqual((await get()).body.truth.freshness, first.body.truth.freshness, "though a new answer would grade the freshness anew");

    goTo(0, "20:29");
    await pass();
    const second = await get(first.etag);
    assert.deepEqual(levels(second), [200, ["busy"]]);
    const [then, now] = [first.claims[0]!, second.claims[0]!];
    assert.deepEqual([now.id, now.observedAt, now.validUntil], [then.id, then.observedAt, then.validUntil], "the same row with the same dates");
    assert.ok(now.confidence < then.confidence, "and five minutes less confidence");
  });

  it("live: moves with every field of any claim that is served, and with nothing that is not", async () => {
    const crowd: Row = {
      id: CROWD, subject_id: PLACE_ID, zone_id: "", claim_type: "crowd.level", value: { level: "busy" }, confidence: 0.8,
      source_count: 30, distinct_actors: 30, source_class: "verified_firsthand", conflict_state: "none", privacy_eligible: true,
      observed_at: at(0, "20:10"), expires_at: at(0, "20:55"), computed_at: at(0, "20:25"),
    };
    // The newest and the first to expire, so none of the changes below reaches the dates of the whole answer.
    const queue: Row = {
      ...crowd, id: QUEUE, claim_type: "queue.wait", value: { state: "short" },
      observed_at: at(0, "20:25"), expires_at: at(0, "20:45"),
    };
    const seen = (answer: Answer) => answer.claims.find((c) => c.id === CROWD)!;

    const served: [change: Row, field: (c: Row) => unknown, now: unknown][] = [
      [{ value: { level: "packed" } }, (c) => c.value.level, "packed"],
      [{ confidence: 0.79 }, (c) => c.confidence, 0.79],
      [{ confidence: 0.6 }, (c) => c.state, "emerging"],
      [{ conflict_state: "contextualized" }, (c) => c.conflictState, "minor"],
      [{ conflict_state: "material" }, (c) => c.conflictState, "material"],
      [{ source_count: 100 }, (c) => c.sourceCountBucket, "many"],
      [{ source_class: "firsthand_unverified" }, (c) => c.sourceClass, "firsthand_unverified"],
      [{ observed_at: at(0, "20:20"), expires_at: at(0, "21:05") }, (c) => c.validUntil, at(0, "21:05")],
    ];
    for (const [change, field, now] of served) {
      await serve({ intel_state_snapshots: [{ ...crowd, ...change }, queue] });
      const changed = await get();
      const db = await serve({ intel_state_snapshots: [{ ...crowd }, queue] });
      const held = await get();
      assert.notDeepEqual(field(seen(held)), now);

      Object.assign(db.rows("intel_state_snapshots")[0]!, change);
      const next = await get(held.etag);
      assert.equal(next.status, 200, JSON.stringify(change));
      assert.deepEqual(field(seen(next)), now);
      assert.deepEqual([next.etag, (await get(next.etag)).status], [changed.etag, 304], "and the same claims always have the same version");
    }

    // One more report, inside the same bucket: the exact number is withheld, so its movement is too.
    const db = await serve({ intel_state_snapshots: [{ ...crowd }, queue] });
    const held = await get();
    Object.assign(db.rows("intel_state_snapshots")[0]!, { source_count: 31, distinct_actors: 31, computed_at: at(0, "20:30") });
    assert.equal((await get(held.etag)).status, 304);
  });
});
