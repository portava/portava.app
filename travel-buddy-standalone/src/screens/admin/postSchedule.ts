/**
 * The time at which an official post goes out, as the text field of the two staff pages holds it.
 *
 * The field is always the clock of the person who types: written from the local hour and read
 * back as the local hour. Until 2026-12-30 the edit page wrote it in UTC and read it as local,
 * so saving any other change moved the post by the whole offset.
 */
import { zoneWords } from '../../lib/meetupTime.ts';

const two = (n: number) => String(n).padStart(2, '0');
const WALL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const WITH_ZONE = /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i;

/** "2026-03-29T09:30" on the local clock, or '' without a readable moment. */
export function scheduleText(moment: string | number | null | undefined): string {
  const d = new Date(moment ?? NaN);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The moment that a typed day and hour name on the local clock. Null for a day without an hour, and for an hour that does not exist. */
export function scheduleMoment(typed: string): string | null {
  const text = typed.trim();
  if (WITH_ZONE.test(text)) { // somebody pasted a moment that names its own zone
    const named = new Date(text);
    return Number.isFinite(named.getTime()) ? named.toISOString() : null;
  }
  const parts = WALL.exec(text)?.slice(1).map((part) => Number(part ?? 0));
  if (!parts) return null;
  const [year, month, day, hour, minute, second] = parts as [number, number, number, number, number, number];
  const d = new Date(year, month - 1, day, hour, minute, second);
  // 31 April rolls over, and so does the hour that is left out when the clocks go forward.
  const same = d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day && d.getHours() === hour && d.getMinutes() === minute;
  return same ? d.toISOString() : null;
}

/** An hour from now, for the first value and the example. */
export const inOneHour = (): string => scheduleText(Date.now() + 3600_000);

/** Says whose clock the field uses, with an example on that clock. */
export function scheduleHint(): string {
  let zone: string | undefined;
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* the phone does not name it */ }
  return `In your local time zone${zone ? ` (${zoneWords(zone)})` : ''}. Example: ${inOneHour()}`;
}
