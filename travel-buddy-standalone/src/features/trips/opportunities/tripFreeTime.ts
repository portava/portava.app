/**
 * TM-live (WP-11) TRIP-F21 — free time, "I'm bored", opportunities, replan,
 * simulate and impact preview on the client. census-trips TR133, TR186,
 * TR195, TR196, TR197, TR209.
 *
 *   GET  /trips/:id/freedom-windows              §7.3 windows + §7.2 conflicts (a projection)
 *   GET  /trips/:id/opportunities                §13 portfolio per open window (a projection)
 *   GET  /trips/:id/bored                        §11.3 the window containing now + its candidates
 *   POST /trips/:id/opportunities/:expId/accept  §13.3 accepted → ADD_PLAN through the kernel
 *   GET  /trips/:id/pulse                        §16 Trip Pulse (a projection)
 *   POST /trips/:id/replan                       §11.3 "Replan today" → a candidate diff; proposals only when asked
 *   POST /trips/:id/simulate                     §12.1 judge one change; writes nothing
 *   POST /trips/:id/proposals/preview            §9.4 impact of one change; writes nothing
 *
 * WHAT THE CLIENT MAY SAY. Windows, candidates and the diff are the server's;
 * the card renders them and the server's own `reading` sentences. A
 * projection refused by §19.1 (schema, stale) is `failed`, never a free day.
 * `bored` answering "no free window now" is an answer; the request failing is
 * not. Replan NEVER mutates the plan: it returns a diff, and only "Send as
 * proposals" writes (CREATE_PROPOSAL, under the kernel flag — the server says
 * when it skipped them).
 */
import { liveRequest, type LiveCall } from '../../live/liveApi.ts';
import { countOf, conflictWords, lengthWords, tripClock, tripMoment, tripSpan, tripZoneNote, written } from '../shared/tripWords.ts';
import { acceptProjection } from '../../../services/tripProjectionEnvelope.ts'; import { signedInAccount } from '../../../services/missingToken.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { appLocale, codeText, joinSentences, tr, withStop } from '../../../i18n/index.ts'; import { clauses, commaList } from '../../../lib/inLine.ts';

type Failure = Exclude<LiveCall<unknown>, { kind: 'ok' }>;
export type TripRead<T> = { state: 'ok'; value: T } | { state: 'off' } | { state: 'failed'; call: Failure };
export type TripWrite<T> = { ok: true; value: T } | { ok: false; kind: 'refused' | 'unavailable' | 'off'; reason: string; detail: string };

function read<T>(call: LiveCall<any>, check: (b: any) => boolean, unreadable: string, projection: boolean, map: (b: any) => T): TripRead<T> {
  if (call.kind === 'off') return { state: 'off' };
  if (call.kind !== 'ok') return { state: 'failed', call };
  if (projection) {
    const a = acceptProjection(call.body);
    if (!a.accepted) return { state: 'failed', call: { kind: 'unavailable', status: call.status, detail: `${a.reason}: ${a.message}` } };
  }
  if (!check(call.body)) return { state: 'failed', call: { kind: 'unavailable', status: call.status, detail: unreadable } };
  return { state: 'ok', value: map(call.body) };
}
function writeFailure(call: Failure): Extract<TripWrite<never>, { ok: false }> {
  if (call.kind === 'off') return { ok: false, kind: 'off', reason: call.reason, detail: call.detail ?? '' };
  if (call.kind === 'refused') return { ok: false, kind: 'refused', reason: call.body?.error === 'not_executable' ? 'not_executable' : call.body?.reason ?? call.reason ?? call.error, detail: call.body?.detail ?? call.detail ?? '' };
  return { ok: false, kind: 'unavailable', reason: /TRIP_KERNEL_UNAVAILABLE/.test(call.detail) ? 'TRIP_KERNEL_UNAVAILABLE' : 'unavailable', detail: call.detail };
}

// ── windows, opportunities, bored ────────────────────────────────────────────

