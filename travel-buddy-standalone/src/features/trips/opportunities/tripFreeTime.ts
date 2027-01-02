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
import { liveRequest, serverAdds, type LiveCall } from '../../live/liveApi.ts'; import { freeTimeWithheld, FREE_TIME_WITHHELD, noFreeTimeMeans, NO_FREE_TIME, type FreeTimeWithheld, type NoFreeTime } from './freeTimeWithheld.ts';
import { countOf, conflictWords, lengthWords, plainSentence, tripClock, tripMoment, tripSpan, tripZoneNote } from '../shared/tripWords.ts';
import { acceptProjection } from '../../../services/tripProjectionEnvelope.ts'; import { signedInAccount } from '../../../services/missingToken.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

type Failure = Exclude<LiveCall<unknown>, { kind: 'ok' }>;
export type TripRead<T> = { state: 'ok'; value: T } | { state: 'off' } | { state: 'failed'; call: Failure };
export type TripWrite<T> = { ok: true; value: T } | { ok: false; kind: 'refused' | 'unavailable' | 'off'; reason: string; detail: string; /** Nobody knows whether it was done: the app stops waiting after a while, and the server does not. */ unsure?: boolean };

function read<T>(call: LiveCall<any>, check: (b: any) => boolean, what: string, projection: boolean, map: (b: any) => T): TripRead<T> {
  if (call.kind === 'off') return { state: 'off' };
  if (call.kind !== 'ok') return { state: 'failed', call };
  if (projection) {
    const a = acceptProjection(call.body);
    if (!a.accepted) return { state: 'failed', call: { kind: 'unavailable', status: call.status, detail: `${a.reason}: ${a.message}` } };
  }
  if (!check(call.body)) return { state: 'failed', call: { kind: 'unavailable', status: call.status, detail: `unreadable ${what}` } };
  return { state: 'ok', value: map(call.body) };
}
function writeFailure(call: Failure): Extract<TripWrite<never>, { ok: false }> {
  if (call.kind === 'off') return { ok: false, kind: 'off', reason: call.reason, detail: call.detail ?? '' };
  if (call.kind === 'refused') return { ok: false, kind: 'refused', reason: call.body?.error === 'not_executable' ? crowdUnknown(call.body) ? 'crowd_unknown' : 'not_executable' : call.body?.reason ?? call.reason ?? call.error, detail: call.body?.detail ?? call.detail ?? '' };
  return { ok: false, kind: 'unavailable', reason: /TRIP_KERNEL_UNAVAILABLE/.test(call.detail) ? 'TRIP_KERNEL_UNAVAILABLE' : 'unavailable', detail: call.detail, unsure: call.status !== 503 }; // with 503 the server says itself that it did not do it
}

// ── windows, opportunities, bored ────────────────────────────────────────────

export interface FreedomWindowView { id: string; beginsAt: string; endsAt: string; durationMinutes: number; certified: boolean; confidence: string; requiredDestination: { commitmentId: string; arriveBy: string } | null }
export interface FreedomView { windows: FreedomWindowView[]; /** Set when an empty list means "kept back" and not "none". */ withheld: FreeTimeWithheld | null; conflicts: { kind: string }[]; reading: string; timezone: string | null }

export async function fetchFreedomWindows(tripId: string): Promise<TripRead<FreedomView>> {
  const call = await liveRequest<any>('GET', `/api/trips/${tripId}/freedom-windows`);
  return read(call, (b) => Array.isArray(b.windows) && Array.isArray(b.conflicts), 'freedom windows', true,
    (b) => ({ windows: b.windows, withheld: b.windows.length === 0 ? freeTimeWithheld(b.routine) : null, conflicts: b.conflicts, reading: String(b.reading ?? ''), timezone: typeof b.tripBounds?.timezone === 'string' ? b.tripBounds.timezone : null }));
}

export interface TripExperience { id: string; windowId: string; name: string; verdict: string; arriveAt: string | null; leaveBy: string | null; stayMinutes: number | null; explanation: string[]; reasonCodes?: string[] }
export interface PortfolioView { windowId: string; executable: TripExperience[]; uncertain: TripExperience[]; notExecutable: number }
export interface OpportunitiesView { windows: PortfolioView[]; attentionMode: string; suppressed: boolean; reading: string }

