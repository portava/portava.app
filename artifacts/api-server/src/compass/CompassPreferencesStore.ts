/**
 * Saves what is changed on the Compass Preferences page, and tells it as the
 * rest of Rumazi uses it. Values and reader: lib/compassChoices.ts.
 *
 * Two phones may save at once. A switch or a list entry is therefore put into
 * what is stored at that moment: read, change, and write only if the column
 * still holds what was read; otherwise again.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AVOIDABLE, BUDGET_STYLES, widerThanCity, choiceSlug, locationPrivacyInUse, pageStyles, parseCompassChoices, travelStylesInUse,
  type CompassPreferencesPatch, type LocationPrivacyMode,
} from "../lib/compassChoices.js";
import { _clearMapTravelersCache } from "../lib/mapTravelers.js";
import { presenceFusion } from "../presence/fusion/store.js";
import { invalidateCompassHomeCache } from "../routes/compassHome.js";
import { invalidate as invalidateCompassFeed } from "./CompassCacheEngine.js";
import { invalidateCompassProfile } from "./CompassProfileService.js"; import { ensureLocationPreferences, visibilityToStore } from "../lib/locationPreferenceWords.js";

type Row = Record<string, unknown>;
const TABLE = "compass_user_preferences";
const ATTEMPTS = 10;
const LONGEST: Record<string, number> = { interests: 30, travel_styles: 20, hidden_categories: 50, muted_hashtags: 200 };

const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
/** A column value as a filter: PostgREST compares it as the column's own type. */
const literal = (value: unknown): string => Array.isArray(value)
  ? `{${value.map((one) => `"${String(one).replace(/(["\\])/g, "\\$1")}"`).join(",")}}`
  : JSON.stringify(value);

/**
 * Changes columns out of what they hold now. `change` may run more than once.
 * Resolves to an error when it was not saved. Never throws.
 */
export async function changeStoredChoices(
  db: SupabaseClient, userId: string, columns: string[], change: (now: Row) => Row,
): Promise<{ error: { message: string } | null }> {
  try {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const { data, error } = await db.from(TABLE).select("*").eq("user_id", userId).maybeSingle();
      if (error) return { error };
      const now = (data ?? {}) as Row;
      const next = change(now);
      if (Object.keys(next).length === 0) return { error: null };
      const stamped = { ...next, updated_at: new Date().toISOString() };
      if (!data) {
        // Two first saves at once: the second finds the row and goes round again.
        const { data: made, error: failed } = await db.from(TABLE)
          .upsert({ user_id: userId, ...stamped }, { onConflict: "user_id", ignoreDuplicates: true }).select("user_id");
        if (failed) return { error: failed };
        if (made?.length) return { error: null };
        continue;
      }
      let write = db.from(TABLE).update(stamped as never).eq("user_id", userId);
      for (const column of columns) {
        const held = now[column];
        write = held === null || held === undefined ? write.is(column, null) : write.eq(column, literal(held));
      }
      const { data: saved, error: failed } = await write.select("user_id");
      if (failed) return { error: failed };
      if (saved?.length) return { error: null };
    }
    return { error: { message: "The preferences kept changing while they were saved" } };
  } catch (err) {
    return { error: { message: err instanceof Error ? err.message : "The preferences could not be saved" } };
  }
}

/** Puts entries into, or takes them out of, one stored list. */
export function changeStoredList(
  db: SupabaseClient, userId: string, column: "hidden_categories" | "muted_hashtags" | "exclude_budget_styles",
  { add = [], remove = [] }: { add?: string[]; remove?: string[] },
) {
  return changeStoredChoices(db, userId, [column], (now) => ({ [column]: merged(column, now[column], { add, remove }) }));
}

/** `slugged` lists hold one spelling, so an entry that was saved in another one before is found as well. */
function merged(column: string, held: unknown, { add = [], remove = [] }: { add?: string[]; remove?: string[] }): string[] {
  const same = column === "hidden_categories" || column === "muted_hashtags" ? choiceSlug : (one: string) => one;
  const gone = new Set([...remove, ...add].map(same));
  const next = [...(column === "travel_styles" ? pageStyles(list(held)) : list(held)).filter((one) => !gone.has(same(one))), ...new Set(add.map(same))];
  return LONGEST[column] ? next.slice(-LONGEST[column]) : next;
}

/** The lists of the page that share the column `exclude_budget_styles`. */
const SHARED = { exclude_budget_styles: BUDGET_STYLES, avoid_styles: AVOIDABLE } as const;
const isShared = (key: string): key is keyof typeof SHARED => key in SHARED;

