/**
 * Profile tab endpoints — content tabs shown on a user's public profile.
 *
 * GET /users/:username/posts    — paginated published posts (respects show_posts)
 * GET /users/:username/stamps   — paginated stamps (respects show_stamps)
 * GET /users/:username/trips    — paginated public trips, as their own page tells them (respects show_past_trips / show_upcoming_trips)
 * GET /users/:username/events   — paginated public event memberships
 * GET /users/:username/circles  — paginated public circle memberships
 *
 * All endpoints:
 *   - Apply resolveProfileVisibility guard (blocked → {blocked:true}, unavailable → {unavailable:true})
 *   - Support cursor-based pagination via ?cursor=<nextCursor of the page before>&limit=<n>
 *   - Return { items: [...], nextCursor: string | null }
 *   - Private profiles or blocked viewers get { items: [], nextCursor: null } (no 403 leak)
 *   - No private fields (DOB, phone, emergency contact) appear in any response
 */

import { Router } from "express";
import { sendError, optionalUserFromToken } from "../lib/http"; import { tripsWithoutDates } from "../lib/privacy/absenceDisclosure.js";
import { getServiceClient } from "../lib/supabase"; import { isVisible } from "../services/passport/PassportPrivacyGuard.js"; import { openShelves } from "../services/passport/passportShelves.js"; import { refusedOwners } from "../lib/contentOwnerAccounts.js";
import { resolveMediaForPosts } from "../lib/postMediaResolve.js"; import { postRowForViewer } from "../lib/postPlaceDisclosure.js"; import { withPlaceWords } from "../lib/postPlaceWordRead.js"; import { byPlace, cursorAfter, isAfterCursor, nextTabCursor, tabPage } from "../lib/profileTabPage.js";
import { eventsStillOpenTo } from "../compass/CompassEventAccess.js"; import { nameVisibilitySet } from "../lib/publicIdentity"; import { fetchBlockedSet } from "../lib/blocks.js"; import { withoutBlockedMembers } from "../lib/circleMembers.js"; import { profilePostTiers } from "../lib/profilePostTiers.js";
import {
  resolveProfileVisibility,
  extractBearerToken,
  type PrivacySettings,
} from "../lib/profileVisibility";

const router = Router();

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function parseLimit(raw: unknown): number {
  const n = parseInt(String(raw ?? DEFAULT_LIMIT), 10);
  return Math.min(Math.max(isNaN(n) ? DEFAULT_LIMIT : n, 1), MAX_LIMIT);
}

async function getOptionalViewerId(sc: any, req: { headers: { authorization?: string } }): Promise<string | null> {
  const token = extractBearerToken(req);
  if (!token) return null;
  // optionalUserFromToken, not a bare auth.getUser: the bare call skipped the
  // account-state gate, so a banned/suspended token kept its viewer standing.
  // `authThrowIsAnonymous` keeps the old catch for an Auth call that throws;
  // an unreadable account state still throws (503 via the global handler).
  // Same line count as before: the census documents cite this file by line.
  const user = await optionalUserFromToken(sc, token, { authThrowIsAnonymous: true });
  return user?.id ?? null;
}

const UUID_RE = /^[0-9a-f-]{36}$/i;
function isUuid(s: string) { return UUID_RE.test(s); }

/** Resolve the target profile by username or UUID. Returns null if not found. */
async function resolveTarget(sc: any, username: string) {
  const col = isUuid(username) ? "id" : "handle";
  const { data, error } = await sc
    .from("profiles")
    // account_status is required: without it resolveProfileVisibility's
    // fail-CLOSED fast path (a banned/suspended profile is hidden) is skipped and
    // account-state resolution falls through to the fail-OPEN user_account_states
    // query, leaking a status-flagged account's content.
    .select("id, username, is_private, passport_visibility, account_status")
    .eq(col, username)
    .maybeSingle();
  if (error || !data) return null;
  return data as { id: string; username: string; is_private: boolean; passport_visibility: string; account_status: string | null };
}

