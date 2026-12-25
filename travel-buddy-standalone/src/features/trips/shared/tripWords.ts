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
import { zoneWords } from '../../../lib/meetupTime.ts'; import { appLocale, codeLabel, formatDayFirst, formatSpan, formatTime, isolate, joinDateTime, sentenceGap, tr, type MessageKey } from '../../../i18n/index.ts'; import { formatDuration } from '../../../lib/dateTime/formatters.ts'; import { fromTo } from '../../../lib/inLine.ts';

/** The server's sentence when it was written for a person, else ''. */
export const plainSentence = (text: string | null | undefined): string => (text ? errorCopy(text, '') : '');
/**
 * The same for a text that the server translated. It is judged by its English original, which comes beside it as `…En`:
 * a note for developers is one in Korean too. The patterns below read the English as well. English, and a server that
 * does not send the original, have only the text itself.
 */
export const written = (text: string | null | undefined, english?: string | null): string => (plainSentence(english ?? text) ? plainSentence(text) : '');

/** "4 h", and "4 h (estimate)" for what nobody has certified. */
export const estimated = (text: string, certain: boolean): string => (certain ? text : `${text}${sentenceGap()}${tr('tripLive.estimate')}`);

const COUNTED = {
  plan: 'itinerary.countPlans', 'fixed time': 'itinerary.countFixedTimes', address: 'itinerary.countAddresses', 'meeting place': 'itinerary.countMeetingPlaces', stop: 'itinerary.countStops', 'travel time': 'itinerary.countTravelTimes', slot: 'itinerary.countSlots',
  booking: 'itinerary.countBookings', idea: 'itinerary.countIdeas', ride: 'itinerary.countRides', traveler: 'itinerary.countTravelers', person: 'itinerary.countPeople',
  'open thing': 'itinerary.countOpenThings',
} as const satisfies Record<string, MessageKey>;
/** "1 plan", "3 plans". What is counted is named in English here; the words come from the language files. */
export const countOf = (n: number, one: keyof typeof COUNTED, _many?: string): string => tr(COUNTED[one], { count: n });

/** 45 → "45 min", 240 → "4 h", 330 → "5 h 30 min", three days → "3 days". */
export function lengthWords(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  return m >= 48 * 60 ? formatSpan(Math.floor(m / (24 * 60)), 'day', 'long') : formatDuration(m * 60);
}

export const deviceZone = (): string | null => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } };

/** The hour on the TRIP's clock, written as the phone writes hours. Windows, venue visits and replan slots are instants
 * judged against opening hours where the trip is; a phone still at home must not
 * restate them in its own zone. The device clock is used only without a usable zone. */
export function tripClock(iso: string | null | undefined, zone: string | null | undefined): string {
  const d = new Date(iso ?? NaN);
  if (!Number.isFinite(d.getTime())) return '?';
  const written = (timeZone?: string) => formatTime(d, { hour: 'numeric', minute: '2-digit', timeZone });
  if (zone) try { return written(zone); } catch { /* an unknown zone: the device clock below */ }
  return written();
}

/** Names the trip's zone when the phone is in another one; null when they agree or it is unknown. */
export function tripZoneNote(zone: string | null | undefined): string | null {
  if (!zone || zone === deviceZone()) return null; const place = zone.startsWith('Etc/') ? null : zone.split('/').slice(1).pop();
  return place ? tr('itinerary.timesAreInPlaceTime', { place: place.replace(/_/g, ' ') }) : tr('itinerary.timesAreIn', { typedZone: zoneWords(zone) }); // i18n-ignore: the name of a place, taken from its time zone
}

/** "Tue 29 Sep" on the trip's clock; '' for no moment. */
function tripDay(iso: string | number, zone: string | null | undefined): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const as = (timeZone?: string) => formatDayFirst(d, { weekday: 'short', timeZone });
  if (zone) { try { return as(zone); } catch { /* as in tripClock */ } }
  return as();
}

/** YYYY-MM-DD on the trip's clock. */
function tripDate(iso: string | number, zone: string | null | undefined): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const parts = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;
  if (zone) { try { return new Intl.DateTimeFormat('en-CA', { ...parts, timeZone: zone }).format(d); } catch { /* as in tripClock */ } } // locale-format-ok: YYYY-MM-DD, only compared
  return new Intl.DateTimeFormat('en-CA', parts).format(d); // locale-format-ok: YYYY-MM-DD, only compared
}

/**
 * The time, with its day in front unless the reader knows it already: "13:00", "Tue 29 Sep, 13:00". What they know
 * is today on the trip's clock, or the day a list is about (as YYYY-MM-DD).
 */
export function tripMoment(iso: string, zone: string | null | undefined, known: number | string = Date.now()): string {
  const day = tripDay(iso, zone);
  return day && tripDate(iso, zone) !== (typeof known === 'string' ? known : tripDate(known, zone)) ? joinDateTime(day, tripClock(iso, zone)) : tripClock(iso, zone);
}

