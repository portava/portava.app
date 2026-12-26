/**
 * Intelligence Gathering — §12 historical pattern learning (PURE core).
 *
 * No I/O. Turns FINALIZED intel observations (append-only firsthand reports —
 * NOT the mutable live projection, spec §21) into recurring cohort patterns,
 * enforcing the Table-19 minimums so a pattern is NEVER derived below its cohort
 * floor. In two steps, because only the database can say how many people stand
 * behind a set of stored contributor ids (lib/intelConsent.readPatternCohorts):
 * collectPatternGroups sorts the reports, derivePatterns decides on the counts.
 * lib/intelPatternScheduler.ts supplies the rows and persists the output.
 *
 * ELIGIBILITY (Table 18) is a hard gate here, mirrored by the DB CHECK on
 * intel_historical_patterns: "A live observation does not become a historical
 * pattern until multiple independent finalized outcomes satisfy minimum cohort,
 * time coverage and accuracy checks." A bucket below its minimum yields NOTHING —
 * absence of a pattern, never a thin one dressed up as typical.
 *
 * WHAT THIS PRODUCES (observation-derived kinds only):
 *   • typical_crowd_by_weekday_hour  ← crowd.level
 *   • typical_crowd_mix              ← crowd.mix
 *   • recurring_queue                ← queue.wait
 * peak_arrival_time and venue_to_venue_movement need arrival/direction OUTCOME
 * sequences (canonical_events), owned by the outcome/trail units — the table
 * supports them, but this core does not fabricate them from observations.
 */
import { PRIVACY_THRESHOLD_V1 } from "./intelContracts.js";
import type { GroupReport, PatternCohort } from "./intelConsent.js";

export const PATTERN_KINDS = [
  "typical_crowd_by_weekday_hour",
  "peak_arrival_time",
  "typical_crowd_mix",
  "recurring_queue",
  "venue_to_venue_movement",
] as const;
export type PatternKind = (typeof PATTERN_KINDS)[number];

/** The fewest people a stored pattern may stand on, for every kind: the number both readers ask for too. */
const MIN_PEOPLE = PRIVACY_THRESHOLD_V1.minUniqueActors;

/**
 * Table 19 minimum cohorts + rolling windows. `cohortMetric` says WHICH count the
 * kind's `minCohort` applies to (and which count becomes the row's cohort_size the DB
 * CHECK re-verifies): "independent qualifying visits" (distinct person×date) vs raw
 * report count. `minContributors` is the number of different PEOPLE; the table's CHECK
 * asks for the same since migration 4425.
 */
export const PATTERN_MINIMUMS: Record<
  PatternKind,
  { cohortMetric: "independent_visits" | "reports"; minCohort: number; minDates: number; minContributors: number; windowDays: number }
> = {
  typical_crowd_by_weekday_hour: { cohortMetric: "independent_visits", minCohort: 8,  minDates: 4, minContributors: MIN_PEOPLE, windowDays: 120 },
  peak_arrival_time:             { cohortMetric: "independent_visits", minCohort: 12, minDates: 6, minContributors: MIN_PEOPLE, windowDays: 180 },
  typical_crowd_mix:             { cohortMetric: "reports",            minCohort: 15, minDates: 0, minContributors: MIN_PEOPLE, windowDays: 120 },
  recurring_queue:               { cohortMetric: "independent_visits", minCohort: 10, minDates: 5, minContributors: MIN_PEOPLE, windowDays: 90 },
  venue_to_venue_movement:       { cohortMetric: "independent_visits", minCohort: MIN_PEOPLE, minDates: 4, minContributors: MIN_PEOPLE, windowDays: 120 },
};

/** Which observation claim_type feeds which OBSERVATION-derived pattern kind. */
export const CLAIM_TYPE_PATTERN_KIND: Readonly<Record<string, PatternKind>> = {
  "crowd.level": "typical_crowd_by_weekday_hour",
  "crowd.mix": "typical_crowd_mix",
  "queue.wait": "recurring_queue",
};

export interface FinalizedObservation {
  subjectId: string;
  zoneId?: string | null;
  claimType: string;
  value: unknown;
  observedAt: string; // ISO
  /** As stored. It changes every 7 days (migration 3002), so counting these is not counting people. */
  contributorId?: string | null;
}

