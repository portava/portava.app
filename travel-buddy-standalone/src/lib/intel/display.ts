/**
 * Intelligence Gathering — display helpers for the decision-exposure chips and
 * the capture surfaces (client mirror of the api-server confidence/label logic).
 *
 * The spec's "decision-exposure" requirement is that a live claim is never shown
 * as a bare value: the reader always sees the value, a confidence band, the
 * source-class label, when it was observed, and a one-line "why". This module
 * turns a normalised `LiveIntelClaim` into exactly those display strings, and
 * derives the honest Live / Typical / Unknown state.
 *
 * Degradation is fail-closed and never invents confidence: an unknown claim
 * type, a non-observation source presented as live, or a value below the live
 * band all degrade toward "typical"/"unknown" rather than up.
 *
 * RUNTIME EFFECT: NONE — pure functions.
 */
import { color } from '../../theme/tokens.ts';
import {
  CONFIDENCE_BAND_FLOOR,
  MIN_BAND_FOR_LIVE_STATE,
  SOURCE_CLASS_LABELS,
  mayRenderAsLive,
  isSpecialistOnlyCrowd, MUSIC_GENRE_LABELS, type MusicGenre,
  type ConfidenceBand,
  type SourceClass,
} from './contracts.ts';
import { CONFLICT_LABEL, normalizeConflictState, type ConflictState } from './conflict.ts'; import { codeText, formatAgo, formatSpan, formatSpanRange, isolate, justNow, labelled, tr } from '../../i18n/index.ts';

/**
 * Coarse cohort-size bucket (mirror of api-server `SourceCountBucket`). The EXACT
 * distinct-actor count is a privacy parameter the server withholds, so the client
 * only ever receives a bucket. Every published aggregate is already ≥ the k=15
 * floor, so even `few` means "more than a dozen".
 */
export type SourceCountBucket = 'few' | 'several' | 'many';

/** Mirror of api-server `sourceCountBucket(n)` — for a legacy numeric fallback only. */
export function sourceCountBucketFromCount(n: number): SourceCountBucket {
  if (n < 25) return 'few';
  if (n < 100) return 'several';
  return 'many';
}

/** The normalised claim the chips render — assembled from the place DTO. */
export interface LiveIntelClaim {
  /** Provenance reference (snapshot id) for the "why" surface / corroboration. */
  id?: string | null;
  claimType: string;
  /** Canonical value_json, e.g. { level: 'busy' } or { minMinutes, maxMinutes }. */
  value: unknown;
  band: ConfidenceBand;
  confidence: number | null;
  /**
   * Who is speaking. NULL when the wire carried no class, or one this build
   * does not recognise — deliberately nullable rather than defaulted, because
   * every default is an assertion and the tempting one (firsthand_unverified)
   * is the §37 violation: an unattributed or paid claim borrowing a traveller's
   * credibility. Render it via sourceLabel, which says "Source not attributed".
   */
  sourceClass: SourceClass | null;
  /** Coarse cohort bucket; null when the source carries no cohort (synthesised). */
  sourceCountBucket: SourceCountBucket | null;
  /**
   * The server's authoritative live/emerging state when the envelope carries it.
   * Preferred over the band-derived state so the client never over-labels; null
   * for a synthesised claim, which then falls back to band derivation.
   */
  serverState?: LiveState | null;
  /** ISO observation time (or generation time for a pattern/prediction). */
  observedAt: string | null;
  /** ISO expiry, when the claim stops being live. */
  validUntil: string | null;
  /**
   * §10 conflict state from the wire. 'material' ⇒ never rendered as Live
   * (liveState caps it) and labelled "Reports differ". Absent/null ⇒ none.
   */
  conflictState?: ConflictState | null;
}

/**
 * `emerging` mirrors the api-server's narrower state (#156): a fresh first-hand
 * observation that cleared the serve floor (likely_current) but is NOT yet
 * Live-qualified (band live/strong). It renders distinctly from `live` so the
 * client never overstates evidence as Live before it qualifies.
 */
export type LiveState = 'live' | 'emerging' | 'typical' | 'unknown';