export interface FreedomWindowView { id: string; beginsAt: string; endsAt: string; durationMinutes: number; certified: boolean; confidence: string; requiredDestination: { commitmentId: string; arriveBy: string } | null }
export interface FreedomView { windows: FreedomWindowView[]; conflicts: { kind: string }[]; reading: string; timezone: string | null }

export async function fetchFreedomWindows(tripId: string): Promise<TripRead<FreedomView>> {
  const call = await liveRequest<any>('GET', `/api/trips/${tripId}/freedom-windows`);
  return read(call, (b) => Array.isArray(b.windows) && Array.isArray(b.conflicts), tr('tripLive.unreadableFreedomWindows'), true,
    (b) => ({ windows: b.windows, conflicts: b.conflicts, reading: String(b.reading ?? ''), timezone: typeof b.tripBounds?.timezone === 'string' ? b.tripBounds.timezone : null }));
}

export interface TripExperience { id: string; windowId: string; name: string; verdict: string; arriveAt: string | null; leaveBy: string | null; stayMinutes: number | null; explanation: string[]; /** What the server translated the lines from; not sent with English ones. */ explanationEn?: string[] }
export interface PortfolioView { windowId: string; executable: TripExperience[]; uncertain: TripExperience[]; notExecutable: number }
export interface OpportunitiesView { windows: PortfolioView[]; attentionMode: string; suppressed: boolean; reading: string }

export async function fetchTripOpportunities(tripId: string): Promise<TripRead<OpportunitiesView>> {
  const call = await liveRequest<any>('GET', `/api/trips/${tripId}/opportunities`);
  return read(call, (b) => Array.isArray(b.windows), tr('tripLive.unreadableOpportunities'), true, (b) => {
    const mode = String(b.attention?.mode ?? 'NORMAL');
    return {
      windows: b.windows.map((w: any) => ({ windowId: w.windowId, executable: w.executable ?? [], uncertain: w.uncertain ?? [], notExecutable: Array.isArray(w.notExecutable) ? w.notExecutable.length : Number(w.notExecutable ?? 0) })),
      attentionMode: mode, suppressed: mode !== 'NORMAL', reading: String(b.reading ?? ''),
    };
  });
}

export interface BoredView {
  window: { id: string; beginsAt: string; endsAt: string; minutesLeft: number } | null;
  nextWindow: { id: string; beginsAt: string; endsAt: string } | null;
  candidates: { windowId: string; executable: TripExperience[]; uncertain: TripExperience[]; notExecutable: number; suppressed: boolean } | null;
  readings: { window: string; candidates: string; touched: string }; timezone: string | null;
}

export async function fetchBored(tripId: string): Promise<TripRead<BoredView>> {
  const call = await liveRequest<any>('GET', `/api/trips/${tripId}/bored`);
  return read(call, (b) => 'window' in b && 'candidates' in b && b.readings && typeof b.readings.window === 'string', tr('tripLive.unreadableBoredAnswer'), false,
    (b) => ({ window: b.window, nextWindow: b.nextWindow ?? null, candidates: b.candidates, readings: b.readings, timezone: typeof b.timezone === 'string' ? b.timezone : null }));
}

/** The answer to "I'm bored" about the time itself. */
export function boredWindowWords(b: BoredView, now: number = Date.now()): string {
  if (b.window) return tr('tripLive.boredFreeUntil', { time: tripMoment(b.window.endsAt, b.timezone, now), span: lengthWords(b.window.minutesLeft) });
  if (b.nextWindow) return tr('tripLive.boredFreeLater', { time: tripMoment(b.nextWindow.beginsAt, b.timezone, now) });
  return tr('tripLive.boredNoFreeTime');
}

/** The answer to "I'm bored" about what there is to do; null when the ideas themselves are listed above it. */
export function boredIdeasWords(b: BoredView): string | null {
  const c = b.candidates;
  if (!b.window) return null;
  if (!c) return tr('tripLive.ideasNotWorkedOut');
  if (c.suppressed) return tr('tripLive.ideasOnHoldProblem');
  const unsure = c.uncertain.map((e) => e.name).filter(Boolean).slice(0, 3);
  const maybe = unsure.length > 0 ? tr('tripLive.couldWorkToo', { names: commaList(unsure) }) : null;
  if (c.executable.length > 0) return maybe;
  return maybe ?? (c.notExecutable > 0 ? tr('tripLive.noSavedPlaceFits') : tr('tripLive.saveAFewPlaces'));
}

