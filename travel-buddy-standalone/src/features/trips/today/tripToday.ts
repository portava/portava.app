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
import { phaseWords, comesNext, currentPlanWords, freeWords, pausedWords, repeatingUnread, type OperationalPhase } from './tripPhase.ts';
import { actionWords, countOf, healthWords, plainSentence } from '../shared/tripWords.ts'; import { NOT_KNOWN_IF_FREE } from '../opportunities/freeTimeWithheld.ts';
export type { OperationalPhase };
export type PriorityMode = 'NORMAL' | 'AT_RISK_MODE' | 'SAFETY_EVENT';
export type HealthLevel = 'HEALTHY' | 'ATTENTION' | 'AT_RISK' | 'DISRUPTED';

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
  /** The trip's zone; an older server does not send it, and the phone's own clock stands in. */
  timezone?: string | null;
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
  sensing: TodaySensing; /** What the server could not read but answered without, by table name. */ unreadSources?: string[]; /** How the repeating plans were read: ok, unread, or no_source where the server cannot keep any. An older server does not send it. */ routineSource?: { status: string; reason: string | null };
  /** §11.2's five questions, in order, each naming the field that answers it. */
  answers: { now: string; next: string; who: string; canDo: string; changed: string };
}

export type TodayRead =
  | { state: 'ok'; today: TripToday; lagSeconds: number }
  /** Not configured here, or the feature is off. Nothing was read. */
  | { state: 'off' }
  /** The read FAILED, or §19.1 refused the projection. Never a quiet day. */
  | { state: 'unavailable'; detail: string; reason?: string };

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
    if (!looksLikeToday(body)) return { state: 'unavailable', detail: 'unreadable response' };
    return { state: 'ok', today: body, lagSeconds: accepted.lagSeconds };
  } catch (e: any) {
    return { state: 'unavailable', detail: String(e?.message ?? 'network error') };
  }
}

/* ── pure readings, pinned by tests ─────────────────────────────────────── */

/** The headline: the phase in words, or the honest "not in progress" the projection gives. */
export function todayHeadline(t: TripToday): string {
  if (!t.nowState.phase && t.currentPlan?.layoverSessionId) return 'In a layover'; // it runs on the days before and after the trip too
  return t.nowState.phase ? phaseWords(t)?.label ?? 'Today' : 'Not in progress today';
}

/** Why it is so, in one sentence. The server's `reason` names record ids and rules, so it only decides which one. */
export function todayWhy(t: TripToday): string {
  const phase = phaseWords(t);
  if (phase) return phase.why;
  if (t.currentPlan?.layoverSessionId) return '';
  const reason = t.nowState.reason ?? '';
  if (/^trip has no dates/.test(reason)) return 'Add dates to this trip to see its days here.';
  if (/^trip is cancelled/.test(reason)) return 'This trip was cancelled.';
  if (/^trip is archived/.test(reason)) return 'This trip is in your archive.';
  if (/^local date .* is outside/.test(reason)) return 'Today is not one of the days of this trip.';
  return plainSentence(reason);
}

export interface TodayAnswer { key: 'now' | 'next' | 'who' | 'canDo' | 'changed'; question: string; answer: string }

/**
 * §11.2's five questions, in the spec's order, each answered from the field
 * the projection names. An answer that would have to guess says so instead.
 */
export function todayAnswers(t: TripToday, now: number = Date.now()): TodayAnswer[] {
  const here = t.currentPlan ? currentPlanWords(t.currentPlan) : [todayHeadline(t), todayWhy(t)].filter(Boolean).join('. ');
  const next = t.nextCommitment ? comesNext(t, t.nextCommitment, now) : repeatingUnread(t) ? 'We cannot say what comes next, because we could not check the repeating plans of this trip.' : 'Nothing with a fixed time comes next.';
  const c = t.crewSummary;
  const who = !c.featureEnabled
    ? `${c.accepted} of ${c.total} on this trip. Where they are is not shared here.`
    : `${c.accepted} on this trip, ${c.liveSharing ?? 0} sharing ${c.liveSharing === 1 ? 'a' : 'their'} location${(c.safeReturnActive ?? 0) > 0 ? `, ${c.safeReturnActive} on Safe Return` : ''}.`;
  const w = t.freeWindows[0];
  const ideas = t.opportunities.status === 'ok' ? t.opportunities.items.length : 0;
  const canDo = t.attention.suppression.discovery ? pausedWords(t)
    : w ? `Free time: ${freeWords(w, t.timezone, now)}.${ideas > 0 ? ` ${countOf(ideas, 'idea')} for it.` : ''}`
      : t.routineSource && t.routineSource.status !== 'ok' ? NOT_KNOWN_IF_FREE /* the server then keeps the free time back */ : 'No free time was found between your fixed plans.';
  const changes = [
    ...new Set(t.health !== 'HEALTHY' ? (t.healthReasons.length > 0 ? t.healthReasons.map(healthWords) : ['Something on this trip needs a look']) : []),
    t.unresolvedActions.length > 0 ? `${countOf(t.unresolvedActions.length, 'thing')} ${t.unresolvedActions.length === 1 ? 'needs' : 'need'} a decision` : '',
  ].filter(Boolean);
  const changed = changes.length > 0 ? `${changes.join('. ')}.` : 'Nothing has changed.';
  return [
    { key: 'now', question: 'Where am I now?', answer: here },
    { key: 'next', question: "What's next?", answer: next },
    { key: 'who', question: 'Who is around?', answer: who },
    { key: 'canDo', question: 'What can I do?', answer: canDo },
    { key: 'changed', question: 'What changed?', answer: changed },
  ];
}

const PRIORITY_WORDS: Record<string, string> = {
  logistics: 'getting around', affected_commitments: 'the plans this touches', recovery: 'getting back on track',
  safety: 'staying safe', official_help: 'official help', location_coordination: 'finding each other',
};

/** The banner when the §17.2 switch is not NORMAL: what comes first now, and what waits. */
export function attentionBanner(t: TripToday): { title: string; detail: string } | null {
  if (t.attention.mode === 'NORMAL') return null;
  const title = t.attention.mode === 'SAFETY_EVENT' ? 'Safety first' : 'This trip needs attention';
  const first = t.attention.priority.map((p) => PRIORITY_WORDS[p] ?? p.replace(/_/g, ' '));
  const detail = [first.length > 0 ? `First: ${first.join(', then ')}.` : '', t.attention.suppression.discovery ? pausedWords(t) : ''].filter(Boolean).join(' ');
  return { title, detail };
}

/** The open things as lines, each once and the urgent ones first. */
export function openThings(t: TripToday): { text: string; urgent: boolean }[] {
  const lines = new Map<string, boolean>();
  for (const u of [...t.unresolvedActions].sort((a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'))) {
    const text = actionWords(u);
    if (!lines.has(text)) lines.set(text, u.severity === 'critical');
  }
  return [...lines].map(([text, urgent]) => ({ text, urgent }));
}

/** Said when it could not be checked what was shared with this person: "Private plan" is then not certain. */
export function unreadPlansLine(t: TripToday): string | null {
  return t.unreadSources?.some((x) => x === 'trip_private_anchor_shares' || x === 'trip_plan_item_audience')
    ? 'We could not check everything that was shared with you. A plan may be missing, or be shown only as “Private plan”.' : null;
}