// ── Confidence band (mirror of api-server confidenceBand) ────────────────────
export function confidenceBand(score: number | null | undefined): ConfidenceBand {
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0) return 'unverified';
  if (score >= CONFIDENCE_BAND_FLOOR.strong) return 'strong';
  if (score >= CONFIDENCE_BAND_FLOOR.live) return 'live';
  if (score >= CONFIDENCE_BAND_FLOOR.likely_current) return 'likely_current';
  if (score >= CONFIDENCE_BAND_FLOOR.provisional) return 'provisional';
  return 'unverified';
}

export const BAND_LABEL: Record<ConfidenceBand, string> = {
  unverified: capitalize(tr('intel.bandUnverified')),
  provisional: capitalize(tr('intel.bandProvisional')),
  likely_current: capitalize(tr('intel.bandLikelyCurrent')),
  live: capitalize(tr('intel.bandLive')),
  strong: tr('intel.bandConfirmed'),
};

/**
 * Honest state for a claim:
 *  - unknown  — nothing usable, or a non-observation source, or expired.
 *  - typical  — a real claim but below the serve floor (a pattern-level answer).
 *  - emerging — a fresh first-hand observation at/above the serve floor
 *               (likely_current) but below the live band; real and current, not
 *               yet Live-qualified.
 *  - live     — a first-hand observation at/above the live band and not expired.
 *
 * Mirrors the api-server's live/emerging split (#156): `live` is reserved for band
 * live/strong. When the envelope carries the server's own state we trust it (it is
 * authoritative and derived the same way); otherwise we derive from the band, so a
 * synthesised claim degrades honestly too. Expiry and non-observation sources are
 * enforced first — an expired or historical claim is never live, whatever the
 * server said.
 */
export function liveState(claim: LiveIntelClaim | null | undefined, now: Date = new Date()): LiveState {
  if (!claim) return 'unknown';
  // An unattributed claim is not live. "Live" asserts someone observed this
  // just now; with no source class we cannot say who, so we cannot say that.
  // Fails toward 'typical' — the same direction a forecast or a historical
  // pattern falls, and the direction §37 requires.
  if (claim.sourceClass === null) return 'typical';
  if (!mayRenderAsLive(claim.sourceClass)) return 'typical';
  if (claim.validUntil && new Date(claim.validUntil).getTime() <= now.getTime()) return 'unknown';
  // §10: a MATERIAL conflict is never Live, whatever the server state or band
  // said — the server already caps both, this is the client's own guard so a
  // stale payload or a hand-built claim cannot overstate a disputed fact. It
  // degrades to 'emerging' (real, current, not Live-qualified), never lower:
  // the value is shown WITH "Reports differ", not hidden.
  const material = normalizeConflictState(claim.conflictState) === 'material';
  if (claim.serverState === 'live' || claim.serverState === 'emerging') {
    return material ? 'emerging' : claim.serverState;
  }
  const floor = CONFIDENCE_BAND_FLOOR[claim.band];
  if (floor >= CONFIDENCE_BAND_FLOOR.live) return material ? 'emerging' : 'live';
  if (floor >= CONFIDENCE_BAND_FLOOR[MIN_BAND_FOR_LIVE_STATE]) return 'emerging';
  return 'typical';
}

/**
 * The state label. Under a MATERIAL conflict the label is "Reports differ"
 * wherever a Live/Observed label would have rendered (§10) — the state itself
 * is still 'emerging' (see liveState), so nothing else changes.
 */
export function liveStateLabel(state: LiveState, conflictState?: ConflictState | null): string {
  if ((state === 'live' || state === 'emerging') && normalizeConflictState(conflictState) === 'material') {
    return CONFLICT_LABEL;
  }
  return state === 'live'
    ? tr('intel.live')
    : state === 'emerging'
      ? tr('intel.stateObserved')
      : state === 'typical'
        ? tr('intel.typical')
        : tr('common.unknown');
}

/** Colour for a state — vermilion signal is reserved for genuinely live; emerging
 *  gets its own teal accent so it never borrows the Live vermilion. A material
 *  conflict takes the warn colour: neither Live's vermilion nor emerging's teal. */
