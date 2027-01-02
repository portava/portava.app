/**
 * What the choices on the Compass Preferences page leave of the map's
 * SUGGESTED pins: gems, events, buddies and places somebody did not ask for.
 * Of the places, those they sent away for good are left out as well
 * (lib/lastingDismissals.ts).
 *
 * Not suggested, and never filtered here: what is their own (saved, joined, in
 * one of their plans, added by them), what they opened by link or picked in the
 * search (`show`), a typed search, and a category they switched on themselves
 * (`category`). People, crowds and safety notices are not suggestions either:
 * leaving one person out of a count would say something about that person.
 *
 * Every answer is filtered for the one who asks and before the pins are
 * grouped, so a group counts only what this viewer can open.
 *
 * Choices that cannot be read, also not a second time: the closed ones hold for
 * the suggested pins, and `readable` is false. The map stays: venues that are
 * no bar or club, their own things, trips and people do not depend on it.
 * What was sent away and cannot be read: the places are served with it, and
 * `dismissalsRead` is false. No other layer depends on that.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CLOSED_CHOICES, readCompassChoices, type CompassChoices } from "./compassChoices.js";
import { keepRecommendations, recommendedBuddy, recommendedEvent, recommendedGem, removesNothing, withoutHiding } from "./recommendationChoices.js";
import { loadViewerTripScope } from "./mapProjectionTripRead.js";
import { planItemAccessFor } from "../server/trips/privateAnchorShares.js";
import { planItemVisibility } from "../domain/trips/policies/privateAnchorAccess.js";
import { rowSpot, rowsSentAway } from "./discoverySentAway.js";
import { lastingDismissals, type LastingDismissals } from "./lastingDismissals.js";
import { logger } from "./logger.js";

interface RegistryRow { id: string; name?: unknown; primary_category?: unknown; latitude?: unknown; longitude?: unknown }

export interface MapSuggestions {
  readable: boolean;
  /** Whether a choice can take something away. A reader then looks at more rows, so that the map is not empty for it. */
  narrows: boolean;
  gems: <T extends { gem: any }>(rows: T[]) => Promise<T[]>;
  events: (rows: any[]) => Promise<any[]>;
  buddies: <T extends { id?: unknown; userId?: unknown; categories?: unknown }>(pins: T[]) => Promise<T[]>;
  places: <T extends RegistryRow>(rows: T[]) => Promise<T[]>;
  /** Rows of the registry without the places they sent away. `places` does this too. */
  notSentAway: <T extends RegistryRow>(rows: T[]) => Promise<T[]>;
  /** False once rows were served although what they sent away could not be read. */
  dismissalsRead: () => Promise<boolean>;
}

const OWN_ROWS = 1_000;
/** "gem:<id>", "db/<id>" and "<id>" are one thing. */
const bareId = (id: unknown) => String(id ?? "").replace(/^.*[:/]/, "").toLowerCase();
const listed = (raw: unknown, most: number) => (typeof raw === "string" ? raw.split(",").map((one) => one.trim()).filter(Boolean).slice(0, most) : []);

/** A read that throws must not take the whole map with it. */
const none = (err: unknown) => { logger.warn({ err }, "map suggestions: what is theirs could not be read"); return new Set<string>(); };

/** Everything they saved, joined or planned. What cannot be read is not known to be theirs. */
async function idsOfTheirs(db: SupabaseClient, viewerId: string): Promise<Set<string>> {
  const unread = (table: string) => logger.warn({ table }, "map suggestions: what is saved or planned could not be read");
  const column = async (table: string, name: string, narrow: (query: any) => any = (query) => query): Promise<unknown[]> => {
    const { data, error } = await narrow(db.from(table).select(name).eq("user_id", viewerId)).limit(OWN_ROWS);
    if (error || !Array.isArray(data)) { unread(table); return []; }
    return data.map((row: any) => row[name]);
  };
  const collected = async (): Promise<unknown[]> => {
    const lists = await db.from("collections").select("id").eq("owner_id", viewerId).limit(OWN_ROWS);
    if (lists.error || !Array.isArray(lists.data)) { unread("collections"); return []; }
    if (lists.data.length === 0) return [];
    const { data, error } = await db.from("collection_items").select("entity_id").in("collection_id", lists.data.map((list: any) => list.id)).limit(OWN_ROWS);
    if (error || !Array.isArray(data)) { unread("collection_items"); return []; }
    return data.map((row: any) => row.entity_id);
  };
  const found = await Promise.all([
    column("hidden_gem_saves", "gem_id"), column("wishlist_places", "place_id"), column("trip_saved_places", "place_id"),
    column("event_rsvps", "event_id", (query) => query.in("status", ["going", "maybe", "interested"])),
    column("event_waitlist", "event_id"), column("event_saves", "event_id"), collected(),
  ]);
  return new Set(found.flat().map(bareId).filter(Boolean));
}

