/**
 * postPlace — a post's part in the shared `places` list: what it may add, what it
 * may only be matched to, and what it takes with it when it goes.
 *
 * WHO SEES THAT LIST: everybody. GET /discovery reads `places` by city and serves
 * name and exact point without a sign-in; the canonical place routes serve single
 * rows. `external_place_references` belongs to it: its `post:<id>` keys say which
 * post was at which place, and its read policy (`epr_read`) is as open as
 * `places_read`, whatever the client roles happen to be granted today.
 *
 * THE RULE, decided here and nowhere else:
 *
 *   LIST       A post adds its place, and is named on it, only while everybody
 *              may see the post AND its place (`mayListPlace`).
 *   MATCH      Any other post may be matched to a place that exists already. The
 *              match is `posts.canonical_place_id` on the post itself: no row in
 *              either shared table says that the post was there.
 *   TAKE AWAY  When a post stops being one everybody may see with its place, its
 *              reference goes, and the place goes too if nothing else stands
 *              behind it (`syncPostPlace`, `withdrawPostPlace`). A post that is no
 *              longer there cannot ask for that: `sweepGonePosts` does.
 *
 * The post is READ HERE, at the moment of writing. Callers pass an id and never a
 * row: the row a route still holds can be older than the decision it would make.
 */
import { filterCurrentPostAuthors } from "../postAuthorAudience.js";
import { postPlaceWithheld } from "../postSchemas.js"; import { placeWordOf, wordHidesVenue } from "../postPlaceWord.js"; import { withPlaceWords } from "../postPlaceWordRead.js";
import { searchKey } from "../canonicalLocations.js";
import { namesNoPlace } from "../phonePosition.js";
import { isFlagEnabled } from "../featureFlags.js";
import { isTableAbsentError } from "../tableAbsence.js";
import { logger as rootLogger } from "../logger.js";
import { isEligiblePlaceDayPost } from "./placeDays.js";
import { attachReference, resolveExternalPlace, type ExternalPlaceRecord } from "./placeResolve.js";

const logger = rootLogger.child({ lib: "postPlace" });

/** A viewer who is nobody: follows no one, is a member of nothing. */
const ANYBODY = "00000000-0000-0000-0000-000000000000";

const POST_COLUMNS =
  "id, author_id, visibility, status, post_status, publish_at, published_at, deleted_at, created_at, " +
  "geo_restriction, age_restriction_enabled, location_privacy_mode, location_source, " +
  "location_name, location_city, location_country, location_lat, location_lng, user_gps_lat, user_gps_lng, canonical_place_id";

export interface PostPlaceRow {
  id: string;
  author_id: string | null;
  visibility: string | null;
  status: string | null;
  post_status: string | null;
  publish_at: string | null;
  published_at: string | null;
  deleted_at: string | null;
  created_at: string | null;
  geo_restriction: string | null;
  age_restriction_enabled: boolean | null;
  location_privacy_mode: string | null;
  location_source: string | null;
  location_name: string | null;
  location_city: string | null;
  location_country: string | null;
  location_lat: number | null;
  location_lng: number | null;
  /** The phone's fix when it was posted. Private: read here to compare, never handed on. */
  user_gps_lat: number | null;
  user_gps_lng: number | null;
  canonical_place_id: string | null;
}

export interface PostPlace {
  placeId: string;
  /** The post stands behind the place on the shared list; false: it was only matched to it. */
  listed: boolean;
  /** The post as it was read for this decision. */
  post: PostPlaceRow;
}

// ── May this post put its place on the list? ──────────────────────────────────

/**
 * Does the post put its place in front of everybody? Pure.
 *
 * A "publish after I leave" post does, from its release on (owner's decision,
 * 2026-12-24). The POST names its place for 24 hours and then only the city (lead
 * ruling D-26f); the place it added stays on the list, which names no post and no
 * author. So its end of disclosure is not asked here, only its release.
 * An unknown location mode is withheld by `postPlaceWithheld`, and so not listed.
 */
