/**
 * The trip cards' own words for what the server says about a trip.
 *
 * The projections explain themselves to a developer: record ids, reason codes,
 * section marks of the spec, instants in UTC. A card prints none of that. What
 * it knows by its code gets a sentence here; a sentence the server wrote for
 * people passes; everything else is left out, never shown raw.
 *
 * Pure, and safe to load under node:test.
 */
import { errorCopy } from '../../../lib/errorCopy.ts';
import { zoneWords } from '../../../lib/meetupTime.ts';

/** The server's sentence when it was written for a person, else ''. */
export const plainSentence = (text: string | null | undefined): string => (text ? errorCopy(text, '') : '');

/** "1 plan", "3 plans". */
export const countOf = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** 45 → "45 min", 240 → "4 h", 330 → "5 h 30 min", three days → "3 days". */
export function lengthWords(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  if (m >= 48 * 60) return `${Math.floor(m / (24 * 60))} days`;
  const h = Math.floor(m / 60), rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

export const deviceZone = (): string | null => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } };

/** The hour on the TRIP's clock, written as the phone writes hours. Windows, venue visits and replan slots are instants
 * judged against opening hours where the trip is; a phone still at home must not
 * restate them in its own zone. The device clock is used only without a usable zone. */
export function tripClock(iso: string | null | undefined, zone: string | null | undefined): string {
  const d = new Date(iso ?? NaN);
  if (!Number.isFinite(d.getTime())) return '?';
  const written = (timeZone?: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone }).format(d);
  if (zone) try { return written(zone); } catch { /* an unknown zone: the device clock below */ }
  return written();
}

/** Names the trip's zone when the phone is in another one; null when they agree or it is unknown. */
export function tripZoneNote(zone: string | null | undefined): string | null {
  return zone && zone !== deviceZone() ? `Times are in ${zoneWords(zone)}.` : null;
}

/** "Tue 29 Sep" on the trip's clock; '' for no moment. */
function tripDay(iso: string | number, zone: string | null | undefined): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const as = (timeZone?: string) => {
    const parts = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone }).formatToParts(d);
    return ['weekday', 'day', 'month'].map((k) => parts.find((p) => p.type === k)?.value ?? '').join(' ');
  };
  if (zone) { try { return as(zone); } catch { /* as in tripClock */ } }
  return as();
}

/** YYYY-MM-DD on the trip's clock. */
function tripDate(iso: string | number, zone: string | null | undefined): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const parts = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;
  if (zone) { try { return new Intl.DateTimeFormat('en-CA', { ...parts, timeZone: zone }).format(d); } catch { /* as in tripClock */ } }
  return new Intl.DateTimeFormat('en-CA', parts).format(d);
}

/**
 * The time, with its day in front unless the reader knows it already: "13:00", "Tue 29 Sep, 13:00". What they know
 * is today on the trip's clock, or the day a list is about (as YYYY-MM-DD).
 */
export function tripMoment(iso: string, zone: string | null | undefined, known: number | string = Date.now()): string {
  const day = tripDay(iso, zone);
  return day && tripDate(iso, zone) !== (typeof known === 'string' ? known : tripDate(known, zone)) ? `${day}, ${tripClock(iso, zone)}` : tripClock(iso, zone);
}

/** "13:00 to 17:00", "Tue 29 Sep, 13:00 to 17:00", or both days named when it runs into another one. */
export function tripSpan(from: string, to: string, zone: string | null | undefined, now: number = Date.now()): string {
  const [a, b] = [tripDay(from, zone), tripDay(to, zone)];
  return a === b ? `${tripMoment(from, zone, now)} to ${tripClock(to, zone)}` : `${a}, ${tripClock(from, zone)} to ${b}, ${tripClock(to, zone)}`;
}

/** A clash in the plan, in words. */
export function conflictWords(kind: string): string | null {
  switch (kind) {
    case 'PLAN_OVERLAP': return 'Two plans overlap in time';
    case 'OVERLAP': return 'The next deadline falls before you are free to leave';
    case 'NO_TIME_TO_TRAVEL': return 'Not enough time to travel between them';
    default: return null;
  }
}

const capital = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** What somebody has to be on time for, by its kind. */
export function commitmentWords(type: string): string {
  const known: Record<string, string> = {
    lodging: 'Check in where you stay', transport: 'A ride or a flight', booking: 'A booking', meeting: 'A meeting', event: 'An event', other: 'Something with a fixed time',
  };
  return known[type] ?? (type.trim() ? capital(type.replace(/_/g, ' ')) : 'Something with a fixed time');
}

/** What the health of a trip rests on. A reason nobody has words for is not shown as its code. */
export function healthWords(reason: { code: string; detail: string }): string {
  const d = reason.detail ?? '';
  switch (reason.code) {
    case 'SAFETY_NEEDS_HELP': return 'Somebody on this trip asked for help';
    case 'TRIP_RISK_REALISED': return 'A risk somebody noted for this trip has happened';
    case 'TRIP_RISK_OPEN_HIGH': return 'A serious risk is still open';
    case 'TRIP_RISK_OPEN_ELEVATED': return 'A risk is still open';
    case 'TRIP_DISRUPTION_ACTIVE': {
      const kind = /^active \S+ (\S+) disruption/.exec(d)?.[1];
      const about: Record<string, string> = { transport: 'the way you travel', lodging: 'where you stay', safety: 'safety', health: 'health', venue: 'a place on the plan' };
      return kind && about[kind] ? `A problem with ${about[kind]} was reported` : 'A problem was reported for this trip';
    }
    case 'REGROUP_OPEN': {
      const m = /checkpoint "(.*)" is open: (\d+) of (\d+) not yet arrived/.exec(d);
      return m ? `Meeting at ${m[1]}: ${m[2]} of ${m[3]} not there yet` : 'Not everybody has reached the meeting place yet';
    }
    case 'TRIP_TEMPORAL_CONFLICT': return conflictWords(d.split(':')[0]!) ?? 'Two things on the plan do not fit together';
    case 'FEASIBILITY_INFEASIBLE': return 'There is not enough time to get from one stop to the next';
    case 'FEASIBILITY_UNKNOWN': return 'Some travel times could not be worked out';
    default: return plainSentence(d) || 'Something on this trip needs a look';
  }
}

/** What somebody still has to do, by its kind. The server's own sentence is used where it was written for people. */
export function actionWords(action: { kind: string; detail: string }): string {
  const d = action.detail ?? '';
  switch (action.kind) {
    case 'resolve_conflict': return conflictWords(d.split(':')[0]!) ?? (plainSentence(d) || 'Two things on the plan do not fit together');
    case 'check_on_member': return plainSentence(d) || 'Somebody on this trip asked for help';
    case 'regroup': return healthWords({ code: 'REGROUP_OPEN', detail: d });
    case 'review_risk': return plainSentence(d) || (/realised/.test(d) ? 'A risk somebody noted for this trip has happened' : 'A risk is still open');
    case 'place_commitment': return 'Something with a fixed time has no time yet, so it is missing from the plan';
    default: return plainSentence(d) || 'Something needs a decision';
  }
}
