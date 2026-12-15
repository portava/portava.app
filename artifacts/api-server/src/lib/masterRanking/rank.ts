import { createHash } from 'node:crypto';
import { integer, parseCatalog, parseContext, type Candidate, type Context } from './contract.js';

const policyVersion = 'rumazi-pde/1.0.0';
const featureNames = ['relevance', 'fit', 'quality', 'freshness', 'interest', 'novelty', 'trend'] as const;
const weights = {
  discovery: [35, 20, 15, 10, 10, 10, 0],
  pulse: [25, 15, 15, 20, 10, 5, 10],
  trip_planning: [30, 35, 15, 5, 10, 5, 0],
} as const;

function compareText(a: string, b: string) {
  // Unicode scalar order, including supplementary characters.
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}
function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    const entries = Object.entries(v).sort(([a], [b]) => compareText(a, b));
    return '{' + entries.map(([k, value]) => JSON.stringify(k) + ':' + canonical(value)).join(',') + '}';
  }
  return JSON.stringify(v);
}
export const rankingDigest = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex');

function eligible(candidate: Candidate, context: Context) {
  const now = context.now_s;
  if (now < candidate.source.observed_s || now >= candidate.source.valid_until_s) return 'SOURCE_NOT_CURRENT';
  if (candidate.visibility === 'restricted' && !candidate.allowed_viewers.includes(context.viewer_id)) return 'NOT_VISIBLE';
  if (context.hidden_ids.includes(candidate.candidate_id) || (candidate.creator_id !== null && context.blocked_creators.includes(candidate.creator_id))) return 'PERSONAL_EXCLUSION';
  if (candidate.city_id !== context.city_id) return 'CITY_MISMATCH';
  if (candidate.availability !== 'PASS' || candidate.safety !== 'PASS') return 'REQUIRED_FACT_NOT_PASS';
  if (candidate.capacity === null || candidate.capacity < context.party_size) return 'CAPACITY_UNAVAILABLE';
  if (candidate.currency !== context.currency) return 'CURRENCY_MISMATCH';
  if (context.requirements.some(r => !candidate.verified_requirements.includes(r))) return 'REQUIREMENT_UNVERIFIED';
  const route = Object.hasOwn(context.routes, candidate.place_id) ? context.routes[candidate.place_id] : undefined;
  if (!route || route.origin_id !== context.origin_id) return 'ROUTE_UNKNOWN';
  if (now < route.observed_s || now >= route.valid_until_s) return 'ROUTE_NOT_CURRENT';
  const total = integer(candidate.cost_minor + route.cost_minor);
  if (total > context.budget_minor) return 'BUDGET_EXCEEDED';
  const start = Math.max(integer(context.window_start_s + route.out_s), candidate.available_from_s);
  const end = integer(start + candidate.duration_s), returned = integer(end + route.return_s);
  if (end > candidate.available_until_s || returned > context.window_end_s) return 'TIME_INFEASIBLE';
  return { start, end, returned, total };
}

