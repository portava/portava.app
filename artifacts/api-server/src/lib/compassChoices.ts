/**
 * What a person chose on the Compass Preferences page: the allowed values, and
 * the ONE reader every surface asks.
 *
 * Writes are in compass/CompassPreferencesStore.ts. This file only reads, and
 * imports nothing of Compass, so that the map, the notices and the feed can all
 * use it.
 *
 * Three answers that must never be mixed up:
 *   - a row was read          → what it says
 *   - there is no row         → DEFAULT_CHOICES: how Rumazi behaved before
 *   - the read failed         → `ok: false`. A caller that has to go on uses
 *                               CLOSED_CHOICES, the more private answer.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

export const SAFETY_LEVELS = ["standard", "cautious", "very_safe"] as const;
export type SafetyLevel = (typeof SAFETY_LEVELS)[number];

export const LOCATION_PRIVACY_MODES = ["full_sharing", "city_only", "private"] as const;
export type LocationPrivacyMode = (typeof LOCATION_PRIVACY_MODES)[number];

export const BUDGET_STYLES = ["budget", "mid_range", "luxury"] as const;
export type BudgetStyle = (typeof BUDGET_STYLES)[number];

/** Saved by "no alcohol" and "no clubs" into the same column as the budget styles; read apart. */
export const AVOIDABLE = ["alcohol", "clubs"] as const;
export type Avoidable = (typeof AVOIDABLE)[number];

export const CONTENT_LANGUAGES = [
  "en", "es", "fr", "de", "pt", "it", "ja", "zh", "ko", "ar", "ru", "hi", "nl", "pl", "tr",
] as const;

