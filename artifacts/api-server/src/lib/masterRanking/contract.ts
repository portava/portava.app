// rumazi-pde/1.0.0 consumes a complete, owner-supplied snapshot. Missing facts
// must not be converted to zero cost, infinite capacity, or permission.
export class RankingError extends Error {
  constructor(readonly code: string) { super(code); }
}

function fail(code: string): never { throw new RankingError(code); }
function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function fields(v: unknown, names: string): Record<string, unknown> {
  const keys = names.split(' ');
  if (!record(v) || Object.keys(v).length !== keys.length || !keys.every(k => Object.hasOwn(v, k))) return fail('INVALID_SCHEMA');
  return v;
}
export function integer(v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) return fail('INVALID_INTEGER');
  return v;
}
function id(v: unknown): string {
  if (typeof v !== 'string' || !v || [...v].length > 128 || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(v)) return fail('INVALID_IDENTIFIER');
  return v;
}
const optionalId = (v: unknown) => v === null ? null : id(v);
function choice<const E extends string>(v: unknown, choices: readonly E[], error: string): E {
  if (!choices.includes(v as E)) return fail(error);
  return v as E;
}
function currency(v: unknown): string {
  if (typeof v !== 'string' || v.length !== 3 || !/^[A-Z]{3}$/.test(v)) return fail('INVALID_CURRENCY');
  return v;
}
export const rankingCategories: ReadonlySet<string> = new Set('food culture nature adventure relaxation shopping nightlife art history family wellness architecture'.split(' '));
function ids(v: unknown, categories = false): string[] {
  if (!Array.isArray(v) || v.length > (categories ? 6 : 2048)) return fail('INVALID_LIST');
  const values = v.map(value => {
    const key = id(value);
    if (categories && !rankingCategories.has(key)) return fail('INVALID_ENUM');
    return key;
  });
  if (new Set(values).size !== values.length) return fail('DUPLICATE_VALUE');
  if (categories && !values.length) return fail('INVALID_CATEGORIES');
  return values;
}
function interests(v: unknown): Record<string, number> {
  if (!record(v) || Object.keys(v).length > rankingCategories.size) return fail('INVALID_INTERESTS');
  return Object.fromEntries(Object.entries(v).map(([key, weight]) => {
    if (!rankingCategories.has(key)) return fail('INVALID_INTERESTS');
    return [key, integer(weight, 0, 10000)];
  }));
}
function interval(from: unknown, until: unknown) {
  const start = integer(from), end = integer(until);
  if (end <= start) return fail('INVALID_INTERVAL');
  return [start, end] as const;
}
function dated(v: Record<string, unknown>) {
  const [observed_s, valid_until_s] = interval(v.observed_s, v.valid_until_s);
  return { observed_s, valid_until_s };
}
function route(value: unknown) {
  const v = fields(value, 'origin_id out_s return_s cost_minor observed_s valid_until_s');
  return { origin_id: id(v.origin_id), out_s: integer(v.out_s), return_s: integer(v.return_s),
    cost_minor: integer(v.cost_minor), ...dated(v) };
}
export type RankingSurface = 'pulse' | 'trip_planning';
export function parseContext(value: unknown, portfolio = false) {
  const v = fields(value, 'viewer_id request_id session_id now_s surface city_id origin_id window_start_s window_end_s budget_minor currency party_size k session_interests history_interests personalization_consent seen_ids hidden_ids blocked_creators requirements routes trail_id');
  const identity = { viewer_id: id(v.viewer_id), request_id: id(v.request_id), session_id: id(v.session_id), city_id: id(v.city_id), origin_id: id(v.origin_id) };
  const surface = choice(v.surface, portfolio ? ['pulse','trip_planning','discovery'] : ['pulse','trip_planning'], 'INVALID_SURFACE');
  const now_s = integer(v.now_s), window_start_s = integer(v.window_start_s), window_end_s = integer(v.window_end_s), budget_minor = integer(v.budget_minor);
  if (window_start_s < now_s || window_end_s <= window_start_s) return fail('INVALID_INTERVAL');
  const limits = { currency: currency(v.currency), party_size: integer(v.party_size,1,32), k: integer(v.k,1,8) };
  if (typeof v.personalization_consent !== 'boolean') return fail('INVALID_BOOLEAN');
  const preferences = { session_interests: interests(v.session_interests), history_interests: interests(v.history_interests),
    personalization_consent: v.personalization_consent, seen_ids: ids(v.seen_ids), hidden_ids: ids(v.hidden_ids),
    blocked_creators: ids(v.blocked_creators), requirements: ids(v.requirements) };
  if (optionalId(v.trail_id) !== null) return fail('INVALID_TRAIL_CONTEXT');
  if (!record(v.routes) || Object.keys(v.routes).length > (portfolio ? 4096 : 256)) return fail('INVALID_ROUTES');
  const routes: Record<string, ReturnType<typeof route>> = Object.fromEntries(Object.entries(v.routes).map(([k, r]) => [id(k), route(r)]));
  return { ...identity, surface, now_s, window_start_s, window_end_s, budget_minor, ...limits, ...preferences, routes, trail_id: null };
}
function candidate(value: unknown) {
  const v = fields(value, 'candidate_id kind creator_id place_id trail_id city_id categories cost_minor currency duration_s available_from_s available_until_s capacity availability safety visibility allowed_viewers verified_requirements quality_bp source evidence');
  const identity = { candidate_id: id(v.candidate_id), place_id: id(v.place_id), city_id: id(v.city_id),
    creator_id: optionalId(v.creator_id), trail_id: optionalId(v.trail_id) };
  const terms = { kind: choice(v.kind, ['place','outing','trail'], 'INVALID_KIND'), categories: ids(v.categories,true),
    cost_minor: integer(v.cost_minor), currency: currency(v.currency), duration_s: integer(v.duration_s,1) };
  const [available_from_s, available_until_s] = interval(v.available_from_s, v.available_until_s);
  const facts = { capacity: v.capacity === null ? null : integer(v.capacity),
    availability: choice(v.availability, ['PASS','FAIL','UNKNOWN'], 'INVALID_TRUTH'),
    safety: choice(v.safety, ['PASS','FAIL','UNKNOWN'], 'INVALID_TRUTH'),
    visibility: choice(v.visibility, ['public','restricted'], 'INVALID_VISIBILITY'),
    allowed_viewers: ids(v.allowed_viewers), verified_requirements: ids(v.verified_requirements), quality_bp: integer(v.quality_bp,0,10000) };
  const src = fields(v.source,'revision observed_s valid_until_s');
  const source = { revision: integer(src.revision,1), ...dated(src) };
  const ev = fields(v.evidence,'exposures successes trend_bp');
  const exposures = integer(ev.exposures);
  const evidence = { exposures, successes: integer(ev.successes,0,exposures), trend_bp: integer(ev.trend_bp,0,10000) };
  return { ...identity, ...terms, available_from_s, available_until_s, ...facts, source, evidence };
}
export function parseCatalog(value: unknown, portfolio = false) {
  if (!Array.isArray(value) || value.length > (portfolio ? 4096 : 256)) return fail('CATALOG_LIMIT');
  const seen = new Set<string>();
  return value.map(row => {
    const item = candidate(row);
    if (seen.has(item.candidate_id)) return fail('DUPLICATE_CANDIDATE');
    seen.add(item.candidate_id);
    return item;
  });
}
export type Candidate = ReturnType<typeof candidate>;
export type Context = ReturnType<typeof parseContext>;