/** Why an idea was picked. Only what is worth reading; travel sums and scores are not. */
export function ideaWords(e: Pick<TripExperience, 'explanation' | 'explanationEn'>): string | null {
  for (const [i, line] of (e.explanationEn ?? e.explanation).entries()) {
    const short = /^(\d+) min of an ideal (\d+)$/.exec(line);
    if (short) return tr('tripLive.shorterThanUsual', { span: lengthWords(Number(short[2])) });
    if (/^serves \d+ open goal/.test(line)) return tr('tripLive.fitsWhatYouWant');
    if (/better now/.test(line)) return tr('tripLive.goodMomentForIt');
    const said = written(e.explanation[i], line);
    if (said) return said;
  }
  return null;
}

export async function acceptOpportunity(tripId: string, experienceId: string): Promise<TripWrite<{ duplicate: boolean }>> {
  const call = await liveRequest<any>('POST', `/api/trips/${tripId}/opportunities/${encodeURIComponent(experienceId)}/accept`, {});
  if (call.kind !== 'ok') return writeFailure(call);
  if (call.body.ok !== true) return { ok: false, kind: 'unavailable', reason: 'unavailable', detail: tr('tripLive.theServerDidNotConfirmPlanItem') };
  return { ok: true, value: { duplicate: call.body.duplicate === true } };
}

// ── pulse ────────────────────────────────────────────────────────────────────

export interface TripPulseView { signals: number; /** What the kept signals are about, in words, each once. */ news: string[]; dropped: number; unreadSources: string[]; reading: string; attentionMode: string }

const PULSE_WORDS: Record<string, string> = {
  crowd_rising: tr('tripLive.pulseCrowd'),
  rain_arriving: tr('tripLive.pulseRain'),
  taxi_demand_high: tr('tripLive.pulseTaxi'),
  event_delayed: tr('tripLive.pulseEvent'),
  friend_nearby: tr('tripLive.pulseFriend'),
};
const PULSE_SOURCE_WORDS: Record<string, string> = { intel_state_snapshots: tr('tripLive.sourceBusy'), weather_cache: tr('tripLive.sourceWeather'), crew_presence: tr('tripLive.sourceCrew') };

export async function fetchTripPulse(tripId: string): Promise<TripRead<TripPulseView>> {
  const call = await liveRequest<any>('GET', `/api/trips/${tripId}/pulse`);
  return read(call, (b) => Array.isArray(b.signals) && Array.isArray(b.sources), tr('tripLive.unreadableTripPulse'), true, (b) => ({
    signals: b.signals.length, news: [...new Set((b.signals as any[]).map((x) => PULSE_WORDS[String(x?.kind)]).filter((x): x is string => !!x))], dropped: Array.isArray(b.dropped) ? b.dropped.length : 0,
    unreadSources: b.sources.filter((x: any) => x?.status === 'unread').map((x: any) => PULSE_SOURCE_WORDS[String(x.name)] ?? codeText(String(x.name))),
    reading: String(b.reading ?? ''), attentionMode: String(b.attention?.mode ?? 'NORMAL'),
  }));
}

// ── replan, simulate, preview ────────────────────────────────────────────────

export interface ReplanEntry {
  op: 'keep' | 'move' | 'cancel' | 'add' | string; planId: string | null; title: string | null;
  from: { startsAt: string | null; endsAt: string | null } | null; to: { startsAt: string | null; endsAt: string | null } | null;
  reason: string; detail: string; /** What the server translated `detail` from; not sent with an English one. */ detailEn?: string; sharedMutation: boolean; experienceId: string | null;
}
export interface ReplanView {
  day: string; timezone: string | null; reviewToken: string; entries: ReplanEntry[]; proposals: number; requiresUserConfirmation: boolean; summary: string;
  unread: string[]; created: { proposalId: string | null; duplicate: boolean; reason: string | null }[]; skipped: string | null;
}

