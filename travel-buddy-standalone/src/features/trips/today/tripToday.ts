/**
 * §11 Today — the client for GET /trips/:tripId/today. census-trips TR193
 * (§11.2's five questions, in order), TR317 (AT_RISK priority applied by a
 * surface), TR172 (§10.3 sensing published for the client to obey).
 *
 * WHAT THIS SURFACE IS ALLOWED TO SAY
 * ===================================
 * The projection answers five questions in a fixed order — where am I now,
 * what is next, who is around, what can I do, what changed — and names the
 * field that answers each. The card renders them in that order and nothing
 * else first: a Today that opens with an offer has stopped being Today.
 *
 * THE PRIORITY SWITCH IS THE SERVER'S
 * ===================================
 * `attention.mode` is derived by §17.2 from health; the client does not
 * decide it, it OBEYS it — when `suppression.discovery` is true the card
 * shows no opportunities and says why in the server's words.
 *
 * THE THIRD STATE, AS EVERYWHERE ELSE IN TRIPS
 * ===========================================
 * `off` and `unavailable` are different and neither is an answer. A Today
 * that could not be read is not a quiet day; the card says the read failed.
 * A projection that fails §19.1's envelope (schema, stale) is refused with
 * Appendix B's reason and rendered as unavailable, never as the day.
 */
import { isConfigured, apiBase, bearerToken } from '../shared/auth.ts';
import { acceptProjection, type TripProjectionEnvelope } from '../../../services/tripProjectionEnvelope.ts';

/**
 * §3.2's eight phases, re-exported from `tripPhase.ts` so there is ONE list.
 *
 * This type used to read `FREE_TIME | ACTIVE_PLAN | TRANSIT | LEAVE_BY_WINDOW
 * | DISRUPTED | AT_RISK | REST`: two values the server has never emitted
 * (LEAVE_BY_WINDOW, AT_RISK) and three it does emit missing (ARRIVAL_DAY,
 * NIGHTLIFE, DEPARTURE_DAY). A vocabulary the producer does not use cannot
 * catch a mistake, so the list now comes from the one place that matches
 * `domain/trips/services/TripOperationalPhase.ts`.
 */
import type { OperationalPhase } from './tripPhase.ts'; import { codeText, formatClock, formatSpan, tr, inOrder, titleThen } from '../../../i18n/index.ts'; import { shownCode, shownCodeLabel } from '../../../lib/shownCode.ts'; import { failedRequestText } from '../../../lib/failedRequestText.ts'; import { usableZone } from '../shared/tripLocalTime.ts'; import { clauses, commaList, dotted } from '../../../lib/inLine.ts'; import { shownName } from '../../../lib/location/shownPlace.ts';
export type { OperationalPhase };
export type PriorityMode = 'NORMAL' | 'AT_RISK' | 'SAFETY_EVENT';
export type HealthLevel = 'HEALTHY' | 'ATTENTION' | 'AT_RISK' | 'CRITICAL';

export interface TodayCurrentPlan { id: string; title: string | null; category: string | null; status: string | null; startsAt: string | null; endsAt: string | null; locationName: string | null; /** The viewer's own layover, when that is what runs now: its session. An older server does not send it. */ layoverSessionId?: string | null }
export interface TodayNextCommitment { id: string; type: string; arriveBy: string; startsAt: string | null; placeId: string | null; mustLeaveBy: string | null; windowId: string | null }
export interface TodayFreeWindow { id: string; beginsAt: string; endsAt: string; durationMinutes: number; certified: boolean; confidence: string }
export interface TodayCrewSummary { total: number; accepted: number; invited: number; featureEnabled: boolean; liveSharing: number | null; safeReturnActive: number | null; withLocation: number | null; detail: string | null }
export interface TodayUnresolvedAction { kind: string; subjectIds: string[]; detail: string; severity: 'critical' | 'normal' }
export interface TodayAttention {
  mode: PriorityMode | string;
  priority: string[];
  suppression: { commercial: boolean; discovery: boolean; reason: string | null; detail: string | null };
}
export interface TodaySensing { level: string; intervalSeconds: number; reasons: string[]; reading: string }
export type TodayLayer<T> = { status: 'ok'; items: T[] } | { status: 'unread'; reason: string } | { status: 'no_source'; reason: string };

export interface TripToday extends TripProjectionEnvelope {
  tripId: string;
  decisionId: string;
  stageReading: string;
  nowState: { phase: OperationalPhase | string | null; reason: string; primaryFocus: string | null };
  health: HealthLevel | string;
  healthReasons: { code: string; level: string; subjectIds: string[]; detail: string }[];
  currentPlan: TodayCurrentPlan | null;
  nextCommitment: TodayNextCommitment | null;
  freeWindows: TodayFreeWindow[];
  crewSummary: TodayCrewSummary;
  opportunities: TodayLayer<{ id: string; title?: string; label?: string }>;
  unresolvedActions: TodayUnresolvedAction[];
  attention: TodayAttention;
  sensing: TodaySensing; /** What the server could not read but answered without, by table name. */ unreadSources?: string[];
  /** §11.2's five questions, in order, each naming the field that answers it. */
  answers: { now: string; next: string; who: string; canDo: string; changed: string };
}

