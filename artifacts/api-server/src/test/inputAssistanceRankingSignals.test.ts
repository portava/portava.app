/**
 * Phase 9 — §15 ranking signals that had no producer, and the §20 display
 * fields they need.
 *
 * Run: node --import tsx/esm --test src/test/inputAssistanceRankingSignals.test.ts
 *
 * WHAT WAS MISSING (census-input-intelligence §4, rows G97/G101/G180/G181)
 * ----------------------------------------------------------------------
 *   G97  TemporalFit    — `semanticParser.extractTemporal` computed a real ISO
 *                         window; the window was projected into a search STRING
 *                         and discarded. Nothing ranked on it.
 *   G101 TrustConfidence— `searchTravelers` selects `verified` / `is_official`
 *                         and the §42 projection whitelist dropped both.
 *   G180 verification   — same drop: no suggestion could carry the badge, so a
 *                         verified traveler and a stranger rendered identically.
 *   G181 gem protection — `gemSearchPosition` decides whether a gem may carry a
 *                         centroid and writes it to `metadata.coordsPrecision`;
 *                         the whole metadata bag was dropped, so a protected
 *                         gem looked exactly like an unprotected one.
 *
 * EVERY TEST BELOW NAMES ITS MUTATION, and each was applied and watched go RED
 * before being written down. A test whose mutation leaves it green is recorded
 * as worthless rather than kept.
 */
import { describe, it, before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import inputAssistanceRouter from "../routes/inputAssistance.js";
import { projectSearchResult, orderSuggestions, orderSuggestionsReserving, trustPosition, TRUST_POSITION, type TrustOrderContext } from "../lib/inputAssistance/projection.js";
import {
  temporalFit,
  applyTemporalFit,
  applyTrustConfidence,
  trustConfidence,
  gemLocationPrecision,
  SIGNAL_CEILING,
  spamRisk,
  applySpamRisk,
  SPAM_MAX_PENALTY,
  applyDiversity,
  diversitySignature,
  DIVERSITY_STEP,
  DIVERSITY_MAX_PENALTY,
  applyFeasibility,
  applyTripFit,
  INFEASIBLE_DEMOTION,
  TRIP_FIT_BOOST,
  handleSignature,
  applyImpersonationRisk,
  IMPERSONATION_DEMOTION,
  privacyRisk,
  applyPrivacyRisk,
  PRIVACY_RISK_DEMOTION, staleness, applyStaleness, STALENESS_DEMOTION,
} from "../lib/inputAssistance/rankingSignals.js";
import {
  resolveTaskConstraint,
  classifyFeasibility,
  isEmptyConstraint,
  EMPTY_TASK_CONSTRAINT,
} from "../lib/inputAssistance/taskContext.js";
import { extractTemporal } from "../lib/inputAssistance/semanticParser.js";
import { POLICY_VERSION } from "../lib/inputAssistance/policyRegistry.js";
import type { SearchResult } from "../routes/discoverySearch.js"; import type { InputSuggestion } from "../lib/inputAssistance/types.js"; import { confusablePattern, nameSignature, indexedImpersonators, MAX_INDEX_SIGNATURES, MAX_PATTERN_POSITIONS } from "../lib/inputAssistance/impersonationIndex.js";
// The client half of §20: the row's badge words. Imported across the package
// boundary on purpose — a second copy of this list on the server would be a
// second source of truth for a user-facing string.
import { suggestionBadges } from "../../../../travel-buddy-standalone/src/platform/input-assistance/components/suggestionBadges.ts";

const ME = "aa000000-0000-4000-a000-000000000001";
const HOST = "dd000000-0000-4000-a000-000000000004";
const ME_TOK = "tok-me";

// ── Fake Supabase client (same harness shape as inputAssistanceGateway.test.ts) ─
interface FakeState { [key: string]: any[] | undefined; }

function makeFakeClient(state: FakeState) {
  return {
    auth: {
      getUser: async (tok: string) =>
        tok === ME_TOK
          ? { data: { user: { id: ME } }, error: null }
          : { data: { user: null }, error: { message: "bad token" } },
    },
    rpc(fn: string, args: { p_query: string }): any {
      if (fn === "discovery_people_name_matches") return this.from("profiles", fixturePeopleRows(state.profiles ?? [], state.profile_privacy_settings ?? [], args.p_query));
      return Promise.resolve({ data: null, error: null });
    },
    from: (table: string, candidates?: any[]) => {
      const sourceRows: any[] = [...(candidates ?? state[table] ?? [])];
      const filters: Array<(r: any) => boolean> = [];
      let _rangeStart = 0;
      let _rangeEnd = Infinity;
      let _limitN = Infinity;
      let countRequested = false;
      const builder: any = {
        select(_cols?: string, options?: { count?: string }) {
          countRequested = options?.count === "exact";
          return builder;
        },
        eq(col: string, val: any) { filters.push((r) => r[col] === val); return builder; },
        neq(col: string, val: any) { filters.push((r) => r[col] !== val); return builder; },
        in(col: string, vals: any[]) { filters.push((r) => vals.includes(r[col])); return builder; },
        not(col: string, op: string, val: any) {
          if (op === "is") filters.push((r) => r[col] !== val && r[col] != null);
          return builder;
        },
        is(col: string, val: any) {
          filters.push((r) => (val === null ? r[col] == null : r[col] === val));
          return builder;
        },
        ilike(col: string, pat: string) {
          const re = new RegExp("^" + pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*") + "$", "i");
          filters.push((r) => re.test(String(r[col] ?? "")));
          return builder;
        },
        or(expr: string) {
          const parts = expr.split(",").map((p) => {
            const m = p.trim().match(/^(\w+)\.([\w]+)\.(.+)$/);
            if (!m) return null;
            return { col: m[1]!, op: m[2]!.toLowerCase(), val: m[3]! };
          }).filter(Boolean) as { col: string; op: string; val: string }[];
          filters.push((r) =>
            parts.some(({ col, op, val }) => {
              const cellStr = String(r[col] ?? "");
              if (op === "ilike") {
                const re = new RegExp("^" + val.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*") + "$", "i");
                return re.test(cellStr);
              }
              if (op === "eq") return cellStr === val;
              return false;
            }),
          );
          return builder;
        },
        gte(col: string, val: any) { filters.push((r) => r[col] != null && r[col] >= val); return builder; },
        lt(col: string, val: any) { filters.push((r) => r[col] != null && r[col] < val); return builder; },
        order() { return builder; },
        limit(n: number) { _limitN = n; return builder; },
        range(start: number, end: number) { _rangeStart = start; _rangeEnd = end; return builder; },
        maybeSingle() {
          const matched = sourceRows.filter((r) => filters.every((f) => f(r)));
          return Promise.resolve({ data: matched[0] ?? null, error: null });
        },
        then(onF: any, onR: any) {
          const matched = sourceRows.filter((r) => filters.every((f) => f(r)));
          const data = matched.slice(_rangeStart, Math.min(_rangeEnd + 1, _rangeStart + _limitN));
          return Promise.resolve({ data, error: null, count: countRequested ? matched.length : null }).then(onF, onR);
        },
      };
      return builder;
    },
  };
}

let base: string;
let server: Server;

function setup(state: FakeState) {
  _setTestClient(makeFakeClient(state) as any, true);
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    next();
  });
  app.use("/api", inputAssistanceRouter);
  server = createServer(app);
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}/api`;
});
after(() => server.close());
beforeEach(() => { _resetRateLimit(); setup({}); });

function suggest(body: any) {
  return fetch(`${base}/input-assistance/suggest`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${ME_TOK}` },
    body: JSON.stringify(body),
  });
}