function nextColumns(now: Row, patch: Omit<CompassPreferencesPatch, "boost_visibility_enabled">): Row {
  const { list_changes: changes = {}, avoid_styles, exclude_budget_styles, verified_users_only, notification_preferences, visibility_sub_controls, ...rest } = patch;
  const next: Row = { ...rest };
  if (notification_preferences) next.notification_preferences = { ...(now.notification_preferences as Row | null), ...notification_preferences };
  if (visibility_sub_controls) next.visibility_sub_controls = { ...(now.visibility_sub_controls as Row | null), ...visibility_sub_controls };
  if (verified_users_only !== undefined) next.min_trust_level = verified_users_only ? "building_trust" : null;

  // One column, two lists: whichever is sent, the other one stays.
  let shared: string[] = list(now.exclude_budget_styles).filter((one) => one !== "any");
  let touched = false;
  const put = (key: keyof typeof SHARED, sent: readonly string[]) => {
    const own: readonly string[] = SHARED[key];
    shared = [...shared.filter((one) => !own.includes(one)), ...sent.filter((one) => own.includes(one))];
    touched = true;
  };
  if (exclude_budget_styles) put("exclude_budget_styles", exclude_budget_styles);
  if (avoid_styles) put("avoid_styles", avoid_styles);

  for (const [key, change] of Object.entries(changes)) {
    if (!change) continue;
    if (isShared(key)) {
      const own: readonly string[] = SHARED[key];
      put(key, merged(key, shared.filter((one) => own.includes(one)), change));
    } else next[key] = merged(key, next[key] ?? now[key], change);
  }
  if (touched) next.exclude_budget_styles = shared;

  // Topics muted from a card used to be kept in a second list. The page shows both as one, so it also empties both.
  if (next.muted_hashtags) {
    const quiet = list(now.muted_topics).filter((one) => one.startsWith("quiet_"));
    const other = list(now.muted_topics).filter((one) => !quiet.includes(one)).map(choiceSlug);
    if (other.length > 0) {
      const removed = new Set((changes.muted_hashtags?.remove ?? []).map(choiceSlug));
      if (!patch.muted_hashtags) next.muted_hashtags = [...new Set([...(next.muted_hashtags as string[]), ...other.filter((one) => !removed.has(one))])].slice(-200);
      next.muted_topics = quiet;
    }
  }
  return next;
}

/** What each choice becomes in the real location settings. The page marks "Full sharing" for "Live during activity" too, so choosing it there widens nothing. */
function locationColumns(mode: LocationPrivacyMode, now: Row | null): Row {
  if (mode === "private") return { sharing_paused: true };
  if (mode === "city_only") {
    // Discovery follows the mode by default. Pulse instead follows each post, so it needs an explicit limit.
    return { sharing_paused: false, location_mode: "city_only",
      ...(widerThanCity("pulse", now?.pulse_visibility) ? { pulse_visibility: "city_only" } : {}),
      ...(widerThanCity("discovery", now?.discovery_visibility) ? { discovery_visibility: visibilityToStore(null) } : {}) };
  }
  return { sharing_paused: false, location_mode: now?.location_mode === "live_during_activity" ? now.location_mode : "nearby" };
}

/** `location_preferences` is what the map and the crew read. It is written first; its stricter copy here wins until both are saved. */
async function saveLocationMode(db: SupabaseClient, userId: string, mode: LocationPrivacyMode) {
  const made = await ensureLocationPreferences(db, userId); if (made.error) return { error: made.error };
  let first: Row | undefined;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const { data, error } = await db.from("location_preferences").select("location_mode, sharing_paused, pulse_visibility, discovery_visibility").eq("user_id", userId).maybeSingle();
    if (error || !data) return { error: error ?? { message: "Location settings unavailable" } };
    // Recalculate feature limits on retry. A new pause or mode requires a fresh user decision.
    first ??= data;
    if (mode !== "private" && (first.location_mode !== data.location_mode || first.sharing_paused !== data.sharing_paused)) break;
    const next = locationColumns(mode, data);
    let write = db.from("location_preferences").update({ ...next, updated_at: new Date().toISOString() }).eq("user_id", userId);
    if (mode !== "private") write = write.eq("location_mode", data.location_mode).eq("sharing_paused", data.sharing_paused);
    if (mode === "city_only") write = write.eq("pulse_visibility", data.pulse_visibility).eq("discovery_visibility", data.discovery_visibility);
    const saved = await write.select("user_id");
    if (saved.error) return { error: saved.error };
    if (!saved.data?.length) continue;
    if (mode === "private") presenceFusion.revokeSubject(userId, "trip_crew");
    return { error: null };
  }
  return { error: { message: "Location settings changed during save" } };
}

/** A style that is taken off here also leaves the profile, or it would go on counting. One that is added stays private to Compass. */
async function takeStylesOffProfile(db: SupabaseClient, userId: string, goes: (style: string) => boolean) {
  const { data, error } = await db.from("profiles").select("travel_styles").eq("id", userId).maybeSingle();
  if (error) return { error };
  const held = list((data as Row | null)?.travel_styles);
  const kept = held.filter((one) => !goes(one));
  if (kept.length === held.length) return { error: null };
  return { error: (await db.from("profiles").update({ travel_styles: kept }).eq("id", userId)).error };
}

