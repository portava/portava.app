/**
 * CompassNoticeProducer: the five personal notices of the Compass Preferences
 * page: a pick, travelers nearby, a trending spot, a buddy, an event.
 *
 * It only finds something worth telling. Storing, pushing, quiet hours and the
 * record are the existing pipeline's (NotificationService, NotificationRouter,
 * CompassNotificationEngine), and the ranking is the feed's (CompassPipeline).
 *
 * The limits: one notice of a kind and two in all in any 24 hours, four hours
 * apart, in the daytime of the person, and never the same item twice. Anything
 * about consent, privacy or the limits that cannot be read means no notice.
 *
 * Two server processes can look at one person at the same moment. The id of a
 * notice is made from the id of the person's previous one, so both make the
 * same id and the primary key lets one of them through.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { choiceSlug, NOTICE_KINDS, whoAllows, type CompassChoices, type NoticeKind } from "../lib/compassChoices.js";
import { noticeEventType, readNoticePermission } from "../lib/compassNoticeSwitches.js";
import { eligibleListPlaces, parseDestination, trendingByLocation } from "../lib/discoveryTrendExplanation.js";
import { resolveGateAccountRestriction } from "../lib/accountStateGate.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { localHourFor } from "../lib/localTime.js";
import { logger as rootLogger } from "../lib/logger.js";
import { freshnessBucket, listMapTravelers } from "../lib/mapTravelers.js";
import { keepRecommendations, placeSubmitters, recommendedEvent, type Recommended } from "../lib/recommendationChoices.js";
import { derivedUuid } from "../services/memory/memoryIdentity.js";
import { noticeAudienceAllowed } from "../services/notifications/noticeAudience.js";
import { NotificationPreferenceService } from "../services/notifications/NotificationPreferenceService.js";
import { NotificationRouter } from "../services/notifications/NotificationRouter.js";
import { NotificationService } from "../services/notifications/NotificationService.js";
import { buildCompassContext, defaultSignals } from "./CompassContextEngine.js";
import { eventsStillOpenTo } from "./CompassEventAccess.js"; import { withoutLimited } from "../lib/buddyOfferAudience.js";
import { hydrateCompassItems } from "./CompassItemHydrator.js";
import { runPipeline } from "./CompassPipeline.js";
import { getCompassProfile } from "./CompassProfileService.js";
import { scoreItem } from "./CompassScoringEngine.js";
import { isEnabled } from "./flags.js";
import type { CompassItem, CompassProfile } from "./types.js";

const logger = rootLogger.child({ service: "CompassNoticeProducer" });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const NOTICES_A_DAY = 2;
export const HOURS_BETWEEN = 4;
/** Local hours in which a suggestion may arrive, whatever quiet hours say. */
export const FIRST_HOUR = 9, LAST_HOUR = 21;
/** Fewer than this could point at one person. */
export const FEWEST_TRAVELERS = 2;
const NEARBY_KM = 25;
const NEARBY_AGAIN_MS = 7 * DAY;
const EVENT_LEAD_MS = 2 * HOUR;
const BUDDY_DAYS = 7;

/** Every notice of this producer; the limits are counted on it. */
export const NOTICE_SOURCE = "compass_notice";

const ADULT = new Set(["escort", "adult", "dating", "romantic", "sexual"]);

/** "event" and "events" are one word here. */
const word = (value: unknown) => choiceSlug(value).replace(/s$/, "");

/** What is left of these for this person: the same rules as for every list that recommends. */
const fitting = <T>(s: Pick<Seeker, "db" | "userId" | "choices">, found: T[], about: (one: T) => Recommended) =>
  keepRecommendations(s.db, s.userId, found, about, { choices: s.choices });

interface Found { key: string; params: Record<string, string>; actorId?: string }
interface Told { id: string; event_type: string; source_id: string; created_at: string }

interface Seeker {
  db: SupabaseClient;
  userId: string;
  now: Date;
  choices: CompassChoices;
  settings: { show_buddy_recommendations: boolean; show_people_recommendations: boolean };
  profile: CompassProfile;
  city: string | null;
  position: { lat: number; lng: number } | null;
  /** Was this told, ever or within a time? */
  told: (key: string, withinMs?: number) => boolean;
  interests: () => Promise<string[]>;
  ranked: () => Promise<CompassItem[]>;
}

