/** Deadlines, counted in the time zone of the country. Pure: whoever asks says when it began.
 *
 * WORKING DAYS leave out Saturday and Sunday only. Public holidays are not known here, so a deadline can come out too EARLY
 * and never too late. */
import { MARKET, type Market } from './markets.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
type Parts = { y: number; m: number; d: number; ms: number };
/** The day and the time of day that a clock on the wall shows there. */
function wall(at: Date, zone: string): Parts {
  const read = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(at).map(part => [part.type, Number(part.value)])) as Record<string, number>;
  return { y: read.year!, m: read.month!, d: read.day!, ms: read.hour! * HOUR + read.minute! * 60_000 + read.second! * 1000 + at.getUTCMilliseconds() };
}
function instant({ y, m, d, ms }: Parts, zone: string): Date {
  const meant = Date.UTC(y, m - 1, d) + ms; let at = meant;
  // Twice, because the offset can be another one on the day that comes out.
  for (let turn = 0; turn < 2; turn++) { const shown = wall(new Date(at), zone); at += meant - (Date.UTC(shown.y, shown.m - 1, shown.d) + shown.ms); }
  return new Date(at);
}
const moved = (parts: Parts, days: number): Parts => { const day = new Date(Date.UTC(parts.y, parts.m - 1, parts.d + days)); return { y: day.getUTCFullYear(), m: day.getUTCMonth() + 1, d: day.getUTCDate(), ms: parts.ms }; };
const weekend = ({ y, m, d }: Parts): boolean => [0, 6].includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay());

export const addHours = (at: Date, hours: number): Date => new Date(at.getTime() + hours * HOUR);
export const addDays = (at: Date, days: number, market: Market): Date => instant(moved(wall(at, MARKET[market].timeZone), days), MARKET[market].timeZone);
export function addWorkingDays(at: Date, days: number, market: Market): Date {
  let day = wall(at, MARKET[market].timeZone);
  for (let left = days; left > 0;) { day = moved(day, 1); if (!weekend(day)) left--; }
  return instant(day, MARKET[market].timeZone);
}

// ── Reviews ─────────────────────────────────────────────────────────────────
/** From the brief: a person looks within 24 hours and decides within 72. Not a law. */
export const REVIEW_HOURS = Object.freeze({ appeal: { look: 24, decide: 72 }, contact: { look: 24, decide: 72 }, danger: { look: 1, decide: 24 } });
export type ReviewKind = keyof typeof REVIEW_HOURS;
/** A country with a shorter deadline goes here, with its source. The brief names none. The shorter one always counts. */
export const STRICTER_REVIEW: Readonly<Partial<Record<Market, { look?: number; decide?: number; source: string }>>> = Object.freeze({});
export function reviewDue(kind: ReviewKind, market: Market | null, received: Date, stricter: typeof STRICTER_REVIEW = STRICTER_REVIEW): { look: Date; decide: Date } {
  const own = REVIEW_HOURS[kind], local = market ? stricter[market] : undefined;
  return { look: addHours(received, Math.min(own.look, local?.look ?? Infinity)), decide: addHours(received, Math.min(own.decide, local?.decide ?? Infinity)) };
}
/** How soon somebody of the team looks at a match. Nothing happens to the person meanwhile. Our own targets. */
export const MATCH_LOOK_HOURS = Object.freeze({ urgent: 24, raised: 72, standard: 168 });

// ── Requests about personal data ────────────────────────────────────────────
export const REQUEST_KINDS = ['access', 'correct', 'erase', 'object', 'restrict', 'withdraw_consent'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export interface RequestDue { answer: Date; done: Date; /** False: the law names no number, and this is our own target. */ byLaw: boolean; longestExtensionDays: number; note: string }
/** `answer`: they hear that it arrived and what happens. `done`: it is carried out or refused with reasons. An open report about
 * the person is no parameter here, because it never stops or moves this clock. */
export function requestDue(kind: RequestKind, market: Market, received: Date, { thirdParty = false }: { thirdParty?: boolean } = {}): RequestDue {
  const answerSoon = addWorkingDays(received, 2, market);
  switch (market) {
    case 'VN': {
      const days = kind === 'erase' ? (thirdParty ? 30 : 20) : kind === 'access' || kind === 'correct' ? 10 : thirdParty ? 20 : 15;
      return { answer: answerSoon, done: addDays(received, days, market), byLaw: true, longestExtensionDays: 20, note: 'Decree 356, Article 5. One extension, with notice and reasons.' };
    }
    case 'US': return { answer: addWorkingDays(received, 10, market), done: addDays(received, 45, market), byLaw: true, longestExtensionDays: 0, note: 'California, if the company is covered. An extension only once counsel has confirmed it.' };
    case 'PH': return { answer: answerSoon, done: addWorkingDays(received, 30, market), byLaw: true, longestExtensionDays: 0, note: 'Guidance of the National Privacy Commission: without undue delay, 30 working days at most.' };
    case 'TH': return kind === 'erase'
      ? { answer: answerSoon, done: addDays(received, 30, market), byLaw: false, longestExtensionDays: 60, note: 'Without delay and within 90 days. Our own target is 30.' }
      : { answer: answerSoon, done: addDays(received, 30, market), byLaw: false, longestExtensionDays: 0, note: 'The brief names a number for erasure only. Our own target.' };
    case 'JP': return { answer: answerSoon, done: addDays(received, 14, market), byLaw: false, longestExtensionDays: 0, note: 'Promptly. The law names no number. Our own target.' };
  }
}
export const DAY_MS = DAY;
