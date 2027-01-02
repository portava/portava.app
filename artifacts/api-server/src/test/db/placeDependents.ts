/**
 * What keeps a place on the shared list when the post that added it goes. Two rules
 * answer "may this place be deleted?": the server's (lib/places/postPlace) and the
 * clean-up's (sql/audits/shared-place-privacy-*.sql, built_on). Both are held to this list.
 *
 * Foreign keys to `places` are covered completely (KEEPING_KEYS, KEYS_THAT_GO_WITH_IT).
 * A table that only copies a place's id is here when people would lose something of
 * theirs; the rest (trip stages, stories, memories, chat cards) keeps its own name or
 * position, or says that the place is no longer available.
 */
import { randomUUID } from "node:crypto";
import { lit } from "./postgrestSqlBridge.js";

export interface Around { placeId: string; author: string; somebodyElse: string; tripId: string }

const moment = (a: Around, owner: string, anchor: string, value: string, tripId = "NULL") =>
  `INSERT INTO public.shared_moments(owner_id, title, ${anchor}, trip_id) VALUES (${lit(owner)}, 'synthetic', ${value}, ${tripId})`;
const day = (a: Around) => `INSERT INTO public.place_days(place_id, local_date, timezone) VALUES (${lit(a.placeId)}, '2001-01-01', 'UTC')`;
const theDay = (a: Around) => `(SELECT id FROM public.place_days WHERE place_id = ${lit(a.placeId)} AND local_date = '2001-01-01')`;
const observation = (a: Around, actor: string) =>
  `INSERT INTO public.intel_observations(subject_kind, subject_id, claim_type, value, source_class, capture_surface, observed_at, idempotency_key, actor_id)
   VALUES ('experience', ${lit(a.placeId)}, 'crowd', '{}'::jsonb, 'firsthand_unverified', 'quick_signal', now(), ${lit(randomUUID())}, ${lit(actor)})`;

const reservationRoute = (a: Around) => `WITH r AS (INSERT INTO public.trip_reservations(trip_id, user_id, type, title) VALUES (${lit(a.tripId)}, ${lit(a.somebodyElse)}, 'transport', 'synthetic') RETURNING id, user_id)
   INSERT INTO public.trip_reservation_calendar_reviews(reservation, owner_id, revision, mode, origin, destination) SELECT id, user_id, 1, 'timed', ${lit(a.placeId)}, ${lit(a.placeId)} FROM r`;

/** Each of these keeps a place on the list: [what it is, the SQL that makes it so]. */
export const KEEPS_A_PLACE: ReadonlyArray<[what: string, sql: (around: Around) => string]> = [
  ["a search provider lists it", (a) => `INSERT INTO public.external_place_references(place_id, provider, provider_place_id) VALUES (${lit(a.placeId)}, 'fsq', ${lit(randomUUID())})`],
  ["a moderator is withholding it", (a) => `UPDATE public.places SET moderation_status = 'withheld' WHERE id = ${lit(a.placeId)}`],
  ["another place was merged into it", (a) => `INSERT INTO public.places(name, normalized_name, merged_into_place_id) VALUES ('Old Kiosk', 'old kiosk', ${lit(a.placeId)})`],
  ["Discovery's own list carries it", (a) => `INSERT INTO public.discovery_places(name, place_type, canonical_location_id) VALUES ('Synthetic Kiosk', 'cafe', ${lit(a.placeId)})`],
  ["somebody else reviewed it", (a) => `INSERT INTO public.reviews(reviewer_id, entity_type, entity_id, rating) VALUES (${lit(a.somebodyElse)}, 'place', ${lit(a.placeId)}, 5)`],
  ["somebody else saved it", (a) => `INSERT INTO public.wishlist_places(user_id, place_id, place_data) VALUES (${lit(a.somebodyElse)}, ${lit(`db/${a.placeId}`)}, '{}'::jsonb)`],
  ["somebody else planned it", (a) => `INSERT INTO public.trip_plan_items(trip_id, title, place_id, creator_id) VALUES (${lit(a.tripId)}, 'synthetic', ${lit(a.placeId)}, ${lit(a.somebodyElse)})`],
  ["somebody else voted on it", (a) => `INSERT INTO public.place_votes(user_id, entity_type, entity_id, vote) VALUES (${lit(a.somebodyElse)}, 'place', ${lit(a.placeId)}, 'worth_it')`],
  ["it is a stop of a Trail", (a) => `WITH t AS (INSERT INTO public.trails(slug, title) VALUES (${lit(randomUUID())}, 'synthetic') RETURNING id)
   INSERT INTO public.content_trails(trail_id, source_type, source_id, relationship, contributor_id) SELECT id, 'place', ${lit(a.placeId)}, 'primary', ${lit(a.author)} FROM t`],
  ["the author's own hidden gem is there, and everybody sees that gem", (a) => `INSERT INTO public.hidden_gems(name, category, city, canonical_place_id, submitted_by) VALUES ('Synthetic gem', 'other', 'Testhaven', ${lit(a.placeId)}, ${lit(a.author)})`],
  ["somebody else's moment on a trip is there", (a) => moment(a, a.somebodyElse, "place_id", lit(a.placeId), lit(a.tripId))],
  ["somebody else asked to be shown it", (a) => `INSERT INTO public.media_view_requests(requester_id, subject_id, claim_family, question) VALUES (${lit(a.somebodyElse)}, ${lit(a.placeId)}, 'crowd', 'synthetic')`],
  ["its visit terms were reviewed", (a) => `INSERT INTO public.discovery_menu_visits(kind, object_id, place_id, object_version, place_version, revision, terms) VALUES ('place', ${lit(a.placeId)}, ${lit(a.placeId)}, now(), now(), 1, '{}'::jsonb)`],
  ["an event there has reviewed terms", (a) => `WITH e AS (INSERT INTO public.events(title) VALUES ('synthetic') RETURNING id)
   INSERT INTO public.event_menu_source_terms(event_id, event_updated_at, place_id, revision, observed_s, until_s, safety, categories, requirements, quality_bp, exposures, successes, trend_bp, receipt)
   SELECT id, now(), ${lit(a.placeId)}, 1, 1, 2, 'PASS', '{}', '{}', 0, 0, 0, 0, 'synthetic' FROM e`],
  ["somebody else plans an outing from there", (a) => `INSERT INTO public.event_menu_contexts(id, session_id, device_session, viewer, surface, city, origin, starts_s, ends_s, observed_s, until_s, budget_minor, currency, party, menu_size, interests, requirements, seen_ids, hidden_ids)
   VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ${lit(a.somebodyElse)}, 'pulse', 'Testhaven', ${lit(a.placeId)}, 1, 2, 1, 2, 0, 'XTS', 1, 1, '{}'::jsonb, '{}', '{}', '{}')`],
  // The database refuses to delete a place under these, whoever made them.
  ["a reservation starts or ends there", reservationRoute],
  ["there is a recap of a day there", (a) => `${day(a)}; INSERT INTO public.live_place_recaps(place_id, place_day_id) VALUES (${lit(a.placeId)}, ${theDay(a)})`],
  ["the author's own moment is there", (a) => moment(a, a.author, "place_id", lit(a.placeId))],
  ["the author's own moment is on a day there", (a) => `${day(a)}; ${moment(a, a.author, "place_day_id", theDay(a))}`],
  ["the author observed something there", (a) => observation(a, a.author)],
  ["a pattern was drawn from what was observed there", (a) => `INSERT INTO public.intel_historical_patterns(subject_id, claim_family, pattern_kind, time_band, value_json, cohort_size, distinct_dates, distinct_contributors)
   VALUES (${lit(a.placeId)}, 'crowd', 'typical_crowd_by_weekday_hour', 'evening', '{}'::jsonb, 15, 4, 15)`],
];