export function showsPlaceToEverybody(post: PostPlaceRow, nowMs: number = Date.now()): boolean {
  return isEligiblePlaceDayPost(post, nowMs) // public, active, published, and past any publish time
    && post.deleted_at == null
    && !post.geo_restriction && post.age_restriction_enabled !== true // "everybody" has no country and no age
    && !wordHidesVenue(placeWordOf(post)) && (releasedAfterLeaving(post) || !postPlaceWithheld(post)); // the word: what the author's settings allow (lib/postPlaceWord)
}

const releasedAfterLeaving = (post: PostPlaceRow) => post.location_privacy_mode === "delayed_until_exit" && post.post_status === "published";

/**
 * Is what the post tags a venue? Pure. Not the phone's own position, and not the
 * town: "Use my current location" tags the TOWN'S NAME with the PHONE'S POINT, and
 * the list must not say more than the post itself shows.
 */
export function tagsAVenue(post: Pick<PostPlaceRow, "location_name" | "location_city" | "location_country" | "location_source" | "location_lat" | "location_lng" | "user_gps_lat" | "user_gps_lng">): boolean {
  if (tagsThePhone(post) || namesNoPlace(post.location_name)) return false;
  const name = (post.location_name ?? "").split(",")[0]!;
  return !sameName(name, post.location_city) && !sameName(name, post.location_country);
}

/**
 * Is the tagged point the phone's own fix? The source 'gps' alone does not say so:
 * "Add your view" tags the VENUE'S point and sends the fix beside it, to vouch for
 * the visit. Without a fix to compare with, 'gps' is taken at its word. 0.00001
 * degrees is about a metre.
 */
function tagsThePhone(post: Pick<PostPlaceRow, "location_source" | "location_lat" | "location_lng" | "user_gps_lat" | "user_gps_lng">): boolean {
  if (post.location_source !== "gps") return false;
  const same = (tagged: number | null, fix: number | null) => tagged == null || fix == null || Math.abs(Number(tagged) - Number(fix)) <= 0.00001;
  return same(post.location_lat, post.user_gps_lat) && same(post.location_lng, post.user_gps_lng);
}

function sameName(a: string, b: string | null): boolean {
  if (!b) return false;
  const [ka, kb] = [searchKey(a), searchKey(b)];
  return ka || kb ? ka === kb : a.trim() === b.trim(); // a name in a script searchKey does not fold leaves no key
}

/**
 * May this post list its place now? Everything `showsPlaceToEverybody` asks, plus
 * the author: a private or restricted account's public post is not one everybody
 * may see. Throws when the author cannot be read: that is no answer, and must
 * neither add a place nor take one away.
 */
export async function mayListPlace(db: any, post: PostPlaceRow, nowMs: number = Date.now()): Promise<boolean> {
  if (!showsPlaceToEverybody(post, nowMs) || !tagsAVenue(post) || !post.author_id) return false;
  return (await filterCurrentPostAuthors(db, ANYBODY, [{ author_id: post.author_id }], { throwOnUnavailable: true })).length === 1;
}

// ── Reading and writing ───────────────────────────────────────────────────────

/** `{ error }` is not an exception: turn it into one, so no failed step reads as an empty answer. */
function must<T>(what: string, result: { data?: T; error?: unknown } | null | undefined): T {
  if (!result || result.error) throw new Error(`${what}: ${(result?.error as { message?: string } | null)?.message ?? "no answer"}`);
  return result.data as T;
}

async function readPost(db: any, postId: string): Promise<PostPlaceRow | null> {
  const row = must<PostPlaceRow | null>("post read", await db.from("posts").select(POST_COLUMNS).eq("id", postId).maybeSingle());
  return row && row.id === postId ? (await withPlaceWords(db, [row], null, { orThrow: true }))[0]! : null;
}

/**
 * Three tries, a moment apart. Every step here can be repeated, and most calls come
 * from a route whose own work is done: nobody would ask again, and an exact point
 * would stay on the list because of one lost answer.
 */
async function persistently<T>(work: () => Promise<T>): Promise<T> {
  for (const pause of [150, 600]) {
    try { return await work(); } catch { await new Promise((resolve) => setTimeout(resolve, pause)); }
  }
  return work();
}

