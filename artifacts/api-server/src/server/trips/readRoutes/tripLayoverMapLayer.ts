/**
 * Trips §14.1 "safety / logistics": the viewer's own layover on the trip's map
 * (census-trips TR425, "Layover nested in journey").
 *
 * THE GAP. A layover reaches the trip as one row of its plan, and that row has
 * no coordinates on purpose: with them, every hop, route and distance of the
 * trip would be measured by way of the stopover. So no map of the trip ever
 * showed it. Here it is a point of its own, at its airport. Nothing that
 * measures a distance reads this layer.
 *
 *   ONE PERSON'S. Only the viewer's own layovers on this trip are read, and
 *   whose each one is is asked again before it is drawn
 *   (domain/trips/policies/layoverInPlan.ts). Another member's is not drawn, not
 *   counted and not hinted at: a layover says where somebody is, and when.
 *
 *   EACH ONE. On the way out and on the way back the airport is often the same
 *   one. Those are two points at one place, so each says the day on which it
 *   begins there (`day`), by which a map can tell them apart.
 *
 *   WHILE IT LASTS. A row can still say `active` after its flight has gone,
 *   because the sweep that closes it runs when a layover list is opened. The
 *   departure decides here, as it does in LayoverJourney.ts.
 *
 *   A KNOWN POSITION OR NONE. `airport_profiles.lat` and `lng` are NOT NULL
 *   DEFAULT 0, so an airport whose position nobody entered is stored at 0,0. That
 *   is "not known" here, never a point in the Gulf of Guinea. Without a position
 *   of its own the airport is looked up in the static dataset by its code. If it
 *   is not there either, the layover is not drawn: it is listed in `notDrawn`,
 *   and the reading says so.
 *
 * FAIL-CLOSED, as the rest of the projection. A read that failed makes the whole
 * layer `unread`, by name: without it the layer would look as if the viewer had
 * no layover. The switch is such a read: one that cannot be read is not off.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isOwnLayover, isOwnLayoverUnderWay, LAYOVER_PLAN_SOURCE, type PlanRowForLayover } from "../../../domain/trips/policies/layoverInPlan.js";
import { coordsOf, ok, unread, type Layer, type MapPoint } from "../../../domain/trips/projections/TripMapProjection.js";
import { readFlagState } from "../../../lib/featureFlags.js";
import { logger } from "../../../lib/logger.js";
import { localDayString } from "../../../services/airport/AirportTime.js";
import { lookupByIata } from "../../../services/airport/AirportProfileService.js";
import { readLiveSessionsInTrip, type LayoverSession } from "../../../services/airport/LayoverSessionService.js";
import { resolveStaticByIata } from "../../../services/airport/StaticAirportData.js";

const log = logger.child({ mod: "tripLayoverMapLayer" });

export interface LayoverAirport {
  iata: string | null;
  city: string | null;
  position: { lat: number; lng: number } | null;
  /** UTC where nobody entered one, as for the day of a layover in the plan (routes/airport.ts mirrorSessionToTrip). */
  timezone: string;
}

/** A layover of the viewer's that is not on the map, and why. Served beside the layer as `layoversNotDrawn`. */
export interface LayoverNotDrawn {
  id: string;
  /** Named as a drawn one is; null when neither the city nor the code of its airport is known. */
  label: string | null;
  iata: string | null;
  reason: "airport_has_no_known_position";
}

const known = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" && v.trim() !== "Unknown" ? v.trim() : null);

/** A three-letter code somebody can have meant; the columns hold whatever was typed, and `UNK` is what the app writes for none. */
const code = (v: unknown): string | null => {
  const iata = known(v)?.toUpperCase() ?? null;
  return iata !== null && /^[A-Z]{3}$/.test(iata) && iata !== "UNK" ? iata : null;
};