/** Of these, what is in the plan of a trip they are on. An item that somebody else keeps private is not betrayed by a pin. */
async function idsInTheirPlans(db: SupabaseClient, viewerId: string, wanted: Set<string>): Promise<Set<string>> {
  const planned = new Set<string>();
  const trips = await loadViewerTripScope(db, viewerId);
  if (!trips) logger.warn("map suggestions: the trips could not be read");
  if (!trips?.length) return planned;
  const { data, error } = await db.from("trip_plan_items").select("*").in("trip_id", trips).is("removed_at", null).not("source_id", "is", null).limit(OWN_ROWS);
  if (error || !Array.isArray(data)) { logger.warn({ err: error }, "map suggestions: the plans could not be read"); return planned; }
  const items = (data as any[]).filter((item) => wanted.has(bareId(item.source_id)));
  // A trip is asked about only when it holds one of the few pins that would go.
  for (const tripId of new Set(items.map((item) => String(item.trip_id)))) {
    const access = await planItemAccessFor(db, tripId, viewerId);
    for (const item of items) if (String(item.trip_id) === tripId && planItemVisibility(access, item) === "full") planned.add(bareId(item.source_id));
  }
  return planned;
}

/**
 * One reader per request. `category`: categories they switched on themselves.
 * `show`: ids of what they opened or searched. Both come from the request.
 */
export async function mapSuggestionsFor(db: SupabaseClient, viewerId: string, query: { category?: unknown; show?: unknown } = {}): Promise<MapSuggestions> {
  let read = await readCompassChoices(db, viewerId);
  if (!read.ok) read = await readCompassChoices(db, viewerId);
  if (!read.ok) logger.warn({ viewerId }, "map suggestions: the choices could not be read, using the closed ones");
  const choices: CompassChoices = withoutHiding(read.ok ? read.choices : CLOSED_CHOICES, listed(query.category, 5));
  const asked = new Set(listed(query.show, 20).map(bareId));
  let theirs: Promise<Set<string>> | null = null, dismissed: Promise<LastingDismissals> | null = null;

  /** The rows without those that would go, unless they are no suggestion: saved, planned or asked for, under any of their ids. */
  async function orTheirs<T>(rows: T[], going: ReadonlyMap<T, readonly unknown[]>): Promise<T[]> {
    if (going.size === 0) return rows;
    const ids = new Set([...going.values()].flat().map(bareId));
    const [saved, planned] = await Promise.all([(theirs ??= idsOfTheirs(db, viewerId).catch(none)), idsInTheirPlans(db, viewerId, ids).catch(none)]);
    return rows.filter((row) => going.get(row)?.some((id) => [asked, saved, planned].some((own) => own.has(bareId(id)))) ?? true);
  }

  async function keep<T>(rows: T[], idOf: (row: T) => unknown, describe: (row: T) => ReturnType<typeof recommendedEvent>): Promise<T[]> {
    if (removesNothing(choices) || rows.length === 0) return rows;
    const kept = new Set(await keepRecommendations(db, viewerId, rows, (row) => ({ ...describe(row), theirs: asked.has(bareId(idOf(row))) }), { choices }));
    return orTheirs(rows, new Map(rows.filter((row) => !kept.has(row)).map((row) => [row, [idOf(row)]])));
  }

  async function notSentAway<T extends RegistryRow>(rows: T[]): Promise<T[]> {
    if (rows.length === 0) return rows;
    const { sentAway } = await (dismissed ??= lastingDismissals(db, viewerId));
    const going = rowsSentAway(rows, sentAway, (row) => rowSpot("registry", row));
    return orTheirs(rows, new Map([...going].map(([at, ids]) => [rows[at]!, [rows[at]!.id, ...ids]])));
  }

  return {
    readable: read.ok,
    narrows: !removesNothing(choices),
    gems: (rows) => keep(rows, (row) => row.gem?.id, (row) => recommendedGem(row.gem ?? {})),
    events: (rows) => keep(rows, (row) => row.id, recommendedEvent),
    buddies: (pins) => keep(pins, (pin) => pin.id, (pin) => recommendedBuddy({ user_id: pin.userId, categories: pin.categories })),
    places: async (rows) => keep(await notSentAway(rows), (row) => row.id, (row) => ({ kind: "place", title: row.name, labels: [row.primary_category] })),
    notSentAway,
    dismissalsRead: async () => !(await dismissed)?.unread.length,
  };
}