/**
 * Shared guard — resolves visibility for the (viewer, target) pair and returns early
 * if the viewer is not allowed to see content at all.
 * Returns null if a response has already been sent.
 */
async function applyVisibilityGuard(
  sc: any,
  viewerId: string | null,
  targetId: string,
  targetRow: { is_private?: boolean | null; passport_visibility?: string | null },
  res: any,
): Promise<{ allowed: boolean; privacySettings: PrivacySettings | null; isOwner: boolean }> {
  const isOwner = viewerId === targetId;

  // ── ONE privacy-settings read IMPLEMENTATION, not two ─────────────────────
  //
  // Until 2026-09-08 the owner branch here returned early with its OWN
  // `profile_privacy_settings` read: a second implementation of the read
  // `resolveProfileVisibility` already performs on its self-view path, reached
  // instead of it rather than in addition to it (the request count was, and
  // remains, one). Two implementations of the same privacy read cannot help but
  // drift, and this pair had — the shared resolver distinguishes an unreadable
  // settings table from an unconfigured user and logs the failure; the copy
  // here bound only `data` and could not, so an owner-path read failure was
  // silent. `resolveProfileVisibility` returns `{ visibility: "full" }` for
  // viewer === target before it touches account state or blocks, so delegating
  // is behaviour-preserving for the owner and leaves one implementation.
  //
  // NOTE for anyone re-adding a direct read: the supabase-js query builder is
  // only a `then`-able (PostgrestBuilder does not extend Promise), so chaining
  // `.catch()` on it throws synchronously — and a `try/catch` around the await
  // is NOT the error guard either, because supabase-js RESOLVES on a database
  // error. `.error` is the only failure signal.
  let visibility: string;
  let privacySettings: PrivacySettings | null;
  let privacySettingsUnavailable = false;
  try {
    const result = await resolveProfileVisibility(sc, viewerId, targetId, targetRow);
    visibility = result.visibility;
    privacySettings = result.privacySettings;
    privacySettingsUnavailable = result.privacySettingsUnavailable === true;
  } catch (e: any) {
    res.status(500).json({ error: "db_error", message: e.message ?? "Visibility check failed" });
    return { allowed: false, privacySettings: null, isOwner };
  }

  if (isOwner) {
    // "full" by construction. The owner's own tabs are never filtered by their
    // own opt-outs (every consumer below guards with `!guard.isOwner`), so an
    // unavailable settings row costs the owner nothing here.
    return { allowed: true, privacySettings, isOwner: true };
  }

  if (visibility === "unavailable") {
    res.status(200).json({ unavailable: true, items: [], nextCursor: null });
    return { allowed: false, privacySettings: null, isOwner: false };
  }
  if (visibility === "blocked") {
    res.status(200).json({ blocked: true, items: [], nextCursor: null });
    return { allowed: false, privacySettings: null, isOwner: false };
  }
  if (visibility === "limited_preview") {
    res.status(200).json({ items: [], nextCursor: null });
    return { allowed: false, privacySettings: null, isOwner: false };
  }

  // The per-tab gates below all read `privacySettings?.show_x === false`, so a
  // NULL settings object reads as "the owner opted in to everything". When the
  // row could not be READ that inference is wrong and serves posts / stamps /
  // trips to strangers who opted out. Answer honestly and retryably instead of
  // guessing — a filtered-empty 200 would be indistinguishable from "this user
  // has nothing".
  if (privacySettingsUnavailable) {
    sendError(res, "degraded_unavailable", "Privacy settings could not be read");
    return { allowed: false, privacySettings: null, isOwner: false };
  }

  return { allowed: true, privacySettings, isOwner: false };
}

/* ===========================================================================
 * GET /users/:username/posts
 * ===========================================================================
 */