export interface DerivedPattern {
  subjectId: string;
  zoneId: string | null;
  claimFamily: string; // stores the claim_type (e.g. 'crowd.level')
  patternKind: PatternKind;
  timeBand: string;    // 'hour_HH'
  dow: number;         // 0..6, UTC
  valueJson: unknown;  // the modal/typical value
  cohortSize: number;  // the kind's cohortMetric count (what the DB CHECK re-verifies)
  distinctContributors: number; // different people whose consent is valid now
  distinctDates: number;
  windowDays: number;
  confidence: number;  // 0..1, conservative
}

/** UTC calendar-date key 'YYYY-MM-DD' — the unit of "distinct dates". */
function dateKey(iso: string): string | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
}

/** UTC hour 0..23 and day-of-week 0..6, or null on a bad timestamp. */
function hourDow(iso: string): { hour: number; dow: number } | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return { hour: d.getUTCHours(), dow: d.getUTCDay() };
}

/** Stable, order-independent key so equal values (objects included) tally together. */
function stableValueKey(v: unknown): string {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.keys(val as Record<string, unknown>).sort().reduce<Record<string, unknown>>(
          (acc, k) => { acc[k] = (val as Record<string, unknown>)[k]; return acc; }, {})
      : val,
  );
}

const zk = (z: string | null | undefined): string => z ?? "";

/** The reports of one place, zone, claim type, weekday and hour, ready to be counted. */
export interface PatternGroup {
  subjectId: string;
  zoneId: string | null;
  claimType: string;
  patternKind: PatternKind;
  hour: number;
  dow: number;
  reports: GroupReport[];
  /** What `GroupReport.value` numbers, in the order of the value keys. */
  values: unknown[];
}

/**
 * Sort finalized observations into the groups that patterns are made of. `now`
 * bounds the rolling window per kind; an observation older than the kind's window
 * is excluded from that kind.
 *
 * A group that cannot reach its minimum is left out here already: it never holds
 * more people than stored contributor ids, nor more dates than its reports have.
 * Whether one that stays does reach it, only its count can say.
 */
export function collectPatternGroups(
  observations: readonly FinalizedObservation[],
  opts: { now?: Date } = {},
): PatternGroup[] {
  const nowMs = (opts.now ?? new Date()).getTime();
  const byScope = new Map<string, Omit<PatternGroup, "reports" | "values"> & {
    reports: { contributorId: string; key: string; at: string }[];
    contributors: Set<string>;
    dates: Set<string>;
    valueOf: Map<string, unknown>;
  }>();

  for (const o of observations) {
    const kind = CLAIM_TYPE_PATTERN_KIND[o.claimType];
    if (!kind) continue;                       // no observation-derived kind for this type
    if (!o.subjectId || !o.contributorId || o.value == null) continue;
    const t = Date.parse(o.observedAt);
    if (Number.isNaN(t)) continue;             // a bad timestamp is not a qualifying data point
    if (t < nowMs - PATTERN_MINIMUMS[kind].windowDays * 24 * 60 * 60 * 1000) continue; // outside the rolling window
    const hd = hourDow(o.observedAt);
    const dk = dateKey(o.observedAt);
    if (!hd || !dk) continue;

    const scope = JSON.stringify([o.subjectId, zk(o.zoneId), o.claimType, hd.hour, hd.dow]);
    let g = byScope.get(scope);
    if (!g) {
      g = {
        subjectId: o.subjectId, zoneId: o.zoneId ?? null, claimType: o.claimType, patternKind: kind,
        hour: hd.hour, dow: hd.dow, reports: [], contributors: new Set(), dates: new Set(), valueOf: new Map(),
      };
      byScope.set(scope, g);
    }
    const key = stableValueKey(o.value);
    if (!g.valueOf.has(key)) g.valueOf.set(key, o.value);
    g.reports.push({ contributorId: o.contributorId, key, at: new Date(t).toISOString() });
    g.contributors.add(o.contributorId);
    g.dates.add(dk);
  }

  const out: PatternGroup[] = [];
  for (const { reports, contributors, dates, valueOf, ...scope } of byScope.values()) {
    const min = PATTERN_MINIMUMS[scope.patternKind];
    if (contributors.size < min.minContributors || dates.size < min.minDates) continue;
    // Numbered by key, so that a tie goes to the same value whatever order the reports came in.
    const keys = [...valueOf.keys()].sort();
    const numberOf = new Map(keys.map((key, i) => [key, i]));
    out.push({
      ...scope,
      values: keys.map((key) => valueOf.get(key)),
      reports: reports.map((r) => ({ contributorId: r.contributorId, value: numberOf.get(r.key)!, at: r.at })),
    });
  }
  return out;
}

