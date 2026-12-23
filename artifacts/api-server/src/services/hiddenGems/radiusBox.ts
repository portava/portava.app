/**
 * The part of the map a radius reaches, as conditions for a database query.
 *
 * It only bounds the rows a query returns: whoever uses it measures the real
 * distance afterwards. So it must never be smaller than the circle, and it is
 * where a plain "between two longitudes" is:
 *   - across the date line 179.99 and -179.99 are neighbours, but no single
 *     range of longitudes holds both;
 *   - near a pole a few kilometres go round the whole globe.
 */
const EARTH_RADIUS_KM = 6371; // the one the distances are measured with (lib/hiddenGemState haversineKm)
const DEG = Math.PI / 180;

export interface RadiusBox {
  minLat: number; maxLat: number;
  /** One range; or, across the date line, west > east; or null for every longitude. */
  lng: { west: number; east: number } | null;
}

/** Five decimals are about a metre. Rounded outwards, so the circle stays inside. */
const down = (deg: number): number => Math.floor(deg * 1e5) / 1e5;
const up = (deg: number): number => Math.ceil(deg * 1e5) / 1e5;

export function radiusBox(lat: number, lng: number, radiusKm: number): RadiusBox {
  const reach = radiusKm / EARTH_RADIUS_KM;
  const box = { minLat: down(lat - reach / DEG), maxLat: up(lat + reach / DEG) };
  const ratio = Math.sin(reach) / Math.cos(lat * DEG);
  // The circle holds a pole, or half the globe: every longitude is in it.
  if (reach >= Math.PI / 2 || !(ratio < 1)) return { ...box, lng: null };
  const dLng = Math.asin(ratio) / DEG;
  const west = down(lng - dLng);
  const east = up(lng + dLng);
  return { ...box, lng: { west: west < -180 ? down(west + 360) : west, east: east > 180 ? up(east - 360) : east } };
}

/** The box as PostgREST conditions on a pair of columns, to stand inside an `and(...)`. */
export function inRadiusBox(box: RadiusBox, latColumn: string, lngColumn: string): string {
  const lat = `${latColumn}.gte.${box.minLat},${latColumn}.lte.${box.maxLat}`;
  if (!box.lng) return lat;
  const { west, east } = box.lng;
  return west <= east
    ? `${lat},${lngColumn}.gte.${west},${lngColumn}.lte.${east}`
    : `${lat},or(${lngColumn}.gte.${west},${lngColumn}.lte.${east})`;
}
