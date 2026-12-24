/**
 * A phone's clock, for tests.
 *
 * The phone's JavaScript engine (Hermes) turns local time into a moment, and back, by the standard time the zone has
 * TODAY, in every year. It adds the summer hour of that day, and outside 1970 to 2037 the one of a like day of another
 * year. The phone's formatter and its date wheel go by the clock the zone really had. Where that was another one, the
 * two are an hour or more apart, and midnight of a day can become the day before.
 * Node goes by the real clock in both, so under `TZ=...` alone a test of another year stays green on that fault.
 */
const RealDate = Date;
const clocks = new Map<string, Intl.DateTimeFormat>(), names = new Map<string, Intl.DateTimeFormat>();

/** What the clock of the zone really showed at that moment, written as if it were UTC (ms). */
export function wallAt(zone: string, ms: number): number {
  if (!clocks.has(zone)) clocks.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  const parts = clocks.get(zone)!.formatToParts(ms);
  const of = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return RealDate.UTC(of('year'), of('month') - 1, of('day'), of('hour'), of('minute'), of('second'));
}

/** The moment at which the real clock of the zone showed that. */
export function momentAt(zone: string, wall: number): number {
  const near = wall - (wallAt(zone, wall) - wall);
  return wall - (wallAt(zone, near) - near);
}

/** Whether the zone has its clock an hour ahead for the summer at that moment. Ireland calls its summer time "Irish Standard Time". */
const isSummer = (zone: string, ms: number): boolean => {
  if (!names.has(zone)) names.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'long' }));
  return /Summer|Daylight|Irish/.test(names.get(zone)!.format(ms));
};
/** The like year for one that begins on a Sunday, on a Monday, ... The one for a leap year begins a weekday later, so there the like day is the one before. */
const LIKE = [2006, 2018, 2030, 2014, 2026, 2010, 2022], LIKE_LEAP = [2024, 2008, 2020, 2032, 2016, 2028, 2012];

/** How far the engine of a phone in this zone puts its clock ahead of UTC at that moment (ms). */
export function engineOffset(zone: string, ms: number): number {
  const today = RealDate.UTC(2026, 11, 24), year = new RealDate(ms).getUTCFullYear(), begins = RealDate.UTC(year, 0, 1);
  const like = year >= 1970 && year < 2038 ? ms : ms - begins + (new RealDate(year, 1, 29).getDate() === 29
    ? RealDate.UTC(LIKE_LEAP[new RealDate(begins).getUTCDay()], 0, 0) : RealDate.UTC(LIKE[new RealDate(begins).getUTCDay()], 0, 1));
  return wallAt(zone, today) - today + (Number(isSummer(zone, like)) - Number(isSummer(zone, today))) * 3_600_000;
}

type Fields = 'FullYear' | 'Month' | 'Date' | 'Hours' | 'Minutes' | 'Seconds' | 'Milliseconds';

/** `Date` as the engine of a phone in this zone has it, and its formatter. `now`: the moment it is there. */
export function phoneDate(zone: string, now?: string): DateConstructor {
  const offset = (ms: number) => engineOffset(zone, ms);
  const moment = (wall: number) => wall - offset(wall - offset(wall));
  const parse = (text: string) => (/T\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(text) ? moment(RealDate.parse(`${text}Z`)) : RealDate.parse(text));

  class PhoneDate extends RealDate {
    constructor(...a: unknown[]) {
      super(a.length > 1 ? moment(RealDate.UTC(...(a as [number, number])))
        : a.length === 0 ? PhoneDate.now()
        : typeof a[0] === 'string' ? parse(a[0]) : new RealDate(a[0] as number).getTime());
    }
    static now() { return now ? RealDate.parse(now) : RealDate.now(); }
    static parse(text: string) { return parse(text); }
    getTimezoneOffset() { return -offset(this.getTime()) / 60_000; }
    getDay() { return new RealDate(this.getTime() + offset(this.getTime())).getUTCDay(); }
    toLocaleDateString(l?: Intl.LocalesArgument, o?: Intl.DateTimeFormatOptions) { return super.toLocaleDateString(l, { timeZone: zone, ...o }); }
    toLocaleTimeString(l?: Intl.LocalesArgument, o?: Intl.DateTimeFormatOptions) { return super.toLocaleTimeString(l, { timeZone: zone, ...o }); }
    toLocaleString(l?: Intl.LocalesArgument, o?: Intl.DateTimeFormatOptions) { return super.toLocaleString(l, { timeZone: zone, ...o }); }
  }
  for (const field of ['FullYear', 'Month', 'Date', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'] satisfies Fields[]) {
    Object.defineProperty(PhoneDate.prototype, `get${field}`, { value(this: Date) { return new RealDate(this.getTime() + offset(this.getTime()))[`getUTC${field}`](); } });
    Object.defineProperty(PhoneDate.prototype, `set${field}`, { value(this: Date, ...to: [number]) {
      const wall = new RealDate(this.getTime() + offset(this.getTime()));
      wall[`setUTC${field}`](...to);
      return this.setTime(moment(wall.getTime()));
    } });
  }
  return PhoneDate as unknown as DateConstructor;
}

/** What a screen gives to the native date and time wheel. */
export interface WheelProps { value: Date; mode?: string; timeZoneName?: string; onChange?: (event: { type: 'set' }, date: Date) => void }

/** What the wheel shows on a phone in `zone`, "1955-03-20T10:00": by the real clock of the zone it is told, else of the phone's. */
export const wheelShows = (wheel: WheelProps, zone: string): string =>
  new RealDate(wallAt(wheel.timeZoneName ?? zone, wheel.value.getTime())).toISOString().slice(0, 16);

/** Turns it to a day ("1955-03-21") or an hour ("19:30"). It answers the moment at which the clock it goes by showed that. */
export function turnWheel(wheel: WheelProps, zone: string, to: string): void {
  const shown = wheelShows(wheel, zone);
  const wall = to.includes(':') ? `${shown.slice(0, 11)}${to}` : `${to}${shown.slice(10)}`;
  wheel.onChange?.({ type: 'set' }, new Date(momentAt(wheel.timeZoneName ?? zone, RealDate.parse(`${wall}:00Z`))));
}
