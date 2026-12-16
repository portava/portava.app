import type { OsmElement } from "../routes/discovery.js";
import { haversineKm } from "./discoveryPlaceAggregates.js";
import { readDiscoveryProvider } from "./discoveryProviderDeadline.js";

// Photon's OSM category index uses one main tag per POI. The same OSM IDs can
// pass through the ordinary Discovery visibility, ranking and save paths.
const tagsByCategory: Record<string, Record<string, string>> = {
  places: { tourism: "attraction museum viewpoint gallery castle ruins artwork monument historic", historic: "castle monument memorial ruins building church fort palace" },
  food: { amenity: "restaurant cafe fast_food bistro food_court bakery ice_cream" },
  nightlife: { amenity: "bar pub nightclub casino biergarten cocktail_bar" },
  activities: { leisure: "park sports_centre fitness_centre swimming_pool golf_course marina water_park miniature_golf bowling_alley stadium", tourism: "theme_park zoo aquarium" },
  events: { amenity: "marketplace community_centre events_venue theatre cinema arts_centre", tourism: "gallery" },
  beaches: { natural: "beach", leisure: "beach_resort" },
  transport: { amenity: "bus_station ferry_terminal taxi car_rental bicycle_rental", railway: "station halt tram_stop subway_entrance", aeroway: "aerodrome terminal" },
  for_you: { tourism: "attraction museum viewpoint gallery", amenity: "restaurant cafe", natural: "beach", leisure: "park sports_centre" },
};

export function usesStagingMapProvider(): boolean {
  return process.env.PORTAVA_DEPLOYMENT_ENV === "beta";
}

export async function preferStagingPhoton<T>(primary: () => Promise<T>, fallback: () => Promise<T>): Promise<T> {
  if (!usesStagingMapProvider()) return fallback();
  try {
    return await primary();
  } catch {
    return fallback();
  }
}

const photonOrigin = "https://photon.komoot.io";
let retryAfter = 0;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function point(feature: unknown) {
  if (!record(feature) || !record(feature.geometry) || !record(feature.properties) || feature.geometry.type !== "Point") return null;
  const xy = feature.geometry.coordinates;
  if (!Array.isArray(xy)) return null;
  const [lon, lat] = xy;
  if (typeof lon !== "number" || !Number.isFinite(lon) || Math.abs(lon) > 180 ||
      typeof lat !== "number" || !Number.isFinite(lat) || Math.abs(lat) > 90) return null;
  return { lon, lat, properties: feature.properties };
}

async function features(path: string, args: URLSearchParams): Promise<unknown[]> {
  if (Date.now() < retryAfter) throw new Error("Photon is cooling down");
  return readDiscoveryProvider(`${photonOrigin}/${path}?${args}`, {
    headers: { "User-Agent": "Rumazi-Discovery/1.0 (+https://rumazi.com)", Accept: "application/json" },
  }, async response => {
    if (response.status === 429 || response.status === 503) {
      const retry = response.headers.get("retry-after");
      const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? "") - Date.now();
      retryAfter = Math.max(retryAfter, Date.now() + (Number.isFinite(delay) && delay > 0 ? delay : 60_000));
    }
    if (!response.ok) throw new Error(`Photon HTTP ${response.status}`);
    const data: unknown = await response.json();
    if (!record(data) || data.type !== "FeatureCollection" || !Array.isArray(data.features)) throw new Error("Invalid Photon response");
    return data.features;
  });
}

/** A null geocode means a successful query found no matching destination. */
export async function photonGeocode(query: string) {
  const found = await features("api", new URLSearchParams({ q: query, limit: "1" }));
  if (!found.length) return null;
  const first = point(found[0]);
  if (!first || typeof first.properties.name !== "string" || !first.properties.name.trim()) throw new Error("Invalid Photon geocode");
  const labels = [first.properties.name, first.properties.city, first.properties.state, first.properties.country];
  return { lat: first.lat, lng: first.lon, display: [...new Set(labels.filter((s): s is string => typeof s === "string" && !!s.trim()))].join(", ") };
}

export async function photonPlaces(category: string, lat: number, lng: number, radiusM: number, limit: number): Promise<{ elements: OsmElement[] }> {
  const accepted = new Set(Object.entries(tagsByCategory[category] ?? tagsByCategory.for_you!).flatMap(
    ([key, values]) => values.split(" ").map(value => `osm.${key}.${value}`),
  ));
  const found = await features("reverse", new URLSearchParams({
    lat: String(lat), lon: String(lng), radius: String(radiusM / 1000), limit: String(limit), include: [...accepted].join(","),
  }));
  const elements = new Map<string, OsmElement>();
  for (const feature of found) {
    const location = point(feature);
    if (!location) throw new Error("Invalid Photon place geometry");
    const p = location.properties;
    const type = p.osm_type === "N" ? "node" : p.osm_type === "W" ? "way" : p.osm_type === "R" ? "relation" : null;
    if (!type || typeof p.osm_id !== "number" || !Number.isSafeInteger(p.osm_id) || p.osm_id <= 0) throw new Error("Invalid Photon OSM identity");
    if (typeof p.name !== "string" || !p.name.trim() || typeof p.osm_key !== "string" || typeof p.osm_value !== "string") continue;
    if (!accepted.has(`osm.${p.osm_key}.${p.osm_value}`) || haversineKm(lat, lng, location.lat, location.lon) * 1000 > radiusM) continue;
    const tags: Record<string, string> = { name: p.name.trim(), [p.osm_key]: p.osm_value };
    for (const [source, target] of Object.entries({ housenumber: "addr:housenumber", street: "addr:street", city: "addr:city", district: "addr:suburb" })) {
      if (typeof p[source] === "string") tags[target] = p[source];
    }
    elements.set(`${type}/${p.osm_id}`, { type, id: p.osm_id, lat: location.lat, lon: location.lon, tags });
  }
  return { elements: [...elements.values()] };
}