export async function replanToday(tripId: string, opts: { alternate?:{planId:string;day:string};day?: string; reviewToken?:string; createProposals?: boolean } = {}): Promise<TripWrite<ReplanView>> {
  const call = await liveRequest<any>('POST', `/api/trips/${tripId}/replan`, opts);
  if (call.kind !== 'ok') return writeFailure(call);
  const d = call.body.diff;
  if (!d || !Array.isArray(d.entries)) return { ok: false, kind: 'unavailable', reason: 'unavailable', detail: tr('tripLive.unreadableReplan') };
  return {
    ok: true,
    value: {
      reviewToken:String(call.body.reviewToken??''), day: String(d.day ?? ''), timezone: typeof call.body.timezone === 'string' ? call.body.timezone : null, entries: d.entries, proposals: Array.isArray(d.proposals) ? d.proposals.length : 0,
      requiresUserConfirmation: d.requiresUserConfirmation === true, summary: String(d.summary ?? ''),
      unread: Array.isArray(call.body.unread) ? call.body.unread.map(String) : [],
      created: call.body.proposals?.created ?? [], skipped: call.body.proposals?.skipped ?? null,
    },
  };
}

/** What a new plan for the day would change. */
export function replanWords(v: ReplanView): string {
  const n = (op: string) => v.entries.filter((e) => e.op === op).length;
  const parts = [n('move') ? tr('tripLive.countToMove', { count: n('move') }) : '', n('cancel') ? tr('tripLive.countToCancel', { count: n('cancel') }) : '', n('add') ? tr('tripLive.countToAdd', { count: n('add') }) : ''].filter(Boolean);
  if (parts.length === 0) return v.entries.length === 0 ? tr('tripLive.nothingOnThisDay') : tr('tripLive.nothingHasToChange');
  const stay = n('keep');
  return joinSentences(withStop(clauses([commaList(parts), ...(stay ? [tr('tripLive.countStayAsTheyAre', { count: stay })] : [])])), v.requiresUserConfirmation && tr('tripLive.bookingMayBeAffected'));
}

/** Why one entry of it is suggested. */
export function entryWords(e: ReplanEntry): string { const detail = e.detailEn ?? e.detail;
  switch (e.reason) {
    case 'PLAN_DOWNSTREAM_OF_TIGHT_ARRIVAL': {
      const late = /arrival runs (\d+) min late/.exec(detail)?.[1];
      return late ? tr('tripLive.lateBeforeThis', { span: lengthWords(Number(late)) }) : tr('tripLive.tooLateBeforeThis');
    }
    case 'CONSTRAINT_DROP': return tr('tripLive.askedToLeaveOut');
    case 'PLAN_INVALIDATED_BY_SIGNAL': return tr('tripLive.changedThatDay');
    case 'FALLBACK_OPPORTUNITY': return tr('tripLive.fitsIntoSameTime');
    case 'ALTERNATE_DATE': return tr('tripLive.freeOnThatDay');
    case 'PLAN_IN_CONFLICT': {
      const clash = conflictWords(detail.split(':')[0]!) ?? tr('tripLive.clashesOnPlan');
      return e.op === 'cancel' ? tr('tripLive.clashNoOtherTime', { clash }) : joinSentences(withStop(clash), tr('tripLive.firstTimeThatFits'));
    }
    default: return /^No alternative slot/.test(detail) ? tr('tripLive.noOtherTimeThatDay') : written(e.detail, e.detailEn);
  }
}

/** The §9.4 change a replan entry stands for; null for `keep`. */
export function changeOf(e: ReplanEntry): Record<string, unknown> | null {
  if (e.op === 'move' && e.planId) return { kind: 'move_plan', targetId: e.planId, startsAt: e.to?.startsAt ?? null, endsAt: e.to?.endsAt ?? null };
  if (e.op === 'cancel' && e.planId) return { kind: 'cancel_plan', targetId: e.planId };
  if (e.op === 'add') return { kind: 'add_plan', targetId: null, startsAt: e.to?.startsAt ?? null, endsAt: e.to?.endsAt ?? null, title: e.title };
  return null;
}

