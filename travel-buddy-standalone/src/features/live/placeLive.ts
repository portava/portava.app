/**
 * TM-live (WP-11) — the place screen's live decision surfaces.
 *
 *   COMP-F15  GET  /api/compass/decision?subjectId=…          GO NOW · GO SOON · WAIT · STAY · SWITCH · SKIP · RETURN
 *   SEN-F08   GET  /api/v1/experiences/:id/live-state         what is true here now (§19 read model)
 *             GET  /api/v1/experiences/:id/typical-patterns   what it is usually like (§12 patterns)
 *             GET  /api/v1/neighborhoods/:id/pulse            a k-anonymous neighbourhood aggregate
 *   SEN-F07   GET  /api/intel/opportunities?subjectIds=…      is there an opportunity here for me now
 *             GET  /api/intel/experience-sessions/open        my open session, if any
 *             POST /api/intel/experience-sessions/from-opportunity   "I'm going" (re-derived server-side)
 *             POST /api/intel/experience-sessions/:id/close   how it was
 *
 * THE DECISION IS THE SERVER'S. The client never computes one: it shows the
 * decision, the server's own sentence, and the §5.1 grounding beside it. When
 * the server could not read live intelligence it answers WAIT with
 * `live_intelligence_unavailable` and `liveIntelligenceReadable: false`; the
 * card says that in words rather than showing a bare WAIT as if it were advice.
 *
 * A FAILED READ IS NEVER A QUIET PLACE. The live-state model marks a failed
 * live read (`live_read_failed`, TM-live SEN-F08); `unknown` without it is "no
 * current reading", which is still not "quiet". An opportunity refused
 * `live_intelligence_unavailable` is "can't check", not "nothing here".
 */
import { claimTypeLabel, formatClaimValue, bandWord, valueWord } from '../../lib/intel/display.ts';
import { liveRequest, type LiveCall } from './liveApi.ts'; import { formatClock, formatDate, labelled, tr } from '../../i18n/index.ts'; import { dotted } from '../../lib/inLine.ts';

type Failure = Exclude<LiveCall<unknown>, { kind: 'ok' }>;
export type Read<T> = { state: 'ok'; value: T } | { state: 'off' } | { state: 'failed'; call: Failure };

function fail<T>(call: Failure): Read<T> {
  return call.kind === 'off' ? { state: 'off' } : { state: 'failed', call };
}
function unreadable<T>(status: number, detail: string): Read<T> {
  return { state: 'failed', call: { kind: 'unavailable', status, detail } };
}

// ── COMP-F15 ─────────────────────────────────────────────────────────────────

export const COMPASS_DECISIONS = ['GO_NOW', 'GO_SOON', 'WAIT', 'STAY', 'SWITCH', 'SKIP', 'RETURN'] as const;
export interface Truth { truthClass: string; confidence: string; freshness: string; coverage: string }
export interface CompassDecisionView {
  decision: (typeof COMPASS_DECISIONS)[number];
  reasons: string[];
  summary: string;
  grounding: Truth | null;
  interception: { reachable: boolean | null; etaMinutes: number | null; marginMinutes: number | null };
  confirmation: { required: boolean; reason: string } | null;
  liveIntelligenceReadable: boolean;
  generatedAt: string;
}

export async function fetchCompassDecision(placeId: string, pos?: { lat: number; lng: number } | null, currentSubjectId?: string | null): Promise<Read<CompassDecisionView>> {
  const qs = new URLSearchParams({ subjectId: placeId });
  if (currentSubjectId) qs.set('currentSubjectId', currentSubjectId);
  if (pos) { qs.set('lat', String(pos.lat)); qs.set('lng', String(pos.lng)); }
  const call = await liveRequest<any>('GET', `/api/compass/decision?${qs.toString()}`);
  if (call.kind !== 'ok') return fail(call);
  const b = call.body;
  if (!(COMPASS_DECISIONS as readonly string[]).includes(b.decision) || !Array.isArray(b.reasons) || typeof b.liveIntelligenceReadable !== 'boolean') {
    return unreadable(call.status, tr('intel.unreadableDecision'));
  }
  return {
    state: 'ok',
    value: {
      decision: b.decision, reasons: b.reasons, summary: String(b.summary ?? ''), grounding: b.grounding ?? null,
      interception: { reachable: b.interception?.reachable ?? null, etaMinutes: b.interception?.etaMinutes ?? null, marginMinutes: b.interception?.marginMinutes ?? null },
      confirmation: b.confirmation ?? null, liveIntelligenceReadable: b.liveIntelligenceReadable, generatedAt: String(b.generatedAt ?? ''),
    },
  };
}