export async function fetchTripOpportunities(tripId: string): Promise<TripRead<OpportunitiesView>> {
  const call = await liveRequest<any>('GET', `/api/trips/${tripId}/opportunities`);
  return read(call, (b) => Array.isArray(b.windows), 'opportunities', true, (b) => {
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
  return read(call, (b) => 'window' in b && 'candidates' in b && b.readings && typeof b.readings.window === 'string', 'bored answer', false,
    (b) => ({ window: b.window, nextWindow: b.nextWindow ?? null, candidates: b.candidates, readings: b.readings, timezone: typeof b.timezone === 'string' ? b.timezone : null }));
}

/** The answer to "I'm bored" about the time itself. `means`: what it stands for that it has no free time (noFreeTimeMeans). */
export function boredWindowWords(b: BoredView, means: NoFreeTime, now: number = Date.now()): string {
  if (b.window) return `You are free until ${tripMoment(b.window.endsAt, b.timezone, now)}. That is ${lengthWords(b.window.minutesLeft)} from now.`;
  if (b.nextWindow) return `You are not free right now. Your next free time starts ${tripMoment(b.nextWindow.beginsAt, b.timezone, now)}.`;
  return NO_FREE_TIME[means];
}
/** The server could not read whether a dangerous crowd was reported there. */ const crowdUnknown = (e: { reasonCodes?: unknown }) => Array.isArray(e?.reasonCodes) && e.reasonCodes.includes('EXPERIENCE_CROWD_UNKNOWN');
/** The answer to "I'm bored" about what there is to do; null when the ideas themselves are listed above it. */
export function boredIdeasWords(b: BoredView): string | null {
  const c = b.candidates;
  if (!b.window) return null;
  if (!c) return 'Ideas for this time could not be worked out. Try again in a moment.';
  if (c.suppressed) return 'Ideas are on hold until the problem on this trip is solved.';
  const unsure = c.uncertain.filter((e) => !crowdUnknown(e)).map((e) => e.name).filter(Boolean).slice(0, 3), held = c.uncertain.some(crowdUnknown) ? 'Some places are left out for now, because we could not check whether it is dangerously crowded there. Try again in a moment.' : null;
  const maybe = [unsure.length > 0 ? `Could work too, but the opening hours or the way there are not certain: ${unsure.join(', ')}.` : null, held].filter(Boolean).join(' ') || null;
  if (c.executable.length > 0) return maybe;
  return maybe ?? (c.notExecutable > 0 ? 'None of the places you saved fits into this time.' : 'Save a few places to this trip to get ideas here.');
}

/** Why an idea was picked. Only what is worth reading; travel sums and scores are not. */
export function ideaWords(e: Pick<TripExperience, 'explanation'>): string | null {
  for (const line of e.explanation) {
    const short = /^(\d+) min of an ideal (\d+)$/.exec(line);
    if (short) return `Shorter than usual: most people stay about ${lengthWords(Number(short[2]))}.`;
    if (/^serves \d+ open goal/.test(line)) return 'Fits what you want from this trip.';
    if (/better now/.test(line)) return 'This may be a good moment for it.';
    const said = plainSentence(line);
    if (said) return said;
  }
  return null;
}

export async function acceptOpportunity(tripId: string, experienceId: string): Promise<TripWrite<{ duplicate: boolean }>> {
  const call = await liveRequest<any>('POST', `/api/trips/${tripId}/opportunities/${encodeURIComponent(experienceId)}/accept`, {});
  if (call.kind !== 'ok') return writeFailure(call);
  if (call.body.ok !== true) return { ok: false, kind: 'unavailable', reason: 'unavailable', detail: 'the server did not confirm the plan item', unsure: true };
  return { ok: true, value: { duplicate: call.body.duplicate === true } };
}

// ── pulse ────────────────────────────────────────────────────────────────────

export interface TripPulseView { signals: number; /** What the kept signals are about, in words, each once. */ news: string[]; dropped: number; unreadSources: string[]; reading: string; attentionMode: string }

const PULSE_WORDS: Record<string, string> = {
  crowd_rising: 'A place you saved is getting busier. Go soon, or later when it is calmer.',
  rain_arriving: 'Rain is coming. An outdoor plan may need another idea.',
  taxi_demand_high: 'Many people want a taxi right now. A ride may take longer or cost more.',
  event_delayed: 'An event on your trip may have changed. Check its time before you go.',
  friend_nearby: 'Somebody from your crew is nearby.',
};
const PULSE_SOURCE_WORDS: Record<string, string> = { intel_state_snapshots: 'how busy places are', weather_cache: 'the weather', crew_presence: 'who of the crew is nearby' };

export async function fetchTripPulse(tripId: string): Promise<TripRead<TripPulseView>> {
  const call = await liveRequest<any>('GET', `/api/trips/${tripId}/pulse`);
  return read(call, (b) => Array.isArray(b.signals) && Array.isArray(b.sources), 'trip pulse', true, (b) => ({
    signals: b.signals.length, news: [...new Set((b.signals as any[]).map((x) => PULSE_WORDS[String(x?.kind)]).filter((x): x is string => !!x))], dropped: Array.isArray(b.dropped) ? b.dropped.length : 0,
    unreadSources: b.sources.filter((x: any) => x?.status === 'unread').map((x: any) => PULSE_SOURCE_WORDS[String(x.name)] ?? String(x.name).replace(/_/g, ' ')),
    reading: String(b.reading ?? ''), attentionMode: String(b.attention?.mode ?? 'NORMAL'),
  }));
}

// ── replan, simulate, preview ────────────────────────────────────────────────

export interface ReplanEntry {
  op: 'keep' | 'move' | 'cancel' | 'add' | string; planId: string | null; title: string | null;
  from: { startsAt: string | null; endsAt: string | null } | null; to: { startsAt: string | null; endsAt: string | null } | null;
  reason: string; detail: string; sharedMutation: boolean; experienceId: string | null;
}
export interface ReplanView {
  day: string; timezone: string | null; reviewToken: string; entries: ReplanEntry[]; proposals: number; requiresUserConfirmation: boolean; summary: string;
  unread: string[]; created: { proposalId: string | null; duplicate: boolean; reason: string | null }[]; skipped: string | null;
}

export async function replanToday(tripId: string, opts: { alternate?:{planId:string;day:string};day?: string; reviewToken?:string; createProposals?: boolean } = {}): Promise<TripWrite<ReplanView>> {
  const call = await liveRequest<any>('POST', `/api/trips/${tripId}/replan`, opts);
  if (call.kind !== 'ok') return writeFailure(call);
  const d = call.body.diff;
  if (!d || !Array.isArray(d.entries)) return { ok: false, kind: 'unavailable', reason: 'unavailable', detail: 'unreadable replan' };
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
  const parts = [n('move') ? `${n('move')} to move` : '', n('cancel') ? `${n('cancel')} to cancel` : '', n('add') ? `${n('add')} to add` : ''].filter(Boolean);
  if (parts.length === 0) return v.entries.length === 0 ? 'There is nothing on the plan for this day.' : 'Nothing has to change on this day.';
  const stay = n('keep');
  return `${parts.join(', ')}${stay ? `; ${stay} ${stay === 1 ? 'stays as it is' : 'stay as they are'}` : ''}.${v.requiresUserConfirmation ? ' A booking may be affected, so check it first.' : ''}`;
}

/** Why one entry of it is suggested. */
export function entryWords(e: ReplanEntry): string {
  switch (e.reason) {
    case 'PLAN_DOWNSTREAM_OF_TIGHT_ARRIVAL': {
      const late = /arrival runs (\d+) min late/.exec(e.detail)?.[1];
      return late ? `You may arrive ${lengthWords(Number(late))} late before this` : 'You may arrive too late before this';
    }
    case 'CONSTRAINT_DROP': return 'You asked to leave it out';
    case 'PLAN_INVALIDATED_BY_SIGNAL': return 'Something changed that day, for example the weather';
    case 'FALLBACK_OPPORTUNITY': return 'Fits into the same time';
    case 'ALTERNATE_DATE': return 'There is free time for it on that day';
    case 'PLAN_IN_CONFLICT': {
      const clash = conflictWords(e.detail.split(':')[0]!) ?? 'It clashes with something else on the plan';
      return e.op === 'cancel' ? `${clash}, and we found no other time that day that is sure to fit` : `${clash}. This is the first time that fits`; // it tries certain free time only, and none when the server keeps that back
    }
    default: return /^No alternative slot/.test(e.detail) ? 'No other time was found on that day' : plainSentence(e.detail);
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
  if (!v || typeof v.feasibility !== 'string') return { ok: false, kind: 'unavailable', reason: 'unavailable', detail: 'unreadable simulation' };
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
    p.changesConfirmedPlan === true ? 'This changes a confirmed plan.' : '',
    touched.length > 0 ? `It touches ${touched.join(', ')}.` : 'It touches nobody else and no booking.',
    n(p.commitmentConflicts) > 0 ? `It clashes with ${countOf(n(p.commitmentConflicts), 'fixed time')}.` : '',
  ].filter(Boolean).join(' ');
}

/** Who may decide a shared change. */
export const DECISION_WORDS: Record<string, string> = {
  anyone: 'You can decide this yourself.', host: 'The host decides.', majority: 'Most of the crew has to agree.', unanimous: 'Everybody in the crew has to agree.',
};

export interface ImpactView { summary: string; changesConfirmedPlan: boolean; affectedParticipants: number; bookingsAtRisk: number; decisionRule: string; /** For this reader's screen only; never sent with a proposal. */ safety: string[]; unread: string[] }
export async function previewChange(tripId: string, change: Record<string, unknown>, zone: string | null = null): Promise<TripWrite<ImpactView>> {
  const call = await liveRequest<any>('POST', `/api/trips/${tripId}/proposals/preview`, { change });
  if (call.kind !== 'ok') return writeFailure(call);
  const p = call.body.preview;
  if (!p || typeof p.summary !== 'string') return { ok: false, kind: 'unavailable', reason: 'unavailable', detail: 'unreadable preview' };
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
  TRIP_KERNEL_UNAVAILABLE: 'Not added. Changing the plan from here is not available yet. You can add it to the plan yourself.',
  not_executable: 'That no longer fits into this free time.', crowd_unknown: 'Not added. We could not check whether it is dangerously crowded there. Try again in a moment.',
  not_found: 'That idea is not in the list any more. Open the trip again for the current ones.',
  TRIP_AUTH_NOT_CREW: 'Only accepted crew can do that.',
  feature_disabled: 'This is not available yet.',
};
/** `unsure`: what to say after a change that may have been made although no answer came. Without it the call only asked, so nothing can have changed. */
export function writeLine(f: Extract<TripWrite<never>, { ok: false }>, unsure?: string): string {
  if (f.unsure && unsure) return unsure;
  return FREE_TIME_REFUSAL_WORDS[f.reason] ?? (f.kind === 'unavailable' ? `That did not work. Nothing was changed. ${serverAdds(f) || 'Try again.'}` : `That was not accepted. ${errorCopy(f.detail, 'Refresh and try again.')}`);
}

export { FREE_TIME_WITHHELD, noFreeTimeMeans, lengthWords, tripClock, tripMoment, tripSpan, tripZoneNote };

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
      ? 'Your Safe Return is still open. Open it to check it against this change, or to confirm that you are safe.'
      : 'Somebody on this plan has an open Safe Return. Tell them about the change.';
  });
  return [...new Set(words), ...(movesToLateNight(change, zone) ? ['The new time is late at night. Check how everybody gets back.'] : [])];
}