/**
 * A venue's bulletin (4241) keeps a place from the clean-up, which an operator runs.
 * The server's own role may not read these two tables, so its rule cannot see them:
 * a gap, named in docs/ops/shared-place-privacy-cleanup.md.
 */
export const ONLY_THE_CLEANUP_SEES: typeof KEEPS_A_PLACE = [
  ["the venue has a bulletin", (a) => `INSERT INTO public.roam_bulletin_versions(venue, revision, terms, published_at) VALUES (${lit(a.placeId)}, 1, '{}'::jsonb, now())`],
  ["somebody runs the venue's bulletin", (a) => `INSERT INTO public.roam_bulletin_owners(venue, principal, city, expires_at) VALUES (${lit(a.placeId)}, ${lit(a.somebodyElse)}, 'Testhaven', now() + interval '1 day')`],
];
export const KEYS_THE_SERVER_CANNOT_SEE = ["roam_bulletin_owners.venue", "roam_bulletin_versions.venue"];

/** Foreign keys to `places` that keep one: the tables above that have such a key. */
export const KEEPING_KEYS = [
  "discovery_menu_visits.place_id", "event_menu_contexts.origin", "event_menu_source_terms.place_id",
  "trip_reservation_calendar_reviews.destination", "trip_reservation_calendar_reviews.origin",
  "discovery_places.canonical_location_id", "external_place_references.place_id", "intel_historical_patterns.subject_id", "intel_observations.subject_id",
  "live_place_recaps.place_id", "media_view_requests.subject_id", "places.merged_into_place_id", "shared_moments.place_id",
];

/** Foreign keys that do not: rows the server derives from the place, and links that are cleared when it goes. */
export const KEYS_THAT_GO_WITH_IT = [
  "event_menu_route_terms.place_id", "generated_visuals.canonical_place_id", "intel_claims.subject_id", "intel_mission_candidates.subject_id", "intel_state_snapshots.subject_id",
  "media_dedup_groups.canonical_place_id", "place_ai_summaries.place_id", "place_best_of.place_id", "place_cache_invalidation_queue.place_id",
  "place_coverage_buckets.canonical_place_id", "place_days.place_id", "place_living_cache.place_id", "place_mismatch_reports.reported_place_id",
  "place_top_contributors.place_id", "post_media.canonical_place_id", "posts.canonical_place_id",
];

/** Empty the list between two tests, together with whatever would stop that. */
export const DELETE_ALL_PLACES = `BEGIN; SET LOCAL portava.erasure_in_progress = 'on';
  DELETE FROM public.trip_reservation_calendar_reviews; DELETE FROM public.live_place_recaps; DELETE FROM public.shared_moments; DELETE FROM public.places; COMMIT`;