/** A read that a decision about somebody rests on. */
class Unreadable extends Error {}
async function rows<T>(read: PromiseLike<{ data: unknown; error: unknown }>, what: string): Promise<T[]> {
  const { data, error } = await read;
  if (error || !Array.isArray(data)) throw new Unreadable(what);
  return data as T[];
}

const label = (interest: string) => interest.replace(/_/g, " ");

// ── The five kinds ───────────────────────────────────────────────────────────

const FIND: Record<NoticeKind, (s: Seeker) => Promise<Found | null>> = {
  /** The best place or gem of the city that Compass ranks for this person. */
  async new_recommendation(s) {
    if (!s.city) return null;
    // Without these the screen behind the notice does not open.
    const [places, gems] = await Promise.all([isEnabled(s.db, "COMPASS_FEED_ENABLED"), isFlagEnabled(s.db, "hidden_gems_enabled")]);
    const pick = (await s.ranked()).find((item) => item.title && item.authorId !== s.userId && !s.told(item.id) &&
      ((item.type === "place" && places) || (item.type === "hidden_gem" && gems)));
    if (!pick) return null;
    return { key: pick.id, params: { city: s.city, name: String(pick.title), id: pick.id.replace(/^(place|gem):/, ""), type: String(pick.type) } };
  },

  /** A number and an interest. Never who, and no place but the city. */
  async nearby_traveler(s) {
    if (!s.position || !s.settings.show_people_recommendations) return null;
    const key = `nearby:${choiceSlug(s.city)}`;
    if (s.told(key, NEARBY_AGAIN_MS)) return null;
    const mine = await fitting(s, (await s.interests()).filter((interest) => !ADULT.has(interest)), (interest) => ({ kind: "interest", labels: [interest] }));
    if (mine.length === 0) return null;
    const hidden = new Set([...s.profile.blockedUserIds, ...s.profile.blockerUserIds, ...s.profile.mutedUserIds]);
    const seen = await listMapTravelers(s.db, { viewerId: s.userId, ...s.position, radiusKm: NEARBY_KM, blockedSet: hidden });
    if (!seen) throw new Unreadable("travelers nearby");
    const around = (await fitting(s, seen, (one) => ({ kind: "user", authorId: one.id }))).map((one) => one.id);
    const willing = await whoAllows(s.db, around, (c) => c.visibility.show_in_nearby && c.storedLocationMode !== "private");
    if (willing.size < FEWEST_TRAVELERS) return null;
    const theirs = await rows<{ interests: unknown }>(s.db.from("profiles").select("id, interests").in("id", [...willing]).eq("is_private", false), "interests nearby");
    const counted = mine.map((interest) => ({ interest, count: theirs.filter((p) => Array.isArray(p.interests) && p.interests.map(choiceSlug).includes(interest)).length }));
    const best = counted.reduce((a, b) => (b.count > a.count ? b : a));
    return best.count < FEWEST_TRAVELERS ? null
      : { key, params: { count: String(best.count), interest: label(best.interest), ...(s.city ? { city: s.city } : {}) } };
  },

  /** What the Trending screen shows for the city, and only while that screen is on. */
  async trending_city(s) {
    const destination = parseDestination(s.city);
    if (!s.city || !destination || !(await isFlagEnabled(s.db, "discovery_trending_api_enabled")) || !(await isFlagEnabled(s.db, "discovery_trend_lists_enabled"))) return null;
    const trending = await trendingByLocation(s.db, s.userId, destination, s.now.getTime());
    if (!trending.ok) throw new Unreadable("trending spots");
    const fresh = trending.body.items.map((item) => item.placeId).filter((id) => !s.told(`trending:${id}`));
    const places = await eligibleListPlaces(s.db, s.userId, fresh);
    if (!places) throw new Unreadable("trending spots");
    const placeOf = (id: string) => places.get(id.replace(/^db\//, "").toLowerCase());
    const [spot] = await keepRecommendations(s.db, s.userId, fresh.filter(placeOf).map((id) => ({ id })),
      ({ id }) => ({ kind: "place", labels: [placeOf(id)?.category, placeOf(id)?.place_type] }), { choices: s.choices, authorsOf: (some) => placeSubmitters(s.db, some) });
    return spot ? { key: `trending:${spot.id}`, params: { city: s.city } } : null;
  },

  /** An approved buddy of the city with a free day this week, who wants to be found. */
  async buddy_available(s) {
    if (!s.city || !s.settings.show_buddy_recommendations || !(await isFlagEnabled(s.db, "rent_buddy_enabled"))) return null;
    const people = (await s.ranked()).filter((item) => item.type === "buddy" && item.id !== s.userId).map((item) => item.id);
    if (people.length === 0) return null;
    const listed = await rows<Record<string, any>>(s.db.from("rent_buddy_profiles")
      .select("id, user_id, categories, vibe_tags, verified, risk_hold, public_meetup_only, new_buddy_public_only, available_now, available_now_until")
      .in("user_id", people).eq("status", "active").eq("admin_status", "active"), "buddies");
    const publicOnly = s.choices.publicMeetupsOnly || s.choices.safety === "very_safe";
    const suited = (await fitting(s, listed, (b) => ({ kind: "buddy", authorId: b.user_id, labels: [b.categories, b.vibe_tags] }))).filter((b) => {
      const about = [...(b.categories ?? []), ...(b.vibe_tags ?? [])];
      return b.verified === true && !b.risk_hold && !s.told(`buddy:${b.id}`) && !about.some((one) => ADULT.has(choiceSlug(one))) &&
        (!publicOnly || b.public_meetup_only === true || b.new_buddy_public_only === true);
    });
    if (suited.length === 0) return null; const allowed = await withoutLimited(s.db, null, suited, (b) => b.user_id); if (!allowed) throw new Unreadable("the limits of buddies");
    const day = (ahead: number) => new Date(s.now.getTime() + ahead * DAY).toISOString().slice(0, 10);
    const free = new Set((await rows<{ buddy_id: string }>(s.db.from("rent_buddy_availability").select("buddy_id")
      .in("buddy_id", suited.map((b) => b.id)).eq("is_available", true).gte("date", day(0)).lt("date", day(BUDDY_DAYS)), "free days of buddies"))
      .map((r) => r.buddy_id));
    const freeNow = (b: Record<string, any>) => isAvailableNow(b, s.now.getTime());
    const wantToBeFound = await whoAllows(s.db, suited.map((b) => b.user_id), (c) => c.buddyDiscoverable);
    const inOrder = allowed.filter((b) => (free.has(b.id) || freeNow(b)) && wantToBeFound.has(b.user_id))
      .sort((a, b) => people.indexOf(a.user_id) - people.indexOf(b.user_id));
    for (const buddy of inOrder) {
      const account = await resolveGateAccountRestriction(s.db, buddy.user_id, s.now, "current");
      if (account.state !== "ok") throw new Unreadable("the account of a buddy");
      if (account.restriction.kind === "none" && account.accountStatus === "active") {
        return { key: `buddy:${buddy.id}`, params: { city: s.city, id: buddy.id }, actorId: buddy.user_id };
      }
    }
    return null;
  },

  /** A public event of the city that is open to this person, about one of their interests. */
  async event_match(s) {
    if (!s.city) return null;
    const mine = await s.interests();
    const order = (await s.ranked()).filter((item) => item.type === "event" && !s.told(`event:${item.id}`)).map((item) => item.id);
    if (mine.length === 0 || order.length === 0) return null;
    const stored = await rows<any>(s.db.from("events")
      .select("id, host_id, state, visibility, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max, category, tags, title, city, starts_at").in("id", order), "events");
    const matching = (await fitting(s, stored, recommendedEvent)).flatMap((event) => {
      const about = [event.category, ...(event.tags ?? [])];
      const interest = mine.find((one) => about.some((a) => word(a) === word(one))) ?? mine.find((one) => word(one) === "event");
      const fits = interest && event.visibility === "public" && event.state === "open" && event.host_id !== s.userId &&
        choiceSlug(event.city) === choiceSlug(s.city) && Date.parse(event.starts_at) > s.now.getTime() + EVENT_LEAD_MS;
      return fits ? [{ event, interest }] : [];
    });
    if (matching.length === 0) return null;
    const ids = matching.map((m) => m.event.id as string);
    const [open, hosts, answered] = await Promise.all([
      eventsStillOpenTo(s.db, matching.map((m) => m.event), s.userId),
      whoAllows(s.db, matching.map((m) => m.event.host_id), (c) => c.visibility.recommend_events),
      rows<{ event_id: string }>(s.db.from("event_rsvps").select("event_id").eq("user_id", s.userId).in("event_id", ids), "answers to events"),
    ]);
    if (!open) throw new Unreadable("which events are open");
    const openIds = new Set(open.map((e) => e.id)), known = new Set(answered.map((a) => a.event_id));
    const best = matching.filter((m) => openIds.has(m.event.id) && hosts.has(m.event.host_id) && !known.has(m.event.id))
      .sort((a, b) => order.indexOf(a.event.id) - order.indexOf(b.event.id))[0];
    return best ? { key: `event:${best.event.id}`, params: { city: s.city, id: best.event.id, interest: label(best.interest) }, actorId: best.event.host_id } : null;
  },
};

// ── One person ───────────────────────────────────────────────────────────────

/** The city the feed would use: a chosen one, or the one of the phone, each only with the person's consent. */
function cityInUse(row: Record<string, any> | null, useLocation: boolean, useChosen: boolean): string | null {
  if (!row) return null;
  const chosen = typeof row.manual_city === "string" ? row.manual_city.trim() : "";
  if (chosen || row.source === "manual_city") return useChosen ? chosen || null : null;
  const allowed = row.permission_status === "granted" || (!row.source && row.permission_status == null);
  return useLocation && allowed && (row.source || useChosen) ? row.city?.trim() || null : null;
}

export type NoticeOutcome = { sent: NoticeKind } | { sent: null; why: string };

/** Tell one person at most one thing. The caller has read the flags. */
export async function tellOnePerson(db: SupabaseClient, userId: string, now: Date = new Date()): Promise<NoticeOutcome> {
  const none = (why: string): NoticeOutcome => ({ sent: null, why });
  const permission = await readNoticePermission(db, userId);
  if (!permission.ok) return none(permission.why);
  const { choices } = permission;
  if (!NOTICE_KINDS.some((kind) => choices.notices[kind])) return none("off");

  const preferences = new NotificationPreferenceService(db);
  const [{ prefs, readFailed }, { categoryPrefs, readFailed: categoriesFailed }] = await Promise.all([
    preferences.getPreferencesResult(userId), preferences.getCategoryPreferencesResult(userId),
  ]);
  if (readFailed || categoriesFailed) return none("unreadable");
  const channels = preferences.filterChannels(["in_app", "push"], prefs, categoryPrefs.find((c) => c.category === "compass"), "normal", "compass");
  if (channels.length < 2) return none("notifications off or quiet hours");
  const hour = localHourFor(now, null, prefs.timezone);
  if (hour < FIRST_HOUR || hour >= LAST_HOUR) return none("night");

  const ledger = await db.from("notifications").select("id, event_type, source_id, created_at")
    .eq("user_id", userId).eq("source_type", NOTICE_SOURCE).order("created_at", { ascending: false }).limit(1000);
  if (ledger.error || !Array.isArray(ledger.data)) return none("unreadable");
  const before = ledger.data as Told[];
  const age = (one: Told) => now.getTime() - Date.parse(one.created_at);
  const today = before.filter((one) => age(one) < DAY);
  if (today.length >= NOTICES_A_DAY || (before[0] && age(before[0]) < HOURS_BETWEEN * HOUR)) return none("limit");
  const lastTold = (kind: NoticeKind) => before.findIndex((one) => one.event_type === noticeEventType(kind));
  // The kind that was silent longest goes first, so one kind does not crowd out the others.
  const due = NOTICE_KINDS.filter((kind) => choices.notices[kind] && !today.some((one) => one.event_type === noticeEventType(kind)))
    .sort((a, b) => (lastTold(b) < 0 ? Infinity : lastTold(b)) - (lastTold(a) < 0 ? Infinity : lastTold(a)) || 0);
  if (due.length === 0) return none("limit");

  let profile: CompassProfile;
  const [settingsRead, place] = await Promise.all([
    db.from("compass_settings").select("use_location, use_chosen_city, use_history, show_buddy_recommendations, show_people_recommendations").eq("user_id", userId).maybeSingle(),
    db.from("user_location_state").select("city, source, permission_status, manual_city, lat, lng, last_known_at").eq("user_id", userId).maybeSingle(),
  ]);
  if (settingsRead.error || place.error) return none("unreadable");
  const on = (key: string) => (settingsRead.data as Record<string, unknown> | null)?.[key] !== false;
  const at = place.data as Record<string, any> | null;
  const city = cityInUse(at, on("use_location"), on("use_chosen_city"));
  try {
    if (!(await noticeAudienceAllowed(db, { userId }, {}))) return none("account");
    // Fresh: a cached profile can miss a block made a minute ago.
    profile = { ...await getCompassProfile(db, userId, true), currentCity: city };
  } catch {
    return none("unreadable");
  }
  if (!on("use_history")) profile = { ...profile, categoryWeights: null };
  if (profile.safeReturnActive) return none("safe return");

  const located = on("use_location") && at?.permission_status === "granted" && typeof at.lat === "number" && typeof at.lng === "number" &&
    freshnessBucket(at.last_known_at ?? null, now.getTime()) !== null;
  let interests: Promise<string[]> | null = null, ranked: Promise<CompassItem[]> | null = null;
  const seeker: Seeker = {
    db, userId, now, choices, profile, city,
    settings: { show_buddy_recommendations: on("show_buddy_recommendations"), show_people_recommendations: on("show_people_recommendations") },
    position: located ? { lat: at!.lat, lng: at!.lng } : null,
    told: (key, withinMs = Infinity) => before.some((one) => one.source_id === key && age(one) < withinMs),
    interests: () => interests ??= readInterests(db, userId),
    ranked: () => ranked ??= rankForPerson(db, profile, hour),
  };

  for (const kind of due) {
    let found: Found | null;
    try { found = await FIND[kind](seeker); }
    catch (err) {
      logger.warn({ kind, err: err instanceof Unreadable ? err.message : err }, "Compass notice: could not be established, so nothing is said");
      continue;
    }
    if (!found) continue;
    const { row, refusal } = await new NotificationService(db).createDetailed({
      idempotentId: derivedUuid("compass_notice", `${userId}:${before[0]?.id ?? "first"}`),
      userId, eventType: noticeEventType(kind), params: found.params, sourceType: NOTICE_SOURCE, sourceId: found.key,
      ...(found.actorId ? { actorId: found.actorId } : {}),
    });
    if (!row) return none(refusal ?? "not stored"); // switched off meanwhile, or another process told this person first
    await new NotificationRouter(db).route(row);
    return { sent: kind };
  }
  return none("nothing to tell");
}

/** Chosen in Compass, or shown on the profile. */
async function readInterests(db: SupabaseClient, userId: string): Promise<string[]> {
  const [chosen, shown] = await Promise.all([
    db.from("compass_user_preferences").select("interests").eq("user_id", userId).maybeSingle(),
    db.from("profiles").select("interests").eq("id", userId).maybeSingle(),
  ]);
  if (chosen.error || shown.error) throw new Unreadable("interests");
  const lists = [chosen.data, shown.data].flatMap((row) => ((row as { interests?: unknown } | null)?.interests as string[] | null) ?? []);
  return [...new Set(lists.map(choiceSlug).filter(Boolean))];
}

/** The feed's own candidates, gates and order. Nobody is shown this list, so no score is logged. */
async function rankForPerson(db: SupabaseClient, profile: CompassProfile, hour: number): Promise<CompassItem[]> {
  const ignored = new Set(profile.ignoredItemIds);
  const items = (await hydrateCompassItems(db, profile)).filter((item) => item.type !== "post" && !ignored.has(item.id)); // the pipeline leaves out what the choices refuse
  const context = buildCompassContext(profile, defaultSignals(profile, hour));
  const { results } = await runPipeline(items, profile, context, db, { scoreItem: (item, who, about) => scoreItem(item, who, about, null) });
  return results.map((result) => result.item);
}

import { isAvailableNow } from "../lib/buddyAvailableNow.js";