const ratio = (n: bigint, d: bigint) => Number(10000n * n / d);
function affinity(profile: Record<string, number>, categories: string[]) {
  const total = Object.values(profile).reduce((sum, v) => sum + v, 0);
  const matched = categories.reduce((sum, key) => sum + (profile[key] ?? 0), 0);
  return total ? Math.floor(10000 * matched / total) : 5000;
}
function score(candidate: Candidate, context: Context, timing: Exclude<ReturnType<typeof eligible>, string>) {
  const session = affinity(context.session_interests, candidate.categories);
  const relevance = context.personalization_consent && Object.keys(context.history_interests).length
    ? Math.floor((7 * session + 3 * affinity(context.history_interests, candidate.categories)) / 10) : session;
  const money = context.budget_minor ? ratio(BigInt(context.budget_minor - timing.total), BigInt(context.budget_minor)) : 10000;
  const time = ratio(BigInt(context.window_end_s - timing.returned), BigInt(context.window_end_s - context.window_start_s));
  const source = candidate.source;
  const features = {
    relevance, fit: Math.floor((money + time) / 2), quality: candidate.quality_bp,
    freshness: ratio(BigInt(source.valid_until_s - context.now_s), BigInt(source.valid_until_s - source.observed_s)),
    interest: ratio(BigInt(candidate.evidence.successes) + 4n, BigInt(candidate.evidence.exposures) + 8n),
    novelty: context.seen_ids.includes(candidate.candidate_id) ? 0 : 10000, trend: candidate.evidence.trend_bp,
  };
  const utility = Math.floor(featureNames.reduce((sum, name, i) => sum + features[name] * weights[context.surface][i]!, 0) / 100);
  const tie = rankingDigest([policyVersion, context.viewer_id, Math.floor(context.now_s / 86400), candidate.candidate_id]);
  return { candidate, features, utility, timing, tie, session, explorer: false };
}
export type Scored = ReturnType<typeof score>;
interface Slate {
  rows: Scored[];
  tie: string[];
  covered: Set<string>;
  explorer: boolean;
  utility: number;
}
const empty = (): Slate => ({ rows: [], tie: [], covered: new Set(), explorer: false, utility: 0 });
function extend(slate: Slate, row: Scored, desired: Record<string, number>): Slate | undefined {
  const candidate = row.candidate;
  if (slate.rows.some(r => r.candidate.place_id === candidate.place_id)) return;
  if (candidate.creator_id !== null && slate.rows.filter(r => r.candidate.creator_id === candidate.creator_id).length >= 2) return;
  const covered = new Set(slate.covered);
  for (const category of candidate.categories) if (desired[category] > 0) covered.add(category);
  return { rows: [...slate.rows, row], tie: [...slate.tie, row.tie].sort(), covered,
    explorer: slate.explorer || row.explorer, utility: slate.utility + row.utility };
}
const value = (slate: Slate) => slate.utility + 300 * Math.min(5, slate.covered.size);
function compareSlate(a: Slate, b: Slate) {
  const objective = b.rows.length - a.rows.length || Number(b.explorer) - Number(a.explorer) || value(b) - value(a);
  if (objective) return objective;
  for (let i = 0; i < a.tie.length; ++i) {
    if (a.tie[i] !== b.tie[i]) return a.tie[i]! < b.tie[i]! ? -1 : 1;
  }
  return 0;
}
function select(rows: Scored[], context: Context): Slate {
  if (rows.length <= 18) {
    let best = empty();
    function visit(slate: Slate, next: number) {
      if (compareSlate(slate, best) < 0) best = slate;
      if (slate.rows.length === context.k || slate.rows.length + rows.length - next < best.rows.length) return;
      for (let i = next; i < rows.length; ++i) {
        const added = extend(slate, rows[i]!, context.session_interests);
        if (added) visit(added, i + 1);
      }
    }
    visit(best, 0);
    return best;
  }
  // The reference keeps a separate beam per cardinality, including partial menus.
  const width = Math.floor(128 / (context.k + 1));
  const sizes = Array.from({ length: context.k + 1 }, (): Slate[] => []);
  sizes[0]!.push(empty());
  for (const row of rows) {
    for (let size = context.k; size > 0; size--) {
      const bucket = sizes[size]!;
      for (const slate of sizes[size - 1]!) {
        const added = extend(slate, row, context.session_interests);
        if (added) bucket.push(added);
      }
      bucket.sort(compareSlate);
      if (bucket.length > width) bucket.length = width;
    }
  }
  return sizes.flat().sort(compareSlate)[0]!;
}

/** Internal scoring stage shared by selection and the offline differential replay. */
export function scoreMasterCandidates(candidates: unknown, rawContext: unknown, portfolio = false) {
  const context = parseContext(rawContext, portfolio);
  const rows: Scored[] = [];
  const rejections: Record<string, number> = {};
  const rejected = new Map<string, string>();
  for (const candidate of parseCatalog(candidates, portfolio)) {
    const timing = eligible(candidate, context);
    if (typeof timing === 'string') {
      rejected.set(candidate.candidate_id, timing);
      rejections[timing] = (rejections[timing] ?? 0) + 1;
    } else {
      rows.push(score(candidate, context, timing));
    }
  }
  rows.sort((a, b) => b.utility - a.utility || compareText(a.tie, b.tie) || compareText(a.candidate.candidate_id, b.candidate.candidate_id));
  const best = rows[0]?.utility ?? 0;
  for (const r of rows) r.explorer = r.candidate.evidence.exposures < 20 && r.utility >= 5000 && r.utility >= best - 1000;
  return { context, rows, rejections, rejected };
}

/** Only the local observer receives this result. Rejected identities stay out of the menu. */
export function rankMasterMenu(candidates: unknown, rawContext: unknown) {
  const { context, rows, rejections } = scoreMasterCandidates(candidates, rawContext);
  return { rejections, result: rankScoredMenu(rows, context) };
}

/** Rows retain their full-pool utility order and exploration threshold. */
export function rankScoredMenu(rows: Scored[], context: Context) {
  const selected = select(rows, context);
  const items = selected.rows.map(({ candidate, features, utility, session, explorer, timing }) => {
    const reason_codes = ['current_source', 'fits_available_window', 'within_budget'];
    if (session > 5000) reason_codes.push('matches_stated_interests');
    else if (features.relevance > 5000 && context.personalization_consent) reason_codes.push('matches_consented_preferences');
    if (explorer) reason_codes.push('low_exposure_discovery');
    return { candidate_id: candidate.candidate_id, kind: candidate.kind, place_id: candidate.place_id, creator_id: candidate.creator_id,
      utility_bp: utility, features, reason_codes, source_revision: candidate.source.revision,
      proposed_start_s: timing.start, proposed_end_s: timing.end };
  });
  const exact = rows.length <= 18;
  return {
    policy_version: policyVersion, context_digest: rankingDigest(context.personalization_consent ? context : { ...context, history_interests: {} }),
    status: items.length ? 'ok' : 'no_recommendations', items, solver: exact ? 'exact' : 'beam',
    optimal: exact, eligible_count: rows.length, exploration_selected: selected.explorer,
    objective: { cardinality: items.length, exploration: Number(selected.explorer), utility_and_coverage_bp: value(selected) },
  };
}