export interface SimulationView { feasibility: 'FEASIBLE' | 'INFEASIBLE' | 'UNKNOWN' | string; reasonCode: string | null; conflicts: number; safety: string[]; /** What the server could not read, in words. */ unread: string[] }
export async function simulateChange(tripId: string, change: Record<string, unknown>, zone: string | null = null): Promise<TripWrite<SimulationView>> {
  const call = await liveRequest<any>('POST', `/api/trips/${tripId}/simulate`, { change });
  if (call.kind !== 'ok') return writeFailure(call);
  const v = call.body.simulation;
  if (!v || typeof v.feasibility !== 'string') return { ok: false, kind: 'unavailable', reason: 'unavailable', detail: tr('tripLive.unreadableSimulation') };
  return { ok: true, value: { feasibility: v.feasibility, reasonCode: v.reasonCode ?? null, conflicts: Array.isArray(v.conflicts) ? v.conflicts.length : 0, safety: safetyWords(v.impact?.safetyImplications, change, zone), unread: unreadWords(call.body.unread) } };
}

/** What a change touches, in words. The server's `summary` counts segments and implications for a log. */
function impactWords(p: any): string {
  const n = (list: unknown) => (Array.isArray(list) ? list.length : 0);
  const touched = [
    n(p.affectedParticipants) > 0 ? countOf(n(p.affectedParticipants), 'traveler') : '',
    n(p.affectedReservations) > 0 ? countOf(n(p.affectedReservations), 'booking') : '',
    n(p.affectedTransport) > 0 ? countOf(n(p.affectedTransport), 'ride') : '',
  ].filter(Boolean);
  return [
    p.changesConfirmedPlan === true ? tr('tripLive.changesConfirmedPlan') : '',
    touched.length > 0 ? tr('tripLive.touchesThings', { things: commaList(touched) }) : tr('tripLive.touchesNobodyElse'),
    n(p.commitmentConflicts) > 0 ? tr('tripLive.clashesWithFixedTimes', { count: n(p.commitmentConflicts) }) : '',
  ].reduce((said, next) => joinSentences(said, next));
}

/** Who may decide a shared change. */
export const DECISION_WORDS: Record<string, string> = {
  anyone: tr('tripLive.youDecideYourself'), host: tr('tripLive.hostDecidesThis'), majority: tr('tripLive.mostHaveToAgree'), unanimous: tr('tripLive.everybodyHasToAgree'),
};

export interface ImpactView { summary: string; changesConfirmedPlan: boolean; affectedParticipants: number; bookingsAtRisk: number; decisionRule: string; /** For this reader's screen only; never sent with a proposal. */ safety: string[]; unread: string[] }
export async function previewChange(tripId: string, change: Record<string, unknown>, zone: string | null = null): Promise<TripWrite<ImpactView>> {
  const call = await liveRequest<any>('POST', `/api/trips/${tripId}/proposals/preview`, { change });
  if (call.kind !== 'ok') return writeFailure(call);
  const p = call.body.preview;
  if (!p || typeof p.summary !== 'string') return { ok: false, kind: 'unavailable', reason: 'unavailable', detail: tr('tripLive.unreadablePreview') };
  return {
    ok: true,
    value: {
      summary: impactWords(p), changesConfirmedPlan: p.changesConfirmedPlan === true,
      affectedParticipants: Array.isArray(p.affectedParticipants) ? p.affectedParticipants.length : 0,
      bookingsAtRisk: Array.isArray(p.bookingSideEffects?.bookingsAtRisk) ? p.bookingSideEffects.bookingsAtRisk.length : 0,
      decisionRule: String(p.governance?.suggestedDecisionRule ?? 'host'), safety: safetyWords(p.safetyImplications, change, zone), unread: unreadWords(call.body.unread),
    },
  };
}