/**
 * The patterns these groups make, given how many people stand behind each.
 * `cohorts` holds the count of a group under the group itself. A group that is
 * missing there has too few people, and one that fails any other Table-19 minimum
 * produces nothing either.
 */
export function derivePatterns(cohorts: ReadonlyMap<PatternGroup, PatternCohort>): DerivedPattern[] {
  const out: DerivedPattern[] = [];
  for (const [g, c] of cohorts) {
    const min = PATTERN_MINIMUMS[g.patternKind];
    const cohortSize = min.cohortMetric === "independent_visits" ? c.visits : c.reports;

    // Table-19 / Table-18 eligibility — ALL floors must clear, else no pattern.
    if (cohortSize < min.minCohort || c.dates < min.minDates || c.people < min.minContributors) continue;

    // Conservative confidence: the share of people who last reported the typical value
    // (one vote each, however often they reported), damped by how far past the minimum
    // the cohort reached. Bounded [0,1]; never overstated.
    const depth = Math.min(1, cohortSize / (min.minCohort * 2));
    const confidence = Math.max(0, Math.min(1, (c.votes / c.people) * depth));

    out.push({
      subjectId: g.subjectId,
      zoneId: g.zoneId,
      claimFamily: g.claimType,
      patternKind: g.patternKind,
      timeBand: `hour_${String(g.hour).padStart(2, "0")}`,
      dow: g.dow,
      valueJson: g.values[c.value],
      cohortSize,
      distinctContributors: c.people,
      distinctDates: c.dates,
      windowDays: min.windowDays,
      confidence,
    });
  }

  // Deterministic order (replayability): subject, zone, family, kind, dow, hour.
  out.sort((a, z) =>
    a.subjectId < z.subjectId ? -1 : a.subjectId > z.subjectId ? 1 :
    zk(a.zoneId) < zk(z.zoneId) ? -1 : zk(a.zoneId) > zk(z.zoneId) ? 1 :
    a.claimFamily < z.claimFamily ? -1 : a.claimFamily > z.claimFamily ? 1 :
    a.patternKind < z.patternKind ? -1 : a.patternKind > z.patternKind ? 1 :
    a.dow - z.dow || (a.timeBand < z.timeBand ? -1 : a.timeBand > z.timeBand ? 1 : 0),
  );
  return out;
}

// ── Invalidation (spec §12 "Pattern invalidation") ────────────────────────────

/** A claim whose retraction/supersession/correction invalidates dependent patterns. */
export interface InvalidatingClaim {
  subjectId: string;
  zoneId?: string | null;
  claimType: string;
  status: string;      // 'retracted' | 'superseded' | 'rejected' | ...
}

/**
 * An existing current pattern row (what the read would serve today).
 *
 * `dow` IS PART OF THE KEY, not decoration: liveClaimRead.readTypicalPatterns
 * matches a pattern with `.eq("time_band", …).eq("dow", …)`, so a row's weekday
 * is as load-bearing as its hour band. A tombstone derived from a pattern must
 * carry the same `dow` or the reader can never see it — see
 * `InvalidationTombstone`.
 */
export interface ExistingPattern {
  id: string;
  subjectId: string;
  zoneId: string | null;
  claimFamily: string;
  patternKind: PatternKind;
  timeBand: string;
  /** 0..6 UTC weekday, or null for a kind that is not weekday-scoped. */
  dow: number | null;
  computedAt: string;
}

/**
 * A stored `intel_historical_patterns` row, tombstone or not. The input shape of
 * `currentlyServedPatterns`, which decides which rows the read path would
 * actually serve today.
 */