export function liveStateColor(state: LiveState, conflictState?: ConflictState | null): string {
  if ((state === 'live' || state === 'emerging') && normalizeConflictState(conflictState) === 'material') {
    return color.warn;
  }
  return state === 'live'
    ? color.signal
    : state === 'emerging'
      ? color.deep
      : state === 'typical'
        ? color.warn
        : color.faint;
}

// ── Claim value formatting ───────────────────────────────────────────────────
const CROWD_WORDS: Record<string, string> = { // lower case, as they stand inside a line; a chip starts with a capital
  dead: tr('intel.crowdDead'), quiet: tr('intel.crowdQuiet'), moderate: tr('intel.crowdModerate'), busy: tr('intel.crowdBusy'), packed: tr('intel.crowdPacked'),
};
const TRAJECTORY_WORDS: Record<string, string> = {
  emerging: tr('intel.trendEmerging'), building: tr('intel.trendBuilding'), peaking: tr('intel.trendPeaking'), stable: tr('intel.trendStable'),
  fragmenting: tr('intel.trendFragmenting'), relocating: tr('intel.trendRelocating'), declining: tr('intel.trendDeclining'), ending: tr('intel.trendEnding'),
}; const TRAJECTORY_LABEL: Record<string, string> = { stable: tr('intel.holdingSteady'), relocating: tr('intel.movingOn'), declining: tr('intel.windingDown') };

