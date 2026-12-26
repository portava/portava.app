/**
 * phonePosition — what the server does with a position that is a phone's own.
 *
 * "Use my current location" asks GET /places/reverse which town the phone is in,
 * and hands the answer to POST /locations/resolve. The list that route writes
 * (`canonical_locations`) is served to everybody — GET /locations/popular does not
 * even need a sign-in — so a position that travels along becomes "the centre of
 * the town" for everybody: one person's position, published. Three rules, each
 * used where the position would get out:
 *
 *   ROUND it before it leaves the server (`roundToTownPrecision`) — in the
 *         numbers and in any id built from them.
 *   NEVER STORE it as a town's centre (`isPhonePosition`, read by
 *         lib/canonicalLocations), also when an app that is not up to date sends
 *         it unrounded.
 *   NEVER LIST the picker's words for "no town here" (`namesNoPlace`).
 *
 * Pure and import-free, so routes and libraries can share it without a cycle.
 */

/** Two decimals of a degree: 1.11 km of latitude, and never more than that of longitude. */
const TOWN_STEPS_PER_DEGREE = 100;
const METERS_PER_DEGREE = 111_320;

/** A coordinate rounded to about 1 km — enough to say which town, not which door. */
export function roundToTownPrecision(degrees: number): number {
  return (Math.round(degrees * TOWN_STEPS_PER_DEGREE) || 0) / TOWN_STEPS_PER_DEGREE; // || 0: never -0
}

/**
 * How far, in metres, the real point can lie from a point `roundToTownPrecision`
 * produced: half the diagonal of a rounding cell, at most 788 m. 0 for a point
 * that was not rounded, or is not there.
 *
 * WHO NEEDS IT. A "publish after I leave" post is released when the phone is
 * farther than the geofence radius from the tagged point. Around a rounded point
 * a 400 m fence can already leave the author outside while they are still sitting
 * there, so the fence has to grow by exactly this much.
 */
export function roundedPointSlackMeters(lat: number | null | undefined, lng: number | null | undefined): number {
  if (lat == null || lng == null || !onRoundingGrid(lat) || !onRoundingGrid(lng)) return 0;
  const halfCell = METERS_PER_DEGREE / TOWN_STEPS_PER_DEGREE / 2;
  return Math.ceil(Math.hypot(halfCell, halfCell * Math.cos((lat * Math.PI) / 180)));
}

function onRoundingGrid(degrees: number): boolean {
  const steps = degrees * TOWN_STEPS_PER_DEGREE;
  return Math.abs(steps - Math.round(steps)) < 1e-6;
}

/**
 * Is this place's position the phone's own? The picker builds two kinds of id
 * from a phone's fix: `reverse-…` (GET /places/reverse) and `gps-…` (its own
 * fallback). `source: "gps"` is what the app stamps when it puts its unrounded
 * fix back on top of the server's answer.
 */
export function isPhonePosition(place: { id?: unknown; source?: unknown }): boolean {
  return place.source === "gps" || (typeof place.id === "string" && /^(?:gps|reverse)-/.test(place.id));
}

const NO_PLACE_NAMES: ReadonlySet<string> = new Set([
  "current location", "my current location", "my location", "selected location", "location detected", "unknown",
]);
const COORDINATES = /^[-+]?\d{1,3}(?:\.\d+)?\s*[,;]\s*[-+]?\d{1,3}(?:\.\d+)?$/;

/** A label that stands for "wherever the phone is": the picker's fallback names, or bare coordinates. */
export function namesNoPlace(name: string | null | undefined): boolean {
  const label = (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return label === "" || NO_PLACE_NAMES.has(label) || COORDINATES.test(label);
}