export interface StoredPatternRow extends ExistingPattern {
  isInvalidation: boolean;
}

/**
 * A superseding tombstone row.
 *
 * It carries the FULL read key of the pattern it retires — `time_band` AND
 * `dow` — because the reader matches on both. A tombstone written without `dow`
 * lands as NULL, matches no read, and the retracted pattern keeps serving
 * forever (the reader's "latest row per scope" only ever sees rows that already
 * passed the `dow` filter).
 */
export interface InvalidationTombstone {
  subjectId: string;
  zoneId: string | null;
  claimFamily: string;
  patternKind: PatternKind;
  timeBand: string;
  dow: number | null;
  supersedesId: string;
  reason: string;
}

const INVALIDATING_STATUSES = new Set(["retracted", "superseded", "rejected"]);

/**
 * Given the claims that were retracted/superseded/rejected and the patterns
 * currently served, produce a tombstone for each current pattern whose source
 * claim family was invalidated — its provenance is now in doubt (spec §12 "Data
 * provenance is later invalidated"). One tombstone per affected pattern;
 * append-only supersession, never an UPDATE.
 *
 * SELF-HEALING: a scope (subject|zone|family) for which THIS pass derived a fresh
 * qualifying pattern is NOT tombstoned — the family still has qualifying evidence,
 * so retiring it would only churn. `freshScopes` carries those scope keys (from
 * `scopeKeysOf(derivePatterns(...))`); pass an empty set to tombstone regardless.
 */
export function deriveInvalidations(
  invalidating: readonly InvalidatingClaim[],
  current: readonly ExistingPattern[],
  freshScopes: ReadonlySet<string> = new Set(),
): InvalidationTombstone[] {
  const invalidatedFamilies = new Set<string>();
  for (const c of invalidating) {
    if (!INVALIDATING_STATUSES.has(c.status)) continue;
    if (!c.subjectId || !c.claimType) continue;
    invalidatedFamilies.add(`${c.subjectId}|${zk(c.zoneId)}|${c.claimType}`);
  }

  const out: InvalidationTombstone[] = [];
  for (const p of current) {
    const key = `${p.subjectId}|${zk(p.zoneId)}|${p.claimFamily}`;
    if (!invalidatedFamilies.has(key)) continue;
    if (freshScopes.has(key)) continue; // a fresh qualifying pattern replaces it this pass
    out.push({
      subjectId: p.subjectId,
      zoneId: p.zoneId,
      claimFamily: p.claimFamily,
      patternKind: p.patternKind,
      timeBand: p.timeBand,
      // The reader matches (subject, time_band, dow) — carry the weekday or the
      // tombstone is unreachable and the retracted pattern serves forever.
      dow: p.dow,
      supersedesId: p.id,
      reason: "source_provenance_invalidated",
    });
  }
  return out;
}

/**
 * The FULL key liveClaimRead.readTypicalPatterns resolves a served pattern by:
 * it filters on subject + time_band + dow, then keeps the newest row per
 * (zone, claim_family, pattern_kind). Two rows sharing this key are the same
 * scope, and the newer one supersedes the older.
 */
function servedKey(p: {
  subjectId: string;
  zoneId: string | null;
  claimFamily: string;
  patternKind: string;
  timeBand: string;
  dow: number | null;
}): string {
  return `${p.subjectId}|${zk(p.zoneId)}|${p.claimFamily}|${p.patternKind}|${p.timeBand}|${p.dow ?? ""}`;
}