/** A minimal SearchResult; callers override only what the test is about. */
function result(over: Partial<SearchResult> & Pick<SearchResult, "id" | "type" | "title">): SearchResult {
  return {
    subtitle: null, avatarUrl: null, imageUrl: null, fallbackInitials: null,
    locationPreview: null, matchedReason: null, actionState: null, privacyState: null,
    accessState: null, destinationRoute: null, metadata: null, createdAt: null, startsAt: null,
    ...over,
  } as SearchResult;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. §15 TemporalFit — the term itself
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 TemporalFit (G97) — the parsed window is finally a ranking input", () => {
  const WINDOW = { startsAfter: "2026-05-01T00:00:00.000Z", startsBefore: "2026-05-02T00:00:00.000Z" };

  it("classifies inside / outside / no-time-dimension as fit / miss / neutral", () => {
    assert.equal(temporalFit("2026-05-01T19:00:00.000Z", WINDOW), "fit");
    assert.equal(temporalFit("2026-04-30T23:59:59.000Z", WINDOW), "miss", "before the lower bound is a miss");
    assert.equal(temporalFit("2026-05-02T00:00:00.000Z", WINDOW), "miss", "the upper bound is EXCLUSIVE");
    // The load-bearing one: a place, a city, a user has no start time at all and
    // must never be demoted by a time signal.
    assert.equal(temporalFit(null, WINDOW), "neutral");
    assert.equal(temporalFit(undefined, WINDOW), "neutral");
    assert.equal(temporalFit("not-a-date", WINDOW), "neutral");
    // No window ⇒ every row is neutral, which is what keeps a query with no time
    // operator byte-identical to its pre-Phase-9 behaviour.
    assert.equal(temporalFit("2026-05-01T19:00:00.000Z", null), "neutral");
    assert.equal(temporalFit("2026-05-01T19:00:00.000Z", { startsAfter: null, startsBefore: null }), "neutral");
  });

  it("boosts a fit, demotes a miss, and leaves a neutral row untouched", () => {
    const base = 0.85;
    assert.ok(applyTemporalFit(base, "2026-05-01T19:00:00.000Z", WINDOW) > base, "a fit must rise");
    assert.ok(applyTemporalFit(base, "2099-01-01T00:00:00.000Z", WINDOW) < base, "a miss must fall");
    assert.equal(applyTemporalFit(base, null, WINDOW), base, "a row with no start time is untouched");
    assert.equal(applyTemporalFit(base, "2026-05-01T19:00:00.000Z", null), base, "no window ⇒ untouched");
  });

  it("never lifts a row to the exact-match band, and never below zero", () => {
    // §9: a boosted row must not tie or beat a canonical exact match (0.99).
    assert.ok(applyTemporalFit(0.99, "2026-05-01T19:00:00.000Z", WINDOW) <= 0.99);
    assert.ok(applyTemporalFit(0.97, "2026-05-01T19:00:00.000Z", WINDOW) <= SIGNAL_CEILING);
    assert.ok(applyTemporalFit(0.99, "2026-05-01T19:00:00.000Z", WINDOW) >= 0.99, "the clamp must never DEMOTE a fit");
    assert.equal(applyTemporalFit(0.02, "2099-01-01T00:00:00.000Z", WINDOW), 0);
  });

  it("the window the gateway resolves comes from the parser that was already computing it", () => {
    // Not a re-test of extractTemporal — a statement that the two ends agree on
    // the shape, which is what makes the wiring in gateway.ts type-check into a
    // TemporalWindow at all.
    const t = extractTemporal("jazz tomorrow", "UTC").intent;
    assert.ok(t, "the parser must still recognise 'tomorrow'");
    assert.ok(typeof t!.startsAfter === "string" && typeof t!.startsBefore === "string");
    assert.equal(temporalFit(t!.startsAfter, { startsAfter: t!.startsAfter, startsBefore: t!.startsBefore }), "fit");
  });

  it("a symbolic 'when we arrive' carries no bounds, so it ranks nothing", () => {
    const t = extractTemporal("dinner when we arrive", "UTC").intent;
    assert.ok(t, "the parser recognises the deferred operator");
    assert.equal(t!.startsAfter, null);
    assert.equal(t!.startsBefore, null);
    // …and a bound-less window is dropped by the gateway before it reaches the
    // projection, which this asserts through the term itself.
    assert.equal(temporalFit("2026-05-01T19:00:00.000Z", { startsAfter: null, startsBefore: null }), "neutral");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 2. §15 TrustConfidence + §20 verification display
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 TrustConfidence (G101) and §20 verification display (G180)", () => {
  it("weights official above verified, and weights an ordinary row at zero", () => {
    assert.equal(trustConfidence(false, false), 0);
    assert.equal(trustConfidence(undefined, undefined), 0);
    assert.ok(trustConfidence(true, false) > 0);
    assert.ok(trustConfidence(false, true) > trustConfidence(true, false), "official is the stronger claim");
    assert.ok(trustConfidence(true, true) > trustConfidence(false, true), "both flags compound");
  });

  it("a verified prefix match outranks an unverified one at the same match tier", () => {
    // MUTATION-PROOF: in projection.ts drop the `applyTrustConfidence(...)`
    // wrapper (leave `tierConfidence(matchTier(...))` bare). Both rows then score
    // 0.85, orderSuggestions falls back to input order, and the unverified row —
    // seeded FIRST on purpose — leads. RED.
    const unverified = projectSearchResult(
      result({ id: "u-plain", type: "travelers", title: "Sam Rivers" }),
      "global_search", POLICY_VERSION, "Sam",
    );
    const verified = projectSearchResult(
      result({ id: "u-verified", type: "travelers", title: "Sam Rivera", verified: true }),
      "global_search", POLICY_VERSION, "Sam",
    );
    assert.ok((verified.confidence ?? 0) > (unverified.confidence ?? 0));
    const ordered = orderSuggestions([unverified, verified], 10);
    assert.equal(ordered[0]!.entityId, "u-verified");
  });

  it("the badge fields are projected, and ONLY when true", () => {
    // MUTATION-PROOF: delete `if (r.verified === true) suggestion.verified = true;`
    // from projection.ts → the first assertion goes RED.
    const v = projectSearchResult(
      result({ id: "u1", type: "travelers", title: "Ana", verified: true, isOfficial: true }),
      "global_search", POLICY_VERSION, "Ana",
    );
    assert.equal(v.verified, true);
    assert.equal(v.official, true);
    // An absent key is "not applicable", never a negative claim about a person.
    const plain = projectSearchResult(
      result({ id: "u2", type: "travelers", title: "Ben", verified: false, isOfficial: false }),
      "global_search", POLICY_VERSION, "Ben",
    );
    assert.equal("verified" in plain, false);
    assert.equal("official" in plain, false);
    const city = projectSearchResult(result({ id: "c1", type: "cities", title: "Da Nang" }), "global_search", POLICY_VERSION, "Da");
    assert.equal("verified" in city, false, "a city is not an unverified person");
  });

  it("trust never lifts a weaker match to or past a canonical exact match (§9)", () => {
    // The exact band, DERIVED from the projector rather than pinned.
    const exact = projectSearchResult(result({ id: "e", type: "cities", title: "Rosa" }), "global_search", POLICY_VERSION, "Rosa");
    const band = exact.confidence!;
    const trustedSubstring = projectSearchResult(
      result({ id: "t", type: "travelers", title: "Santa Rosa Collective", verified: true, isOfficial: true }),
      "global_search", POLICY_VERSION, "Rosa",
    );
    const untrustedSubstring = projectSearchResult(
      result({ id: "u", type: "travelers", title: "Santa Rosa Collective" }),
      "global_search", POLICY_VERSION, "Rosa",
    );
    // Without this the ceiling assertion below is VACUOUS — it would also hold
    // if the trust term did nothing at all, which is the state this whole file
    // exists to end. (Measured: removing the term leaves the `< band` assertion
    // green and only this line red.)
    assert.ok(
      (trustedSubstring.confidence ?? 0) > (untrustedSubstring.confidence ?? 0),
      "the trust boost must actually apply — otherwise the ceiling assertion proves nothing",
    );
    assert.ok(
      (trustedSubstring.confidence ?? 0) < band,
      `an official+verified weaker match (${trustedSubstring.confidence}) must stay strictly below the exact band (${band})`,
    );
  });

  it("the row's badge words come from the shared helper, so display and announcement cannot drift", () => {
    // MUTATION-PROOF: in suggestionBadges.ts drop the `official` branch → RED.
    assert.deepEqual(suggestionBadges({ official: true, verified: true }), [
      { id: "official", label: "Official" },
      { id: "verified", label: "Verified" },
    ]);
    assert.deepEqual(suggestionBadges({}), [], "an ordinary row renders no badge at all");
    assert.deepEqual(suggestionBadges({ locationPrecision: "hidden" }), [
      { id: "protected", label: "Protected location" },
    ]);
    assert.deepEqual(suggestionBadges({ locationPrecision: "approximate" }), [
      { id: "approximate", label: "Approx. location" },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3. §20/§24 Hidden Gem protection label
// ═══════════════════════════════════════════════════════════════════════════════

describe("§20 Hidden Gem protection label (G181)", () => {
  it("reads the gem search's own precision word and nothing else", () => {
    assert.equal(gemLocationPrecision({ coordsPrecision: "hidden" }), "hidden");
    assert.equal(gemLocationPrecision({ coordsPrecision: "approximate" }), "approximate");
    // "exact" is not producible by gemSearchPosition and must not be inventable here.
    assert.equal(gemLocationPrecision({ coordsPrecision: "exact" }), undefined);
    assert.equal(gemLocationPrecision(null), undefined);
    assert.equal(gemLocationPrecision({}), undefined);
  });

  it("a protected gem and a placeable gem no longer project identically", () => {
    // MUTATION-PROOF: delete the `if (precision) suggestion.locationPrecision = …`
    // line in projection.ts → both rows carry no label and the inequality is RED.
    const protectedGem = projectSearchResult(
      result({ id: "g1", type: "hidden_gems", title: "Secret Cove", metadata: { coordsPrecision: "hidden", lat: null, lng: null } }),
      "global_search", POLICY_VERSION, "Secret",
    );
    const placeable = projectSearchResult(
      result({ id: "g2", type: "hidden_gems", title: "Secret Steps", metadata: { coordsPrecision: "approximate", lat: 16.0, lng: 108.0 } }),
      "global_search", POLICY_VERSION, "Secret",
    );
    assert.equal(protectedGem.locationPrecision, "hidden");
    assert.equal(placeable.locationPrecision, "approximate");
    assert.notEqual(protectedGem.locationPrecision, placeable.locationPrecision);
  });

  it("the label carries no coordinate, and no non-gem row gets one", () => {
    const gem = projectSearchResult(
      result({ id: "g3", type: "hidden_gems", title: "Cove", metadata: { coordsPrecision: "approximate", lat: 16.123456, lng: 108.654321 } }),
      "global_search", POLICY_VERSION, "Cove",
    );
    const serialised = JSON.stringify(gem);
    assert.ok(!serialised.includes("16.123456"), "the label must not drag the centroid along");
    assert.ok(!serialised.includes("108.654321"));
    // A place carries coordsPrecision in metadata too on some paths; the label is
    // a HIDDEN GEM protection label and must not appear on anything else.
    const place = projectSearchResult(
      result({ id: "p1", type: "places", title: "Cove Cafe", metadata: { coordsPrecision: "approximate" } }),
      "global_search", POLICY_VERSION, "Cove",
    );
    assert.equal(place.locationPrecision, undefined);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 4. END TO END — the window reaches the projection through the real gateway
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 TemporalFit end-to-end through POST /input-assistance/suggest", () => {
  /** Local midnight + 30h ⇒ inside tomorrow's window on any run date. */
  function tomorrowAfternoonIso(): string {
    const now = new Date();
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return new Date(midnight + 30 * 3600_000).toISOString();
  }

  it("an event inside the parsed window leads one outside it, on the same match tier", async () => {
    // MUTATION-PROOF: in gateway.ts replace the resolved `temporalWindow` with a
    // literal `null` (or drop `{ temporalWindow }` from the projectSearchResult
    // call). Both events then score the same tier, ordering falls back to input
    // order, and `evt-far` — seeded FIRST for exactly this reason — leads. RED.
    setup({
      events: [
        // Seeded FIRST so a broken signal is visible as "input order won".
        { id: "evt-far", title: "Tomorrow Land", host_id: HOST, city: "Da Nang", country: "Vietnam",
          starts_at: "2099-01-01T00:00:00.000Z", visibility: "public", state: "published", created_at: "2026-01-01T00:00:00Z" },
        { id: "evt-near", title: "Tomorrow Lane", host_id: HOST, city: "Da Nang", country: "Vietnam",
          starts_at: tomorrowAfternoonIso(), visibility: "public", state: "published", created_at: "2026-01-01T00:00:00Z" },
      ],
      profiles: [{ id: HOST, account_status: "active" }],
      event_rsvps: [], blocks: [], user_privacy_settings: [], canonical_locations: [],
    });

    const r = await suggest({ context: "global_search", text: "tomorrow", tz: "UTC" });
    const body = await r.json() as any;
    const events = body.suggestions.filter((s: any) => s.entityType === "event");
    assert.equal(events.length, 2, "both events must still be RETURNED — this is a ranking term, not a filter");
    assert.equal(events[0].entityId, "evt-near", "the event inside the window must lead");
    assert.ok(
      (events[0].confidence ?? 0) > (events[1].confidence ?? 0),
      "and it must lead BECAUSE of confidence, not by luck of input order",
    );
  });

  it("the same query with no time operator leaves both events at an identical score", async () => {
    // The control. Without this the test above could pass for a reason that has
    // nothing to do with the window (e.g. a title-length tiebreak).
    setup({
      events: [
        { id: "evt-far", title: "Harbour Land", host_id: HOST, city: "Da Nang", country: "Vietnam",
          starts_at: "2099-01-01T00:00:00.000Z", visibility: "public", state: "published", created_at: "2026-01-01T00:00:00Z" },
        { id: "evt-near", title: "Harbour Lane", host_id: HOST, city: "Da Nang", country: "Vietnam",
          starts_at: tomorrowAfternoonIso(), visibility: "public", state: "published", created_at: "2026-01-01T00:00:00Z" },
      ],
      profiles: [{ id: HOST, account_status: "active" }],
      event_rsvps: [], blocks: [], user_privacy_settings: [], canonical_locations: [],
    });

    const r = await suggest({ context: "global_search", text: "harbour", tz: "UTC" });
    const body = await r.json() as any;
    const events = body.suggestions.filter((s: any) => s.entityType === "event");
    assert.equal(events.length, 2);
    assert.equal(
      events[0].confidence, events[1].confidence,
      "with no time operator the two events must be indistinguishable — otherwise the test above proves nothing",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 5. §15 SpamRisk (G106) + §36 keyword-stuffing resistance (G231)
//
// Both rows read "no signal anywhere in the layer" — no term-frequency,
// repetition or stuffing heuristic existed in `lib/inputAssistance/` or in the
// searchers it calls, so a listing that repeated its keywords ranked exactly
// like one that did not.
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 SpamRisk (G106) / §36 keyword stuffing (G231) — the term itself", () => {
  it("scores a stuffed string above a clean one of the same length", () => {
    // MUTATION-PROOF: make spamRisk() return 0 unconditionally → RED.
    const stuffed = spamRisk("bangkok tour bangkok tour bangkok tour bangkok");
    const clean = spamRisk("Bangkok street food walking tour with a local guide");
    assert.ok(stuffed > 0.2, `expected a repetition signal, got ${stuffed}`);
    assert.equal(clean, 0, `ordinary prose must score zero, got ${clean}`);
    assert.ok(stuffed > clean);
  });

  it("catches keyword banners and separator chains, not ordinary names", () => {
    assert.ok(spamRisk("BEST CHEAP TOURS BANGKOK NOW") > 0, "an all-caps keyword banner");
    assert.ok(spamRisk("tours | bangkok | cheap | best | guide") > 0, "a separator chain");
    assert.equal(spamRisk("BBQ"), 0, "a short name is never spam");
    assert.equal(spamRisk("Sky36 Rooftop Bar"), 0);
    assert.equal(spamRisk("Bún Chả Hương Liên"), 0);
  });

  it("demotes, never removes, and is the identity on a clean row", () => {
    const base = 0.85;
    assert.equal(applySpamRisk(base, "Sky36 Rooftop Bar"), base, "clean rows are byte-identical");
    const demoted = applySpamRisk(base, "bangkok tour bangkok tour bangkok tour bangkok");
    assert.ok(demoted < base);
    assert.ok(demoted >= base - SPAM_MAX_PENALTY, "the penalty is bounded");
    assert.ok(demoted > 0, "a demotion is never a deletion");
  });
});

describe("§36 keyword stuffing end-to-end (G231) — a stuffed place loses to a clean one", () => {
  it("the clean listing outranks the stuffed listing on the same query", async () => {
    // RED BEFORE THE FIX: with no SpamRisk term both rows scored the same match
    // tier and input order decided — and the stuffed row is seeded FIRST here
    // for exactly that reason.
    setup({
      discovery_places: [
        { id: "p-stuffed", name: "Bangkok Tour Bangkok Tour Bangkok Tour Bangkok", city: "Bangkok",
          blurb: null, image_url: null, header_image_source: null, image_source_type: null,
          image_accuracy_status: null, category: "tour", primary_category: "tour",
          lat: 13.7, lng: 100.5, canonical_location_id: null, created_at: "2026-01-01T00:00:00Z",
          submitted_by: null, status: "active", saved_count: 0 },
        { id: "p-clean", name: "Bangkok Tour Collective", city: "Bangkok",
          blurb: null, image_url: null, header_image_source: null, image_source_type: null,
          image_accuracy_status: null, category: "tour", primary_category: "tour",
          lat: 13.7, lng: 100.5, canonical_location_id: null, created_at: "2026-01-01T00:00:00Z",
          submitted_by: null, status: "active", saved_count: 0 },
      ],
      blocks: [], user_privacy_settings: [], canonical_locations: [],
    });
    const r = await suggest({ context: "place_picker", text: "bangkok tour" });
    const body = await r.json() as any;
    const places = body.suggestions.filter((s: any) => s.entityType === "place");
    assert.equal(places.length, 2, "both rows are still RETURNED — this is a ranking term, not a filter");
    assert.equal(places[0].entityId, "p-clean", "the clean listing must lead");
    assert.ok((places[0].confidence ?? 0) > (places[1].confidence ?? 0));
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 6. §15 Diversity (G102) — a score term, not a side effect of slot allocation
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 Diversity (G102) — repeats within one type are spread", () => {
  it("demotes each repeat of a display signature, progressively and with a cap", () => {
    // MUTATION-PROOF: return `rows` unchanged from applyDiversity → RED.
    const rows = [
      { type: "entity", label: "Street Food Tour", subtitle: "Bangkok", confidence: 0.9 },
      { type: "entity", label: "street food tour", subtitle: "Bangkok", confidence: 0.9 },
      { type: "entity", label: "The Street Food Tour", subtitle: "Bangkok", confidence: 0.9 },
      { type: "entity", label: "Rooftop Bar", subtitle: "Bangkok", confidence: 0.9 },
    ];
    const out = applyDiversity(rows);
    assert.equal(out[0]!.confidence, 0.9, "the first of a run keeps its score");
    assert.ok(Math.abs(out[1]!.confidence! - (0.9 - DIVERSITY_STEP)) < 1e-9);
    assert.ok(Math.abs(out[2]!.confidence! - (0.9 - 2 * DIVERSITY_STEP)) < 1e-9);
    assert.equal(out[3]!.confidence, 0.9, "a different signature is untouched");
    assert.ok(2 * DIVERSITY_STEP <= DIVERSITY_MAX_PENALTY);
  });

  it("never lets one assistance type suppress another (§9 order is untouched)", () => {
    const rows = [
      { type: "entity", label: "Bangkok", confidence: 0.9 },
      { type: "recent", label: "Bangkok", confidence: 0.7 },
    ];
    const out = applyDiversity(rows);
    assert.equal(out[1]!.confidence, 0.7, "a recent row is not a repeat of an entity row");
  });

  it("is byte-identical on a list with no repeats", () => {
    const rows = [{ type: "entity", label: "A", confidence: 0.5 }, { type: "entity", label: "B", confidence: 0.5 }];
    assert.equal(applyDiversity(rows), rows, "the identity case returns the SAME array");
    assert.equal(diversitySignature("The Rooftop", "Bangkok"), diversitySignature("rooftop", "bangkok"));
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 7. §18 task feasibility (G122/G124/G125) + §15 TripFit (G96) + §16 carryover (G107)
//
// `filterInfeasibleCandidates` had exactly ONE caller — duplicate candidates in
// creation contexts. The main pipeline never called it, so "remove or demote
// infeasible options", "outside Trip date/time window" and "outside selected
// city/area" had no effect on an ordinary suggestion list, and the whole of
// carryover was an exact-cityId reorder.
// ═══════════════════════════════════════════════════════════════════════════════

const TRIP_ID = "ee000000-0000-4000-a000-000000000009";
const BKK_ID = "canon-bangkok";

/**
 * THE TRIP WINDOW IS AHEAD OF THE CLOCK, ALWAYS.
 *
 * This Trip is "upcoming" and the suggestion pipeline serves only events that
 * have not started, so the window and the two events have to be ahead of
 * whatever clock the suite runs on. Pinned to 2026-12-01..10 they were, until
 * 2026-12-10 — after which the event search returns nothing, `events.length`
 * is 0 instead of 2, and the failure reads as "the G124 demotion stopped
 * demoting" rather than "the fixture expired". Same failure mode as the three
 * bombs of 2026-09-15, in a file carrying no `2026-09-1x` date.
 *
 * Derived from the clock the assertions are judged against, keeping the only
 * structure they depend on: the OUT-of-window event is EARLIER than the
 * in-window one (the underlying search orders by `starts_at` ascending, so the
 * wrong row leads on its own and the demotion is a reordering the test can
 * see), and both are still in the future.
 */
const DAY_MS = 24 * 60 * 60 * 1_000;
const tripDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);
/** The Trip's window: opens in 90 days, closes in 99. */
const TRIP_WINDOW_START = tripDay(90);
const TRIP_WINDOW_END = tripDay(99);
/** Inside the window; and outside it but still ahead of the clock. */
const EVENT_INSIDE_ISO = `${tripDay(94)}T12:00:00.000Z`;
const EVENT_OUTSIDE_ISO = `${tripDay(30)}T12:00:00.000Z`;

function bkkTripState(extra: FakeState = {}): FakeState {
  return {
    trips: [{
      id: TRIP_ID, destination_city: "Bangkok", destination_country: "Thailand",
      start_date: TRIP_WINDOW_START, end_date: TRIP_WINDOW_END, status: "upcoming",
      destination_lat: 13.7563, destination_lng: 100.5018,
    }],
    canonical_locations: [{
      id: BKK_ID, kind: "city", name: "Bangkok", normalized_name: "bangkok", search_key: "bangkok",
      display_name: "Bangkok, Thailand", city: null, region: null, country: "Thailand",
      country_code: "TH", postal_code: null, lat: 13.7563, lng: 100.5018, provider_ids: {}, aliases: [],
    }],
    blocks: [], user_privacy_settings: [], profiles: [{ id: HOST, account_status: "active" }],
    event_rsvps: [],
    ...extra,
  };
}

describe("§16/§18 task constraint (G107/G122/G125) — the pure resolver", () => {
  it("reads the Trip's city and date window from the session context", async () => {
    const sc = makeFakeClient(bkkTripState()) as any;
    const c = await resolveTaskConstraint(sc, { tripId: TRIP_ID });
    assert.equal(c.city, "Bangkok");
    assert.equal(c.windowStart, TRIP_WINDOW_START);
    assert.equal(c.windowEnd, `${TRIP_WINDOW_END}T23:59:59.999Z`, "the Trip's LAST evening is inside the window");
    assert.ok(!isEmptyConstraint(c));
  });

  it("a session with no task issues no query and constrains nothing", async () => {
    const sc = makeFakeClient(bkkTripState()) as any;
    const c = await resolveTaskConstraint(sc, undefined);
    assert.deepEqual(c, EMPTY_TASK_CONSTRAINT);
    assert.ok(isEmptyConstraint(c));
    assert.equal(classifyFeasibility([result({ id: "x", type: "places", title: "X" })], c).demotedIds.size, 0);
  });

  it("classifies out-of-city and out-of-window rows, and never a city row", () => {
    const c = {
      cityId: null, city: "Bangkok", country: "Thailand", tripId: TRIP_ID,
      windowStart: "2026-12-01", windowEnd: "2026-12-10T23:59:59.999Z",
    };
    const rows = [
      result({ id: "in-city", type: "places", title: "Rooftop", locationPreview: "Bangkok" }),
      result({ id: "out-city", type: "places", title: "Rooftop", locationPreview: "Da Nang" }),
      result({ id: "in-window", type: "events", title: "Party", locationPreview: "Bangkok, Thailand", startsAt: "2026-12-05T19:00:00Z" }),
      result({ id: "out-window", type: "events", title: "Party", locationPreview: "Bangkok, Thailand", startsAt: "2027-06-05T19:00:00Z" }),
      result({ id: "a-city", type: "cities", title: "Da Nang", locationPreview: "Vietnam" }),
    ];
    const v = classifyFeasibility(rows, c);
    assert.ok(!v.demotedIds.has("in-city"));
    assert.ok(v.demotedIds.has("out-city"), "§18: outside the selected city → demoted");
    assert.ok(!v.demotedIds.has("in-window"));
    assert.ok(v.demotedIds.has("out-window"), "§18: outside the Trip date window → demoted");
    assert.ok(!v.demotedIds.has("a-city"), "a CITY row is never demoted for being another city");
    assert.ok(v.tripFitIds.has("in-city"), "§15 TripFit: a candidate in the Trip city");
    assert.ok(!v.tripFitIds.has("out-city"));
  });

  it("the terms themselves demote and boost within bounds", () => {
    assert.equal(applyFeasibility(0.9, false), 0.9);
    assert.ok(Math.abs(applyFeasibility(0.9, true) - (0.9 - INFEASIBLE_DEMOTION)) < 1e-9);
    assert.equal(applyFeasibility(0.1, true), 0, "never negative");
    assert.equal(applyTripFit(0.5, false), 0.5);
    assert.ok(Math.abs(applyTripFit(0.5, true) - (0.5 + TRIP_FIT_BOOST)) < 1e-9);
    assert.ok(applyTripFit(0.99, true) <= 0.99, "TripFit cannot pull an exact match DOWN");
  });
});

describe("§18 task feasibility end-to-end (G122/G124/G125/G96/G107)", () => {
  it("a place outside the Trip's city is DEMOTED, not removed", async () => {
    // RED BEFORE THE FIX: the main pipeline never called filterInfeasibleCandidates,
    // so both rows scored identically and the out-of-city row — seeded FIRST —
    // led the list.
    setup(bkkTripState({
      discovery_places: [
        { id: "p-far", name: "Rooftop Bar One", city: "Da Nang", blurb: null, image_url: null,
          header_image_source: null, image_source_type: null, image_accuracy_status: null,
          category: "bar", primary_category: "bar", lat: 16.0, lng: 108.2,
          canonical_location_id: null, created_at: "2026-01-01T00:00:00Z", submitted_by: null,
          status: "active", saved_count: 0 },
        { id: "p-near", name: "Rooftop Bar Two", city: "Bangkok", blurb: null, image_url: null,
          header_image_source: null, image_source_type: null, image_accuracy_status: null,
          category: "bar", primary_category: "bar", lat: 13.7, lng: 100.5,
          canonical_location_id: null, created_at: "2026-01-01T00:00:00Z", submitted_by: null,
          status: "active", saved_count: 0 },
      ],
    }));
    const r = await suggest({
      context: "place_picker", text: "rooftop bar",
      sessionContext: { tripId: TRIP_ID },
    });
    const body = await r.json() as any;
    const places = body.suggestions.filter((s: any) => s.entityType === "place");
    assert.equal(places.length, 2, "§18 says demote — the far row must still be reachable");
    assert.equal(places[0].entityId, "p-near", "the Trip-city row must lead");
    assert.ok((places[0].confidence ?? 0) > (places[1].confidence ?? 0));
  });

  it("the SAME request without a Trip leaves the two rows indistinguishable (the control)", async () => {
    setup(bkkTripState({
      discovery_places: [
        { id: "p-far", name: "Rooftop Bar One", city: "Da Nang", blurb: null, image_url: null,
          header_image_source: null, image_source_type: null, image_accuracy_status: null,
          category: "bar", primary_category: "bar", lat: 16.0, lng: 108.2,
          canonical_location_id: null, created_at: "2026-01-01T00:00:00Z", submitted_by: null,
          status: "active", saved_count: 0 },
        { id: "p-near", name: "Rooftop Bar Two", city: "Bangkok", blurb: null, image_url: null,
          header_image_source: null, image_source_type: null, image_accuracy_status: null,
          category: "bar", primary_category: "bar", lat: 13.7, lng: 100.5,
          canonical_location_id: null, created_at: "2026-01-01T00:00:00Z", submitted_by: null,
          status: "active", saved_count: 0 },
      ],
    }));
    const r = await suggest({ context: "place_picker", text: "rooftop bar" });
    const body = await r.json() as any;
    const places = body.suggestions.filter((s: any) => s.entityType === "place");
    assert.equal(places.length, 2);
    assert.equal(
      places[0].confidence, places[1].confidence,
      "with no task context the two rows must be identical — otherwise the test above proves nothing",
    );
  });

  it("an event outside the Trip's date window is demoted (§18 G124)", async () => {
    setup(bkkTripState({
      events: [
        // Seeded first AND earliest, so the underlying event search (which orders
        // by starts_at ascending) puts the OUT-OF-WINDOW row first on its own.
        { id: "evt-outside", title: "Riverside Bazaar Autumn", host_id: HOST, city: "Bangkok", country: "Thailand",
          starts_at: EVENT_OUTSIDE_ISO, visibility: "public", state: "published", created_at: "2026-01-01T00:00:00Z" },
        { id: "evt-inside", title: "Riverside Bazaar Winter", host_id: HOST, city: "Bangkok", country: "Thailand",
          starts_at: EVENT_INSIDE_ISO, visibility: "public", state: "published", created_at: "2026-01-01T00:00:00Z" },
      ],
    }));
    const r = await suggest({
      context: "global_search", text: "riverside bazaar",
      sessionContext: { tripId: TRIP_ID },
    });
    const body = await r.json() as any;
    const events = body.suggestions.filter((s: any) => s.entityType === "event");
    assert.equal(events.length, 2, "demoted, not filtered");
    assert.equal(events[0].entityId, "evt-inside", "the in-window event must lead");
    assert.ok(
      (events[0].confidence ?? 0) > (events[1].confidence ?? 0),
      "and it must lead BECAUSE of the window demotion, not by input order",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 8. §36 Impersonation (G233) — a confusable-handle demotion
//
// What existed was `account_status` filtering (a different fact about a
// different account) and, since Phase 9, the verified/official BADGES — which
// tell a reader what the genuine account looks like and do nothing to the copy.
// A handle built to be misread as a verified account's ranked exactly like any
// other substring match.
//
// The within-answer rule alone left two holes — an impersonator without its
// target in the answer, and BUSINESSES. The last test here pins the first
// hole's boundary (no genuine twin ANYWHERE); both are closed by the index
// (impersonationIndex.ts) and proven in the G233 index blocks at file end.
// ═══════════════════════════════════════════════════════════════════════════════

describe("§36 impersonation (G233) — the confusable signature", () => {
  it("folds the substitutions an impersonating handle actually uses", () => {
    // MUTATION-PROOF: delete any one `.replace(...)` in handleSignature → the
    // corresponding equality below goes RED.
    const real = handleSignature("@portava");
    assert.equal(handleSignature("@p0rtava"), real, "digit-for-letter");
    assert.equal(handleSignature("@portavaa"), real, "a doubled letter");
    assert.equal(handleSignature("@port_ava"), real, "a separator");
    assert.equal(handleSignature("PORTAVA"), real, "case");
    assert.equal(handleSignature("@po" + "rn" + "ava"), handleSignature("@pomava"), "rn → m");
  });

  it("does NOT collapse two genuinely different handles", () => {
    // The narrowness IS the design: an edit-distance rule would fire on two
    // real people with similar names, and nothing here could tell those apart
    // from an impersonation.
    assert.notEqual(handleSignature("@sarah_travels"), handleSignature("@sara_travels"));
    assert.notEqual(handleSignature("@bangkok_eats"), handleSignature("@bangkok_beats"));
    assert.equal(handleSignature("@ab"), "", "too short to be a handle");
    assert.equal(handleSignature(null), "");
    assert.equal(handleSignature("@___"), "", "nothing survives the fold");
  });

  it("demotes the unverified twin, never the verified one, and never removes a row", () => {
    // MUTATION-PROOF: return `rows` unchanged from applyImpersonationRisk → RED.
    const rows = [
      { entityType: "user", subtitle: "@p0rtava", confidence: 0.9 },
      { entityType: "user", subtitle: "@portava", confidence: 0.85, verified: true },
    ];
    const out = applyImpersonationRisk(rows);
    assert.equal(out.length, 2, "a suspicion is not a moderation verdict — both rows survive");
    assert.ok(Math.abs(out[0]!.confidence! - (0.9 - IMPERSONATION_DEMOTION)) < 1e-9);
    assert.equal(out[1]!.confidence, 0.85, "the genuine account is untouched");
    assert.ok(out[0]!.confidence! < out[1]!.confidence!, "and the genuine account now leads");
    assert.ok(out[0]!.confidence! > 0, "a demotion is never a deletion");
  });

  it("is byte-identical when nothing in the answer is verified", () => {
    const rows = [
      { entityType: "user", subtitle: "@p0rtava", confidence: 0.9 },
      { entityType: "user", subtitle: "@portava", confidence: 0.85 },
    ];
    assert.equal(applyImpersonationRisk(rows), rows, "the identity case returns the SAME array");
  });

  it("never fires on a row that is not a person, whatever its subtitle says", () => {
    const rows = [
      { entityType: "place", subtitle: "@portava", confidence: 0.9 },
      { entityType: "user", subtitle: "@portava", confidence: 0.85, official: true },
    ];
    const out = applyImpersonationRisk(rows);
    assert.equal(out[0]!.confidence, 0.9, "a venue is not an impersonating handle");
  });
});

describe("§36 impersonation end-to-end (G233) — through POST /input-assistance/suggest", () => {
  const REAL = "bb000000-0000-4000-a000-000000000002";
  const FAKE = "cc000000-0000-4000-a000-000000000003";

  function person(id: string, handle: string, name: string, verified: boolean) {
    return {
      id, handle, username: handle, name, display_name: name, avatar_url: null,
      is_private: false, home_city: null, home_country: null, account_status: "active",
      verified, is_official: false, show_profile_picture_publicly: true,
    };
  }

  it("the verified account leads its confusable copy on the query they both match", async () => {
    // RED BEFORE THE FIX: with no impersonation term the two rows scored the
    // same match tier (both titles are "Portava Travel"), order fell back to
    // input order, and the FAKE — seeded first for exactly this reason — led.
    setup({
      profiles: [
        person(FAKE, "p0rtava", "Portava Travel", false),
        person(REAL, "portava", "Portava Travel", true),
      ],
      profile_privacy_settings: [
        { user_id: FAKE, show_real_name: true, allow_profile_discovery: true },
        { user_id: REAL, show_real_name: true, allow_profile_discovery: true },
      ],
      blocks: [], user_privacy_settings: [], user_follows: [], friend_requests: [],
      user_friendships: [], canonical_locations: [],
    });

    const r = await suggest({ context: "global_search", text: "Portava Travel" });
    const body = await r.json() as any;
    const people = body.suggestions.filter((s: any) => s.entityType === "user");
    assert.equal(people.length, 2, "both rows are still RETURNED — a demotion, not a removal");
    assert.equal(people[0].entityId, REAL, "the verified account must lead");
    assert.equal(people[0].verified, true, "and the reader is told which one it is (§28 G180)");
    assert.ok(
      (people[0].confidence ?? 0) > (people[1].confidence ?? 0),
      "and it must lead BECAUSE of confidence, not by luck of input order",
    );
  });

  it("CONTROL: two unrelated handles are left at an identical score", async () => {
    // Without this the test above could pass for a reason that has nothing to
    // do with the term — the trust boost alone would also lift the verified row.
    // Here NEITHER row is verified, so nothing may move.
    setup({
      profiles: [
        person(FAKE, "sara_travels", "Sara Travel", false),
        person(REAL, "sarah_travels", "Sara Travel", false),
      ],
      profile_privacy_settings: [
        { user_id: FAKE, show_real_name: true, allow_profile_discovery: true },
        { user_id: REAL, show_real_name: true, allow_profile_discovery: true },
      ],
      blocks: [], user_privacy_settings: [], user_follows: [], friend_requests: [],
      user_friendships: [], canonical_locations: [],
    });

    const r = await suggest({ context: "global_search", text: "Sara Travel" });
    const body = await r.json() as any;
    const people = body.suggestions.filter((s: any) => s.entityType === "user");
    assert.equal(people.length, 2);
    assert.equal(
      people[0].confidence, people[1].confidence,
      "two similar but unverified handles must stay indistinguishable",
    );
  });

  it("THE HOLE's boundary, pinned: an impersonator with NO genuine twin anywhere is not demoted", async () => {
    // This is not a wish — it is the boundary of the rule, asserted so nobody
    // reads the term as broader coverage than it has. No verified twin exists
    // in this answer OR in the profiles the index reads, so the copy ranks
    // exactly as it did before. A twin outside the answer is the index's case
    // ("§36 impersonation — the index (G233)" at the end of this file).
    setup({
      profiles: [person(FAKE, "p0rtava", "Portava Travel", false)],
      profile_privacy_settings: [{ user_id: FAKE, show_real_name: true, allow_profile_discovery: true }],
      blocks: [], user_privacy_settings: [], user_follows: [], friend_requests: [],
      user_friendships: [], canonical_locations: [],
    });

    const r = await suggest({ context: "global_search", text: "Portava Travel" });
    const body = await r.json() as any;
    const people = body.suggestions.filter((s: any) => s.entityType === "user");
    assert.equal(people.length, 1);
    const alone = people[0].confidence ?? 0;

    // The same row, with its target present, IS demoted — so the number above
    // is the undemoted score and this comparison is not vacuous.
    setup({
      profiles: [
        person(FAKE, "p0rtava", "Portava Travel", false),
        person(REAL, "portava", "Portava Travel", true),
      ],
      profile_privacy_settings: [
        { user_id: FAKE, show_real_name: true, allow_profile_discovery: true },
        { user_id: REAL, show_real_name: true, allow_profile_discovery: true },
      ],
      blocks: [], user_privacy_settings: [], user_follows: [], friend_requests: [],
      user_friendships: [], canonical_locations: [],
    });
    const r2 = await suggest({ context: "global_search", text: "Portava Travel" });
    const body2 = await r2.json() as any;
    const withTarget = body2.suggestions.find((s: any) => s.entityId === FAKE);
    assert.ok(
      (withTarget.confidence ?? 0) < alone,
      "co-occurrence is the whole trigger — that is the coverage G233 still lacks",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// §15 PrivacyRisk (census G103) — the subtracted term that had no producer
//
// MUTATION LOG (each applied, watched go RED, reverted, `git diff` clean):
//   P1 projection.ts: drop the `applyPrivacyRisk(…, privacyRisk(r))` wrapper →
//      "a private person ranks below a public one on the same tier" and the
//      end-to-end gem test go RED (input order wins; the restricted row is
//      seeded FIRST for that reason).
//   P2 rankingSignals.ts: `isPrivate === false ? 0 : 1` → `isPrivate === true
//      ? 1 : 0` (fail OPEN on an unknown person) → "an unknown answer about a
//      person is the restrictive one" RED.
//   P3 rankingSignals.ts: `coordsPrecision === 'approximate' ? 0 : 1` →
//      `coordsPrecision === 'hidden' ? 1 : 0` → "a gem precision this build
//      cannot name counts as hidden" RED.
//   P4 rankingSignals.ts: PRIVACY_RISK_DEMOTION 0.004 → 0.006 (≥ the 0.005
//      headroom) → "the demotion is smaller than the headroom the real ceilings
//      leave" RED; 0.004 → 0.1 (the first size, verifier F2) also turns "a private
//      EXACT match still leads an OFFICIAL or TRIP-FIT public PREFIX match" RED.
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 PrivacyRisk (G103) — the term itself", () => {
  it("is 1 only for a row whose subject restricted its own exposure", () => {
    assert.equal(privacyRisk({ type: "travelers", privacyState: { isPrivate: true } }), 1);
    assert.equal(privacyRisk({ type: "buddies", privacyState: { isPrivate: true } }), 1);
    assert.equal(privacyRisk({ type: "travelers", privacyState: { isPrivate: false } }), 0);
    assert.equal(privacyRisk({ type: "hidden_gems", metadata: { coordsPrecision: "hidden" } }), 1);
    assert.equal(privacyRisk({ type: "hidden_gems", metadata: { coordsPrecision: "approximate" } }), 0);
    // Rows that are not people or gems never carry risk, whatever their bag says.
    assert.equal(privacyRisk({ type: "places", metadata: { coordsPrecision: "hidden" } }), 0);
    assert.equal(privacyRisk({ type: "events", privacyState: { isPrivate: true } }), 0);
    assert.equal(privacyRisk({ type: "cities", privacyState: null }), 0);
  });

  it("an unknown answer about a person is the restrictive one (fail-closed)", () => {
    assert.equal(privacyRisk({ type: "travelers", privacyState: null }), 1);
    assert.equal(privacyRisk({ type: "travelers" }), 1);
    assert.equal(privacyRisk({ type: "travelers", privacyState: { isPublic: true } }), 1,
      "only an explicit isPrivate:false clears a person row");
  });

  it("a gem precision this build cannot name counts as hidden (fail-closed)", () => {
    assert.equal(privacyRisk({ type: "hidden_gems", metadata: null }), 1);
    assert.equal(privacyRisk({ type: "hidden_gems", metadata: { coordsPrecision: "exact" } }), 1);
    assert.equal(privacyRisk({ type: "hidden_gems", metadata: {} }), 1);
  });

  it("demotes by a bounded amount, never below zero, and is the identity at risk 0", () => {
    assert.equal(applyPrivacyRisk(0.85, 0), 0.85);
    assert.equal(applyPrivacyRisk(0.85, 1), 0.85 - PRIVACY_RISK_DEMOTION);
    assert.equal(applyPrivacyRisk(PRIVACY_RISK_DEMOTION / 2, 1), 0, "never below zero");
    assert.equal(applyPrivacyRisk(0.6, 5), 0.6 - PRIVACY_RISK_DEMOTION, "risk is clamped to 1");
  });

  it("a private person ranks below a public one on the same tier — demoted, not removed", () => {
    const priv = projectSearchResult(
      result({ id: "u-private", type: "travelers", title: "Sam Rivers", privacyState: { isPrivate: true } }),
      "global_search", POLICY_VERSION, "Sam",
    );
    const pub = projectSearchResult(
      result({ id: "u-public", type: "travelers", title: "Sam Rivera", privacyState: { isPrivate: false } }),
      "global_search", POLICY_VERSION, "Sam",
    );
    assert.ok((pub.confidence ?? 0) > (priv.confidence ?? 0));
    const ordered = orderSuggestions([priv, pub], 10);
    assert.deepEqual(ordered.map((s) => s.entityId), ["u-public", "u-private"], "both returned, public first");
  });

  it("never across a match tier: a private EXACT match still leads a public PREFIX match", () => {
    const privExact = projectSearchResult(
      result({ id: "u-exact", type: "travelers", title: "Sam", privacyState: { isPrivate: true } }),
      "global_search", POLICY_VERSION, "Sam",
    );
    const pubPrefix = projectSearchResult(
      result({ id: "u-prefix", type: "travelers", title: "Samantha", privacyState: { isPrivate: false } }),
      "global_search", POLICY_VERSION, "Sam",
    );
    assert.ok((privExact.confidence ?? 0) > (pubPrefix.confidence ?? 0),
      `someone who types a private friend's exact name must still find them first (${privExact.confidence} vs ${pubPrefix.confidence})`);
  });

  it("CONTROL: two public rows on the same tier stay identical (the term moves nothing else)", () => {
    const a = projectSearchResult(result({ id: "a", type: "travelers", title: "Sam Rivers", privacyState: { isPrivate: false } }),
      "global_search", POLICY_VERSION, "Sam");
    const b = projectSearchResult(result({ id: "b", type: "places", title: "Sam Rivera Cafe" }),
      "global_search", POLICY_VERSION, "Sam");
    assert.equal(a.confidence, b.confidence);
  });
});

describe("§15 PrivacyRisk end-to-end (G103) — through POST /input-assistance/suggest", () => {
  it("a gem whose position may not be surfaced is demoted below a placeable one, and both are returned", async () => {
    setup({
      hidden_gems: [
        // Seeded FIRST so a missing term is visible as "input order won".
        { id: "g-protected", name: "Lantern Steps", city: "Hoi An", country: "Vietnam", submitted_by: HOST,
          category: "viewpoint", status: "active", created_at: "2026-01-02T00:00:00Z",
          sensitivity_level: "protected", approx_latitude: 15.88, approx_longitude: 108.33 },
        { id: "g-approx", name: "Lantern Stairs", city: "Hoi An", country: "Vietnam", submitted_by: HOST,
          category: "viewpoint", status: "active", created_at: "2026-01-01T00:00:00Z",
          sensitivity_level: "approximate", approx_latitude: 15.87, approx_longitude: 108.32 },
      ],
      profiles: [{ id: HOST, account_status: "active" }],
      blocks: [], user_privacy_settings: [], canonical_locations: [],
    });
    const r = await suggest({ context: "global_search", text: "lantern" });
    assert.equal(r.status, 200);
    const body = await r.json() as any;
    const gems = body.suggestions.filter((s: any) => s.entityType === "hidden_gem");
    assert.equal(gems.length, 2, "both gems are still RETURNED — this is a ranking term, not a filter");
    assert.equal(gems[0].entityId, "g-approx", "the placeable gem must lead");
    assert.equal(gems[1].entityId, "g-protected");
    assert.ok((gems[0].confidence ?? 0) > (gems[1].confidence ?? 0), "and lead BECAUSE of confidence");
    // The demotion is a number, never a disclosure: no risk word reaches the wire.
    assert.ok(!JSON.stringify(body).includes("privacyRisk"));
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// §15 Staleness (census G104, lead ruling 2026-10-07 / PR-D2-4)
//
// MUTATION LOG (each applied, watched go RED, reverted, `git diff` clean):
//   S1 projection.ts: drop the `applyStaleness(…, staleness(…))` wrapper → "a
//      due-but-not-started event ranks below an upcoming one" and the
//      end-to-end test go RED.
//   S2 rankingSignals.ts: drop the `state === 'started'` early return → "a
//      STARTED event is live, not stale" RED (unit and end-to-end control).
//   S3 rankingSignals.ts: drop the window guard → "nothing is stale when the
//      user asked about a time" RED.
//   S4 rankingSignals.ts: drop the `completed` branch → "a COMPLETED event is
//      stale even with a future start" RED.
//   S5 rankingSignals.ts: STALENESS_DEMOTION 0.004 → 0.006, and → 0.08 (the
//      first size) → the headroom test RED. (At 0.08 a TRIP-FIT prefix event at
//      0.90 still trails the stale exact one at 0.91; it is a personalised or
//      live-boosted prefix at 0.985 that would cross, which only the headroom
//      test can see — measured.)
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 Staleness (G104) — the term itself", () => {
  const NOW = Date.parse("2026-10-07T12:00:00.000Z");
  const PAST = "2026-10-07T11:00:00.000Z";
  const FUTURE = "2026-10-08T12:00:00.000Z";
  const ev = (status: string | undefined, startsAt: string | null) =>
    ({ type: "events", startsAt, metadata: status === undefined ? {} : { status } });

  it("a COMPLETED event is stale even with a future start", () => {
    assert.equal(staleness(ev("completed", PAST), null, NOW), 1);
    assert.equal(staleness(ev("completed", FUTURE), null, NOW), 1);
    assert.equal(staleness(ev("completed", null), null, NOW), 1);
  });

  it("an event whose start has passed and that is not started is stale, whatever else its state says", () => {
    for (const st of ["open", "full", "waitlist", undefined, "some_future_label"]) {
      assert.equal(staleness(ev(st, PAST), null, NOW), 1, `state ${String(st)}`);
    }
  });

  it("a STARTED event is live, not stale; a future event is not stale; an unparseable start proves nothing", () => {
    assert.equal(staleness(ev("started", PAST), null, NOW), 0);
    assert.equal(staleness(ev("open", FUTURE), null, NOW), 0);
    assert.equal(staleness(ev("open", "not-a-date"), null, NOW), 0);
    assert.equal(staleness(ev("open", null), null, NOW), 0);
  });

  it("nothing is stale when the user asked about a time (a window with a bound)", () => {
    const yesterday = { startsAfter: "2026-10-06T00:00:00.000Z", startsBefore: "2026-10-07T00:00:00.000Z" };
    assert.equal(staleness(ev("completed", PAST), yesterday, NOW), 0);
    assert.equal(staleness(ev("open", PAST), { startsAfter: null, startsBefore: FUTURE }, NOW), 0);
    // A window with no bounds ("when we arrive") is not a window — as TemporalFit treats it.
    assert.equal(staleness(ev("open", PAST), { startsAfter: null, startsBefore: null }, NOW), 1);
  });

  it("only events carry the term", () => {
    assert.equal(staleness({ type: "places", startsAt: PAST, metadata: { status: "completed" } }, null, NOW), 0);
    assert.equal(staleness({ type: "trips", startsAt: PAST, metadata: null }, null, NOW), 0);
  });

  it("demotes within the ruling's ceiling, never below zero, identity at 0", () => {
    assert.ok(STALENESS_DEMOTION <= 0.1, "lead ruling 2026-10-07: ≤ 0.10");
    assert.equal(applyStaleness(0.85, 0), 0.85);
    assert.equal(applyStaleness(0.85, 1), 0.85 - STALENESS_DEMOTION);
    assert.equal(applyStaleness(STALENESS_DEMOTION / 2, 1), 0, "never below zero");
  });

  it("never across a match tier: an exact-name finished event still leads a prefix-match upcoming one", () => {
    const finishedExact = projectSearchResult(
      result({ id: "e-done", type: "events", title: "Lantern", startsAt: new Date(Date.now() - 3600_000).toISOString(), metadata: { status: "completed" } }),
      "global_search", POLICY_VERSION, "Lantern",
    );
    const upcomingPrefix = projectSearchResult(
      result({ id: "e-next", type: "events", title: "Lantern Walk", startsAt: new Date(Date.now() + 86_400_000).toISOString(), metadata: { status: "open" } }),
      "global_search", POLICY_VERSION, "Lantern",
    );
    assert.ok((finishedExact.confidence ?? 0) > (upcomingPrefix.confidence ?? 0));
  });

  it("a due-but-not-started event ranks below an upcoming one on the same tier — demoted, not removed", () => {
    const due = projectSearchResult(
      result({ id: "e-due", type: "events", title: "Night Market", startsAt: new Date(Date.now() - 3600_000).toISOString(), metadata: { status: "open" } }),
      "global_search", POLICY_VERSION, "Night",
    );
    const next = projectSearchResult(
      result({ id: "e-next", type: "events", title: "Night Markets", startsAt: new Date(Date.now() + 86_400_000).toISOString(), metadata: { status: "open" } }),
      "global_search", POLICY_VERSION, "Night",
    );
    assert.ok((next.confidence ?? 0) > (due.confidence ?? 0));
    assert.deepEqual(orderSuggestions([due, next], 10).map((s) => s.entityId), ["e-next", "e-due"]);
  });
});

describe("§15 Staleness end-to-end (G104) — through POST /input-assistance/suggest", () => {
  const seed = (pastState: string) => setup({
    events: [
      // The past one sorts FIRST (starts_at ascending), so a missing term is visible as "input order won".
      { id: "evt-due", title: "Harbour Night", host_id: HOST, city: "Da Nang", country: "Vietnam",
        starts_at: new Date(Date.now() - 3600_000).toISOString(), visibility: "public", state: pastState, created_at: "2026-01-01T00:00:00Z" },
      { id: "evt-next", title: "Harbour Nights", host_id: HOST, city: "Da Nang", country: "Vietnam",
        starts_at: new Date(Date.now() + 2 * 86_400_000).toISOString(), visibility: "public", state: "open", created_at: "2026-01-01T00:00:00Z" },
    ],
    profiles: [{ id: HOST, account_status: "active" }],
    event_rsvps: [], blocks: [], user_privacy_settings: [], canonical_locations: [],
  });

  it("an event that was due an hour ago and never started is demoted below the upcoming one; both are returned", async () => {
    seed("open");
    const r = await suggest({ context: "global_search", text: "harbour", tz: "UTC" });
    assert.equal(r.status, 200);
    const events = ((await r.json()) as any).suggestions.filter((s: any) => s.entityType === "event");
    assert.equal(events.length, 2, "a ranking term, not a filter");
    assert.equal(events[0].entityId, "evt-next");
    assert.ok((events[0].confidence ?? 0) > (events[1].confidence ?? 0));
  });

  it("CONTROL: the same pair with the past event STARTED is level — a live event is not stale", async () => {
    seed("started");
    const r = await suggest({ context: "global_search", text: "harbour", tz: "UTC" });
    const events = ((await r.json()) as any).suggestions.filter((s: any) => s.entityType === "event");
    assert.equal(events.length, 2);
    assert.equal(events[0].confidence, events[1].confidence);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Verifier finding F2 (2026-10-07): "within a tier" must hold against BOOSTED rows
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 PrivacyRisk/Staleness (G103/G104) — tier-preserving against every boost ceiling", () => {
  it("the demotion is smaller than the headroom the real ceilings leave under the exact band", async () => {
    const { BOOST_CEILING: PERSONALIZATION_CEILING } = await import("../lib/inputAssistance/personalization.js");
    // liveSuggestions.ts keeps its ceiling module-private, and it is a counted file
    // of three censuses, so it is read from the source rather than exported.
    const { readFileSync } = await import("node:fs");
    const liveSrc = readFileSync(new URL("../lib/inputAssistance/liveSuggestions.ts", import.meta.url), "utf8");
    const liveMatch = liveSrc.match(/const BOOST_CEILING = ([0-9.]+);/);
    assert.ok(liveMatch, "liveSuggestions.ts must still declare its BOOST_CEILING");
    const LIVE_CEILING = Number(liveMatch![1]);
    const exactBand = projectSearchResult(result({ id: "x", type: "cities", title: "Rosa" }), "global_search", POLICY_VERSION, "Rosa").confidence!;
    const highestNonExact = Math.max(SIGNAL_CEILING, PERSONALIZATION_CEILING, LIVE_CEILING);
    assert.ok(exactBand - PRIVACY_RISK_DEMOTION > highestNonExact,
      `private exact ${exactBand - PRIVACY_RISK_DEMOTION} must stay above every boosted non-exact row (${highestNonExact})`);
    assert.ok(exactBand - STALENESS_DEMOTION > highestNonExact,
      `stale exact ${exactBand - STALENESS_DEMOTION} must stay above every boosted non-exact row (${highestNonExact})`);
    assert.ok(PRIVACY_RISK_DEMOTION > 0 && STALENESS_DEMOTION > 0, "and both terms still DO something");
  });

  it("a private EXACT match still leads an OFFICIAL or TRIP-FIT public PREFIX match", () => {
    const privExact = projectSearchResult(
      result({ id: "u-exact", type: "travelers", title: "Sam", privacyState: { isPrivate: true } }),
      "global_search", POLICY_VERSION, "Sam",
    );
    const officialPrefix = projectSearchResult(
      result({ id: "u-off", type: "travelers", title: "Samantha", privacyState: { isPrivate: false }, verified: true, isOfficial: true }),
      "global_search", POLICY_VERSION, "Sam",
    );
    const tripFitPrefix = projectSearchResult(
      result({ id: "u-trip", type: "travelers", title: "Samuel", privacyState: { isPrivate: false } }),
      "global_search", POLICY_VERSION, "Sam", { tripFit: true },
    );
    assert.deepEqual(
      orderSuggestions([officialPrefix, tripFitPrefix, privExact], 10).map((s) => s.entityId),
      ["u-exact", "u-off", "u-trip"],
      `exact ${privExact.confidence} vs official prefix ${officialPrefix.confidence} vs trip-fit prefix ${tripFitPrefix.confidence}`,
    );
  });

  it("an exact-name finished event still leads a TRIP-FIT prefix match", () => {
    const finishedExact = projectSearchResult(
      result({ id: "e-done", type: "events", title: "Lantern", startsAt: new Date(Date.now() - 3600_000).toISOString(), metadata: { status: "completed" } }),
      "global_search", POLICY_VERSION, "Lantern",
    );
    const tripPrefix = projectSearchResult(
      result({ id: "e-trip", type: "events", title: "Lantern Walk", startsAt: new Date(Date.now() + 86_400_000).toISOString(), metadata: { status: "open" } }),
      "global_search", POLICY_VERSION, "Lantern", { tripFit: true },
    );
    assert.ok((finishedExact.confidence ?? 0) > (tripPrefix.confidence ?? 0),
      `${finishedExact.confidence} vs ${tripPrefix.confidence}`);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// §28 "Distance where permitted" (census G176; lead precision ruling 2026-10-07):
// coarse, the app's own approximate-distance buckets, none when precision is unknown.
//
// MUTATION LOG (each applied, watched go RED, reverted, `git diff` clean):
//   D1 projection.ts: drop the `rowDistanceBand(...)` assignment → "a place the
//      viewer can see carries its coarse band" and the end-to-end test RED.
//   D2 distanceBand.ts: drop the `coordsPrecision !== undefined` refusal → "a row
//      the protection pass coarsened or withheld carries no band" RED.
//   D3 distanceBand.ts: admit 'hidden_gems' (or every type) → "never a hidden
//      gem, never a person" RED.
//   D4 distanceBand.ts: a threshold moved (0.5 → 0.6) → the parity sweep against
//      the client's distanceBucket RED.
//   D5 the wiring, each link alone: routes/inputAssistance.ts without the
//      `distanceOrigin` opt-in → the global_search end-to-end test RED; gateway.ts
//      `origin: null` on the mixed path → the same RED; `origin: null` on the geo
//      pickers' dispatchAndProject path, or `distanceOrigin` not forwarded to it
//      → the place_picker end-to-end test RED.
//
// WHY THE ROUTE OPTS IN. `generateSuggestions` called alone emits no band:
// searchPlatformGolden.test.ts pins that function's output byte for byte as a
// behaviour-identity baseline (census-discovery §70), and a builder may not
// re-record a baseline. The serve — the only production caller — passes the
// viewer's position, so every real response carries the band where permitted.
// ═══════════════════════════════════════════════════════════════════════════════

describe("§28 distance where permitted (G176) — the band itself", () => {
  it("uses exactly the app's approximate-distance buckets (parity sweep against mapTelemetry.distanceBucket)", async () => {
    const { coarseDistanceBand } = await import("../lib/inputAssistance/distanceBand.js");
    const { distanceBucket } = await import("../../../../travel-buddy-standalone/src/features/map/telemetry/mapTelemetry.ts");
    for (let km = 0; km <= 80; km += 0.05) {
      const client = distanceBucket(km);
      assert.equal(coarseDistanceBand(km), client === "unknown" ? null : client, `at ${km.toFixed(2)} km`);
    }
    for (const bad of [NaN, -1, Infinity, null, undefined]) {
      assert.equal(coarseDistanceBand(bad as number), null);
    }
  });

  it("a place the viewer can see carries its coarse band — the band only, no number, no coordinate", async () => {
    const { rowDistanceBand } = await import("../lib/inputAssistance/distanceBand.js");
    const origin = { lat: 16.0544, lng: 108.2022 }; // Da Nang
    const place = result({ id: "p1", type: "places", title: "Han Market", metadata: { lat: 16.0678, lng: 108.2240 } });
    assert.equal(rowDistanceBand(place, origin), "1-3km");
    const projected = projectSearchResult(place, "place_picker", POLICY_VERSION, "Han", { origin });
    assert.equal(projected.distanceBand, "1-3km");
    const wire = JSON.stringify(projected);
    assert.ok(!wire.includes("16.0678") && !wire.includes("108.224"), "no coordinate rides along");
    assert.ok(!/distanceKm|"km"/.test(wire), "no distance number rides along");
  });

  it("never a hidden gem, never a person — whatever their metadata says", async () => {
    const { rowDistanceBand } = await import("../lib/inputAssistance/distanceBand.js");
    const origin = { lat: 16.0544, lng: 108.2022 };
    for (const type of ["hidden_gems", "travelers", "buddies", "cities", "trips"] as const) {
      const row = result({ id: `x-${type}`, type, title: "X", metadata: { lat: 16.06, lng: 108.21 } });
      assert.equal(rowDistanceBand(row, origin), null, type);
      assert.equal(projectSearchResult(row, "global_search", POLICY_VERSION, "X", { origin }).distanceBand, undefined, type);
    }
  });

  it("a row the protection pass coarsened or withheld carries no band (precision unknown → none)", async () => {
    const { rowDistanceBand } = await import("../lib/inputAssistance/distanceBand.js");
    const origin = { lat: 16.0544, lng: 108.2022 };
    assert.equal(rowDistanceBand(result({ id: "p", type: "places", title: "P", metadata: { lat: 16.06, lng: 108.21, coordsPrecision: "approximate" } }), origin), null);
    assert.equal(rowDistanceBand(result({ id: "p", type: "places", title: "P", metadata: { lat: null, lng: null, coordsPrecision: "hidden" } }), origin), null);
    // An event whose venue is withheld from this viewer has no position, so no band.
    assert.equal(rowDistanceBand(result({ id: "e", type: "events", title: "E", metadata: { lat: null, lng: null } }), origin), null);
    // No viewer position on the request: nothing to measure from.
    assert.equal(rowDistanceBand(result({ id: "p", type: "places", title: "P", metadata: { lat: 16.06, lng: 108.21 } }), null), null);
    assert.equal(rowDistanceBand(result({ id: "p", type: "places", title: "P", metadata: { lat: 16.06, lng: 108.21 } }), { lat: null, lng: 108 }), null);
  });
});

describe("§28 distance where permitted (G176) — end to end through POST /input-assistance/suggest", () => {
  it("the request's own position yields a coarse band on a place row; a gem in the same answer gets none", async () => {
    setup({
      discovery_places: [
        { id: "p-near", name: "Lantern Cafe", city: "Hoi An",
          blurb: null, image_url: null, header_image_source: null, image_source_type: null,
          image_accuracy_status: null, category: "cafe", primary_category: "cafe",
          lat: 15.8801, lng: 108.3380, canonical_location_id: null, created_at: "2026-01-01T00:00:00Z",
          submitted_by: null, status: "active", saved_count: 0 },
      ],
      hidden_gems: [
        { id: "g-near", name: "Lantern Steps", city: "Hoi An", country: "Vietnam", submitted_by: HOST,
          category: "viewpoint", status: "active", created_at: "2026-01-02T00:00:00Z",
          sensitivity_level: "approximate", approx_latitude: 15.8802, approx_longitude: 108.3381 },
      ],
      profiles: [{ id: HOST, account_status: "active" }],
      blocks: [], user_privacy_settings: [], canonical_locations: [],
    });
    const r = await suggest({ context: "global_search", text: "lantern", lat: 15.8790, lng: 108.3350 });
    assert.equal(r.status, 200);
    const body = await r.json() as any;
    const place = body.suggestions.find((s: any) => s.entityId === "p-near");
    const gem = body.suggestions.find((s: any) => s.entityId === "g-near");
    assert.ok(place, "the place is served");
    assert.equal(place.distanceBand, "<0.5km");
    assert.ok(gem, "the gem is served");
    assert.equal(gem.distanceBand, undefined, "a gem never carries a distance");
    // Without a position on the request, nothing is banded.
    const r2 = await suggest({ context: "global_search", text: "lantern" });
    const place2 = ((await r2.json()) as any).suggestions.find((s: any) => s.entityId === "p-near");
    assert.equal(place2?.distanceBand, undefined);
  });
});

describe("§28 distance where permitted (G176) — the geographic picker path", () => {
  it("place_picker: a nearby place carries its coarse band from the request's position", async () => {
    setup({
      discovery_places: [
        { id: "p-pick", name: "Lantern Cafe", city: "Hoi An",
          blurb: null, image_url: null, header_image_source: null, image_source_type: null,
          image_accuracy_status: null, category: "cafe", primary_category: "cafe",
          lat: 15.8801, lng: 108.3380, canonical_location_id: null, created_at: "2026-01-01T00:00:00Z",
          submitted_by: null, status: "active", saved_count: 0 },
      ],
      blocks: [], user_privacy_settings: [], canonical_locations: [],
    });
    const r = await suggest({ context: "place_picker", text: "lantern", lat: 15.8700, lng: 108.3380 });
    assert.equal(r.status, 200);
    const place = ((await r.json()) as any).suggestions.find((s: any) => s.entityId === "p-pick");
    assert.ok(place, "the place is served");
    assert.equal(place.distanceBand, "1-3km");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Verifier V3 (2026-10-07): the time-window exemption is pinned through the
// WIRING, not only at the function. Mutant: projection.ts passes `null` for the
// window into `staleness(...)` → the completed event below is demoted → RED.
// Date is frozen (node:test mock timers, Date only) so "tonight" and the two
// event times sit in a known order whatever the wall clock says.
// ═══════════════════════════════════════════════════════════════════════════════

describe("§15 Staleness (G104) — a parsed time window exempts it, through POST /input-assistance/suggest", () => {
  it("'tonight': a completed event inside tonight's window is level with an upcoming one (no demotion)", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-07T21:00:00.000Z") });
    try {
      setup({
        events: [
          { id: "evt-done", title: "Tonight at the Harbour", host_id: HOST, city: "Da Nang", country: "Vietnam",
            starts_at: "2026-10-07T19:00:00.000Z", visibility: "public", state: "completed", created_at: "2026-01-01T00:00:00Z" },
          { id: "evt-later", title: "Tonight at the Harbours", host_id: HOST, city: "Da Nang", country: "Vietnam",
            starts_at: "2026-10-07T23:00:00.000Z", visibility: "public", state: "open", created_at: "2026-01-01T00:00:00Z" },
        ],
        profiles: [{ id: HOST, account_status: "active" }],
        event_rsvps: [], blocks: [], user_privacy_settings: [], canonical_locations: [],
      });
      // The gateway searches the person's own text, so the titles carry the word they typed.
      const r = await suggest({ context: "global_search", text: "tonight", tz: "UTC" });
      assert.equal(r.status, 200);
      const events = ((await r.json()) as any).suggestions.filter((s: any) => s.entityType === "event");
      assert.equal(events.length, 2, "premise: both events are inside tonight's window");
      assert.equal(events[0].confidence, events[1].confidence,
        "the person asked about tonight — a finished event tonight is not demoted for being finished");

      // CONTROL: the same pair with no time words — the finished one IS stale.
      const r2 = await suggest({ context: "global_search", text: "at the harbour", tz: "UTC" });
      const plain = ((await r2.json()) as any).suggestions.filter((s: any) => s.entityType === "event");
      const done = plain.find((s: any) => s.entityId === "evt-done");
      const later = plain.find((s: any) => s.entityId === "evt-later");
      assert.ok(done && later, "premise: both served without a window");
      assert.ok((later.confidence ?? 0) > (done.confidence ?? 0), "without a window the completed event is demoted");
    } finally {
      mock.timers.reset();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// §21 "Open Map" (census G134, lead ruling PR-D2-6) — the existing open_entity
// action on an action row destined for the app's map, never a coordinate.
//
// MUTATION LOG (each applied, watched go RED, reverted, `git diff` clean):
//   M1 gateway.ts: drop `if (openOnMap) suggestions.push(openOnMap);` → "global_search
//      offers ONE 'Open on map'" RED.
//   M2 searchActions.ts: admit hidden_gems → "never a gem, person or protected position" RED.
//   M3 searchActions.ts: drop the coordsPrecision refusal → same case RED.
//   M4 searchActions.ts: put lat/lng on the route → "no position on the wire" RED.
//   M5 searchActions.ts: drop the SEARCH_ACTION_CONTEXTS gate → "only on a search bar" RED.
//   M6 searchActions.ts: drop the OPEN_MAP_FIELD_IDS gate → "not for the Wall" RED.
// ═══════════════════════════════════════════════════════════════════════════════

describe("§21 Open Map on the search bar (G134) — no new action type, no coordinate", () => {
  it("global_search offers ONE 'Open on map' for the first place it may place exactly, as open_entity to the map", async () => {
    setup({
      discovery_places: [
        { id: "p-one", name: "Lantern Cafe", city: "Hoi An",
          blurb: null, image_url: null, header_image_source: null, image_source_type: null,
          image_accuracy_status: null, category: "cafe", primary_category: "cafe",
          lat: 15.8801, lng: 108.3380, canonical_location_id: null, created_at: "2026-01-01T00:00:00Z",
          submitted_by: null, status: "active", saved_count: 0 },
        { id: "p-two", name: "Lantern Bar", city: "Hoi An",
          blurb: null, image_url: null, header_image_source: null, image_source_type: null,
          image_accuracy_status: null, category: "bar", primary_category: "bar",
          lat: 15.8802, lng: 108.3381, canonical_location_id: null, created_at: "2026-01-01T00:00:00Z",
          submitted_by: null, status: "active", saved_count: 0 },
      ],
      blocks: [], user_privacy_settings: [], canonical_locations: [], profiles: [],
    });
    const r = await suggest({ context: "global_search", fieldId: "discovery.search", text: "lantern" });
    assert.equal(r.status, 200);
    const body = await r.json() as any;
    const maps = body.suggestions.filter((s: any) => s.type === "action" && s.label === "Open on map");
    assert.equal(maps.length, 1, "at most one Open-on-map row");
    const m = maps[0];
    assert.equal(m.action.type, "open_entity", "an EXISTING §43 type (lead ruling PR-D2-6)");
    assert.equal(m.action.entityType, "place");
    assert.ok(m.destination.route.startsWith(`/map?focusId=${m.entityId}`));
    assert.ok(m.destination.route.includes("entry=search"));

    // The Wall's steer bar is also global_search, cannot open the map, and read an
    // entity id as a feed filter: it is never sent the row (review finding).
    const wall = await (await suggest({ context: "global_search", fieldId: "wall.session_intent", text: "lantern" })).json() as any;
    assert.equal(wall.suggestions.filter((s: any) => s.label === "Open on map").length, 0, "not for the Wall");
    // And a surface that declares it takes no action rows gets none at all (§48).
    const narrowed = await (await suggest({
      context: "global_search", fieldId: "discovery.search", text: "lantern",
      client: { schemaVersion: 1, suggestionTypes: ["entity", "completion", "recent"] },
    })).json() as any;
    assert.equal(narrowed.suggestions.filter((s: any) => s.type === "action").length, 0);
  });

  it("no position on the wire: the route names the entity, never its coordinates", async () => {
    const { buildOpenOnMapRow } = await import("../lib/inputAssistance/searchActions.js");
    const policy = (await import("../lib/inputAssistance/policyRegistry.js")).resolvePolicy("global_search")!;
    const row = buildOpenOnMapRow(
      result({ id: "p1", type: "places", title: "Han Market", metadata: { lat: 16.0678, lng: 108.2240 } }),
      "global_search", { ...policy, fieldId: "discovery.search" }, POLICY_VERSION,
    )!;
    assert.ok(row, "premise: a place the viewer may place exactly gets the row");
    const wire = JSON.stringify(row);
    assert.ok(!wire.includes("16.0678") && !wire.includes("108.224"), "no coordinate rides along");
    assert.ok(!/[?&](lat|lng)=/.test(row.destination!.route), "and none on the route");
  });

  it("never a gem, person or protected position; never an event whose venue is withheld", async () => {
    const { buildOpenOnMapRow } = await import("../lib/inputAssistance/searchActions.js");
    const policy = { ...(await import("../lib/inputAssistance/policyRegistry.js")).resolvePolicy("global_search")!, fieldId: "discovery.search" };
    const cases = [
      result({ id: "g", type: "hidden_gems", title: "Steps", metadata: { lat: 16, lng: 108 } }),
      result({ id: "u", type: "travelers", title: "Sam", metadata: { lat: 16, lng: 108 } }),
      result({ id: "p", type: "places", title: "P", metadata: { lat: 16, lng: 108, coordsPrecision: "approximate" } }),
      result({ id: "p2", type: "places", title: "P2", metadata: { lat: null, lng: null, coordsPrecision: "hidden" } }),
      result({ id: "e", type: "events", title: "E", metadata: { lat: null, lng: null } }),
    ];
    for (const c of cases) assert.equal(buildOpenOnMapRow(c, "global_search", policy, POLICY_VERSION), null, c.id);
    // CONTROL: an event whose venue this viewer may see is mappable.
    assert.ok(buildOpenOnMapRow(result({ id: "e2", type: "events", title: "E2", metadata: { lat: 16, lng: 108 } }), "global_search", policy, POLICY_VERSION));
  });

  it("only on a search bar, and only under a policy that permits action rows", async () => {
    const { buildOpenOnMapRow } = await import("../lib/inputAssistance/searchActions.js");
    const { resolvePolicy } = await import("../lib/inputAssistance/policyRegistry.js");
    const place = result({ id: "p1", type: "places", title: "Han Market", metadata: { lat: 16.06, lng: 108.22 } });
    const gs = { ...resolvePolicy("global_search")!, fieldId: "discovery.search" };
    assert.ok(buildOpenOnMapRow(place, "global_search", gs, POLICY_VERSION), "control");
    assert.equal(buildOpenOnMapRow(place, "global_search", { ...gs, fieldId: "wall.session_intent" }, POLICY_VERSION), null, "the Wall's field");
    assert.equal(buildOpenOnMapRow(place, "place_picker", { ...gs, context: "place_picker" }, POLICY_VERSION), null);
    assert.equal(buildOpenOnMapRow(place, "global_search", { ...gs, allowedSuggestionTypes: gs.allowedSuggestionTypes.filter((t) => t !== "action") }, POLICY_VERSION), null);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// §9 the default trust order as ELEVEN POSITIONS (census G53)
//
// Before: a rank over the assistance TYPE, then confidence. Steps 3–5 (task, Trip,
// nearby) and 8 (live) were confidence nudges that any other term could outweigh,
// and step 9 had no position. Now every row has a position from the reason it is
// in the list (projection.ts#trustPosition); confidence orders only inside one.
//
// MUTATION LOG (each alone, then restored; 16 mutants, all killed):
//   T1  drop the task-city branch               → "every row kind" + "positions, not nudges" RED
//   T2  drop the TripFit branch                 → those two + "with no query" + "step 4 end to end" RED
//   T3  drop the near-band branch               → "every row kind" + "positions, not nudges" RED
//   T4  drop the live branch                    → same two RED
//   T5  provider read as a canonical row        → same two RED
//   T6  recents/personalized above steps 3–5    → same two RED
//   T7  the alias query ignored                 → "every row kind" RED
//   T8  the demotion floor removed (step 2)     → "a demotion that crosses a tier" RED
//   T9  the plain final rank passes no context  → "the gateway hands the request's query" RED (place_picker)
//   T9b the reserving rank passes no context    → same RED (global_search)
//   T10 drop the zero-state Trip branch         → "every row kind" + GeoCore "trust order on the empty field" RED
//   T11 the demotion floor removed (step 1)     → "a demotion that crosses a tier" RED
//   T12 the generic path feeds no TripFit ids   → "step 4 is a position end to end" RED
//   T13 the picker path feeds no TripFit ids    → same RED
//   T14 the picker call passes no sink          → same RED
//   T15 a saved place read as a recent row      → "every row kind" RED
// ═══════════════════════════════════════════════════════════════════════════════

describe("§9 trust order as eleven positions (G53) — the comparator", () => {
  const row = (over: Partial<InputSuggestion> & Pick<InputSuggestion, "id" | "type" | "label">): InputSuggestion => ({
    context: "global_search", source: "canonical", policyVersion: POLICY_VERSION, ...over,
  } as InputSuggestion);
  const ent = (id: string, label: string, confidence: number, over: Partial<InputSuggestion> = {}) =>
    row({ id, type: "entity", label, entityType: "place", entityId: id,
      action: { type: "open_entity", entityType: "place", entityId: id }, confidence, ...over });

  it("every row kind maps to its §9 position", () => {
    const q: TrustOrderContext = { query: "lantern bar" };
    const P = TRUST_POSITION;
    const cases: Array<[string, InputSuggestion, TrustOrderContext, number]> = [
      ["exact canonical (step 1)", ent("a", "Lantern Bar", 0.99), q, P.exactCanonical],
      ["prefix canonical (step 2)", ent("b", "Lantern Bar Two", 0.85), q, P.prefixOrAliasCanonical],
      ["an ALIAS hit is step 2, however exact the expansion", ent("c", "Bangkok", 0.4), { query: "bkk", aliasedQuery: "bangkok" }, P.prefixOrAliasCanonical],
      ["the same row without the alias is only a weak row", ent("c", "Bangkok", 0.4), { query: "bkk" }, P.otherCanonical],
      ["the task's own city (step 3)", ent("city-bkk", "Bangkok", 0.6), { query: "kok", taskCityId: "city-bkk" }, P.taskContext],
      ["inside the active Trip's city (step 4)", ent("p1", "Old Lantern", 0.6), { query: "lantern", tripFitIds: new Set(["p1"]) }, P.tripContext],
      ["a zero-state Trip destination (step 4)", row({ id: "trip_destination:default:upcoming_trip:1", type: "recent", label: "Bangkok", confidence: 0.7 }), {}, P.tripContext],
      ["the zero-state current location (step 5)", row({ id: "trip_destination:default:current:0", type: "recent", label: "Da Nang", confidence: 0.7, source: "local" }), {}, P.nearby],
      ["a band under 3 km (step 5)", ent("p2", "Old Lantern", 0.6, { distanceBand: "1-3km" }), { query: "lantern" }, P.nearby],
      ["a band of 3 km or more is not nearby", ent("p3", "Old Lantern", 0.6, { distanceBand: "3-10km" }), { query: "lantern" }, P.otherCanonical],
      ["a recent selection (step 6)", row({ id: "r", type: "recent", label: "Hoi An", confidence: 0.9 }), {}, P.recentSelection],
      ["saved / followed / learned (step 7)", row({ id: "s", type: "personalized", label: "Sky Bar", confidence: 0.9 }), {}, P.savedOrFollowed],
      ["a SAVED place is step 7, though its projector types it `recent`", row({ id: "global_search:saved:place:p9", type: "recent", label: "Sky Bar", confidence: 0.9, source: "memory", reason: "Saved" }), {}, P.savedOrFollowed],
      ["a FRESH live state (step 8)", ent("p4", "Old Lantern", 0.6, { freshness: { state: "fresh" } }), { query: "lantern" }, P.liveRelevance],
      ["a stale live state is no live claim", ent("p5", "Old Lantern", 0.6, { freshness: { state: "stale" } }), { query: "lantern" }, P.otherCanonical],
      ["an external provider candidate (step 9), even on an exact name", ent("g", "Lantern Bar", 0.99, { source: "provider" }), q, P.providerCandidate],
      ["the query completion (step 10)", row({ id: "q", type: "completion", label: 'Search "x"', source: "local" }), q, P.queryCompletion],
      ["an AI suggestion (step 11)", row({ id: "ai", type: "ai_suggestion", label: "AI", source: "ai", confidence: 0.99 }), q, P.aiSuggestion],
    ];
    for (const [name, s, ctx, want] of cases) assert.equal(trustPosition(s, ctx), want, name);
    // The rows §9 does not name keep TYPE_RANK's place around the completion.
    assert.ok(trustPosition(row({ id: "d", type: "disambiguation", label: "Paris" }), q) < P.queryCompletion);
    assert.ok(trustPosition(row({ id: "d", type: "disambiguation", label: "Paris" }), q) > P.otherCanonical);
    for (const t of ["correction", "validation", "action"] as const) {
      const p = trustPosition(row({ id: t, type: t, label: t }), q);
      assert.ok(p > P.queryCompletion && p < P.aiSuggestion, t);
    }
  });

  it("positions, not nudges: a LOWER-confidence row in an earlier step leads a higher-confidence row in a later one", () => {
    // One row per position from step 3 to step 11, confidences RISING down the
    // §9 list, fed in reverse. A confidence sort would return them backwards.
    const ctx: TrustOrderContext = { query: "lantern", taskCityId: "t3", tripFitIds: new Set(["t4"]) };
    const steps: InputSuggestion[] = [
      ent("t3", "Old Lantern Quarter", 0.30),
      ent("t4", "Lantern Alley", 0.31, { label: "The Lantern Alley" }),
      ent("t5", "The Lantern Corner", 0.32, { distanceBand: "<0.5km" }),
      row({ id: "t6", type: "recent", label: "Hoi An", confidence: 0.33 }),
      row({ id: "t7", type: "personalized", label: "Sky Bar", confidence: 0.34 }),
      ent("t8", "The Lantern Market", 0.35, { freshness: { state: "recently_confirmed" } }),
      ent("t85", "The Lantern Shop", 0.36),
      ent("t9", "The Lantern Inn", 0.37, { source: "provider" }),
      row({ id: "t10", type: "completion", label: 'Search "lantern"', source: "local", confidence: 0.38 }),
      row({ id: "t11", type: "ai_suggestion", label: "AI", source: "ai", confidence: 0.99 }),
    ];
    const ordered = orderSuggestions([...steps].reverse(), 20, ctx).map((s) => s.id);
    assert.deepEqual(ordered, steps.map((s) => s.id));
  });

  it("steps 1 and 2 still lead every context step, and confidence still orders rows inside one position", () => {
    const ctx: TrustOrderContext = { query: "lantern bar", tripFitIds: new Set(["trip-a", "trip-b"]) };
    const out = orderSuggestions([
      ent("trip-b", "The Lantern Bar Annex", 0.65), // in the Trip, weak text
      ent("trip-a", "Riverside Lantern Bar", 0.66), // in the Trip, weak text, higher
      ent("prefix", "Lantern Bar Two", 0.85),
      ent("exact", "Lantern Bar", 0.99),
    ], 10, ctx).map((s) => s.id);
    assert.deepEqual(out, ["exact", "prefix", "trip-a", "trip-b"]);
  });

  it("a demotion that crosses a tier still crosses the position", () => {
    const ctx: TrustOrderContext = { query: "lantern bar", tripFitIds: new Set(["trip"]) };
    // An exact name the task made infeasible (§18) sits with the prefix rows,
    // below an untouched prefix row.
    const infeasibleExact = ent("x", "Lantern Bar", applyFeasibility(0.99, true));
    assert.equal(trustPosition(infeasibleExact, ctx), TRUST_POSITION.prefixOrAliasCanonical);
    // A keyword-stuffed prefix match (§36) falls out of steps 1–2 altogether,
    // and a weak row inside the Trip's city leads it.
    const stuffedPrefix = ent("y", "Lantern Bar Two", 0.85 - SPAM_MAX_PENALTY);
    assert.equal(trustPosition(stuffedPrefix, ctx), TRUST_POSITION.otherCanonical);
    const out = orderSuggestions([stuffedPrefix, infeasibleExact, ent("p", "Lantern Bar Two", 0.85), ent("trip", "Old Lantern Bar", 0.62)], 10, ctx)
      .map((s) => s.id);
    assert.deepEqual(out, ["p", "x", "trip", "y"]);
    // The within-tier terms never move a row out of its position (G103/G104).
    assert.equal(trustPosition(ent("z", "Lantern Bar", applyPrivacyRisk(0.99, 1)), ctx), TRUST_POSITION.exactCanonical);
  });

  it("with no query, nothing claims steps 1–2 — the zero state and context-free callers stay deterministic", () => {
    assert.equal(trustPosition(ent("a", "Lantern Bar", 0.99), {}), TRUST_POSITION.otherCanonical);
    assert.equal(trustPosition(ent("a", "Lantern Bar", 0.99), { query: "   " }), TRUST_POSITION.otherCanonical);
    // The reserved-completion orderer reads the same positions.
    const out = orderSuggestionsReserving([
      row({ id: "c", type: "completion", label: 'Search "x"', source: "local", confidence: 0.3 }),
      ent("w", "The Lantern Shop", 0.9),
      ent("trip", "Old Lantern", 0.6),
    ], 3, new Set(["completion"]), 1, { query: "lantern", tripFitIds: new Set(["trip"]) }).map((s) => s.id);
    assert.deepEqual(out, ["trip", "w", "c"]);
  });

  it("the gateway hands the request's query to the positions: a far PREFIX match leads a near WEAK one end to end", async () => {
    // With the query, the prefix row is step 2 and the near substring row step 5.
    // A serve that passed no query would leave neither row a text claim, and the
    // near band (step 5) would put the weak row first.
    setup({
      discovery_places: [
        { id: "p-near", name: "The Old Lantern", city: "Hoi An", blurb: null, image_url: null,
          header_image_source: null, image_source_type: null, image_accuracy_status: null,
          category: "bar", primary_category: "bar", lat: 15.8801, lng: 108.3380,
          canonical_location_id: null, created_at: "2026-01-01T00:00:00Z", submitted_by: null,
          status: "active", saved_count: 0 },
        { id: "p-far", name: "Lantern Bar", city: "Da Nang", blurb: null, image_url: null,
          header_image_source: null, image_source_type: null, image_accuracy_status: null,
          category: "bar", primary_category: "bar", lat: 16.0678, lng: 108.2240,
          canonical_location_id: null, created_at: "2026-01-01T00:00:00Z", submitted_by: null,
          status: "active", saved_count: 0 },
      ],
      blocks: [], user_privacy_settings: [], canonical_locations: [], profiles: [],
    });
    const body = await (await suggest({ context: "global_search", text: "lantern", lat: 15.8790, lng: 108.3350 })).json() as any;
    const places = body.suggestions.filter((s: any) => s.type === "entity" && s.entityType === "place");
    assert.deepEqual(places.map((s: any) => s.entityId), ["p-far", "p-near"]);
    assert.equal(places[1].distanceBand, "<0.5km", "the near row does carry its step-5 claim");
    // The same pair on a field with no completion row (the plain final rank).
    const picker = await (await suggest({ context: "place_picker", text: "lantern", lat: 15.8790, lng: 108.3350 })).json() as any;
    assert.deepEqual(
      picker.suggestions.filter((s: any) => s.entityType === "place").map((s: any) => s.entityId),
      ["p-far", "p-near"], "place_picker",
    );
  });

  it("step 4 is a position end to end: a weak row in the Trip's city leads a higher-scoring row the Trip cannot place", async () => {
    // p-trip matches only through its blurb (no text claim on its label: base 0.4,
    // +0.05 TripFit = 0.45). p-unplaced is a name substring match (0.6) with no
    // city and no category, so the Trip can neither demote nor fit it
    // (taskContext.candidateCity is undefined). A confidence sort puts p-unplaced
    // first; §9 step 4 puts the Trip's row first — on the generic path AND the
    // geographic picker's path (each feeds the TripFit ids to the positions).
    const places = [
      { id: "p-unplaced", name: "Old Lantern House", city: null, blurb: null, image_url: null,
        header_image_source: null, image_source_type: null, image_accuracy_status: null,
        category: null, primary_category: null, lat: null, lng: null,
        canonical_location_id: null, created_at: "2026-01-01T00:00:00Z", submitted_by: null,
        status: "active", saved_count: 0 },
      { id: "p-trip", name: "Sky Garden", city: "Bangkok", blurb: "the best lantern views", image_url: null,
        header_image_source: null, image_source_type: null, image_accuracy_status: null,
        category: "bar", primary_category: "bar", lat: 13.7, lng: 100.5,
        canonical_location_id: null, created_at: "2026-01-01T00:00:00Z", submitted_by: null,
        status: "active", saved_count: 0 },
    ];
    for (const context of ["global_search", "place_picker"]) {
      setup(bkkTripState({ discovery_places: places }));
      const body = await (await suggest({ context, text: "lantern", sessionContext: { tripId: TRIP_ID } })).json() as any;
      const got = body.suggestions.filter((s: any) => s.type === "entity" && s.entityType === "place");
      assert.deepEqual(got.map((s: any) => s.entityId), ["p-trip", "p-unplaced"], context);
      assert.ok((got[0].confidence ?? 0) < (got[1].confidence ?? 0), `${context}: it leads by position, not by score`);
      // CONTROL: without the Trip neither row has a context claim, and score decides.
      setup(bkkTripState({ discovery_places: places }));
      const plain = await (await suggest({ context, text: "lantern" })).json() as any;
      assert.deepEqual(
        plain.suggestions.filter((s: any) => s.type === "entity" && s.entityType === "place").map((s: any) => s.entityId),
        ["p-unplaced", "p-trip"], `${context} control`,
      );
    }
  });
});

import { GLOBAL_SEARCH_CAPABILITIES } from "../../../../travel-buddy-standalone/src/platform/input-assistance/contexts/clientCapabilities.ts";

describe("G98 RelationshipFit — POST /input-assistance/suggest", () => {
  const ALICE = "e1000000-0000-4000-a000-000000000001";
  const DAN = "e4000000-0000-4000-a000-000000000004";

  async function people(context: "global_search" | "username", followsDan: boolean) {
    setup({
      profiles: [[ALICE, "alice"], [DAN, "dan"]].map(([id, name]) => ({
        id, handle: `zork_${name}`, username: `zork_${name}`, name: `Zork ${name}`,
        display_name: null, avatar_url: null, is_private: false,
        home_city: "Lisbon", home_country: "Portugal", account_status: "active",
        verified: false, is_official: false, show_profile_picture_publicly: true,
      })),
      blocks: [], user_privacy_settings: [], profile_privacy_settings: [],
      user_follows: followsDan ? [{ follower_id: ME, following_id: DAN }] : [],
      friend_requests: [], user_friendships: [], canonical_locations: [],
    });
    const response = await suggest({
      context, text: "zork",
      ...(context === "global_search" ? { fieldId: "discovery.search", client: GLOBAL_SEARCH_CAPABILITIES } : {}),
    });
    assert.equal(response.status, 200);
    const body = await response.json() as { policyVersion: string; suggestions: InputSuggestion[]; refusal?: unknown };
    assert.equal(body.policyVersion, POLICY_VERSION);
    assert.ok(!body.refusal);
    const rows = body.suggestions.filter((row) => row.entityType === "user");
    assert.equal(rows.length, 2);
    return rows;
  }

  it("ranks the followed person above an otherwise equal candidate without an operator, unlike the no-follow control", async () => {
    const baseline = await people("global_search", false);
    assert.deepEqual(baseline.map((row) => row.entityId), [ALICE, DAN]);
    assert.equal(baseline[0]!.confidence, baseline[1]!.confidence);

    const ranked = await people("global_search", true);
    assert.deepEqual(ranked.map((row) => row.entityId), [DAN, ALICE]);
    assert.ok(ranked[0]!.confidence! > ranked[1]!.confidence!);
    assert.deepEqual(ranked[1], baseline[0]);
    assert.deepEqual({ ...ranked[0], confidence: baseline[1]!.confidence }, baseline[1]);
    assert.equal("actionState" in ranked[0]!, false);
    assert.equal("isFollowing" in ranked[0]!, false);
  });

  it("does not change people scores or order when the field disallows personalization", async () => {
    const baseline = await people("username", false);
    assert.deepEqual(baseline.map((row) => row.entityId), [ALICE, DAN]);
    assert.deepEqual(await people("username", true), baseline);
  });
});

describe("G98 RelationshipFit — followed people in personalized input fields", () => {
  function project(over: Partial<SearchResult> = {}, allowPersonalization = true) {
    return projectSearchResult(
      result({ id: "person", type: "travelers", title: "Rosa Rivers", privacyState: { isPrivate: false }, ...over }),
      "global_search", POLICY_VERSION, "Rosa", { allowPersonalization },
    );
  }

  for (const type of ["travelers", "buddies"] as const) {
    it(`boosts a followed ${type} row without projecting the relationship evidence`, () => {
      const plain = project({ type });
      const followed = project({ type, actionState: { isFollowing: true } });
      assert.ok(followed.confidence! > plain.confidence!);
      assert.deepEqual({ ...followed, confidence: plain.confidence }, plain);
      assert.equal("actionState" in followed, false);
      assert.equal("isFollowing" in followed, false);
    });
  }

  it("requires the field's explicit personalization permission", () => {
    const followed = { actionState: { isFollowing: true } };
    assert.deepEqual(project(followed, false), project({}, false));
    const row = result({ id: "person", type: "travelers", title: "Rosa Rivers", ...followed });
    assert.deepEqual(
      projectSearchResult(row, "global_search", POLICY_VERSION, "Rosa"),
      projectSearchResult({ ...row, actionState: null }, "global_search", POLICY_VERSION, "Rosa"),
    );
  });

  it("treats absent, false and malformed follow states as neutral", () => {
    const states: SearchResult["actionState"][] = [null, {}, { isFollowing: false }, { isFollowing: "true" }, { isFollowing: 1 }, { isRequestSent: true }];
    for (const actionState of states) {
      assert.deepEqual(project({ actionState }), project());
    }
  });

  it("never treats a non-person action state as a follow relationship", () => {
    for (const type of ["places", "events", "cities", "trips", "hidden_gems"] as const) {
      assert.deepEqual(project({ type, actionState: { isFollowing: true } }), project({ type }));
    }
  });

  it("caps accumulated boosts below exact matches and preserves exact confidence", () => {
    const followed = result({
      id: "followed", type: "travelers", title: "Rosa Rivers", verified: true, isOfficial: true,
      actionState: { isFollowing: true }, privacyState: { isPrivate: false },
    });
    const prefix = projectSearchResult(followed, "global_search", POLICY_VERSION, "Rosa", {
      allowPersonalization: true, tripFit: true,
    });
    assert.equal(prefix.confidence, SIGNAL_CEILING);
    const exact = projectSearchResult({ ...followed, title: "Rosa" }, "global_search", POLICY_VERSION, "Rosa", {
      allowPersonalization: true, tripFit: true,
    });
    assert.equal(exact.confidence, 0.99);
    assert.deepEqual(orderSuggestions([prefix, exact], 2, { query: "Rosa" }).map((row) => row.label), ["Rosa", "Rosa Rivers"]);
  });

  it("applies privacy penalties after the relationship boost reaches its ceiling", () => {
    const row = result({
      id: "private", type: "travelers", title: "Rosa Rivers", verified: true, isOfficial: true,
      actionState: { isFollowing: true }, privacyState: { isPrivate: true },
    });
    const projected = projectSearchResult(row, "global_search", POLICY_VERSION, "Rosa", {
      allowPersonalization: true, tripFit: true,
    });
    assert.equal(projected.confidence, SIGNAL_CEILING - PRIVACY_RISK_DEMOTION);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// §36 impersonation — THE INDEX (census G233, 2026-10-17 wave 3)
//
// The two holes the census held G233 at BUILT-BUT-WRONG for, each closed by
// LOOKING THE TARGET UP (lib/inputAssistance/impersonationIndex.ts):
//   (a) an impersonator alone in the answer was untouched — its verified target
//       was not in the answer and nothing else was consulted;
//   (b) businesses were not covered — `discovery_places.verified` was read by
//       nothing on the suggestion path.
// Each target counts only when the viewer's own search could have shown it; a
// target that cannot be checked counts as absent (the copy keeps its score).
// Every test here runs on `global_search`, the mounted search bar.
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * makeFakeClient plus PostgREST's case-insensitive regex filter (`imatch`, ~*),
 * and an optional read failure chosen per query (table, selected columns, and
 * whether the query carried an `imatch` filter).
 */
function setupIndexed(
  state: FakeState,
  failWhen: (q: { table: string; cols: string; imatch: boolean; nth: number }) => boolean = () => false,
) {
  const inner = makeFakeClient(state) as any;
  const reads = new Map<string, number>();
  _setTestClient({
    ...inner,
    from: (table: string, candidates?: any[]) => {
      const b = inner.from(table, candidates);
      const extra: Array<(r: any) => boolean> = [];
      let cols = "";
      const select0 = b.select;
      b.select = (c?: string, options?: { count?: string }) => { cols = String(c ?? ""); return select0.call(b, c, options); };
      b.filter = (col: string, op: string, val: string) => {
        if (op !== "imatch") throw new Error(`fake: unsupported filter operator ${op}`);
        const re = new RegExp(val, "i");
        extra.push((r) => re.test(String(r[col] ?? "")));
        return b;
      };
      const then0 = b.then;
      b.then = (onF: any, onR: any) => {
        const nth = (reads.get(table) ?? 0) + 1;
        reads.set(table, nth);
        if (failWhen({ table, cols, imatch: extra.length > 0, nth })) {
          return Promise.resolve({ data: null, error: { message: `fake: ${table} unreadable` } }).then(onF, onR);
        }
        return then0.call(
          b,
          (res: any) => onF({ ...res, data: Array.isArray(res.data) ? res.data.filter((r: any) => extra.every((f) => f(r))) : res.data }),
          onR,
        );
      };
      return b;
    },
  } as any, true);
}

describe("§36 impersonation — the index (G233): the target need not be in the answer", () => {
  const REAL = "bb000000-0000-4000-a000-000000000002";
  const FAKE = "cc000000-0000-4000-a000-000000000003";

  function person(id: string, handle: string, name: string, over: Record<string, unknown> = {}) {
    return {
      id, handle, username: handle, name, display_name: name, avatar_url: null,
      is_private: false, home_city: null, home_country: null, account_status: "active",
      verified: false, is_official: false, show_profile_picture_publicly: true, ...over,
    };
  }
  function people(profiles: any[], extra: FakeState = {}): FakeState {
    return {
      profiles,
      profile_privacy_settings: profiles.map((p) => ({ user_id: p.id, show_real_name: true, allow_profile_discovery: true })),
      blocks: [], user_privacy_settings: [], user_follows: [], friend_requests: [],
      user_friendships: [], canonical_locations: [], location_preferences: [],
      ...extra,
    };
  }
  // The copy matches the query by name. The target's NAME does not, so it is
  // never in the answer — only its handle is confusable with the copy's.
  const copy = person(FAKE, "p0rtava", "Portava Travel");
  const target = (over: Record<string, unknown> = {}) => person(REAL, "portava", "Somebody Else", { verified: true, ...over });

  async function copyConfidence(state: FakeState, failWhen?: Parameters<typeof setupIndexed>[1]): Promise<number> {
    setupIndexed(state, failWhen);
    const r = await suggest({ context: "global_search", text: "Portava Travel" });
    assert.equal(r.status, 200, "the answer is served whatever the index says");
    const body = await r.json() as any;
    const rows = body.suggestions.filter((s: any) => s.entityType === "user");
    assert.deepEqual(rows.map((s: any) => s.entityId), [FAKE], "premise: the copy is the only person in the answer");
    return rows[0].confidence as number;
  }

  it("an impersonator ALONE in the answer is demoted when its verified target exists", async () => {
    const alone = await copyConfidence(people([copy]));
    const targeted = await copyConfidence(people([copy, target()]));
    assert.ok(alone > IMPERSONATION_DEMOTION, "premise: there is a score to demote");
    assert.ok(
      Math.abs(targeted - (alone - IMPERSONATION_DEMOTION)) < 1e-9,
      `the copy loses exactly one IMPERSONATION_DEMOTION (alone ${alone}, targeted ${targeted})`,
    );
  });

  it("an OFFICIAL target counts the same way", async () => {
    const alone = await copyConfidence(people([copy]));
    const targeted = await copyConfidence(people([copy, target({ verified: false, is_official: true })]));
    assert.ok(Math.abs(targeted - (alone - IMPERSONATION_DEMOTION)) < 1e-9);
  });

  it("CONTROL: an unverified look-alike, or a verified account that is only SIMILAR, does not count", async () => {
    const alone = await copyConfidence(people([copy]));
    assert.equal(await copyConfidence(people([copy, target({ verified: false })])), alone, "nothing genuine to impersonate");
    assert.equal(await copyConfidence(people([copy, target({ handle: "portavas", username: "portavas" })])), alone, "a different signature");
  });

  it("CONTROL: a suspended target does not count", async () => {
    const alone = await copyConfidence(people([copy]));
    assert.equal(await copyConfidence(people([copy, target({ account_status: "suspended" })])), alone);
  });

  it("PRIVACY: a target the viewer's own search could not show does not count", async () => {
    const alone = await copyConfidence(people([copy]));
    // Blocked, either direction.
    assert.equal(await copyConfidence(people([copy, target()], { blocks: [{ blocker_id: REAL, blocked_id: ME }] })), alone, "blocked");
    // Opted out of discovery.
    const optedOut = people([copy, target()]);
    optedOut.profile_privacy_settings = [
      { user_id: FAKE, show_real_name: true, allow_profile_discovery: true },
      { user_id: REAL, show_real_name: true, allow_profile_discovery: false },
    ];
    assert.equal(await copyConfidence(optedOut), alone, "opted out of discovery");
    // Invisible to discovery.
    assert.equal(await copyConfidence(people([copy, target()], { location_preferences: [{ user_id: REAL, location_mode: "off" }] })), alone, "invisible");
    // Age-restricted.
    assert.equal(await copyConfidence(people([copy, target()], { user_privacy_settings: [{ user_id: REAL, age_restriction_enabled: true }] })), alone, "age-restricted");
  });

  it("FAIL-CLOSED: a target whose visibility cannot be read does not count", async () => {
    const alone = await copyConfidence(people([copy]));
    // The search itself reads `blocks` first; only the index's own check fails.
    const afterIndex = (tables: string[]) => {
      let indexed = false;
      return (q: { table: string; imatch: boolean }) => {
        if (q.imatch) indexed = true;
        return indexed && tables.includes(q.table);
      };
    };
    for (const t of ["blocks", "user_privacy_settings", "profile_privacy_settings", "location_preferences"]) {
      assert.equal(await copyConfidence(people([copy, target()]), afterIndex([t])), alone, `${t} unreadable`);
    }
  });

  it("FAIL-SOFT: an unreadable index serves the answer at its within-answer score", async () => {
    const alone = await copyConfidence(people([copy]));
    assert.equal(await copyConfidence(people([copy, target()]), (q) => q.imatch), alone);
  });

  it("the verified account still leads its copy when both are in the answer — demoted once, not twice", async () => {
    setupIndexed(people([copy, person(REAL, "portava", "Portava Travel", { verified: true })]));
    const r = await suggest({ context: "global_search", text: "Portava Travel" });
    const rows = ((await r.json()) as any).suggestions.filter((s: any) => s.entityType === "user");
    assert.deepEqual(rows.map((s: any) => s.entityId), [REAL, FAKE]);
    const alone = await copyConfidence(people([copy]));
    assert.ok(Math.abs(rows[1].confidence - (alone - IMPERSONATION_DEMOTION)) < 1e-9, "one demotion, whichever source found the twin");
  });
});

describe("§36 impersonation — businesses (G233): an unverified listing confusable with a verified one in the same city", () => {
  const BLOCKER = "ee000000-0000-4000-a000-000000000005";
  function place(id: string, name: string, city: string, over: Record<string, unknown> = {}) {
    return {
      id, name, city, blurb: null, image_url: null, header_image_source: null, image_source_type: null,
      image_accuracy_status: null, category: "cafe", primary_category: "cafe",
      lat: 13.7, lng: 100.5, canonical_location_id: null, created_at: "2026-01-01T00:00:00Z",
      submitted_by: null, status: "active", saved_count: 0, verified: false, ...over,
    };
  }
  const listings = (rows: any[], extra: FakeState = {}): FakeState => ({
    discovery_places: rows, blocks: [], user_privacy_settings: [], canonical_locations: [], ...extra,
  });
  const copy = place("p-copy", "Blue B0ttle Coffee", "Bangkok");
  const genuine = (over: Record<string, unknown> = {}) => place("p-genuine", "Blue Bottle Coffee", "Bangkok", { verified: true, ...over });

  async function placeRows(state: FakeState, text: string, failWhen?: Parameters<typeof setupIndexed>[1]) {
    setupIndexed(state, failWhen);
    const r = await suggest({ context: "global_search", text });
    assert.equal(r.status, 200);
    return ((await r.json()) as any).suggestions.filter((s: any) => s.entityType === "place");
  }
  async function copyAlone(state: FakeState, failWhen?: Parameters<typeof setupIndexed>[1]): Promise<number> {
    const rows = await placeRows(state, "B0ttle", failWhen);
    assert.deepEqual(rows.map((s: any) => s.entityId), ["p-copy"], "premise: the copy is the only listing in the answer");
    return rows[0].confidence as number;
  }

  it("the verified listing leads its confusable copy when both match — the copy is seeded FIRST", async () => {
    // RED BEFORE THE FIX: no rule read `discovery_places.verified`, both rows
    // scored the same tier, and input order put the copy first.
    const rows = await placeRows(listings([copy, genuine()]), "Coffee");
    assert.deepEqual(rows.map((s: any) => s.entityId), ["p-genuine", "p-copy"], "the verified listing leads");
    assert.ok(rows[0].confidence > rows[1].confidence, "by confidence, not by input order");
  });

  it("the copy ALONE in the answer is demoted when the verified listing in its city exists", async () => {
    const alone = await copyAlone(listings([copy]));
    const targeted = await copyAlone(listings([copy, genuine()]));
    assert.ok(Math.abs(targeted - (alone - IMPERSONATION_DEMOTION)) < 1e-9, `alone ${alone}, targeted ${targeted}`);
  });

  it("CONTROL: a verified namesake in ANOTHER city, an inactive one, or an unverified one does not count", async () => {
    const alone = await copyAlone(listings([copy]));
    assert.equal(await copyAlone(listings([copy, genuine({ city: "Paris" })])), alone, "another city — two real venues can share a name");
    assert.equal(await copyAlone(listings([copy, genuine({ status: "pending" })])), alone, "not active");
    assert.equal(await copyAlone(listings([copy, genuine({ verified: false })])), alone, "nothing genuine to impersonate");
  });

  it("PRIVACY: a verified listing whose submitter the viewer is blocked with does not count; unreadable blocks count as blocked", async () => {
    const alone = await copyAlone(listings([copy]));
    const submitted = genuine({ submitted_by: BLOCKER });
    assert.equal(await copyAlone(listings([copy, submitted], { blocks: [{ blocker_id: ME, blocked_id: BLOCKER }] })), alone, "blocked submitter");
    let indexed = false;
    const blocksAfterIndex = (q: { table: string; imatch: boolean }) => { if (q.imatch) indexed = true; return indexed && q.table === "blocks"; };
    assert.equal(await copyAlone(listings([copy, submitted]), blocksAfterIndex), alone, "block state unreadable");
    assert.ok(await copyAlone(listings([copy, submitted])) < alone, "CONTROL: the same submitter, not blocked, counts");
  });

  it("FAIL-SOFT: unreadable listing facts or an unreadable index leave the copy at its score", async () => {
    const alone = await copyAlone(listings([copy]));
    assert.equal(await copyAlone(listings([copy, genuine()]), (q) => q.table === "discovery_places" && /verified/.test(q.cols) && !q.imatch), alone, "facts unreadable");
    assert.equal(await copyAlone(listings([copy, genuine()]), (q) => q.table === "discovery_places" && q.imatch), alone, "index unreadable");
  });
});

describe("§36 impersonation — the index's lookup pattern (G233)", () => {
  // The read cannot ask PostgREST for signature equality, so it sends a pattern
  // every spelling of the signature satisfies, and the exact fold decides on what
  // comes back. A pattern that MISSES a spelling is a twin never found; these
  // pin that it does not.
  const matches = (sig: string, s: string) => new RegExp(confusablePattern(sig)!, "i").test(s);

  it("every confusable spelling of a handle matches the pattern of its signature", () => {
    const sig = handleSignature("@portava");
    for (const v of ["portava", "@p0rtava", "@portavaa", "@port_ava", "PORTAVA", "p.0.r.t.4.v.a", "@pp0rrt__avva"]) {
      assert.equal(handleSignature(v), sig, `premise: ${v} folds to ${sig}`);
      assert.ok(matches(sig, v), `${v} must reach the exact fold`);
    }
    const m = handleSignature("@mamma_mia");
    for (const v of ["mamma_mia", "rnarnrna_rnia", "@m4mm4.mia", "r_n_a_m_m_a__mia"]) {
      assert.equal(handleSignature(v), m, `premise: ${v} folds to ${m}`);
      assert.ok(matches(m, v), `${v} (rn → m) must reach the exact fold`);
    }
  });

  it("a venue name folds its diacritics, and the accented spelling still matches", () => {
    assert.equal(nameSignature("Café de Flore"), nameSignature("Cafe de Flore"));
    assert.equal(nameSignature("Phở Hòa"), nameSignature("Pho Hoa"));
    assert.equal(nameSignature("Blue B0ttle Coffee"), nameSignature("Blue Bottle Coffee"));
    assert.notEqual(nameSignature("Blue Bottle Coffee"), nameSignature("Blue Bottle Tea"));
    for (const v of ["Café de Flore", "CAFÉ DE FLORE", "Cafe\u0301 de Flore"]) {
      assert.ok(matches(nameSignature("Cafe de Flore"), v), v);
    }
    assert.ok(matches(nameSignature("Pho Hoa"), "Phở Hòa"));
  });

  it("is narrow enough to be a filter, and built from signature characters only", () => {
    assert.equal(matches(handleSignature("@portava"), "bangkok_eats"), false);
    assert.equal(matches(handleSignature("@portava"), "portavas"), false, "an extra kept letter is another signature");
    assert.equal(confusablePattern("ab"), null, "too short to be a handle");
    assert.equal(confusablePattern("a.b(c)|d"), null, "nothing but [a-z0-9] reaches the pattern");
    assert.ok(confusablePattern("portava")!.startsWith("^") && confusablePattern("portava")!.endsWith("$"), "anchored at both ends");
  });

  it("a name in a script the fold drops never matches a Latin signature on its own — Tokyo and Bangkok cannot flood the read", () => {
    // Every character of these names is dropped by the fold, so none of them is
    // a twin of anything; were each pattern position satisfiable by a dropped
    // character, a city full of such listings would fill TWIN_READ_LIMIT and
    // push a real twin out of the read.
    for (const v of ["スターバックスコーヒー渋谷店", "สตาร์บัคส์ สาขาสยามพารากอน"]) {
      assert.equal(nameSignature(v), "", `premise: ${v} folds to nothing`);
      assert.equal(matches(nameSignature("Starbucks"), v), false, v);
    }
    assert.ok(matches(nameSignature("Starbucks"), "スターバックス Starbucks"), "a Latin name beside another script still matches");
  });

  it("a signature longer than the pattern bound matches on its prefix — still every spelling", () => {
    const long = handleSignature("@the_quick_brown_fox_jumps_over");
    assert.ok(long.length > MAX_PATTERN_POSITIONS, "premise");
    assert.equal(confusablePattern(long)!.endsWith("$"), false, "a prefix pattern is not end-anchored");
    assert.equal(handleSignature("@th3_quick_br0wn_f0x_jump5_0v3r"), long, "premise: the spelling folds to the long signature");
    assert.ok(matches(long, "@th3_quick_br0wn_f0x_jump5_0v3r"));
  });

  it("one bounded read per signature, at most MAX_INDEX_SIGNATURES of them", async () => {
    const issued: string[] = [];
    const sc = {
      from: (table: string) => {
        const b: any = {
          select: () => b, eq: () => b, or: () => b, in: () => b, limit: () => b,
          filter: (_c: string, _o: string, v: string) => { issued.push(`${table}:${v}`); return b; },
          then: (onF: any) => Promise.resolve({ data: [], error: null }).then(onF),
        };
        return b;
      },
    };
    const rows = Array.from({ length: MAX_INDEX_SIGNATURES + 4 }, (_, i) => ({
      id: `r${i}`, entityType: "user", entityId: `u${i}`, subtitle: `@handle_${String.fromCharCode(97 + i)}${String.fromCharCode(97 + i)}x`,
    }));
    await indexedImpersonators(sc, rows, { userId: ME });
    assert.equal(issued.length, MAX_INDEX_SIGNATURES, "bounded per serve");
    assert.ok(issued.every((q) => q.startsWith("profiles:^")), "each read carries one anchored pattern");
  });
});

describe("§36 impersonation — businesses (G233): city and verification are decided per listing", () => {
  function place(id: string, name: string, city: string, over: Record<string, unknown> = {}) {
    return {
      id, name, city, blurb: null, image_url: null, header_image_source: null, image_source_type: null,
      image_accuracy_status: null, category: "cafe", primary_category: "cafe",
      lat: 13.7, lng: 100.5, canonical_location_id: null, created_at: "2026-01-01T00:00:00Z",
      submitted_by: null, status: "active", saved_count: 0, verified: false, ...over,
    };
  }
  const listings = (rows: any[]): FakeState => ({ discovery_places: rows, blocks: [], user_privacy_settings: [], canonical_locations: [] });
  async function scores(state: FakeState, text: string): Promise<Record<string, number>> {
    setupIndexed(state);
    const r = await suggest({ context: "global_search", text });
    assert.equal(r.status, 200);
    const rows = ((await r.json()) as any).suggestions.filter((s: any) => s.entityType === "place");
    return Object.fromEntries(rows.map((s: any) => [s.entityId, s.confidence]));
  }

  it("two copies in two cities: only the one beside the verified listing is demoted", async () => {
    const bkk = place("p-copy-bkk", "Blue B0ttle Coffee", "Bangkok");
    const par = place("p-copy-par", "Blue B0ttle Coffee", "Paris");
    const base = await scores(listings([bkk, par]), "B0ttle");
    const withGenuine = await scores(listings([bkk, par, place("p-genuine", "Blue Bottle Coffee", "Bangkok", { verified: true })]), "B0ttle");
    assert.deepEqual(Object.keys(withGenuine).sort(), ["p-copy-bkk", "p-copy-par"], "premise: both copies, not the genuine listing, are in the answer");
    assert.ok(Math.abs(withGenuine["p-copy-bkk"]! - (base["p-copy-bkk"]! - IMPERSONATION_DEMOTION)) < 1e-9, "the Bangkok copy is demoted");
    assert.equal(withGenuine["p-copy-par"], base["p-copy-par"], "the Paris namesake is not — the genuine listing is not in its city");
  });

  it("a verified listing is never the one demoted, even beside a verified namesake in its city", async () => {
    const pair = (verified: boolean) => listings([
      place("p-one", "Blue Bottle Coffee", "Bangkok", { verified }),
      place("p-two", "Blue Bottle Coffee", "Bangkok", { verified }),
    ]);
    assert.deepEqual(await scores(pair(true), "Bottle"), await scores(pair(false), "Bottle"));
  });
});

describe("§36 impersonation (G233) — letters from other scripts drawn like Latin ones", () => {
  // The textbook confusable is not a digit: it is a Cyrillic or Greek letter that
  // renders like its Latin twin. The fold used to DROP such a letter, so
  // "@portava" spelled with a Cyrillic o folded to "prtava" and never met "@portava".
  const CYRILLIC_O = "\u043e", GREEK_O = "\u03bf", CYRILLIC_A = "\u0430", CYRILLIC_ES = "\u0441", CYRILLIC_CAPITAL_O = "\u041e";

  it("folds Cyrillic and Greek lookalikes onto the Latin letter they are drawn as", () => {
    const real = handleSignature("@portava");
    assert.equal(handleSignature(`@p${CYRILLIC_O}rtava`), real, "Cyrillic o");
    assert.equal(handleSignature(`@p${GREEK_O}rtava`), real, "Greek omicron");
    assert.equal(handleSignature(`@port${CYRILLIC_A}va`), real, "Cyrillic a");
    assert.equal(handleSignature(`@P${CYRILLIC_CAPITAL_O}RTAVA`), real, "an upper-case lookalike, lower-cased first");
    assert.equal(nameSignature(`Blue Bottle ${CYRILLIC_ES}offee`), nameSignature("Blue Bottle Coffee"), "Cyrillic es in a venue name");
  });

  it("the lookup pattern reaches a lookalike spelling, in either case", () => {
    const re = new RegExp(confusablePattern(handleSignature("@portava"))!, "i");
    assert.ok(re.test(`p${CYRILLIC_O}rtava`));
    assert.ok(re.test(`P${CYRILLIC_CAPITAL_O}RTAVA`));
    assert.ok(re.test(`p${GREEK_O}rt${CYRILLIC_A}va`));
    // Both cases are carried in the pattern itself: a database whose case folding
    // does not cover other scripts must still match an upper-case lookalike.
    assert.ok(confusablePattern(handleSignature("@portava"))!.includes(CYRILLIC_CAPITAL_O), "the upper-case face is in the pattern");
  });

  it("the within-answer rule demotes a lookalike copy beside its verified target", () => {
    const rows = [
      { entityType: "user", subtitle: `@p${CYRILLIC_O}rtava`, confidence: 0.9 },
      { entityType: "user", subtitle: "@portava", confidence: 0.85, verified: true },
    ];
    const out = applyImpersonationRisk(rows);
    assert.ok(Math.abs(out[0]!.confidence! - (0.9 - IMPERSONATION_DEMOTION)) < 1e-9);
  });

  it("end to end: a lookalike copy alone in the answer is demoted when its target exists", async () => {
    const REAL = "bb000000-0000-4000-a000-000000000002";
    const FAKE = "cc000000-0000-4000-a000-000000000003";
    const person = (id: string, handle: string, name: string, verified: boolean) => ({
      id, handle, username: handle, name, display_name: name, avatar_url: null, is_private: false,
      home_city: null, home_country: null, account_status: "active", verified, is_official: false,
      show_profile_picture_publicly: true,
    });
    const state = (profiles: any[]): FakeState => ({
      profiles,
      profile_privacy_settings: profiles.map((p) => ({ user_id: p.id, show_real_name: true, allow_profile_discovery: true })),
      blocks: [], user_privacy_settings: [], user_follows: [], friend_requests: [], user_friendships: [],
      canonical_locations: [], location_preferences: [],
    });
    const copy = person(FAKE, `p${CYRILLIC_O}rtava`, "Portava Travel", false);
    const confidence = async (s: FakeState) => {
      setupIndexed(s);
      const body = (await (await suggest({ context: "global_search", text: "Portava Travel" })).json()) as any;
      const rows = body.suggestions.filter((x: any) => x.entityType === "user");
      assert.deepEqual(rows.map((x: any) => x.entityId), [FAKE]);
      return rows[0].confidence as number;
    };
    const alone = await confidence(state([copy]));
    const targeted = await confidence(state([copy, person(REAL, "portava", "Somebody Else", true)]));
    assert.ok(Math.abs(targeted - (alone - IMPERSONATION_DEMOTION)) < 1e-9, `alone ${alone}, targeted ${targeted}`);
  });
});

describe("§36 impersonation (G233) — @mentions and Telegraph recipients, which took no impersonation term at all", () => {
  // Neither projection carries a verified/official flag, so the within-answer
  // rule could not see a genuine account here even when it was in the list. The
  // index looks the genuine account up and recognises it by its own id, so the
  // copy trails it and the genuine account is never the one demoted.
  const REAL = "bb000000-0000-4000-a000-000000000002";
  const COPY = "cc000000-0000-4000-a000-000000000003";
  function person(id: string, handle: string, name: string, over: Record<string, unknown> = {}) {
    return {
      id, handle, username: handle, name, display_name: name, avatar_url: null, is_private: false,
      home_city: null, home_country: null, account_status: "active", verified: false, is_official: false,
      show_profile_picture_publicly: true, ...over,
    };
  }
  const genuine = person(REAL, "portava", "Portava Real", { verified: true });
  const copy = person(COPY, "p0rtava", "Portava Copy");
  const people = (profiles: any[], extra: FakeState = {}): FakeState => ({
    profiles,
    profile_privacy_settings: profiles.map((p) => ({ user_id: p.id, show_real_name: true, allow_profile_discovery: true })),
    blocks: [], user_privacy_settings: [], user_follows: [], friend_requests: [], user_friendships: [],
    location_preferences: [], message_thread_members: [], trip_members: [], user_message_settings: [],
    circle_memberships: [], canonical_locations: [],
    ...extra,
  });
  async function persons(state: FakeState, context: string, text: string): Promise<any[]> {
    setupIndexed(state);
    const r = await suggest({ context, text });
    assert.equal(r.status, 200);
    return ((await r.json()) as any).suggestions.filter((s: any) => s.entityType === "user");
  }

  it("@mention: the genuine account leads its confusable copy — the copy is seeded FIRST", async () => {
    // RED BEFORE THE FIX: no impersonation term ran on the @mention path; both
    // rows scored the same and input order put the copy first.
    const out = await persons(people([copy, genuine]), "comment", "@ava");
    assert.deepEqual(out.map((s) => s.entityId), [REAL, COPY]);
    assert.ok((out[0].confidence ?? 0) > (out[1].confidence ?? 0), "by confidence, not by input order");
  });

  it("@mention: a copy alone in the list is demoted when the genuine account exists outside it", async () => {
    const alone = await persons(people([copy]), "comment", "@p0rt");
    const targeted = await persons(people([copy, genuine]), "comment", "@p0rt");
    assert.deepEqual(alone.map((s) => s.entityId), [COPY]);
    assert.deepEqual(targeted.map((s) => s.entityId), [COPY], "premise: the genuine account is not in this list");
    assert.ok(Math.abs((targeted[0].confidence ?? 0) - ((alone[0].confidence ?? 0) - IMPERSONATION_DEMOTION)) < 1e-9);
  });

  it("@mention: a genuine account is never the one demoted, even beside another genuine look-alike", async () => {
    const solo = await persons(people([genuine]), "comment", "@ava");
    const two = await persons(people([person(COPY, "p0rtava", "Portava Two", { is_official: true }), genuine]), "comment", "@ava");
    assert.equal(two.length, 2);
    for (const s of two) assert.equal(s.confidence, solo[0].confidence, `${s.entityId} keeps its score`);
  });

  it("Telegraph recipient: the genuine contact leads its confusable copy — the copy is seeded FIRST", async () => {
    // RED BEFORE THE FIX: recipients scored a flat 0.8 and took no impersonation
    // term, so input order put the copy first.
    const out = await persons(
      people([copy, genuine], { user_follows: [{ follower_id: ME, following_id: COPY }, { follower_id: ME, following_id: REAL }] }),
      "telegraph_recipient", "ava",
    );
    assert.deepEqual(out.map((s) => s.entityId), [REAL, COPY]);
    assert.ok((out[0].confidence ?? 0) > (out[1].confidence ?? 0));
  });
});

import { fixturePeopleRows } from "./helpers/peopleSearchFixture.js";