export const DECISION_WORDS: Record<string, string> = {
  GO_NOW: tr('intel.goNow'), GO_SOON: tr('intel.goSoon'), WAIT: tr('intel.decisionWait'), STAY: tr('intel.decisionStay'), SWITCH: tr('intel.decisionSwitch'), SKIP: tr('intel.decisionSkip'), RETURN: tr('intel.decisionReturn'),
};

/** The server's reason codes (lib/compassDecision DecisionReason), in words. Unknown codes are shown as-is. */
export const DECISION_REASON_WORDS: Record<string, string> = {
  safety_outranks_opportunity: tr('intel.aSafetyReadingOutranksAnyOpportunity'),
  already_here: tr('intel.youreAlreadyHere'),
  live_intelligence_unavailable: tr('intel.liveIntelligenceCouldntReadSoCompass'),
  no_live_evidence: tr('intel.noCurrentLiveEvidencePlace'),
  evidence_not_observational: tr('intel.whatsAvailableIsntObservation'),
  building_not_yet_live: tr('intel.itsBuildingButNotYetLive'),
  walk_in_refused: tr('intel.walkInsBeingRefused'),
  queue_exceeds_tolerance: tr('intel.theQueueLongerThanSaidWouldWait'),
  intent_conflict: tr('intel.itDoesntMatchWhatYoureMood'),
  window_may_decay_before_arrival: tr('intel.theReadingMayChangeBeforeArrive'),
  interception_unknown: tr('intel.yourArrivalTimeIsntKnown'),
  left_earlier_now_favourable: tr('intel.youLeftEarlierNowLooksBetter'),
  switching_cost_not_exceeded: tr('intel.whereIsntClearlyWorse'),
  better_by_more_than_switching_cost: tr('intel.clearlyBetterThanWhere'),
  current_value_unknown: tr('intel.nothingSaysWhereWorse'),
  live_reachable_compatible: tr('intel.liveReachableFit'),
};

const CLASS_WORDS: Record<string, string> = {
  observed: tr('intel.truthObserved'), corroborated: tr('intel.truthCorroborated'), inferred: tr('intel.truthInferred'), predicted: tr('intel.truthPredicted'), conflicting: tr('intel.truthConflicting'), stale: tr('intel.truthStale'),
};
const FRESH_WORDS: Record<string, string> = { live: tr('intel.freshnessLive'), recent: tr('intel.freshnessRecent'), aging: tr('intel.freshnessAging'), stale: tr('intel.freshnessStale'), historical: tr('intel.freshnessHistorical') };
const COVERAGE_WORDS: Record<string, string> = { few: tr('intel.coverageFew'), several: tr('intel.coverageSeveral'), many: tr('intel.coverageMany') };
/** What a reading rests on, in words; null when nothing is known about it. */
export function truthWords(truth: Pick<Truth, 'truthClass' | 'freshness'> & { coverage?: string } | null | undefined): string | null {
  if (!truth) return null;
  return dotted(CLASS_WORDS[truth.truthClass], FRESH_WORDS[truth.freshness], COVERAGE_WORDS[truth.coverage ?? '']) || null;
}

/** The line shown when the decision could not look at live intelligence — never a bare WAIT. */
export function decisionCaveat(d: CompassDecisionView): string | null {
  if (!d.liveIntelligenceReadable || d.reasons.includes('live_intelligence_unavailable')) {
    return tr('intel.compassCouldntReadLiveIntelligencePlace');
  }
  return null;
}

// ── SEN-F08 ──────────────────────────────────────────────────────────────────

export interface LiveClaimView { claimType: string; value: unknown; state?: string; truth?: Truth; validUntil?: string | null }
export interface LiveStateView { state: 'live' | 'emerging' | 'typical' | 'unknown' | string; claims: LiveClaimView[]; truth: Truth | null; validUntil: string | null; liveReadFailed: boolean }

export async function fetchLiveState(placeId: string): Promise<Read<LiveStateView>> {
  const call = await liveRequest<any>('GET', `/api/v1/experiences/${encodeURIComponent(placeId)}/live-state`);
  if (call.kind !== 'ok') return fail(call);
  const b = call.body;
  if (typeof b.state !== 'string' || !Array.isArray(b.claims)) return unreadable(call.status, tr('intel.unreadableLiveState'));
  return { state: 'ok', value: { state: b.state, claims: b.claims, truth: b.truth ?? null, validUntil: b.valid_until ?? null, liveReadFailed: b.live_read_failed === true } };
}

export interface TypicalPattern { claim_family: string; pattern_kind: string; time_band: string; dow: number; value: unknown; band: string | null }

export async function fetchTypicalPatterns(placeId: string): Promise<Read<TypicalPattern[]>> {
  const call = await liveRequest<any>('GET', `/api/v1/experiences/${encodeURIComponent(placeId)}/typical-patterns`);
  if (call.kind !== 'ok') return fail(call);
  if (!Array.isArray(call.body.patterns)) return unreadable(call.status, tr('intel.unreadablePatterns'));
  return { state: 'ok', value: call.body.patterns };
}