/** ISO → epoch ms, with an unparseable timestamp sorting oldest. */
function ts(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/**
 * Reduce every stored row to the ones the read path would actually SERVE today:
 * the newest row per `servedKey`, minus the scopes whose newest row is already a
 * tombstone.
 *
 * WHY THE PASS NEEDS THIS. `deriveInvalidations` takes "currently served"
 * patterns. Handing it every non-tombstone row instead means (a) superseded
 * older rows are tombstoned even though nothing serves them, and (b) a scope
 * already retired last night is tombstoned again tonight, and every night after
 * — the append-only table grows a duplicate tombstone per pass forever. Filtering
 * through the reader's own notion of "served" makes the invalidation pass
 * IDEMPOTENT: once a scope's newest row is a tombstone, it is no longer served,
 * so it is never re-tombstoned.
 *
 * A tie on `computed_at` resolves to the tombstone, matching the conservative
 * direction (do not re-serve, do not re-write).
 */
export function currentlyServedPatterns(rows: readonly StoredPatternRow[]): ExistingPattern[] {
  const out: ExistingPattern[] = [];
  for (const r of newestPerScope(rows)) {
    if (r.isInvalidation) continue; // already retired — nothing to retire again
    const { isInvalidation: _drop, ...pattern } = r;
    out.push(pattern);
  }
  return out;
}

/** The newest row of every scope, tombstones included: all that the rows before it can still decide. */
export function newestPerScope(rows: readonly StoredPatternRow[]): StoredPatternRow[] {
  const latest = new Map<string, StoredPatternRow>();
  for (const r of rows) {
    const key = servedKey(r);
    const prev = latest.get(key);
    if (!prev) { latest.set(key, r); continue; }
    const dt = ts(r.computedAt) - ts(prev.computedAt);
    if (dt > 0 || (dt === 0 && r.isInvalidation && !prev.isInvalidation)) latest.set(key, r);
  }
  return [...latest.values()];
}

/** The kinds this core derives, and so the only ones whose absence from a pass means anything. */
const DERIVED_KINDS: ReadonlySet<string> = new Set(Object.values(CLAIM_TYPE_PATTERN_KIND));

/**
 * Tombstones for the served patterns that no longer qualify.
 *
 * A pass derives every pattern anew from the whole window. A served pattern it
 * did not derive again has lost its evidence: visits left the window, or people
 * withdrew their consent or deleted their account. A bucket below its minimum
 * yields nothing, so without a tombstone the old row stays the newest one of its
 * scope and keeps being served.
 *
 * ONLY FOR A PASS THAT READ EVERYTHING. On a partial read "not derived" means
 * "not seen", and this would withdraw patterns that are fine.
 */
export function deriveLapsed(
  current: readonly ExistingPattern[],
  derived: readonly DerivedPattern[],
): InvalidationTombstone[] {
  const stillQualifies = new Set(derived.map(servedKey));
  return current
    .filter((p) => DERIVED_KINDS.has(p.patternKind) && !stillQualifies.has(servedKey(p)))
    .map((p) => ({
      subjectId: p.subjectId,
      zoneId: p.zoneId,
      claimFamily: p.claimFamily,
      patternKind: p.patternKind,
      timeBand: p.timeBand,
      dow: p.dow,
      supersedesId: p.id,
      reason: "no_longer_qualifies",
    }));
}

/**
 * Has this stored row's rolling window passed? It then describes nothing that
 * can still be inside the window, whatever the job did or did not write since.
 * Both readers leave such a row out. A row without a usable date or window
 * counts as passed.
 */
export function patternWindowPassed(row: { computed_at?: unknown; window_days?: unknown }, nowMs: number): boolean {
  const computedMs = Date.parse(String(row.computed_at));
  const windowDays = typeof row.window_days === "number" ? row.window_days : 0;
  return !(computedMs + windowDays * 24 * 60 * 60 * 1000 > nowMs);
}

/**
 * The confidence a reader may return: rounded down to a step of 0.05. Unrounded it
 * is a fraction like 11/17, which gives away how many people there are, and that is
 * what the coarse cohort bucket beside it is there to hide. The steps meet every
 * floor of CONFIDENCE_BAND_FLOOR, so the band is the same as before rounding.
 */
export function publishedConfidence(stored: unknown): number | null {
  if (typeof stored !== "number" || !Number.isFinite(stored)) return null;
  return Math.floor(stored * 20) / 20;
}

/** Scope keys (subject|zone|family) of derived patterns — for `deriveInvalidations`. */
export function scopeKeysOf(patterns: readonly DerivedPattern[]): Set<string> {
  const s = new Set<string>();
  for (const p of patterns) s.add(`${p.subjectId}|${zk(p.zoneId)}|${p.claimFamily}`);
  return s;
}