const isGone = (post: PostPlaceRow) => post.deleted_at != null || post.status === "deleted";
const referenceKey = (postId: string) => `post:${postId}`;

/** The place this post is matched to, added when `listed` and none matches; null when there is none. */
async function findOrAdd(db: any, post: PostPlaceRow, listed: boolean): Promise<string | null> {
  if (!post.location_name || post.location_lat == null || post.location_lng == null) return post.canonical_place_id;
  const record: ExternalPlaceRecord = {
    provider: "user",
    providerPlaceId: referenceKey(post.id),
    name: post.location_name,
    latitude: Number(post.location_lat),
    longitude: Number(post.location_lng),
    city: post.location_city,
    countryCode: post.location_country,
  };
  if (!post.canonical_place_id) return (await resolveExternalPlace(db, record, { matchOnly: !listed }))?.placeId ?? null;
  // Matched while it could not list anything; now it can, and stands behind the same place.
  if (listed && (await isFlagEnabled(db, "external_places_enabled")) && !(await attachReference(db, record, post.canonical_place_id))) throw new Error("reference write: not written");
  return post.canonical_place_id;
}

/**
 * Match a post to its place, adding the place if this post may. Used when a post
 * is created and by the backfill; the caller links the result to the post.
 * Never throws: null means "no place", including when something could not be read.
 */
export async function resolvePostPlace(db: any, postId: string): Promise<PostPlace | null> {
  try {
    return await persistently(() => placeOf(db, postId));
  } catch (err) {
    logger.warn({ err, postId }, "post place could not be resolved (non-fatal)");
    return null;
  }
}

async function placeOf(db: any, postId: string): Promise<PostPlace | null> {
  const post = await readPost(db, postId);
  if (!post || isGone(post)) return null;
  const listed = await mayListPlace(db, post);
  const placeId = await findOrAdd(db, post, listed);
  if (!placeId || !listed) return placeId ? { placeId, listed, post } : null;
  // The author may have hidden the post, or its place, while the rows above were
  // being written. Their change commits BEFORE it looks for something to take
  // away, and this looks at the post AFTER writing, so one of the two sees the other.
  const still = await readPost(db, postId);
  if (still && (await mayListPlace(db, still))) return { placeId, listed, post: still };
  await withdraw(db, postId);
  return null;
}

// ── Taking it away ────────────────────────────────────────────────────────────

/**
 * Remove this post from the shared list: its reference, and the place itself when
 * nothing else stands behind it. Throws when a step could not be carried out; the
 * reference is then still there, so a repeat finds the same place again.
 *
 * Under a recap, a moment that is on no trip, a reservation's route or an
 * append-only observation the database refuses to delete a place, whoever made them. That is an answer and not
 * a failure: the place stays, and only this post's reference goes.
 *
 * Except where `routesWait`: a route goes with the account of whoever booked, and that
 * comes after their posts. This role may not read whose it is (4295), so the reference
 * stays as well, for a later look: the answer is then "waits". `gone` is for that look,
 * the author whose account has been deleted since.
 */
interface Leaving { routesWait?: boolean; gone?: string }
async function withdraw(db: any, postId: string, { routesWait, gone }: Leaving = {}): Promise<"done" | "waits"> {
  const reference = must<{ id: string; place_id: string } | null>("reference read", await db
    .from("external_place_references").select("id, place_id")
    .eq("provider", "user").eq("provider_place_id", referenceKey(postId)).maybeSingle());
  if (!reference?.place_id) return "done"; // this post added nothing
  if (await standsAlone(db, reference.place_id, postId, gone)) {
    const removal = await db.from("places").delete().eq("id", reference.place_id); // its references go with it (ON DELETE CASCADE)
    const refused = /^(?:23|P0001$)/.test(removal?.error?.code ?? ""); // SQLSTATE: a constraint, or a trigger that raised
    if (!refused) { must("place delete", removal); return "done"; }
    if (routesWait && removal.error.code === "23503" && /\btrip_reservation_calendar_reviews\b/.test(`${removal.error.message} ${removal.error.details}`)) return "waits";
  }
  must("reference delete", await db.from("external_place_references").delete().eq("id", reference.id));
  return "done";
}