export const FREE_TIME_REFUSAL_WORDS: Record<string, string> = {
  TRIP_KERNEL_UNAVAILABLE: tr('tripLive.notAddedPlanChangesWrittenOnlyThrough'),
  not_executable: tr('tripLive.thatOptionCantDoneWindowAnyMore'),
  not_found: tr('tripLive.thatOptionIsntCurrentListAnyMore'),
  TRIP_AUTH_NOT_CREW: tr('tripLive.onlyAcceptedCrewCanDo'),
  feature_disabled: tr('memories.thisNotAvailableYet'),
};
export function writeLine(f: Extract<TripWrite<never>, { ok: false }>): string {
  return FREE_TIME_REFUSAL_WORDS[f.reason] ?? (f.kind === 'unavailable' ? tr('tripLive.couldntReachPortavaNothingChangedDetail', { detail: errorCopy(f.detail.replace(/^\w+ — /, ''), tr('stamps.tryAgain')) }) : tr('tripLive.refusedWithDetail', { detail: errorCopy(f.detail, tr('tripLive.refreshAndTryAgain')) }));
}

export { lengthWords, tripClock, tripMoment, tripSpan, tripZoneNote };

/**
 * What the server's safety implications mean, in words and without anybody's id. They name the reader's own Safe
 * Return, and another person's only when it is shared with the crew. The server sends the same line while the timer
 * runs, after it ran out and after help was called, so the words are true in all three. Its line about the hour is
 * not used: an older server judged that in UTC.
 */
export function safetyWords(implications: unknown, change: Record<string, unknown> = {}, zone: string | null = null): string[] {
  const words = (Array.isArray(implications) ? implications.map(String) : []).flatMap((line) => {
    if (!/ has an active Safe Return\b/.test(line)) return [];
    return signedInAccount() === `u:${line.split(' ')[0]}`
      ? tr('tripLive.yourSafeReturnStillOpenOpenCheck')
      : tr('tripLive.somebodyPlanHasOpenSafeReturnTell');
  });
  return [...new Set(words), ...(movesToLateNight(change, zone) ? [tr('tripLive.theNewTimeLateNightCheckHow')] : [])];
}

/** Whether a move ends up between 22:00 and 04:59 on the trip's clock. 'UTC' is what the server sends for a trip without a known zone. */
function movesToLateNight(change: Record<string, unknown>, zone: string | null): boolean {
  const at = new Date(typeof change.startsAt === 'string' ? change.startsAt : NaN);
  if (change.kind !== 'move_plan' || !zone || zone === 'UTC' || !Number.isFinite(at.getTime())) return false;
  try {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(at)); // locale-format-ok: the hour is read back as a number
    return hour >= 22 || hour <= 4;
  } catch { return false; }
}

const PART_WORDS: Record<string, string> = {
  trip_members: tr('tripLive.partCrew'), trip_plan_items: tr('tripLive.partPlans'), trip_plan_participants: tr('tripLive.partWhoIsGoing'), trip_subgroups: tr('tripLive.partGroups'), trip_subgroup_members: tr('tripLive.partGroups'),
  trip_reservations: tr('tripLive.partBookings'), trip_transport_segments: tr('tripLive.partTransport'), trip_commitments: tr('tripLive.partCommitments'), trip_saved_places: tr('tripLive.partSavedPlaces'), location_preferences: tr('tripLive.partSharing'),
};

/** What a check was made without, in sentences: an answer that leaves it out reads as "nothing found". */
export function unreadWords(unread: unknown): string[] {
  const tables = Array.isArray(unread) ? unread.map(String) : [];
  // Only the preferences unread: the reader's own Safe Return is known and may be named beside this, another person's is not.
  const safeReturn = tables.includes('safe_return_sessions') ? tr('tripLive.couldNotCheckSafeReturnOpen') : tables.includes('trip_crew_location_preferences') ? tr('tripLive.couldNotCheckSomebodysSafeReturn') : null;
  const parts = [...new Set(tables.filter((table) => !/^(safe_return_sessions|trip_crew_location_preferences)$/.test(table)).map((table) => PART_WORDS[table] ?? (appLocale() === 'en' ? codeText(table) : tr('tripLive.partOther'))))];
  return [...(parts.length ? [tr('tripLive.workedOutWithoutCouldntRead', { parts: commaList(parts) })] : []), ...(safeReturn ? [safeReturn] : [])];
}
