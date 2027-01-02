import { isValidTimezone, tzOffsetMinutes } from "../airport/AirportTime.js";

/** Resolve a displayed civil minute. Round-trip each possible offset on either
 * side of a transition so a gap cannot normalize into a different appointment. */
export function civilAppointment(date: string, time: string, zone: string, fold?: 0 | 1) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !/^\d\d:\d\d(?::\d\d)?$/.test(time) ||
    !zone ||
    !isValidTimezone(zone)
  )
    return null;
  const civil = `${date}T${time.length === 5 ? time + ":00" : time}`;
  const wall = Date.parse(`${civil}Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 19) !== civil) return null;
  const offsets = new Set([-36, 0, 36].map((h) => tzOffsetMinutes(zone, new Date(wall + h * 3600000))));
  const matches = [...offsets]
    .map((offset) => wall - offset * 60000)
    .filter((at) => at + tzOffsetMinutes(zone, new Date(at)) * 60000 === wall)
    .sort((a, b) => a - b);
  if (!matches.length || (matches.length > 1 && fold === undefined)) return null;
  return new Date(matches.length === 1 ? matches[0] : matches[fold!]).toISOString();
}
