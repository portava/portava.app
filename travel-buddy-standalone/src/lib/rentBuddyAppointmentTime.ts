import { formatISODay } from './dateTime/formatters.ts';
import { showClock, zoneWords } from './meetupTime.ts'; import { inBrackets, joinDateTime } from '../i18n/index.ts';

/** "Mon, Jan 4": a day of an appointment, as people read it. */
export const appointmentDay = (date: string): string => formatISODay(date, { weekday: 'short', month: 'short', day: 'numeric' });

/** "Mon, Jan 4, 7:30 PM (Tokyo time)": day and hour on the clock of the meeting place. */
export function appointmentWords(at: { date: string; time: string }, zone: string): string {
  return `${joinDateTime(appointmentDay(at.date), showClock(at.time, 'numeric'))}${inBrackets(zoneWords(zone))}`;
}

/** Recover the displayed civil time and the exact occurrence from an issued UTC appointment. */
export function appointmentCivilTime(seconds: number, timeZone: string): { date: string; time: string; fold?: 0 | 1 } {
  const formatter = new Intl.DateTimeFormat('en-CA', { // locale-format-ok: read back as numbers, and sent as YYYY-MM-DD
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  function partsAt(epoch: number) {
    const parts = formatter.formatToParts(new Date(epoch * 1000));
    const part = (key: string) => parts.find((p) => p.type === key)!.value;
    const date = `${part('year')}-${part('month')}-${part('day')}`;
    const time = `${part('hour')}:${part('minute')}:${part('second')}`;
    return { date, time, wall: Date.parse(`${date}T${time}Z`) / 1000 };
  }
  const current = partsAt(seconds);
  // A backward transition can repeat less or more than a whole hour.
  const samples = [seconds - 172800, seconds, seconds + 172800];
  const offsets = new Set(samples.map((epoch) => partsAt(epoch).wall - epoch));
  const matches = [...offsets].map((offset) => current.wall - offset)
    .filter((epoch) => partsAt(epoch).wall === current.wall).sort((a, b) => a - b);
  const fold = matches.length > 1 ? (matches[0] === seconds ? 0 : 1) : undefined;
  return { date: current.date, time: current.time.endsWith(':00') ? current.time.slice(0, 5) : current.time, fold };
}
