import { countryCodeFromName, countryNameFromCode } from "../../lib/stamps/countryLookup.js";
import { TRIP_STAMP_TARGETS, tripGoalDescription } from "./tripStampProgress.js";

interface Definition {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: string;
  rarity: string;
  city?: string | null;
  country: string | null;
  starts_at: string | null;
  ends_at: string | null;
}

interface Collection {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  icon_url: string | null;
  stamp_collection_items: { stamp_definition_id: string; sort_order: number }[];
}

// Older catalog text predates the check-in requirement and the organizer-only milestones.
const tripInstructions = new Map([
  ["first_trip_created", "Create your first trip."],
  ["first_trip_completed", "Check in on a trip and complete it."],
  ["international_voyager", "Set your home country, then check in and complete a trip in another country."],
  ["long_haul", "Check in and complete a trip lasting more than 14 days."],
  ["weekend_wanderer", "Check in and complete a trip of up to three days that includes a weekend."],
  ["good_host", "Host a trip with at least one other traveler, check in and complete the trip."],
  ["solo_traveler", "Check in and complete a trip you organized on your own."],
  ["group_tripper", "Check in and complete a trip you organized with at least two other travelers."],
  ...Object.entries(TRIP_STAMP_TARGETS).map(([slug, target]) =>
    [slug, tripGoalDescription(target)] as [string, string]),
]);

export function withUnlockInstructions<T extends { slug: string; description?: string | null }>(def: T) {
  const description = tripInstructions.get(def.slug);
  return description ? { ...def, description } : def;
}

const starterCategories = new Map([
  ["explorer", ["location"]], ["social", ["community", "social"]], ["safety", ["safety", "trust"]],
  ["rent_buddy", ["rent_buddy"]], ["special", ["special"]],
]);

/** Keep curated membership intact. Only derive sets from published definitions.
 * Completion is computed from distinct active awards, never post reactions. */
export function buildStampCollections(collections: Collection[], definitions: Definition[], earnedIds: Set<string>, now = Date.now()) {
  const byId = new Map(definitions.map(d => [d.id, withUnlockInstructions(d)]));
  const available = [...byId.values()].filter(d =>
    (!d.starts_at || Date.parse(d.starts_at) <= now) && (!d.ends_at || Date.parse(d.ends_at) > now));
  function project(id: string, slug: string, name: string, description: string | null, iconUrl: string | null, ids: string[]) {
    const distinct = [...new Set(ids)];
    const items = distinct.map(definitionId => {
      const d = byId.get(definitionId);
      return { id: definitionId, ...(d?.city ? { city: d.city, country: d.country } : {}), name: d?.name ?? "Archived stamp", description: d?.description ?? null,
        rarity: d?.rarity ?? null, earned: earnedIds.has(definitionId) };
    });
    const earned = items.filter(item => item.earned).length;
    return { id, slug, name, description, iconUrl, total: items.length, earned, complete: items.length > 0 && earned === items.length, items };
  }
  const result = collections.flatMap(c => {
    const ids = [...(c.stamp_collection_items ?? [])].sort((a, b) => a.sort_order - b.sort_order).map(i => i.stamp_definition_id);
    const categories = starterCategories.get(c.slug);
    if (!ids.length && categories) ids.push(...available.filter(d => categories.includes(d.category)).map(d => d.id));
    return ids.length ? [project(c.id, c.slug, c.name, c.description, c.icon_url, ids)] : [];
  });
  const addSet = (slug: string, name: string, entries: Definition[]) => {
    if (entries.length < 2 || collections.some(c => c.slug === slug)) return;
    result.push(project(`set-${slug}`, slug, name, null, null, entries.map(d => d.id)));
  };
  addSet("journeys", "Journeys", available.filter(d => d.category === "trip"));
  addSet("rare-finds", "Rare finds", available.filter(d => ["rare", "epic", "legendary"].includes(d.rarity)));
  addSet("limited-editions", "Limited editions", available.filter(d => d.ends_at));
  const countries = new Map<string, Definition[]>();
  for (const def of available) {
    const code = countryCodeFromName(def.country);
    if (code) countries.set(code, [...(countries.get(code) ?? []), def]);
  }
  for (const [code, defs] of countries) addSet(`country-${code.toLowerCase()}`, countryNameFromCode(code) ?? code, defs);
  return result;
}