export type TodayRead =
  | { state: 'ok'; today: TripToday; lagSeconds: number }
  /** Not configured here, or the feature is off. Nothing was read. */
  | { state: 'off' }
  /** The read FAILED, or §19.1 refused the projection. Never a quiet day. */
  | { state: 'unavailable'; detail: string; reason?: string };

// The fields the card reads. A body that lacks one of them is not a quiet day:
// it is a body this client cannot draw.
function looksLikeToday(b: unknown): b is TripToday {
  const t = b as Partial<TripToday> | null;
  return !!t && typeof t === 'object' && typeof t.tripId === 'string' && !!t.nowState && typeof t.nowState === 'object'
    && !!t.answers && typeof t.answers === 'object' && Array.isArray(t.freeWindows) && Array.isArray(t.unresolvedActions)
    && !!t.attention && typeof t.attention === 'object' && !!t.attention.suppression && !!t.sensing && typeof t.sensing.intervalSeconds === 'number'
    && !!t.crewSummary && typeof t.crewSummary === 'object';
}

export async function fetchTripToday(tripId: string, opts: { now?: number } = {}): Promise<TodayRead> {
  if (!isConfigured() || !apiBase()) return { state: 'off' };
  const token = await bearerToken();
  if (!token) return { state: 'off' };
  try {
    const res = await fetch(`${apiBase()}/api/trips/${tripId}/today`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; reason?: string; message?: string } | null;
      if (res.status === 404 && (body?.error === 'feature_disabled' || body?.reason === 'FEATURE_DISABLED')) return { state: 'off' };
      return { state: 'unavailable', detail: body?.message ?? `HTTP ${res.status}`, reason: body?.reason };
    }
    const body: unknown = await res.json().catch(() => null);
    const accepted = acceptProjection(body, { now: opts.now });
    if (!accepted.accepted) return { state: 'unavailable', detail: accepted.message, reason: accepted.reason };
    if (!looksLikeToday(body)) return { state: 'unavailable', detail: tr('tripLive.unreadableResponse') };
    return { state: 'ok', today: body, lagSeconds: accepted.lagSeconds };
  } catch (e: any) {
    return { state: 'unavailable', detail: failedRequestText(e) };
  }
}

/* ── pure readings, pinned by tests ─────────────────────────────────────── */

export const PHASE_LABEL: Record<string, string> = {
  FREE_TIME: tr('tripLive.freeTime'), ACTIVE_PLAN: tr('tripLive.onAPlan'), TRANSIT: tr('tripLive.inTransit'), LEAVE_BY_WINDOW: tr('tripLive.timeToLeaveSoon'),
  DISRUPTED: tr('tripLive.disrupted'), AT_RISK: tr('tripLive.atRisk'), REST: tr('tripLive.restingPhase'), ARRIVAL_DAY: tr('tripLive.arrivalDay'), NIGHTLIFE: tr('tripLive.nightOut'), DEPARTURE_DAY: tr('tripLive.departureDay'),
};

/** A moment as the clocks on the trip show it: in the trip's time zone, or in this phone's when the trip has none. */
export function clockThere(iso: string | null | undefined, zone: string | null | undefined): string | null {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return null;
  // A zone this phone cannot compute in counts as none: a wrong name must not throw here.
  return formatClock(t, { timeZone: usableZone(zone) ?? undefined });
}

/** The headline: the phase in words, or the honest "not in progress" the projection gives. */
export function todayHeadline(t: TripToday): string {
  const phase = t.nowState.phase;
  if (!phase) return tr('tripLive.notInProgressToday');
  return PHASE_LABEL[phase] ?? shownCode(phase);
}

export interface TodayAnswer { key: 'now' | 'next' | 'who' | 'canDo' | 'changed'; question: string; answer: string }

/**
 * §11.2's five questions, in the spec's order, each answered from the field
 * the projection names. An answer that would have to guess says so instead.
 */