/** A stored position. The columns are numeric, which a client may give as strings; 0,0 is their default and not a place. */
export function airportPosition(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const num = (v: unknown): unknown => (typeof v === "string" && v.trim() !== "" ? Number(v) : v);
  const at = coordsOf(num(lat), num(lng));
  if (!at || Math.abs(at.lat) > 90 || Math.abs(at.lng) > 180) return null;
  return at.lat === 0 && at.lng === 0 ? null : at;
}

/** An airport as it was read, with the static dataset's position when it has none of its own. */
function airport(read: { iata: string | null; city: unknown; lat: unknown; lng: unknown; timezone: unknown }, session: LayoverSession): LayoverAirport {
  const listed = read.iata === null ? null : resolveStaticByIata(read.iata);
  return {
    iata: read.iata,
    city: known(read.city) ?? known(session.manualCity),
    position: airportPosition(read.lat, read.lng) ?? (listed ? airportPosition(listed.lat, listed.lng) : null),
    timezone: known(read.timezone) ?? "UTC",
  };
}

/** The airport of every session, by session id. Null when a READ failed; an airport nobody knows is an entry without a position. */
export async function layoverAirports(sc: SupabaseClient, sessions: readonly LayoverSession[]): Promise<Map<string, LayoverAirport> | null> {
  const profiles = new Map<string, Record<string, unknown>>();
  const ids = [...new Set(sessions.flatMap((s) => (s.airportId ? [s.airportId] : [])))];
  if (ids.length > 0) {
    const { data, error } = await sc.from("airport_profiles").select("id, iata_code, city, lat, lng, timezone").in("id", ids);
    if (error) { log.warn({ err: error.message }, "map projection: the airports of the viewer's layovers unread"); return null; }
    for (const row of (data ?? []) as Array<Record<string, unknown>>) profiles.set(String(row.id), row);
  }
  const out = new Map<string, LayoverAirport>();
  for (const s of sessions) {
    const row = s.airportId ? profiles.get(s.airportId) : undefined;
    if (row) { out.set(s.id, airport({ iata: code(row.iata_code), city: row.city, lat: row.lat, lng: row.lng, timezone: row.timezone }, s)); continue; }
    const typed = code(s.manualIata);
    const looked = typed === null ? null : await lookupByIata(sc, typed);
    if (looked?.kind === "degraded") return null; // lookupByIata has logged why
    const found = looked?.value.airport ?? null;
    out.set(s.id, airport({ iata: typed, city: found?.city, lat: found?.lat, lng: found?.lng, timezone: found?.timezone }, s));
  }
  return out;
}

/** "London (LHR)", or what is known of it. */
const labelOf = (a: LayoverAirport): string | null => (a.city && a.iata ? `${a.city} (${a.iata})` : a.iata ?? a.city);

const instant = (iso: string): string => { const ms = Date.parse(iso); return Number.isFinite(ms) ? new Date(ms).toISOString() : iso; };

/** The day it begins on the clocks of its airport, "2027-06-02". */
const dayThere = (iso: string, timezone: string): string | null => (Number.isFinite(Date.parse(iso)) ? localDayString(timezone, new Date(iso)) : null);

/** The session as the plan row it stands for, so that whose it is and whether it is under way are asked of the one rule. */
const asPlanRow = (s: LayoverSession): PlanRowForLayover => ({
  source_type: LAYOVER_PLAN_SOURCE, source_id: s.id, creator_id: s.userId, status: s.status, starts_at: s.arrivalTime, ends_at: s.departureTime,
});

/** The viewer's layovers that are not over, out of the sessions that were read. */
export function ownLayoversNotOver(sessions: readonly LayoverSession[], who: { tripId: string; viewerId: string }, nowMs: number): LayoverSession[] {
  const tripId = who.tripId.toLowerCase(); // an address may hold an id in capitals, a row never does
  return sessions.filter((s) => s.tripId === tripId && isOwnLayover(asPlanRow(s), who.viewerId) && Date.parse(s.departureTime) > nowMs);
}

