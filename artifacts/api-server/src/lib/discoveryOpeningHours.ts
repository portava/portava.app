import { timezoneFromCoords } from "../compass/CompassGraphEngine";

const days = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clocks = new Map<string, Intl.DateTimeFormat>();
const day = "(?:Mo|Tu|We|Th|Fr|Sa|Su)";
const dayRange = day + "(?:-" + day + ")?";
const weeklyRule = new RegExp("^((?:" + dayRange + ")(?:," + dayRange + ")*)\\s+(.+)$");

function coversDay(spec: string | undefined, index: number): boolean {
  if (!spec) return true;
  return spec.split(",").some((range) => {
    const [first, last = first] = range.split("-");
    const start = days.indexOf(first!);
    const end = days.indexOf(last!);
    return start <= end ? index >= start && index <= end : index >= start || index <= end;
  });
}

function minutes(value: string, allowMidnightEnd: boolean): number | null {
  if (allowMidnightEnd && value === "24:00") return 1440;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [hour, minute] = value.split(":").map(Number);
  return hour! * 60 + minute!;
}

/** Evaluate common weekly OSM schedules. Complex rules and unavailable local time stay unknown. */
export function discoveryOpenNow(hours: string | null, lat: number | null, lng: number | null, at = new Date()): boolean | null {
  const rule = hours?.trim();
  if (!rule) return null;
  if (rule === "24/7") return true;
  if (rule === "off" || rule === "closed") return false;
  const zone = timezoneFromCoords(lat, lng);
  if (!zone) return null;
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    clocks.set(zone, clock);
  }
  const parts = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, value]));
  const today = weekdayNames.indexOf(parts.weekday!);
  const now = Number(parts.hour) * 60 + Number(parts.minute);
  const weekdays = weeklyRule.exec(rule);
  const periods = (weekdays?.[2] ?? rule).split(",");
  let open = false;
  for (const period of periods) {
    const interval = /^(\d\d:\d\d)-(\d\d:\d\d)$/.exec(period.trim());
    if (!interval) return null;
    const start = minutes(interval[1]!, false);
    const end = minutes(interval[2]!, true);
    if (start === null || end === null || start === end) return null;
    if (coversDay(weekdays?.[1], today) && now >= start && (end < start || now < end)) open = true;
    if (end < start && coversDay(weekdays?.[1], (today + 6) % 7) && now < end) open = true;
  }
  return open;
}