export function todayAnswers(t: TripToday, zone?: string | null): TodayAnswer[] {
  const title = shownName(t.currentPlan?.title ?? null) ?? tr('tripLive.aPlan'), place = t.currentPlan?.locationName, now = t.currentPlan
    ? (t.currentPlan.layoverSessionId ? (place ? tr('tripLive.planAt', { title, place }) : title) // a layover runs on the days before and after the trip too: then the phase would say that nothing is in progress
      : place ? tr('tripLive.nowPlanAt', { headline: todayHeadline(t), title, place }) : tr('tripLive.nowPlan', { headline: todayHeadline(t), title }))
    : tr('tripLive.nowReason', { headline: todayHeadline(t), reason: t.nowState.reason });
  // Where to be next, and when to leave for it.
  const next = t.nextCommitment
    ? commitmentLine(t.nextCommitment, zone)
    : tr('tripLive.nothingScheduledNext');
  const c = t.crewSummary;
  const who = !c.featureEnabled
    ? tr('tripLive.ofCrewWhereTheyNotSharedHere', { accepted: c.accepted, total: c.total })
    : ((c.safeReturnActive ?? 0) > 0 ? tr('tripLive.onCrewSharingLiveSafeReturn', { accepted: c.accepted, live: c.liveSharing ?? 0, safeReturn: c.safeReturnActive ?? 0 }) : tr('tripLive.onCrewSharingLive', { accepted: c.accepted, live: c.liveSharing ?? 0 }));
  const w = t.freeWindows[0];
  let canDo: string;
  if (t.attention.suppression.discovery) canDo = t.attention.suppression.detail ?? tr('tripLive.discoveryPausedWhileTripNeedsAttention');
  else if (w) canDo = t.opportunities.status === 'ok' && t.opportunities.items.length > 0 ? tr('tripLive.freeAndIdeas', { free: freeLine(w, zone), ideas: tr('tripLive.thingsYouCouldDo', { count: t.opportunities.items.length }) }) : freeLine(w, zone);
  else canDo = tr('tripLive.noFreeWindowRightNow');
  const changes = [
    t.health !== 'HEALTHY' ? tr('tripLive.healthReasons', { health: shownCodeLabel(t.health), reasons: clauses(t.healthReasons.map((r) => r.detail)) || tr('tripLive.seeReasons') }) : null,
    t.unresolvedActions.length > 0 ? tr('tripLive.thingsNeedDecision', { count: t.unresolvedActions.length }) : null,
  ].filter((x): x is string => !!x);
  const changed = changes.length > 0 ? dotted(...changes) : tr('tripLive.nothingHasChanged');
  return [
    { key: 'now', question: tr('tripLive.whereAmINow'), answer: now },
    { key: 'next', question: tr('tripLive.whatsNext'), answer: next },
    { key: 'who', question: tr('tripLive.whoIsAround'), answer: who },
    { key: 'canDo', question: tr('tripLive.whatCanIDo'), answer: canDo },
    { key: 'changed', question: tr('tripLive.whatChanged'), answer: changed },
  ];
}

/** The banner when the §17.2 switch is not NORMAL: the server's priority list and what it suppresses. */
export function attentionBanner(t: TripToday): { title: string; detail: string } | null {
  if (t.attention.mode === 'NORMAL') return null;
  const title = t.attention.mode === 'SAFETY_EVENT' ? tr('tripLive.safetyFirst') : tr('tripLive.thisTripNeedsAttention');
  const detail = t.attention.suppression.detail ? titleThen(inOrder(...t.attention.priority.map(codeText)), t.attention.suppression.detail) : inOrder(...t.attention.priority.map(codeText));
  return { title, detail };
}

/** §10.3: how often this client should sample location, in the server's words. */
export function sensingLine(t: TripToday): string {
  const s = t.sensing;
  const every = s.intervalSeconds >= 120 ? formatSpan(Math.round(s.intervalSeconds / 60), 'minute', 'short') : formatSpan(s.intervalSeconds, 'second', 'short');
  return s.reasons.length > 0 ? tr('tripLive.checkingLocationEveryBecause', { span: every, level: shownCode(s.level), reasons: commaList(s.reasons.map(shownCode)) }) : tr('tripLive.checkingLocationEvery', { span: every, level: shownCode(s.level) });
}

/** Said when it could not be checked what was shared with this person: "Private plan" is then not certain. */
export function unreadPlansLine(t: TripToday): string | null {
  return t.unreadSources?.some((x) => x === 'trip_private_anchor_shares' || x === 'trip_plan_item_audience')
    ? tr('tripLive.weCouldNotCheckEverythingSharedPlan') : null;
}

/** The next fixed point of the trip: by when to be there, and by when to leave for it. */
export function commitmentLine(c: TodayNextCommitment, zone?: string | null): string {
  const type = shownCode(c.type); const arrive = clockThere(c.arriveBy, zone); const leave = clockThere(c.mustLeaveBy, zone);
  if (arrive) return leave ? tr('tripLive.arriveThenLeave', { type, arrive, leave }) : tr('tripLive.arriveLeaveUnknown', { type, arrive });
  return leave ? tr('tripLive.leaveByOnly', { type, leave }) : tr('tripLive.leaveByNotKnown', { type });
}

function freeLine(w: TodayFreeWindow, zone?: string | null): string {
  const span = formatSpan(w.durationMinutes, 'minute', 'short'); const time = clockThere(w.endsAt, zone);
  if (!time) return tr(w.certified ? 'tripLive.freeUntilLater' : 'tripLive.freeUntilLaterNotCertified', { span });
  return tr(w.certified ? 'tripLive.freeUntil' : 'tripLive.freeUntilNotCertified', { span, time });
}
