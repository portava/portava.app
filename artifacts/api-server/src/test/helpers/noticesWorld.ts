/** The world of the notice tests. */
import { COMPASS_NOTICES_FLAG } from "../../lib/compassNoticeSwitches.js";
import { TREND_STATE_MODEL_VERSION_V2 } from "../../lib/discoveryTrendState.js";
import { makeNoticesDb, type NoticesDb, type Row } from "./noticesDb.js";

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ME = id(1), ANA = id(2), BEN = id(3), CLEO = id(4), HOST = id(5), GUIDE = id(6);
export const LISTING = id(60), EVENT = id(50), PLACE = id(40), GEM = id(41), SPOT = id(42);
export const HOUR = 3_600_000, DAY = 24 * HOUR;
export const at = (ms: number) => new Date(Date.now() + ms).toISOString();

/** A zone in which it is noon now, or another hour. "Etc/GMT-3" is three hours AHEAD of UTC. */
export function zoneAtHour(hour: number): string {
  const ahead = ((hour - new Date().getUTCHours() + 36) % 24) - 12;
  return ahead === 0 ? "Etc/GMT" : `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
}

/** Somebody in Lisbon at noon, with one thing of each kind worth telling. Every flag is on. */
export function lisbon(me: string = ME): NoticesDb {
  const person = (user: string, more: Row = {}) => ({
    id: user, handle: `h${user.slice(-2)}`, name: "Secret Name", display_name: "Secret Name", account_status: "active", is_private: false, verified: true,
    interests: [], travel_styles: [], spoken_languages: [], show_profile_picture_publicly: true, open_to_meet: true, created_at: at(-400 * DAY), ...more,
  });
  const near = (user: string) => ({ user_id: user, lat: 38.7101, lng: -9.1402, city: "Lisbon", country: "Portugal", last_known_at: at(-5 * 60_000), source: "gps", permission_status: "granted" });
  const spot = (place: string, name: string) => ({ id: place, name, city: "Lisbon", category: "food", place_type: null, status: "active", rating: 4.5, submitted_by: null, created_at: at(-30 * DAY), lat: 38.7067, lng: -9.1459, canonical_location_id: null, osm_id: null });
  return makeNoticesDb({
    feature_flags: [COMPASS_NOTICES_FLAG, "COMPASS_ENABLED", "COMPASS_FEED_ENABLED", "hidden_gems_enabled", "rent_buddy_enabled", "discovery_trending_api_enabled", "discovery_trend_lists_enabled", "push_notifications_enabled", "events_trust_gates_enabled"]
      .map((flag) => ({ flag, enabled: true })),
    notification_devices: [{ user_id: me, push_token: "ExponentPushToken[me]" }],
    notification_preferences: [{ user_id: me, timezone: zoneAtHour(12), quiet_hours_enabled: false }],
    profiles: [person(me), person(ANA, { interests: ["food"] }), person(BEN, { interests: ["Food", "music"] }), person(CLEO, { interests: ["food"] }), person(HOST), person(GUIDE)],
    compass_user_preferences: [{ user_id: me, interests: ["food"], updated_at: at(-DAY) }],
    user_location_state: [near(me), near(ANA), near(BEN), near(CLEO)],
    discovery_places: [spot(PLACE, "Time Out Market"), spot(SPOT, "Alfama Corner")],
    place_momentum: [{ place_id: `db/${SPOT}`, source_surface: "discovery", computed_at: at(-60_000), city: "lisbon", trend_state: "trending", model_version: TREND_STATE_MODEL_VERSION_V2, feature_version: "f",
      recent_unique_travelers: 500, window_unique_travelers: 900, velocity: 2, driver: null, lifecycle_state: null, cell_key: null, window_ms: { prior_ms: DAY } }],
    rent_buddy_profiles: [{ id: LISTING, user_id: GUIDE, city: "Lisbon", status: "active", admin_status: "active", verified: true, verified_at: at(-DAY), risk_hold: false, categories: ["food"], vibe_tags: [],
      public_meetup_only: false, new_buddy_public_only: false, available_now: false, available_now_until: null, profiles: { id: GUIDE, created_at: at(-400 * DAY) } }],
    rent_buddy_availability: [{ buddy_id: LISTING, date: at(DAY).slice(0, 10), is_available: true }],
    events: [{ id: EVENT, host_id: HOST, title: "Secret Supper", category: "food", tags: [], city: "Lisbon", state: "open", visibility: "public", starts_at: at(3 * DAY), ends_at: null, max_attendees: null, going_count: 0,
      circle_id: null, trip_id: null, verified_only: false, trust_score_min: null, age_min: null, age_max: null, show_exact_location: false }],
  });
}