/** Whether a move ends up between 22:00 and 04:59 on the trip's clock. 'UTC' is what the server sends for a trip without a known zone. */
function movesToLateNight(change: Record<string, unknown>, zone: string | null): boolean {
  const at = new Date(typeof change.startsAt === 'string' ? change.startsAt : NaN);
  if (change.kind !== 'move_plan' || !zone || zone === 'UTC' || !Number.isFinite(at.getTime())) return false;
  try {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(at));
    return hour >= 22 || hour <= 4;
  } catch { return false; }
}

const PART_WORDS: Record<string, string> = {
  trip_members: 'the crew', trip_plan_items: 'the plans', trip_plan_participants: 'who is going', trip_subgroups: 'the groups', trip_subgroup_members: 'the groups',
  trip_reservations: 'the bookings', trip_transport_segments: 'the transport', trip_commitments: 'the commitments',
};

/** What a check was made without, in sentences: an answer that leaves it out reads as "nothing found". */
export function unreadWords(unread: unknown): string[] {
  const tables = Array.isArray(unread) ? unread.map(String) : [];
  // Only the preferences unread: the reader's own Safe Return is known and may be named beside this, another person's is not.
  const safeReturn = tables.includes('safe_return_sessions') ? 'a Safe Return is open' : tables.includes('trip_crew_location_preferences') ? 'somebody else on the trip has an open Safe Return' : null;
  const parts = [...new Set(tables.filter((table) => !/^(safe_return_sessions|trip_crew_location_preferences)$/.test(table)).map((table) => PART_WORDS[table] ?? table.replace(/_/g, ' ')))];
  return [...(parts.length ? [`Worked out without: ${parts.join(', ')} (couldn't be read).`] : []), ...(safeReturn ? [`Could not check whether ${safeReturn}.`] : [])];
}