export async function saveCompassPreferences(
  db: SupabaseClient, userId: string, patch: Omit<CompassPreferencesPatch, "boost_visibility_enabled">,
): Promise<{ error: { message: string } | null; already?: AlreadyThere }> {
  if (patch.location_privacy_mode) {
    const { error } = await saveLocationMode(db, userId, patch.location_privacy_mode);
    if (error) return { error };
  }
  const whole = patch.travel_styles, removed = patch.list_changes?.travel_styles?.remove;
  if (whole || removed) {
    const { error } = await takeStylesOffProfile(db, userId, (style) => (whole ? !whole.includes(style) : false) || Boolean(removed?.includes(style)));
    if (error) return { error };
  }

  // Whole values need no comparison; what is put into a stored value does.
  const compared = [
    ...(patch.notification_preferences ? ["notification_preferences"] : []),
    ...(patch.visibility_sub_controls ? ["visibility_sub_controls"] : []),
    ...(patch.exclude_budget_styles || patch.avoid_styles || patch.list_changes?.exclude_budget_styles || patch.list_changes?.avoid_styles ? ["exclude_budget_styles"] : []),
    ...(patch.muted_hashtags || patch.list_changes?.muted_hashtags ? ["muted_hashtags", "muted_topics"] : []),
    ...Object.keys(patch.list_changes ?? {}).filter((key) => !isShared(key) && key !== "muted_hashtags"),
  ];
  let before: Row = {};
  const result = compared.length > 0
    ? await changeStoredChoices(db, userId, [...new Set(compared)], (now) => { before = now; return nextColumns(now, patch); })
    : await db.from(TABLE).upsert({ ...nextColumns({}, patch), user_id: userId } as never, { onConflict: "user_id" });
  // Also after a failure: the location may already be saved.
  await forgetCachedChoices(db, userId);
  return { error: result.error, already: alreadyThere(before, patch) };
}

/** What a card hides or mutes and was hidden or muted before: "Undo" on that card must leave it. */
export type AlreadyThere = Partial<Record<"hidden_categories" | "muted_hashtags", string[]>>;
function alreadyThere(now: Row, patch: Pick<CompassPreferencesPatch, "list_changes">): AlreadyThere | undefined {
  const found: AlreadyThere = {};
  for (const column of ["hidden_categories", "muted_hashtags"] as const) {
    const older = column === "muted_hashtags" ? list(now.muted_topics).filter((one) => !one.startsWith("quiet_")) : [];
    const held = new Set([...list(now[column]), ...older].map(choiceSlug));
    const both = [...new Set((patch.list_changes?.[column]?.add ?? []).map(choiceSlug))].filter((one) => held.has(one));
    if (both.length > 0) found[column] = both;
  }
  return Object.keys(found).length > 0 ? found : undefined;
}

/** Every copy that this process keeps of somebody's recommendations, or of the people on the map. */
export async function forgetCachedChoices(db: SupabaseClient, userId: string): Promise<void> {
  invalidateCompassProfile(userId);
  invalidateCompassHomeCache(userId);
  _clearMapTravelersCache();
  await invalidateCompassFeed(db, userId, "preferences_changed");
}

/** The stored row as the page shows it. Null when a part of it could not be read. */
export async function describePreferences(db: SupabaseClient, userId: string, row: Row | null): Promise<Row | null> {
  const [location, profile] = await Promise.all([
    db.from("location_preferences").select("location_mode, sharing_paused, pulse_visibility, discovery_visibility").eq("user_id", userId).maybeSingle(),
    db.from("profiles").select("travel_styles").eq("id", userId).maybeSingle(),
  ]);
  if (location.error || profile.error) return null;
  const choices = parseCompassChoices(row);
  return {
    ...(row ?? { user_id: userId }),
    travel_styles: travelStylesInUse((profile.data as Row | null)?.travel_styles, choices),
    preferred_languages: choices.preferredLanguages,
    hidden_categories: choices.hiddenCategories,
    muted_hashtags: choices.mutedTopics,
    exclude_budget_styles: choices.excludedBudgets,
    avoid_styles: choices.avoid,
    safety_preference: choices.safety,
    location_privacy_mode: locationPrivacyInUse(location.data as Row | null, choices.storedLocationMode),
    delayed_post_default: choices.delayedPosting,
    rent_buddy_discoverable: choices.buddyDiscoverable,
    verified_users_only: choices.verifiedUsersOnly,
    public_meetups_only: choices.publicMeetupsOnly,
    notification_preferences: choices.notices,
    visibility_sub_controls: choices.visibility,
  };
}