/** A short human title for a claim type (e.g. the chip's leading label). */
export function claimTypeLabel(claimType: string): string {
  switch (claimType) {
    case 'crowd.level': return tr('intel.crowd');
    case 'crowd.trajectory': return tr('intel.trend');
    case 'queue.wait': return tr('intel.queue');
    case 'access.walk_in': return tr('intel.walkIn');
    case 'crowd.mix': return tr('intel.crowdMix');
    case 'music.current': return tr('intel.music');
    case 'price.cover': return tr('intel.cover');
    case 'inventory.status': return tr('intel.availability');
    case 'service.wait': return tr('intel.service');
    case 'transit.condition': return tr('intel.route');
    default: return codeText(claimType);
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Render a canonical value_json into a display string, fail-closed to '—'. */
export function formatClaimValue(claimType: string, value: unknown): string {
  // crowd.level can arrive as a bare string (today's read path) or { level }.
  if (claimType === 'crowd.level') {
    const level = typeof value === 'string' ? value : asRecord(value)?.level;
    if (typeof level === 'string' && !isSpecialistOnlyCrowd(level)) return capitalize(CROWD_WORDS[level] ?? level);
    return '—';
  }
  if (claimType === 'crowd.trajectory') {
    const traj = asRecord(value)?.trajectory;
    return typeof traj === 'string' ? (TRAJECTORY_LABEL[traj] ?? capitalize(TRAJECTORY_WORDS[traj] ?? traj)) : '—';
  }
  if (claimType === 'queue.wait') {
    const r = asRecord(value);
    const min = typeof r?.minMinutes === 'number' ? r.minMinutes : null;
    const max = r?.maxMinutes;
    if (min == null) return '—';
    if (max == null) return formatSpanRange(min, null, 'minute', 'short');
    if (typeof max === 'number') return min === 0 && max === 0 ? tr('intel.noWait') : formatSpanRange(min, max, 'minute', 'short');
    return formatSpan(min, 'minute', 'short');
  }
  if (claimType === 'access.walk_in') {
    const accepted = asRecord(value)?.accepted;
    if (accepted === true) return tr('intel.walkInsOk');
    if (accepted === false) return tr('intel.turnedAway');
    return '—';
  }
  if (claimType === 'music.current') {
    const genre = typeof value === 'string' ? value : asRecord(value)?.genre;
    return typeof genre === 'string' && genre ? MUSIC_GENRE_LABELS[genre as MusicGenre] ?? codeInWords(claimType, genre) : '—';
  }
  const r = asRecord(value), { code, about } = r ? wordIn(claimType, r) : { code: null, about: null };
  if (typeof code === 'string' && code) return typeof about === 'string' && about ? labelled(isolate(about), codeInWords(claimType, code)) : codeInWords(claimType, code);
  if (typeof value === 'string') return codeInWords(claimType, value);
  return '—';
}

// ── Source label + "why" explanation ─────────────────────────────────────────
export function sourceLabel(cls: SourceClass | null): string {
  // null means the wire carried no source class, or one this build does not
  // recognise. It must NOT read as a traveller report: §37 forbids letting a
  // paid or unattributed assertion borrow firsthand credibility, and an
  // unlabelled claim reads as the map's own finding — the same borrowing by a
  // quieter route. Matches the server's describeClaim for the same case.
  if (cls === null) return tr('intel.sourceNotAttributed');
  return SOURCE_CLASS_LABELS[cls] ?? tr('intel.sourceNotAttributed');
}

/**
 * The one-line "why" behind a live claim — plain language, no jargon. Built from
 * the source class + how many independent reports back it + the band.
 */
export function whyExplanation(claim: LiveIntelClaim): string {
  // The exact contributor count is withheld (privacy); render the coarse bucket
  // honestly. Every published bucket is ≥ the k=15 floor, so none understates.
  const bucket = claim.sourceCountBucket;
  // A whole sentence per bucket: "over a hundred travelers" takes another form in each of them elsewhere.
  const sentence = (
    many: string,
    several: string,
    few: string,
    some: string,
  ): string =>
    bucket === 'many' ? many : bucket === 'several' ? several : bucket === 'few' ? few : some;
  switch (claim.sourceClass) {
    case 'verified_firsthand':
      return sentence(tr('intel.confirmedByMany'), tr('intel.confirmedBySeveral'), tr('intel.confirmedByFew'), tr('intel.confirmedBySome'));
    case 'firsthand_unverified':
      return sentence(tr('intel.reportedByMany'), tr('intel.reportedBySeveral'), tr('intel.reportedByFew'), tr('intel.reportedBySome'));
    case 'official_signed':
      return tr('intel.postedVenueOfficialSourceNotIndependent');
    case 'historical_pattern':
      return tr('intel.aTypicalPatternTimeNotLiveObservation');
    case 'portava_prediction':
      return tr('intel.aPortavaEstimateNotSomethingAnyoneReported');
    default:
      return sentence(tr('intel.basedOnMany'), tr('intel.basedOnSeveral'), tr('intel.basedOnFew'), tr('intel.basedOnSome'));
  }
}

// ── Time formatting ──────────────────────────────────────────────────────────
/** "Checked 6 min ago" for observations, "As of 6 min ago" generically. */
export function observedLine(cls: SourceClass | null, observedAt: string, now?: Date): string {
  // An unattributed claim gets the neutral verb. "Checked" asserts somebody
  // went and looked, which is exactly the claim we cannot support here.
  const ago = relativeTime(observedAt, now);
  return cls !== null && mayRenderAsLive(cls) ? tr('intel.checkedAgo', { ago }) : tr('intel.asOfAgo', { ago });
}

/** A relative "how fresh" string, e.g. "just now", "6 min ago", "2h ago". */
export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const secs = Math.max(0, Math.round((now.getTime() - then) / 1000));
  if (secs < 45) return justNow();
  const mins = Math.round(secs / 60);
  if (mins < 60) return formatAgo(mins, 'minute', 'short');
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return formatAgo(hrs, 'hour');
  const days = Math.round(hrs / 24);
  return formatAgo(days, 'day');
}

function capitalize(s: string): string {
  return s.length ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// ── The server's codes inside a line ─────────────────────────────────────────
// "crowd level: busy (corroborated, recent)". A code this build has no word for is shown in its own.
const VALUE_WORDS: Record<string, Record<string, string>> = {
  'crowd.level': { ...CROWD_WORDS, unsafe_density: tr('intel.crowdUnsafe') },
  'crowd.trajectory': TRAJECTORY_WORDS,
  'vibe.state': { dead: tr('intel.vibeDead'), chill: tr('intel.vibeChill'), social: tr('intel.vibeSocial'), high_energy: tr('intel.vibeHighEnergy'), going_off: tr('intel.vibeGoingOff') },
  'crowd.mix': { local: tr('intel.mixLocal'), traveler: tr('intel.mixTraveler'), expat: tr('intel.mixExpat'), mixed: tr('intel.mixMixed') }, 'inventory.status': { available: tr('intel.stockAvailable'), limited: tr('intel.stockLimited'), sold_out: tr('intel.stockSoldOut') }, 'transit.condition': { normal: tr('intel.routeNormal'), delayed: tr('intel.routeDelayed'), disrupted: tr('intel.routeDisrupted'), closed: tr('intel.routeClosed') }, 'closure.state': { open: tr('intel.closureOpen'), temporarily_closed: tr('intel.closureTemporary'), closed_for_private_event: tr('intel.closurePrivateEvent'), permanently_closed: tr('intel.closurePermanent') },
};
const TRUTH_WORDS: Record<string, string> = {
  observed: tr('intel.truthObserved'), corroborated: tr('intel.truthCorroborated'), inferred: tr('intel.truthInferred'), predicted: tr('intel.truthPredicted'),
  conflicting: tr('intel.truthConflicting'), stale: tr('intel.truthStale'), unknown: tr('intel.truthUnknown'),
};
const FRESHNESS_WORDS: Record<string, string> = {
  live: tr('intel.freshnessLive'), recent: tr('intel.freshnessRecent'), aging: tr('intel.freshnessAging'), stale: tr('intel.truthStale'),
  historical: tr('intel.freshnessHistorical'), unknown: tr('intel.truthUnknown'),
};
const COVERAGE_WORDS: Record<string, string> = {
  few: tr('intel.coverageFew'), several: tr('intel.coverageSeveral'), many: tr('intel.coverageMany'), unknown: tr('intel.coverageUnknown'),
};
const BAND_WORDS: Record<string, string> = {
  unverified: tr('intel.confidenceUnverified'), provisional: tr('intel.confidenceProvisional'), likely_current: tr('intel.confidenceLikelyCurrent'),
  live: tr('intel.confidenceLive'), strong: tr('intel.confidenceStrong'),
};
const wordFor = (words: Record<string, string> | undefined, code: string | null | undefined): string => words?.[code ?? ''] ?? codeText(code ?? '');

/** "crowd level" for `crowd.level`. */
export const claimName = (claimType: string): string => codeText(claimType).replace(/\./g, ' ');
export const valueWord = (claimType: string, code: string): string => wordFor(VALUE_WORDS[claimType], code);
export const truthWord = (code: string): string => wordFor(TRUTH_WORDS, code);
export const freshnessWord = (code: string): string => wordFor(FRESHNESS_WORDS, code);
export const coverageWord = (code: string): string => wordFor(COVERAGE_WORDS, code);
export const bandWord = (code: string): string => wordFor(BAND_WORDS, code);

/** The word to show of a value that comes as an object, and what it is about ("N1 bus: Delayed"). The server's fields (quickSignal.ts). */
function wordIn(claimType: string, r: Record<string, unknown>): { code: unknown; about?: unknown } {
  switch (claimType) {
    case 'crowd.mix': return { code: r.mix };
    case 'inventory.status': return { code: r.status, about: r.item };
    case 'transit.condition': return { code: r.condition ?? r.level, about: r.routeOrMode };
    default: return { code: r.level ?? r.state ?? r.status ?? r.direction }; // state: vibe.state, closure.state
  }
}

/** A value nobody gave a sentence of its own, in words: "Sold out" for sold_out. */
function codeInWords(claimType: string, code: string): string {
  return CHIP_WORDS[claimType]?.[code] ?? capitalize(valueWord(claimType, code));
}
/** What the map calls the same answers (liveTruth.ts): the code alone would stay English in the other languages. */
const CHIP_WORDS: Record<string, Record<string, string>> = {
  'event.status': { not_started: tr('map.notStarted'), starting_soon: tr('map.startingSoon'), under_way: tr('map.underWay'), winding_down: tr('map.windingDown'), ended: tr('map.ended'), cancelled: tr('map.cancelled') },
  'crowd.direction': { arriving: tr('map.peopleArriving'), dispersing: tr('map.peopleLeaving'), passing_through: tr('map.movingThrough'), holding: tr('map.stayingPut') },
};