router.get("/users/:username/posts", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const username = req.params.username.replace(/^@/, "").toLowerCase().trim();
  const target = await resolveTarget(sc, username);
  if (!target) { sendError(res, "not_found", "User not found"); return; }

  const viewerId = await getOptionalViewerId(sc, req);
  const guard = await applyVisibilityGuard(sc, viewerId, target.id, target, res);
  if (!guard.allowed) return;

  if (!guard.isOwner && guard.privacySettings?.show_posts === false) {
    res.status(200).json({ items: [], nextCursor: null });
    return;
  }

  const limit = parseLimit(req.query.limit);
  const cursor = req.query.cursor as string | undefined; const tiers = await profilePostTiers(sc, viewerId, target.id, guard.isOwner); if (!tiers) { sendError(res, "degraded_unavailable", "Your follow relationship could not be read"); return; } // TM-social: a post's own visibility tier holds on the profile tab

  let query = sc
    .from("posts")
    .select("id, content, post_reference_id, media_urls, location_city, location_country, location_privacy_mode, trip_id, created_at, post_status")
    .eq("author_id", target.id)
    .eq("post_status", "published").eq("status", "active").is("deleted_at", null).in("visibility", tiers);
  query = tabPage(query, cursor, { by: "created_at" }).limit(limit + 1);

  const { data, error } = await query;
  if (error) {
    if ((error as any).code === "42P01" || (error as any).code === "PGRST205") {
      res.status(200).json({ items: [], nextCursor: null });
      return;
    }
    req.log.error({ err: error }, "profile/posts: query failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const rows = data ?? [];
  // post_media is canonical for storage-backed media; posts.media_urls holds
  // external references only (ruled 2026-08-12). One query per page, then a
  // pure merge — see lib/postMediaResolve.ts.
  const mediaByPost = await resolveMediaForPosts(sc, rows.slice(0, limit) as any[]);
  const items = (guard.isOwner ? rows.slice(0, limit) : (await withPlaceWords(sc, (rows.slice(0, limit) as any[]).map((r) => ({ ...r, author_id: target.id })), null)).map((r) => postRowForViewer(r, null))).map((r: any) => ({
    id: r.id,
    content: r.content ?? null,
    postReferenceId: r.post_reference_id ?? null,
    mediaUrls: mediaByPost.get(r.id) ?? r.media_urls ?? [],
    locationCity: r.location_city ?? null,
    locationCountry: r.location_country ?? null,
    tripId: r.trip_id ?? null,
    postStatus: r.post_status ?? "published",
    createdAt: r.created_at,
  }));
  const nextCursor = nextTabCursor(rows, limit, { by: "created_at" });

  res.status(200).json({ items, nextCursor });
});

/* ===========================================================================
 * GET /users/:username/stamps
 * ===========================================================================
 */
router.get("/users/:username/stamps", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const username = req.params.username.replace(/^@/, "").toLowerCase().trim();
  const target = await resolveTarget(sc, username);
  if (!target) { sendError(res, "not_found", "User not found"); return; }

  const viewerId = await getOptionalViewerId(sc, req);
  const guard = await applyVisibilityGuard(sc, viewerId, target.id, target, res);
  if (!guard.allowed) return;

  if (!guard.isOwner && guard.privacySettings?.show_stamps === false) {
    res.status(200).json({ items: [], nextCursor: null });
    return;
  }

  const limit = parseLimit(req.query.limit);
  const cursor = req.query.cursor as string | undefined; const shelves = await openShelves(sc, target.id, viewerId); // as the passport itself, and each stamp by the choice made for it
  if (!shelves.stamps) { res.status(200).json({ items: [], nextCursor: null }); return; }
  // Live passport_stamps columns: stamp_type / city / country / awarded_at
  // (no kind/label/sublabel/first_earned_at/check_in_count/locked).
  let query = sc
    .from("passport_stamps")
    .select("id, stamp_type, country, city, awarded_at")
    .eq("user_id", target.id).in("visibility", (["public", "circle_only", "trip_crew", "private"] as const).filter((tier) => isVisible(tier, shelves.caller)));
  query = tabPage(query, cursor, { by: "awarded_at" }).limit(limit + 1);

  const { data, error } = await query;
  if (error) {
    if ((error as any).code === "PGRST205" || (error as any).code === "42P01") {
      res.status(200).json({ items: [], nextCursor: null });
      return;
    }
    req.log.error({ err: error }, "profile/stamps: query failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const rows = data ?? [];
  const items = rows.slice(0, limit).map((r: any) => ({
    id: r.id,
    kind: r.stamp_type,
    label: r.city ?? r.country ?? r.stamp_type,
    sublabel: r.city ? (r.country ?? null) : null,
    country: r.country ?? null,
    city: r.city ?? null,
    earnedAt: r.awarded_at,
    checkInCount: 1,
  }));
  const nextCursor = nextTabCursor(rows, limit, { by: "awarded_at" });

  res.status(200).json({ items, nextCursor });
});

/* ===========================================================================
 * GET /users/:username/trips
 * ===========================================================================
 */
router.get("/users/:username/trips", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const username = req.params.username.replace(/^@/, "").toLowerCase().trim();
  const target = await resolveTarget(sc, username);
  if (!target) { sendError(res, "not_found", "User not found"); return; }

  const viewerId = await getOptionalViewerId(sc, req);
  const guard = await applyVisibilityGuard(sc, viewerId, target.id, target, res);
  if (!guard.allowed) return;

  const pps = guard.privacySettings;
  const showPast     = guard.isOwner || (pps?.show_past_trips    !== false);
  const showUpcoming = guard.isOwner || (pps?.show_upcoming_trips !== false);

  if (!showPast && !showUpcoming) {
    res.status(200).json({ items: [], nextCursor: null });
    return;
  }

  const limit = parseLimit(req.query.limit);
  const cursor = req.query.cursor as string | undefined;
  const today = new Date().toISOString().slice(0, 10);

  let query = sc
    .from("trips")
    .select("id, title, destination_city, destination_country, start_date, end_date, status, cover_url, visibility, created_at, show_exact_dates, show_destination_city, show_header_publicly")
    .eq("owner_id", target.id)
    .eq("visibility", "public"); if (!guard.isOwner) query = query.eq("show_on_profile", true).not("status", "in", "(draft,cancelled,archived)"); // as the Passport lists them

  if (!showPast && showUpcoming) {
    query = query.gte("end_date", today);
  } else if (showPast && !showUpcoming) {
    query = query.lt("end_date", today);
  }

  const by = guard.isOwner ? "start_date" : "created_at"; query = tabPage(query, cursor, { by }).limit(limit + 1); // the order, and the cursor, would tell a date that is withheld

  const { data, error } = await query;
  if (error) {
    req.log.error({ err: error }, "profile/trips: query failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const rows = data ?? []; const undated = guard.isOwner ? new Set<string>() : await tripsWithoutDates(sc, viewerId, rows as any[]), dated = (r: any) => guard.isOwner || (r.show_exact_dates !== false && !undated.has(r.id));
  const items = rows.slice(0, limit).map((r: any) => ({
    id: r.id,
    title: r.title ?? null,
    destinationCity: guard.isOwner || r.show_destination_city !== false ? r.destination_city ?? null : null, // this and the picture as toVisitorTripView tells them
    destinationCountry: r.destination_country ?? null,
    startDate: dated(r) ? r.start_date ?? null : null,
    endDate: dated(r) ? r.end_date ?? null : null,
    status: r.status ?? null,
    coverUrl: guard.isOwner || r.show_header_publicly === true ? r.cover_url ?? null : null,
  }));
  const nextCursor = nextTabCursor(rows, limit, { by });

  res.status(200).json({ items, nextCursor });
});

/* ===========================================================================
 * GET /users/:username/events
 * ===========================================================================
 */
router.get("/users/:username/events", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const username = req.params.username.replace(/^@/, "").toLowerCase().trim();
  const target = await resolveTarget(sc, username);
  if (!target) { sendError(res, "not_found", "User not found"); return; }

  const viewerId = await getOptionalViewerId(sc, req);
  const guard = await applyVisibilityGuard(sc, viewerId, target.id, target, res);
  if (!guard.allowed) return;

  const limit = parseLimit(req.query.limit);
  const cursor = req.query.cursor as string | undefined;
  const isOwner = viewerId === target.id;

  // Events hosted by this user, by start, the undated ones last. More are read until the page is full of those the reader may open, so neither a short page nor its cursor says that there are others.
  const hostedRows: any[] = [], round = Math.max(HOSTED_PER_READ, limit + 1); let hostedErr: unknown = null, unread = false;
  for (let last: any = null, more = true; more && hostedRows.length <= limit;) {
    let theirs = sc.from("events").select("id, title, starts_at, ends_at, city, country, cover_url, visibility, host_id, state, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max, created_at")
      .eq("host_id", target.id).eq("visibility", "public");
    if (!isOwner) theirs = theirs.not("state", "in", "(draft,cancelled,archived)"); // closed to everybody else, so they use up no round
    theirs = tabPage(theirs, last ? cursorAfter(last.starts_at, last.id) : cursor, { by: "starts_at", undated: "last" });
    const { data, error } = await theirs.limit(round), rows = (data ?? []) as any[];
    const open = error ? [] : await eventsOpenToReader(sc, rows, viewerId); if (error || !open) { hostedErr = error; unread = !open; break; }
    hostedRows.push(...open); last = rows[rows.length - 1]; more = rows.length >= round;
  }

  // Events this user is RSVP'd as going to.
  // Visibility is filtered in JS so the fake client in tests still works.
  // The order here is by the answer and not by the start, so every page reads all of them.
  const startOf = (r: any) => { const ev = r.event ?? r; return { at: ev.starts_at ?? ev.start_time ?? null, id: ev.id ?? r.event_id }; };
  const { data: rsvpRowsRaw, error: rsvpErr } = await sc
    .from("event_rsvps")
    .select("event_id, created_at, event:events!inner(id, title, starts_at, ends_at, city, country, cover_url, visibility, host_id, state, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max)")
    .eq("user_id", target.id)
    .eq("status", "going")
    .eq("event.visibility", "public")
    .order("created_at", { ascending: false })
    .limit(ATTENDED_AT_MOST);
  const rsvpRows = ((rsvpRowsRaw ?? []) as any[]).filter((r: any) => {
    if ((r.event?.visibility ?? r.visibility) !== "public") return false;
    return isAfterCursor(startOf(r), cursor);
  });

  // Events this user has been added to as an attendee (legacy/test data uses this shape).
  const { data: attendeeRowsRaw, error: attendeeErr } = await sc
    .from("event_attendees")
    .select("event_id, added_at, event:events!inner(id, title, starts_at, ends_at, city, country, cover_url, visibility, host_id, state, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max)")
    .eq("user_id", target.id)
    .order("added_at", { ascending: false })
    .limit(ATTENDED_AT_MOST);
  const attendeeRows = ((attendeeRowsRaw ?? []) as any[]).filter((r: any) => {
    if ((r.event?.visibility ?? r.visibility) !== "public") return false;
    return isAfterCursor(startOf(r), cursor);
  });

  const queryError = hostedErr || rsvpErr || attendeeErr;
  if (queryError) {
    if ((queryError as any)?.code === "42P01" || (queryError as any)?.code === "PGRST205") {
      res.status(200).json({ items: [], nextCursor: null });
      return;
    }
    req.log.error({ err: queryError }, "profile/events: query failed");
    sendError(res, "db_error", (queryError as any)?.message ?? "DB error");
    return;
  }

  const mapRow = (r: any, isHosted: boolean) => {
    const ev = r.event ?? r;
    // Support both live schema field names and legacy/test field names.
    const title = ev.title ?? null;
    const startTime = ev.starts_at ?? ev.start_time ?? null;
    const endTime = ev.ends_at ?? ev.end_time ?? null;
    const locationCity = ev.city ?? ev.location_city ?? null;
    const locationCountry = ev.country ?? ev.location_country ?? null;
    const coverImageUrl = ev.cover_url ?? ev.cover_image_url ?? null;
    const joinedAt = r.created_at ?? r.added_at ?? null;
    return {
      eventId: ev.id ?? r.event_id,
      title,
      startTime,
      endTime,
      locationCity,
      locationCountry,
      coverImageUrl,
      joinedAt,
      isHosted,
    };
  };

  const seen = new Set<string>();
  const items: any[] = [];
  for (const r of hostedRows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    items.push(mapRow(r, true));
  }
  for (const r of rsvpRows ?? []) {
    const ev = r.event ?? {};
    const id = ev.id ?? r.event_id;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push(mapRow(r, false));
  }
  for (const r of attendeeRows ?? []) {
    const ev = r.event ?? {};
    const id = ev.id ?? r.event_id;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push(mapRow(r, false));
  }

  // "Going" and a seat stay stored after a block with the host, a cancellation or a new age limit: the event page decides.
  items.sort((a, b) => byPlace({ at: a.startTime, id: a.eventId }, { at: b.startTime, id: b.eventId }));
  const attended = new Map([...rsvpRows, ...attendeeRows].map((r: any) => [startOf(r).id, { ...(r.event ?? r), id: startOf(r).id }])), page: any[] = [];
  for (let from = 0; !unread && page.length <= limit && from < items.length; from += round) {
    const some = items.slice(from, from + round), open = await eventsOpenToReader(sc, some.filter((item) => !item.isHosted).map((item) => attended.get(item.eventId)), viewerId);
    const shown = new Set(open?.map((ev: any) => ev.id)); unread = !open;
    page.push(...some.filter((item) => item.isHosted || shown.has(item.eventId)));
  }
  if (unread) { sendError(res, "degraded_unavailable", "We could not check which events you can see. Please try again."); return; }
  const nextCursor = page.length > limit ? cursorAfter(page[limit - 1].startTime, page[limit - 1].eventId) : null;
  const result = page.slice(0, limit);
  res.status(200).json({ items: result, nextCursor });
});

/* ===========================================================================
 * GET /users/:username/circles
 * ===========================================================================
 */
router.get("/users/:username/circles", async (req, res) => {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const username = req.params.username.replace(/^@/, "").toLowerCase().trim();
  const target = await resolveTarget(sc, username);
  if (!target) { sendError(res, "not_found", "User not found"); return; }

  const viewerId = await getOptionalViewerId(sc, req);
  const guard = await applyVisibilityGuard(sc, viewerId, target.id, target, res);
  if (!guard.allowed) return; if (!guard.isOwner && guard.privacySettings?.show_friends === false) { res.status(200).json({ items: [], nextCursor: null }); return; } // TM-social: circle memberships are friends-graph data

  const limit = parseLimit(req.query.limit);
  const cursor = req.query.cursor as string | undefined;

  let query = sc
    .from("circle_memberships")
    .select("user_id, created_at, owner:profiles!circle_memberships_user_id_fkey(id, handle, username, display_name, name, avatar_url, is_private)")
    .eq("other_id", target.id);
  query = tabPage(query, cursor, { by: "created_at", id: "user_id", sealed: true }).limit(limit + 1);

  const { data, error } = await query;
  if (error) {
    if ((error as any).code === "42P01" || (error as any).code === "PGRST205") {
      res.status(200).json({ items: [], nextCursor: null });
      return;
    }
    req.log.error({ err: error }, "profile/circles: query failed");
    sendError(res, "db_error", error.message);
    return;
  }

  const rows = data ?? []; const blockedOwners = viewerId ? await fetchBlockedSet(sc, viewerId) : new Set<string>(); if (!blockedOwners) { sendError(res, "degraded_unavailable", "Block list could not be read"); return; } const standing = await withoutBlockedMembers<any>(sc, { memberId: target.id }, Promise.resolve({ data: rows.slice(0, limit), error: null })); if (standing.error) { sendError(res, "degraded_unavailable", "Block list could not be read"); return; }
  // Universal display-name rule: circle owners show @handle unless opted in.
  const allowedOwnerNames = await nameVisibilitySet(sc, rows.map((r: any) => r.user_id)); const quiet = guard.isOwner ? new Set<string>() : await keepCirclesToThemselves(sc, viewerId, standing.data as any[]); if (!quiet) { sendError(res, "degraded_unavailable", "Privacy settings could not be read"); return; }
  const items = (standing.data as any[]).filter((r: any) => !blockedOwners.has(r.user_id as string) && !quiet.has(r.user_id as string)).map((r: any) => {
    const owner = r.owner ?? {};
    const nameOk = r.user_id === viewerId || allowedOwnerNames.has(r.user_id as string);
    return {
      circleOwnerId: r.user_id,
      ownerHandle: owner.handle ?? owner.username ?? null,
      ownerDisplayName: nameOk ? (owner.display_name ?? owner.name ?? null) : null,
      ownerAvatarUrl: owner.avatar_url ?? null,
      joinedAt: r.created_at,
    };
  });
  const nextCursor = nextTabCursor(rows, limit, { by: "created_at", id: "user_id", sealed: true }); // the last one read may be left out above

  res.status(200).json({ items, nextCursor });
});

/** How many of the host's events are read at once, at least: a small page is not a reason for many reads. */
const HOSTED_PER_READ = 50;
/** How many of the events somebody goes to are read, the latest answers first. The database gives no more at once. */
const ATTENDED_AT_MOST = 1000;

/**
 * Of these public events, those whose page opens to the reader; null when that could not be read. Somebody who is not
 * signed in sees what is on and has no limit, because nobody can say that they meet one.
 */
async function eventsOpenToReader(sc: any, events: any[], viewerId: string | null): Promise<any[] | null> {
  if (viewerId) return eventsStillOpenTo(sc, events, viewerId);
  return events.filter((ev) => ev.host_id !== null && !["draft", "cancelled", "archived"].includes(ev.state) && !ev.verified_only // without a host it is open to nobody new
    && [ev.trust_score_min, ev.age_min, ev.age_max].every((limit) => limit == null));
}

/**
 * The owners of these circles whom somebody else's tab does not name: their account is private or not in use, or they
 * keep their friends to themselves, as their own page does. Null when that could not be read.
 */
async function keepCirclesToThemselves(sc: any, viewerId: string | null, rows: any[]): Promise<Set<string> | null> {
  const owners = [...new Set(rows.map((r) => r.user_id as string))].filter((id) => id !== viewerId);
  if (!owners.length) return new Set();
  const [refused, settings] = await Promise.all([
    refusedOwners(sc, viewerId, owners, undefined, "profile/circles"),
    sc.from("profile_privacy_settings").select("user_id, show_friends, profile_visibility").in("user_id", owners),
  ]);
  if (settings.error || !Array.isArray(settings.data)) return null;
  const quiet = new Set<string>([...refused.keys(), ...rows.filter((r) => r.owner?.is_private === true).map((r) => r.user_id as string)]);
  for (const s of settings.data as any[]) if (s.show_friends === false || s.profile_visibility === "private") quiet.add(s.user_id);
  if (viewerId) quiet.delete(viewerId);
  return quiet;
}

export default router;
