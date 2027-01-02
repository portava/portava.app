/**
 * The words of an administrator's airport caution zone, and the ground it covers.
 *
 * `geo_zones_zone_type_check` knows none of the three words of the admin form.
 * The row is therefore kept as 'custom', the chosen word stands in
 * `metadata.zone_type`, and `safety_rating` carries what Safe Return reads.
 */
import { haversineMeters } from "./protectedLocations.js";

export const CAUTION_ZONE_WORDS = ["safety_zone", "no_go_zone", "caution_zone"] as const;
export type CautionZoneWord = (typeof CAUTION_ZONE_WORDS)[number];

const RATING: Record<CautionZoneWord, "safe" | "caution" | "avoid"> = {
  safety_zone: "safe",
  caution_zone: "caution",
  no_go_zone: "avoid",
};

/** The columns that say which kind of zone this is. */
export function cautionZoneColumns(word: CautionZoneWord, metadata: Record<string, unknown>) {
  return { zone_type: "custom", safety_rating: RATING[word], metadata: { ...metadata, zone_type: word } };
}

/** A stored row under the word the administrator chose. */
export function withChosenZoneWord<T extends { zone_type?: unknown; metadata?: unknown }>(row: T): T {
  const chosen = (row.metadata as { zone_type?: unknown } | null)?.zone_type;
  return typeof chosen === "string" ? { ...row, zone_type: chosen } : row;
}

/** Around a zone without a radius: 0.45 degrees, about 50 km. */
const NO_RADIUS_DEGREES = 0.45;
/** The widest radius an administrator can store is 100 km. */
const WIDEST_DEGREES = 0.9;

/** The box to read zones from: no zone that covers the point has its centre outside it. */
export function cautionZoneBox(lat: number, lng: number) {
  const lngDegrees = Math.min(180, WIDEST_DEGREES / Math.max(Math.cos((lat * Math.PI) / 180), 0.005));
  return {
    minLat: lat - WIDEST_DEGREES, maxLat: lat + WIDEST_DEGREES,
    minLng: lng - lngDegrees, maxLng: lng + lngDegrees,
  };
}

/** Does this zone cover the point? A row that cannot be measured counts as covering it. */
export function cautionZoneCovers(
  zone: { center_lat?: number | null; center_lng?: number | null; radius_meters?: number | null },
  lat: number,
  lng: number,
): boolean {
  const { center_lat: zoneLat, center_lng: zoneLng, radius_meters: radius } = zone;
  if (typeof zoneLat !== "number" || typeof zoneLng !== "number") return true;
  if (typeof radius === "number" && radius > 0) return haversineMeters(lat, lng, zoneLat, zoneLng) <= radius;
  return Math.abs(zoneLat - lat) <= NO_RADIUS_DEGREES && Math.abs(zoneLng - lng) <= NO_RADIUS_DEGREES;
}