export interface PulseView { exposable: boolean; reason: string; subjectCount: number; levels: Record<string, number> }

export async function fetchNeighborhoodPulse(neighborhood: string): Promise<Read<PulseView>> {
  const call = await liveRequest<any>('GET', `/api/v1/neighborhoods/${encodeURIComponent(neighborhood)}/pulse`);
  if (call.kind !== 'ok') return fail(call);
  const p = call.body.pulse;
  if (!p || typeof p.exposable !== 'boolean') return unreadable(call.status, tr('intel.unreadablePulse'));
  return { state: 'ok', value: { exposable: p.exposable, reason: String(p.reason ?? ''), subjectCount: Number(p.subjectCount ?? 0), levels: p.levels ?? {} } };
}

const isWeekday = (dow: number): boolean => Number.isInteger(dow) && dow >= 0 && dow <= 6;
/** A scalar out of a claim/pattern value ({ level: 'busy' } → 'busy'). */
export function scalarOf(value: unknown): string | null {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (value && typeof value === 'object') {
    for (const k of ['level', 'state', 'trajectory', 'minMinutes', 'value']) {
      const v = (value as Record<string, unknown>)[k];
      if (typeof v === 'string' || typeof v === 'number') return String(v);
    }
  }
  return null;
}
/** "Crowd: Busy": the names and words the place card uses, and otherwise the value itself. */
export function claimLine(claimType: string, value: unknown): string { return labelled(claimTypeLabel(claimType), claimValue(claimType, value)); }
function claimValue(claimType: string, value: unknown): string {
  const said = formatClaimValue(claimType, value);
  return said !== '—' ? said : otherValue(claimType, value);
}
/** "Tue 18:00 — usually busy" lines, nearest to now first, at most `max`. */
export function typicalLines(patterns: TypicalPattern[], now: Date = new Date(), max = 4): string[] {
  const nowKey = now.getUTCDay() * 24 + now.getUTCHours();
  const hourOf = (band: string) => { const m = /(\d{1,2})/.exec(band); return m ? Number(m[1]) : 0; };
  return patterns
    .map((p) => ({ p, inHours: (p.dow * 24 + hourOf(p.time_band) - nowKey + 168) % 168, value: scalarOf(p.value) === null ? null : claimValue(p.claim_family, p.value).toLowerCase() }))
    .filter((x) => x.value !== null)
    .sort((a, b) => a.inHours - b.inHours)
    .slice(0, max)
    .map(({ p, inHours, value }) => { const at = hourFrom(now, inHours); const line = { dayName: isWeekday(p.dow) ? formatDate(at, { weekday: 'short' }) : '?', clock: formatClock(at), claim: claimTypeLabel(p.claim_family), value: value ?? '' }; return p.band ? tr('intel.usuallyConfidence', { ...line, band: bandWord(p.band) }) : tr('intel.usually', line); });
}

// ── SEN-F07 ──────────────────────────────────────────────────────────────────

export interface PlaceOpportunity { kind: string; decision: string | null; reachable: boolean | null; validUntil: string | null }
export type OpportunityAnswer =
  | { found: true; opportunity: PlaceOpportunity }
  | { found: false; reason: 'live_intelligence_unavailable' | 'no_opportunity' | 'safety_suppressed' | 'not_in_world_context' | string };

export async function fetchPlaceOpportunity(placeId: string): Promise<Read<OpportunityAnswer>> {
  const call = await liveRequest<any>('GET', `/api/intel/opportunities?${new URLSearchParams({ subjectIds: placeId, surface: 'compass' }).toString()}`);
  if (call.kind !== 'ok') return fail(call);
  const b = call.body;
  if (!Array.isArray(b.opportunities) || !Array.isArray(b.refusals)) return unreadable(call.status, tr('intel.unreadableOpportunities'));
  const o = b.opportunities.find((x: any) => x?.subjectId === placeId);
  if (o) return { state: 'ok', value: { found: true, opportunity: { kind: String(o.kind), decision: o.decision ?? null, reachable: o.reachable ?? null, validUntil: o.window?.expiresAt ?? null } } };
  const r = b.refusals.find((x: any) => x?.subjectId === placeId);
  return { state: 'ok', value: { found: false, reason: r?.reason ?? (b.liveIntelligenceReadable === false ? 'live_intelligence_unavailable' : 'no_opportunity') } };
}

export const OPPORTUNITY_WORDS: Record<string, string> = {
  go_now: tr('intel.worthGoingNow'), switch_now: tr('intel.worthSwitchingToNow'), return_window: tr('intel.worthGoingBackTo'), opening_window: tr('intel.openingUpSoon'),
};
export const OPPORTUNITY_REFUSAL_WORDS: Record<string, string> = {
  live_intelligence_unavailable: tr('intel.cantCheckLiveOpportunityHereRightNow'),
  no_opportunity: tr('intel.noLiveOpportunityHereRightNow'),
  safety_suppressed: tr('intel.notOfferedHereRightNowSafetyReasons'),
  not_in_world_context: tr('intel.thisPlaceIsntOneCompassCanRead'),
};