/** One point for every layover whose airport has a position, and the others with the reason they have none. */
export function layoverPoints(
  sessions: readonly LayoverSession[], airports: ReadonlyMap<string, LayoverAirport>, viewerId: string, nowMs: number,
): { points: MapPoint[]; notDrawn: LayoverNotDrawn[] } {
  const points: MapPoint[] = [];
  const notDrawn: LayoverNotDrawn[] = [];
  for (const s of sessions) {
    const at = airports.get(s.id) ?? airport({ iata: null, city: null, lat: null, lng: null, timezone: null }, s);
    if (!at.position) { notDrawn.push({ id: s.id, label: labelOf(at), iata: at.iata, reason: "airport_has_no_known_position" }); continue; }
    points.push({
      id: s.id, kind: "layover", lat: at.position.lat, lng: at.position.lng, label: labelOf(at),
      meta: {
        sessionId: s.id, startsAt: instant(s.arrivalTime), endsAt: instant(s.departureTime),
        underWay: isOwnLayoverUnderWay(asPlanRow(s), viewerId, nowMs), iata: at.iata,
        day: dayThere(s.arrivalTime, at.timezone),
      },
    });
  }
  return { points, notDrawn };
}

/** What the layer's reading says about layovers. */
export function layoverReading(points: readonly MapPoint[], notDrawn: readonly LayoverNotDrawn[]): string {
  if (points.length === 0 && notDrawn.length === 0) return "no live layover of yours on this trip";
  const parts: string[] = [];
  if (points.length > 0) parts.push(`${points.length} layover(s) of yours at the airport`);
  if (notDrawn.length > 0) parts.push(`${notDrawn.length} layover(s) of yours not drawn: no position is known for the airport (listed in layoversNotDrawn)`);
  return parts.join("; ");
}

export interface SafetyLayer {
  layer: Layer<MapPoint>;
  reading: string;
  /**
   * Left out when there is nothing to say, so that the answer of somebody without a layover has the fields it always had.
   * Empty beside an unread layer: which layovers there are is not known then, and a client can tell that from a server
   * that never speaks of them.
   */
  notDrawn?: LayoverNotDrawn[];
}

/**
 * The safety / logistics layer with the viewer's own layovers in it.
 *
 * With `airport_mode_enabled` off nothing is read, and layer and reading come
 * back as they were. A layer is one status: one that is already unread stays what
 * it is, and one whose layovers could not be read becomes unread.
 */
export async function withOwnLayovers(
  sc: SupabaseClient, who: { tripId: string; viewerId: string }, base: { layer: Layer<MapPoint>; reading: string }, nowMs: number = Date.now(),
): Promise<SafetyLayer> {
  const switched = await readFlagState(sc, "airport_mode_enabled");
  if (switched === "off") return base;
  if (base.layer.status !== "ok") return { ...base, notDrawn: [] };
  if (switched === "unknown") return { layer: unread("whether layovers are switched on could not be read"), reading: "not assembled: whether layovers are switched on could not be read", notDrawn: [] };
  const read = await readLiveSessionsInTrip(sc, who.viewerId, who.tripId);
  if (!read.ok) return { layer: unread("your layovers on this trip could not be read"), reading: "not assembled: the layover half could not be read", notDrawn: [] };
  const mine = ownLayoversNotOver(read.sessions.map(({ session }) => session), who, nowMs);
  const airports = await layoverAirports(sc, mine);
  if (airports === null) return { layer: unread("the airports of your layovers could not be read"), reading: "not assembled: the airports of the layover half could not be read", notDrawn: [] };
  const { points, notDrawn } = layoverPoints(mine, airports, who.viewerId, nowMs);
  return { layer: ok([...base.layer.items, ...points]), reading: `${base.reading}; ${layoverReading(points, notDrawn)}`, ...(notDrawn.length > 0 ? { notDrawn } : {}) };
}