/**
 * Is this post the only thing behind the place? Not when a search provider or
 * another post lists it, not when an admin merged into it or withholds it, and not
 * when somebody ELSE has built on it: their review, plan or request would be lost
 * with it, or left pointing at nothing. The author's own do not count, except what
 * everybody uses: a hidden gem and a Trail would lose their place for all.
 * (src/test/db/placeDependents.ts lists what keeps a place, and what does not.)
 *
 * `gone`: the author's account is deleted, after a first look that found nobody else here.
 * What was theirs still says so, or names nobody any more, like a plan on their trip.
 */
async function standsAlone(db: any, placeId: string, postId: string, gone?: string): Promise<boolean> {
  const post = must<{ author_id: string | null } | null>("author read", await db.from("posts").select("author_id").eq("id", postId).maybeSingle());
  const bySomebodyElse = (query: any, column: string) =>
    (gone ? query.neq(column, gone) : post?.author_id ? query.or(`${column}.is.null,${column}.neq.${post.author_id}`) : query).limit(1);
  const found = await Promise.all([
    db.from("external_place_references").select("id").eq("place_id", placeId).neq("provider_place_id", referenceKey(postId)).limit(1),
    db.from("places").select("id").eq("merged_into_place_id", placeId).limit(1),
    db.from("places").select("id").eq("id", placeId).neq("moderation_status", "visible").limit(1),
    db.from("discovery_places").select("id").eq("canonical_location_id", placeId).limit(1),
    db.from("hidden_gems").select("id").eq("canonical_place_id", placeId).limit(1),
    db.from("content_trails").select("id").eq("source_type", "place").eq("source_id", placeId).limit(1),
    bySomebodyElse(db.from("reviews").select("id").eq("entity_type", "place").eq("entity_id", placeId), "reviewer_id"),
    bySomebodyElse(db.from("place_votes").select("user_id").eq("entity_type", "place").eq("entity_id", placeId), "user_id"),
    bySomebodyElse(db.from("wishlist_places").select("id").in("place_id", [placeId, `db/${placeId}`]), "user_id"),
    bySomebodyElse(db.from("trip_plan_items").select("id").eq("place_id", placeId), "creator_id"),
    bySomebodyElse(db.from("shared_moments").select("id").eq("place_id", placeId), "owner_id"),
    bySomebodyElse(db.from("intel_observations").select("id").eq("subject_id", placeId), "actor_id"),
    bySomebodyElse(db.from("media_view_requests").select("id").eq("subject_id", placeId), "requester_id"),
  ]);
  // Tables of later migrations: one that a database does not have yet holds nothing.
  // SCHEMA_MISSING is our own client's word for that (lib/capability/v2SchemaCapability).
  // (The venue bulletins of 4241 are not asked about: this role may not read them.)
  const later = await Promise.all([
    db.from("discovery_menu_visits").select("place_id").eq("place_id", placeId).limit(1),
    db.from("event_menu_source_terms").select("place_id").eq("place_id", placeId).limit(1),
    bySomebodyElse(db.from("event_menu_contexts").select("id").eq("origin", placeId), "viewer"),
  ]);
  found.push(...later.map((result) => (isTableAbsentError(result?.error) || result?.error?.code === "SCHEMA_MISSING" ? { data: [], error: null } : result)));
  return found.every((result) => (must<unknown[] | null>("place use read", result) ?? []).length === 0);
}

/**
 * The author took the location off: take away what the post had put on the shared
 * list. Returns false when that could not be done — the place may still be there,
 * and the caller must say so rather than report it gone.
 */
export async function withdrawPostPlace(db: any, postId: string): Promise<boolean> {
  return (await outcomeOf(db, postId, {})) !== "failed";
}

/**
 * The same for a post whose author leaves for good. "waits": the route of a booking is
 * in the way, perhaps their own. The place and its reference are still there: look again
 * once the account is gone (`withdrawGoneAuthorsPost`), or leave it to `sweepGonePosts`.
 */