export const NOTICE_KINDS = [
  "new_recommendation", "nearby_traveler", "trending_city", "buddy_available", "event_match",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const VISIBILITY_CONTROLS = [
  "show_in_nearby", "wider_post_reach", "recommend_events", "recommend_crew", "boost_buddy_profile",
] as const;
export type VisibilityControl = (typeof VISIBILITY_CONTROLS)[number];

export interface CompassChoices {
  preferredLanguages: string[];
  safety: SafetyLevel;
  /** Only the copy in this table. What counts is `location_preferences`; the stricter of the two wins. */
  storedLocationMode: LocationPrivacyMode;
  hiddenCategories: string[];
  mutedTopics: string[];
  excludedBudgets: BudgetStyle[];
  avoid: Avoidable[];
  /** Chosen here. The ranking also uses the ones on the profile; see travelStylesInUse. */
  travelStyles: string[];
  verifiedUsersOnly: boolean;
  publicMeetupsOnly: boolean;
  delayedPosting: boolean;
  buddyDiscoverable: boolean;
  /** True unless the person switched it off. */
  notices: Record<NoticeKind, boolean>;
  /** True unless the person switched it off. */
  visibility: Record<VisibilityControl, boolean>;
}

const every = <K extends string>(keys: readonly K[], on: boolean) =>
  Object.fromEntries(keys.map((key) => [key, on])) as Record<K, boolean>;

/** Somebody without a row never chose anything. */
export const DEFAULT_CHOICES: CompassChoices = {
  preferredLanguages: [], safety: "standard", storedLocationMode: "city_only",
  hiddenCategories: [], mutedTopics: [], excludedBudgets: [], avoid: [], travelStyles: [],
  verifiedUsersOnly: false, publicMeetupsOnly: false, delayedPosting: false, buddyDiscoverable: true,
  notices: every(NOTICE_KINDS, true), visibility: every(VISIBILITY_CONTROLS, true),
};

/** For a failed read: nobody is shown, suggested, lifted, notified or published early because of it. */
export const CLOSED_CHOICES: CompassChoices = {
  ...DEFAULT_CHOICES, safety: "very_safe", storedLocationMode: "private",
  verifiedUsersOnly: true, publicMeetupsOnly: true, delayedPosting: true, buddyDiscoverable: false,
  notices: every(NOTICE_KINDS, false), visibility: every(VISIBILITY_CONTROLS, false),
};

/** One spelling for categories and topics: "#Night Life" and "night_life" are the same. */
export function choiceSlug(value: unknown): string {
  return String(value ?? "").normalize("NFKC").trim().toLowerCase().replace(/^#+/, "").trim().replace(/[\s-]+/g, "_");
}

const unique = <T>(list: T[]) => [...new Set(list)];
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);
const slugs = (value: unknown) => unique(strings(value).map(choiceSlug).filter(Boolean));
const among = <T extends string>(allowed: readonly T[], value: unknown) => {
  const held = new Set(slugs(value));
  return allowed.filter((one) => held.has(one));
};
const switches = <K extends string>(keys: readonly K[], value: unknown) => {
  const held = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(keys.map((key) => [key, held[key] !== false])) as Record<K, boolean>;
};

/** The welcome card had its own words for the styles of the page. */
const WELCOME_STYLES = new Map([["groups", ["group"]], ["mixed", ["solo", "group"]]]);
export const pageStyles = (list: string[]) => unique(list.flatMap((style) => WELCOME_STYLES.get(style) ?? [style]));

/** "strict" is what the welcome card saved before; a value nobody knows is taken as the safest. */
export function safetyLevel(value: unknown): SafetyLevel {
  if (value === null || value === undefined) return "standard";
  return (SAFETY_LEVELS as readonly unknown[]).includes(value) ? (value as SafetyLevel) : "very_safe";
}

/** `muted_topics` also carries quiet hours ("quiet_start:22:00"). */
const isQuietHours = (entry: string) => entry.startsWith("quiet_");

export function parseCompassChoices(row: Record<string, unknown> | null | undefined): CompassChoices {
  if (!row) return DEFAULT_CHOICES;
  const mode = row.location_privacy_mode;
  return {
    preferredLanguages: among(CONTENT_LANGUAGES, row.preferred_languages).sort(
      (a, b) => slugs(row.preferred_languages).indexOf(a) - slugs(row.preferred_languages).indexOf(b)),
    safety: safetyLevel(row.safety_preference),
    storedLocationMode: mode === null || mode === undefined ? "city_only"
      : (LOCATION_PRIVACY_MODES as readonly unknown[]).includes(mode) ? (mode as LocationPrivacyMode) : "private",
    hiddenCategories: slugs(row.hidden_categories),
    mutedTopics: unique([...slugs(row.muted_hashtags), ...slugs(strings(row.muted_topics).filter((one) => !isQuietHours(one)))]),
    excludedBudgets: among(BUDGET_STYLES, row.exclude_budget_styles),
    avoid: among(AVOIDABLE, row.exclude_budget_styles),
    travelStyles: pageStyles(strings(row.travel_styles)),
    verifiedUsersOnly: row.min_trust_level !== null && row.min_trust_level !== undefined,
    publicMeetupsOnly: row.public_meetups_only === true,
    delayedPosting: row.delayed_post_default === true,
    buddyDiscoverable: row.rent_buddy_discoverable !== false,
    notices: switches(NOTICE_KINDS, row.notification_preferences),
    visibility: switches(VISIBILITY_CONTROLS, row.visibility_sub_controls),
  };
}

export const CHOICE_COLUMNS =
  "user_id, preferred_languages, safety_preference, location_privacy_mode, hidden_categories, muted_hashtags, muted_topics, exclude_budget_styles, travel_styles, min_trust_level, public_meetups_only, delayed_post_default, rent_buddy_discoverable, notification_preferences, visibility_sub_controls";

export type ChoicesRead = { ok: true; choices: CompassChoices } | { ok: false };

/** One person. Never throws. */
export async function readCompassChoices(db: SupabaseClient, userId: string): Promise<ChoicesRead> {
  try {
    const { data, error } = await db.from("compass_user_preferences").select(CHOICE_COLUMNS).eq("user_id", userId).maybeSingle();
    return error ? { ok: false } : { ok: true, choices: parseCompassChoices(data as Record<string, unknown> | null) };
  } catch {
    return { ok: false };
  }
}

const PEOPLE_PER_READ = 200;

/**
 * Many people, for lists of candidates. Every id asked for is in the answer.
 * Null when any part could not be read. Never throws.
 */
export async function readManyCompassChoices(db: SupabaseClient, userIds: Iterable<string>): Promise<Map<string, CompassChoices> | null> {
  const ids = [...new Set(userIds)].filter(Boolean);
  const answer = new Map<string, CompassChoices>(ids.map((id) => [id, DEFAULT_CHOICES]));
  try {
    for (let at = 0; at < ids.length; at += PEOPLE_PER_READ) {
      const { data, error } = await db.from("compass_user_preferences").select(CHOICE_COLUMNS).in("user_id", ids.slice(at, at + PEOPLE_PER_READ));
      if (error || !Array.isArray(data)) return null;
      for (const row of data as unknown as Record<string, unknown>[]) answer.set(String(row.user_id), parseCompassChoices(row));
    }
    return answer;
  } catch {
    return null;
  }
}

/** The ids, out of those asked, that left this one switched on. None when it could not be read. */
export async function whoAllows(db: SupabaseClient, userIds: Iterable<string>, allows: (choices: CompassChoices) => boolean, notRead?: () => void): Promise<Set<string>> {
  const read = await readManyCompassChoices(db, userIds); if (!read) notRead?.();
  return new Set(read ? [...read].filter(([, choices]) => allows(choices)).map(([id]) => id) : []);
}

/** How somebody travels, for ranking: what is on the profile and what was chosen on the page. The page shows this same list. */
export function travelStylesInUse(onProfile: unknown, choices: Pick<CompassChoices, "travelStyles">): string[] {
  return unique([...strings(onProfile), ...choices.travelStyles]);
}

/** Exact hidden is an approximate area on the map, but removes the entire place on Pulse. */
export const widerThanCity = (surface: "pulse" | "discovery", word: unknown) =>
  word === "neighborhood" || word === "venue_tagged" || (surface === "discovery" && word === "exact_hidden");

/** What the page shows as location privacy: the real setting, or a stricter one that was saved here before. "Trusted circle" shows people nearby nothing, also with a wider Discovery: of the page's three it is "City only". */
export function locationPrivacyInUse(
  row: { location_mode?: unknown; sharing_paused?: unknown; pulse_visibility?: unknown; discovery_visibility?: unknown } | null | undefined,
  stored: LocationPrivacyMode,
): LocationPrivacyMode {
  if (stored === "private" || row?.sharing_paused === true || row?.location_mode === "off") return "private";
  const mode = row?.location_mode ?? "city_only";
  const opened = widerThanCity("pulse", row?.pulse_visibility) || (mode !== "trusted_circle_live" && widerThanCity("discovery", row?.discovery_visibility));
  return opened || mode === "nearby" || mode === "live_during_activity" ? "full_sharing" : "city_only";
}

// ── What the server accepts ──────────────────────────────────────────────────

const slugList = (max: number, count: number) => z.array(z.string().max(max)).max(count)
  .transform((list) => unique(list.map(choiceSlug).filter(Boolean)));
const styleList = z.array(z.string().trim().min(1).max(60)).max(20).transform(pageStyles);
const switchesOf = <K extends string>(keys: readonly K[]) =>
  z.object(Object.fromEntries(keys.map((key) => [key, z.boolean().optional()])) as Record<K, z.ZodOptional<z.ZodBoolean>>).strict();
/** "any" was a chip on the page. Leaving out "any" budget means nothing, so it is taken and dropped. */
const budgets = z.array(z.enum([...BUDGET_STYLES, ...AVOIDABLE, "any"])).max(10);
const changeOf = <T extends z.ZodTypeAny>(list: T) => z.object({ add: list.optional(), remove: list.optional() }).strict();

export const compassPreferencesPatchSchema = z.object({
  interests:                z.array(z.string().max(60)).max(30).optional(),
  travel_styles:            styleList.optional(),
  preferred_languages:      z.array(z.enum(CONTENT_LANGUAGES)).max(CONTENT_LANGUAGES.length).optional(),
  hidden_categories:        slugList(80, 50).optional(),
  muted_hashtags:           slugList(120, 200).optional(),
  exclude_budget_styles:    budgets.optional(),
  avoid_styles:             z.array(z.enum(AVOIDABLE)).max(AVOIDABLE.length).optional(),
  category_weights:         z.record(z.string(), z.number().min(0).max(10)).optional(),
  /** Only the switches that are sent change. */
  notification_preferences: switchesOf(NOTICE_KINDS).optional(),
  visibility_sub_controls:  switchesOf(VISIBILITY_CONTROLS).optional(),
  boost_visibility_enabled: z.boolean().optional(),
  location_privacy_mode:    z.enum(LOCATION_PRIVACY_MODES).optional(),
  delayed_post_default:     z.boolean().optional(),
  safety_preference:        z.enum([...SAFETY_LEVELS, "strict"]).transform((level) => (level === "strict" ? "very_safe" as const : level)).optional(),
  rent_buddy_discoverable:  z.boolean().optional(),
  verified_users_only:      z.boolean().optional(),
  public_meetups_only:      z.boolean().optional(),
  /** One tap changes one entry, whatever another phone saved meanwhile. A whole list above replaces the list. */
  list_changes: z.object({
    interests:             changeOf(z.array(z.string().max(60)).max(30)).optional(),
    travel_styles:         changeOf(styleList).optional(),
    preferred_languages:   changeOf(z.array(z.enum(CONTENT_LANGUAGES))).optional(),
    hidden_categories:     changeOf(slugList(80, 50)).optional(),
    muted_hashtags:        changeOf(slugList(120, 200)).optional(),
    exclude_budget_styles: changeOf(budgets).optional(),
    avoid_styles:          changeOf(z.array(z.enum(AVOIDABLE))).optional(),
  }).strict().optional(),
});
export type CompassPreferencesPatch = z.infer<typeof compassPreferencesPatchSchema>;