export interface SessionView { sessionId: string; subjectId: string; kind: string; openedAt: string; expiresAt: string }
function toSession(e: any): SessionView | null {
  if (!e || typeof e.session_id !== 'string') return null;
  return { sessionId: e.session_id, subjectId: String(e.subject_id), kind: String(e.opportunity_kind ?? ''), openedAt: String(e.opened_at ?? ''), expiresAt: String(e.expires_at ?? '') };
}

/** The viewer's open session. A read the server REFUSED (`refusal`) is a failure, never "no session". */
export async function fetchOpenSession(): Promise<Read<SessionView | null>> {
  const call = await liveRequest<any>('GET', '/api/intel/experience-sessions/open');
  if (call.kind !== 'ok') return fail(call);
  if (call.body.refusal) return { state: 'failed', call: { kind: 'unavailable', status: call.status, detail: tr('intel.yourOpenSessionCouldNotRead', { refusal: call.body.refusal }) } };
  return { state: 'ok', value: toSession(call.body.session) };
}

export type SessionWrite<T> = { ok: true; value: T } | { ok: false; refusal: string; detail: string };

function writeFailure(call: Failure): { ok: false; refusal: string; detail: string } {
  if (call.kind === 'refused') return { ok: false, refusal: call.body?.reason ?? call.body?.refusal ?? call.error, detail: call.detail ?? '' };
  if (call.kind === 'off') return { ok: false, refusal: call.reason, detail: '' };
  return { ok: false, refusal: 'unavailable', detail: call.detail };
}

export async function startSessionFromOpportunity(placeId: string): Promise<SessionWrite<SessionView>> {
  const call = await liveRequest<any>('POST', '/api/intel/experience-sessions/from-opportunity', { subjectId: placeId, surface: 'place' });
  if (call.kind !== 'ok') return writeFailure(call);
  const s = toSession(call.body.session);
  return s ? { ok: true, value: s } : { ok: false, refusal: 'unavailable', detail: tr('intel.unreadableSession') };
}

export const SESSION_OUTCOMES = [
  { key: 'better', label: tr('intel.betterThanExpected') },
  { key: 'same', label: tr('intel.asExpected') },
  { key: 'worse', label: tr('intel.worse') },
  { key: 'could_not_enter', label: tr('intel.couldntGetIn') },
  { key: 'did_not_go', label: tr('intel.didntGo') },
] as const;

export async function closeSession(sessionId: string, outcome: string): Promise<SessionWrite<{ calibrated: boolean }>> {
  const call = await liveRequest<any>('POST', `/api/intel/experience-sessions/${encodeURIComponent(sessionId)}/close`, { outcome, surface: 'place' });
  if (call.kind !== 'ok') return writeFailure(call);
  if (call.body.state !== 'closed') return { ok: false, refusal: 'unavailable', detail: tr('intel.theServerDidNotConfirmClose') };
  return { ok: true, value: { calibrated: call.body.calibrated === true } };
}

export const SESSION_REFUSAL_WORDS: Record<string, string> = {
  already_open: tr('intel.youAlreadyHaveOpenSessionReportHow'),
  subject_not_actionable: tr('intel.compassHasNoLiveOpportunityHereAct'),
  live_intelligence_unavailable: tr('intel.liveIntelligenceCouldntReadSoNoSession'),
  no_opportunity: tr('intel.noLiveOpportunityHereRightNowSo'),
  safety_suppressed: tr('intel.notOfferedHereRightNowSafetyReasons'),
  expired: tr('intel.thatSessionHasAlreadyEndedOutcomesOnly'),
  already_closed: tr('intel.thatSessionAlreadyClosed'),
  feature_disabled: tr('intel.sessionsArentSwitchedBuild'),
  unavailable: tr('intel.couldntReachPortavaNothingChanged'),
};

/** A pattern names its weekday and hour in UTC. This is the next such hour as a moment, to be read on the phone's clock. */
const hourFrom = (now: Date, inHours: number): Date => new Date((Math.floor(now.getTime() / 3_600_000) + inHours) * 3_600_000);

/** What formatClaimValue() has no words of its own for: the minutes of another wait than a queue, or a code. */
function otherValue(claimType: string, value: unknown): string {
  const scalar = scalarOf(value);
  if (scalar === null) return '—';
  const minutes = typeof (value as { minMinutes?: unknown }).minMinutes === 'number';
  return minutes ? formatClaimValue('queue.wait', value) : valueWord(claimType, scalar);
}