export const withdrawLeavingPost = (db: any, postId: string): Promise<"done" | "waits" | "failed"> => outcomeOf(db, postId, { routesWait: true });

/** That second look, for a post that waited. False like `withdrawPostPlace`. */
export const withdrawGoneAuthorsPost = async (db: any, postId: string, authorId: string): Promise<boolean> => (await outcomeOf(db, postId, { gone: authorId })) !== "failed";

async function outcomeOf(db: any, postId: string, leaving: Leaving): Promise<"done" | "waits" | "failed"> {
  try {
    return await persistently(() => withdraw(db, postId, leaving));
  } catch (err) {
    logger.error({ err, postId }, "post place could not be taken off the shared list");
    return "failed";
  }
}

const SWEEP_PAGE = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Take away what posts left behind that are gone, or have no author any more: an account
 * deleted by an earlier server, or a deletion that broke off between its posts and its
 * last look. Nobody else would ask for these. One page of references by id, from `after`;
 * `next` is where to go on, null at the end. A post counts as gone only when two reads
 * say so, because the places of posts that are there would go with a wrong answer.
 * Throws when something could not be read; then nothing was decided from it.
 */
export async function sweepGonePosts(db: any, after: string | null = null): Promise<{ next: string | null; withdrawn: number; waiting: number; failed: number }> {
  const references = db.from("external_place_references").select("id, provider_place_id").eq("provider", "user").like("provider_place_id", "post:%");
  const page = list("post references read", await (after ? references.gt("id", after) : references).order("id", { ascending: true }).limit(SWEEP_PAGE));
  const postIds = page.map((row) => String(row.provider_place_id).slice("post:".length)).filter((id) => UUID.test(id));
  const there = postIds.length === 0 ? [] : list("posts read", await db.from("posts").select("id, author_id").in("id", postIds));
  const authored = new Set(there.filter((post) => post.author_id).map((post) => post.id));
  const swept = { withdrawn: 0, waiting: 0, failed: 0 };
  for (const postId of postIds) {
    if (authored.has(postId)) continue;
    const post = must<{ author_id: string | null } | null>("post read", await db.from("posts").select("author_id").eq("id", postId).maybeSingle());
    if (post?.author_id) continue;
    const outcome = await withdrawLeavingPost(db, postId);
    swept[outcome === "done" ? "withdrawn" : outcome === "waits" ? "waiting" : "failed"] += 1;
  }
  return { next: page.length < SWEEP_PAGE ? null : page[page.length - 1].id, ...swept };
}

/** An answer without rows is not an empty list. */
function list(what: string, result: { data?: unknown; error?: unknown } | null | undefined): any[] {
  const rows = must<unknown>(what, result);
  if (!Array.isArray(rows)) throw new Error(`${what}: the answer held no rows`);
  return rows;
}

/**
 * Bring the shared list in line with a post whose audience, status or location
 * setting has just changed, in either direction, and link the post to its place.
 * Call it AFTER the change is committed. Never throws; `ok: false` means that three
 * tries failed. It is logged here, and a place that stayed behind shows up in
 * sql/audits/shared-place-privacy-count.sql.
 */
export async function syncPostPlace(db: any, postId: string): Promise<{ ok: boolean; placeId: string | null; listed: boolean }> {
  const nothing = { placeId: null, listed: false };
  try {
    return await persistently(async () => {
      const post = await readPost(db, postId);
      if (!post || !(await mayListPlace(db, post))) await withdraw(db, postId);
      if (!post || isGone(post) || post.location_privacy_mode === "hidden") return { ok: true, ...nothing };
      const place = await placeOf(db, postId);
      if (!place) return { ok: true, ...nothing };
      must("post link", await db.from("posts").update({ canonical_place_id: place.placeId }).eq("id", postId).is("canonical_place_id", null));
      return { ok: true, placeId: place.placeId, listed: place.listed };
    });
  } catch (err) {
    logger.error({ err, postId }, "post place could not be brought in line with the post");
    return { ok: false, ...nothing };
  }
}