/** "13:00–17:00", "Tue 29 Sep, 13:00–17:00", or both days named when it runs into another one. */
export function tripSpan(from: string, to: string, zone: string | null | undefined, now: number = Date.now()): string {
  const [a, b] = [tripDay(from, zone), tripDay(to, zone)];
  return a === b ? fromTo(tripMoment(from, zone, now), tripClock(to, zone), '–') : fromTo(joinDateTime(a, tripClock(from, zone)), joinDateTime(b, tripClock(to, zone)));
}

/** A clash in the plan, in words. */
export function conflictWords(kind: string): string | null {
  switch (kind) {
    case 'PLAN_OVERLAP': return tr('itinerary.twoPlansOverlapTime');
    case 'OVERLAP': return tr('itinerary.theNextDeadlineFallsBeforeFreeLeave');
    case 'NO_TIME_TO_TRAVEL': return tr('itinerary.notEnoughTimeTravelBetweenThem');
    default: return null;
  }
}

/** What somebody has to be on time for, by its kind. */
export function commitmentWords(type: string): string {
  const known: Record<string, string> = {
    lodging: tr('itinerary.commitLodging'), transport: tr('itinerary.commitTransport'), booking: tr('itinerary.commitBooking'), meeting: tr('itinerary.commitMeeting'), event: tr('itinerary.commitEvent'), other: tr('itinerary.commitOther'),
  };
  return known[type] ?? (type.trim() ? codeLabel(type) : tr('itinerary.commitOther'));
}

/** What the health of a trip rests on. A reason nobody has words for is not shown as its code. */
export function healthWords(reason: { code: string; detail: string; detailEn?: string | null }): string {
  const d = reason.detailEn ?? reason.detail ?? '';
  switch (reason.code) {
    case 'SAFETY_NEEDS_HELP': return tr('itinerary.healthNeedsHelp');
    case 'TRIP_RISK_REALISED': return tr('itinerary.healthRiskHappened');
    case 'TRIP_RISK_OPEN_HIGH': return tr('itinerary.healthSeriousRisk');
    case 'TRIP_RISK_OPEN_ELEVATED': return tr('itinerary.healthRisk');
    case 'TRIP_DISRUPTION_ACTIVE': {
      const kind = /^active \S+ (\S+) disruption/.exec(d)?.[1];
      const about: Record<string, string> = { transport: tr('itinerary.problemTransport'), lodging: tr('itinerary.problemLodging'), safety: tr('itinerary.problemSafety'), health: tr('itinerary.problemHealth'), venue: tr('itinerary.problemVenue') };
      return kind && about[kind] ? about[kind] : tr('itinerary.problemReported');
    }
    case 'REGROUP_OPEN': {
      const m = /checkpoint "(.*)" is open: (\d+) of (\d+) not yet arrived/.exec(d);
      return m ? tr('itinerary.meetingNotThereYet', { place: m[1]!, missing: m[2]!, total: m[3]! }) : tr('itinerary.meetingNotAllThere');
    }
    case 'TRIP_TEMPORAL_CONFLICT': return conflictWords(d.split(':')[0]!) ?? tr('itinerary.twoThingsDoNotFit');
    case 'FEASIBILITY_INFEASIBLE': return tr('itinerary.notEnoughTimeBetweenStops');
    case 'FEASIBILITY_UNKNOWN': return tr('itinerary.someTravelTimesUnknown');
    default: return written(reason.detail, reason.detailEn) || tr('itinerary.tripNeedsALook');
  }
}

/** What somebody still has to do, by its kind. The server's own sentence is used where it was written for people. */
export function actionWords(action: { kind: string; detail: string; detailEn?: string | null; severity?: string }): string {
  const d = action.detailEn ?? action.detail ?? '', said = written(action.detail, action.detailEn);
  switch (action.kind) {
    case 'resolve_conflict': return conflictWords(d.split(':')[0]!) ?? (said || tr('itinerary.twoThingsDoNotFit'));
    case 'check_on_member': return said || tr('itinerary.healthNeedsHelp');
    case 'regroup': return healthWords({ code: 'REGROUP_OPEN', detail: d });
    case 'review_risk': return said || (/realised/.test(d) || action.severity === 'critical' ? tr('itinerary.healthRiskHappened') : tr('itinerary.healthRisk'));
    case 'place_commitment': return tr('itinerary.fixedThingHasNoTime');
    default: return said || tr('itinerary.needsADecision');
  }
}

/**
 * What a request that got no answer says of itself, for a sentence like "Couldn't load notes ({detail})". The phone's
 * network layer throws a TypeError and writes it in English, so the other languages say it in their own words. What
 * our own code throws is in the person's language already.
 */
export function noAnswerText(error: unknown): string {
  const { message, name } = (error ?? {}) as { message?: unknown; name?: unknown };
  const fromThePhone = error instanceof TypeError || name === 'AbortError';
  return message == null || (fromThePhone && appLocale() !== 'en') ? tr('itinerary.networkError') : String(message);
}

/** "a, b, c", for a list behind a colon or in brackets. In a sentence formatList() puts an "and" before the last one. */
export const listed = (items: readonly string[]): string => items.map((item) => isolate(item)).join(tr('itinerary.listComma'));
