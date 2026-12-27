/**
 * Content translation route
 *
 * GET /api/content/:entityType/:entityId/translation?lang=<iso>
 *
 * On-demand translation for posts, comments, events, trips, and bios.
 * Caches results in the `content_translations` table so repeat requests
 * for the same (entity, language) pair are served instantly.
 *
 * Authorization: each entity type re-uses the same visibility / access rules as
 * its primary read route — private/blocked/member-only content is rejected.
 */
import { Router } from 'express';
import { createHash } from 'node:crypto';
import { requireUser, sendError, isAcceptedTripMember, isLiveTripMember } from '../lib/http.js';
import { getServiceClient } from '../lib/supabase.js';
import { isBlockedBetween } from '../lib/blockGuard.js'; import { retainedAccessOf } from '../lib/tripRetainedRecordGuard.js'; import { eventsStillOpenTo } from '../compass/CompassEventAccess.js'; import { openTrips } from '../domain/trips/policies/tripView.js';
import { asyncHandler } from '../lib/asyncHandler.js'; import { withoutBlockedMembers } from '../lib/circleMembers.js'; import { EventAccessUnavailableError, readEventViewAccess } from '../lib/eventViewAccess.js';
import { createAuthorizedTranslationService } from '../services/platformTranslation.js';
import { languageDisplayName, TRANSLATION_ENABLED } from '../lib/translation.js';
import { decidePostReadable } from '../lib/postVisibility.js'; import { filterCurrentPostAuthors } from '../lib/postAuthorAudience.js'; import { refusedOwners } from '../lib/contentOwnerAccounts.js';
import {
  type ContentEntityType,
  type TranslatedFields,
} from '../services/contentTranslation.js';

const router = Router();

const VALID_ENTITY_TYPES = new Set<string>(['post', 'comment', 'event', 'trip', 'bio']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isValidUuid(s: string): boolean {
  return UUID_RE.test(s);
}

// ── Per-entity authorization guards ──────────────────────────────────────────

/**
 * Check whether viewerId can read a post.
 * Returns the post row if permitted, null otherwise.
 * Mirrors the access rules in GET /posts/:postId.
 */
async function authorizePost(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  postId: string,
  viewerId: string,
) {
  const { data: post } = await sc
    .from('posts')
    .select('id, author_id, visibility, trip_id, content, original_language, post_status')
    .eq('id', postId)
    .eq('status', 'active')
    .maybeSingle();
  if (!post) return null;

  const visibility = (post as any).visibility as string;

  // Unpublished posts (pending_location_exit, pending_delay, etc.) are author-only.
  // Mirrors the "author sees own pending; others need published" rule in GET /posts/:postId.
  const postStatus = (post as any).post_status as string | null;
  if (postStatus && postStatus !== 'published') {
    if ((post as any).author_id !== viewerId) return null;
  }

  // Block check: either direction.
  //
  // FAIL-CLOSED, shape 1 (exclusionSet.ts): this gates ONE interaction —
  // translating ONE post for ONE viewer — so an unreadable `blocks` table
  // denies exactly that and nothing else. It used to read `{ count }` only:
  // supabase-js resolves on a DB error with `count: null`, `?? 0` made that
  // zero, and a blocked viewer got the author's post translated for them.
  if (await isBlockedBetween(sc, viewerId, (post as any).author_id)) return null; if ((post as any).author_id !== viewerId && !(await filterCurrentPostAuthors(sc, viewerId, [post as any])).length) return null; // a private, closed or suspended account

  // Private post: only the author
  if (visibility === 'private') {
    if ((post as any).author_id !== viewerId) return null;
  }

  // trip_only: a current place on the trip, or the author, who reads their own post
  if (visibility === 'trip_only') {
    const tripId = (post as any).trip_id as string | null;
    if (!tripId) return null;
    // The rule of GET /posts/:postId (routes/posts.ts)
    const isMember = (post as any).author_id === viewerId || await isLiveTripMember(sc, tripId, viewerId);
    if (!isMember) return null;
  }

  // followers_only: must follow the author
  if (visibility === 'followers' || visibility === 'followers_only') {
    if ((post as any).author_id !== viewerId) {
      const { count: followCount } = await sc
        .from('user_follows')
        .select('follower_id', { count: 'exact', head: true })
        .eq('follower_id', viewerId)
        .eq('following_id', (post as any).author_id);
      if ((followCount ?? 0) === 0) return null;
    }
  }

  if (!decidePostReadable(post as any, viewerId, visibility === 'trip_only', visibility === 'followers' || visibility === 'followers_only').readable) return null;
  return post as any;
}

/**
 * Check whether viewerId can read a comment.
 * The comment is readable if the parent post is readable.
 */
async function authorizeComment(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  commentId: string,
  viewerId: string,
) {
  const { data: comment } = await sc
    .from('posts_comments')
    .select('id, post_id, user_id, body, original_language')
    .eq('id', commentId)
    .is('deleted_at', null)
    .maybeSingle();
  if (!comment) return null;
  if (!(comment as any).user_id || await isBlockedBetween(sc, viewerId, (comment as any).user_id)) return null;

  // Delegate post-level authorization
  const post = await authorizePost(sc, (comment as any).post_id, viewerId);
  if (!post || (await refusedOwners(sc, viewerId, [(comment as any).user_id], undefined, 'content translation')).size) return null;

  return comment as any;
}

/**
 * Check whether viewerId can read an event.
 * Mirrors canViewEvent() + isBlocked() from events.ts exactly:
 *  - block check overrides all other relationships
 *  - host always allowed
 *  - co_host/moderator role always allowed
 *  - public events: only if state is NOT draft/cancelled/archived
 *  - friends_only: friendship OR existing RSVP/role
 *  - circle: circle membership
 *  - trip: trip member
 *  - invite_only/unknown: RSVP or role
 */
async function authorizeEvent(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  eventId: string,
  viewerId: string,
) {
  const { data: ev } = await sc
    .from('events')
    .select('id, host_id, visibility, state, circle_id, trip_id, title, description, original_language, verified_only, trust_score_min, age_min, age_max')
    .eq('id', eventId)
    .maybeSingle();
  if (!ev) return null;
  const e = ev as any;

  // Block check — overrides all other relationships.
  // FAIL-CLOSED, shape 1: one viewer, one event. An unreadable `blocks` table
  // denies this translation only. `(blockRows ?? []).length > 0` read a DB
  // error as "no block row" and handed the host's event to a blocked viewer.
  if (await isBlockedBetween(sc, viewerId, e.host_id)) return null; if (e.host_id === null) return await readEventViewAccess(sc, e, viewerId) === 'allowed' ? e : null; // without a host it is open to whoever is part of it

  // Host always has access.
  if (e.host_id === viewerId) return e;

  // Staff (co_host/moderator) always have access.
  const { data: staffRole } = await sc
    .from('event_roles')
    .select('role')
    .eq('event_id', eventId)
    .eq('user_id', viewerId)
    .maybeSingle();
  if (staffRole && ['co_host', 'moderator'].includes((staffRole as any).role)) return e;

  const visibility = e.visibility as string;
  const state = e.state as string;

  if (visibility === 'public') {
    // Public events are blocked if draft/cancelled/archived.
    if (['draft', 'cancelled', 'archived'].includes(state)) return null;
    return e;
  }

  if (visibility === 'friends_only') {
    const { data: friendship } = await sc
      .from('user_friendships')
      .select('user_a')
      .or(`and(user_a.eq.${viewerId},user_b.eq.${e.host_id}),and(user_b.eq.${viewerId},user_a.eq.${e.host_id})`)
      .maybeSingle();
    if (friendship) return e;
    // Also allow existing attendees/role holders.
    const [rsvp, role] = await Promise.all([
      sc.from('event_rsvps').select('status').eq('event_id', eventId).eq('user_id', viewerId).maybeSingle(),
      sc.from('event_roles').select('role').eq('event_id', eventId).eq('user_id', viewerId).maybeSingle(),
    ]);
    return (rsvp as any).data || (role as any).data ? e : null;
  }

  if (visibility === 'circle') {
    if (!e.circle_id) return null;
    // Circle membership: owner (circle_id === userId) or explicit member row.
    if (e.circle_id === viewerId) return e;
    const { data: mem, error: memErr } = await withoutBlockedMembers<any>(sc, { ownerId: e.circle_id, memberId: viewerId }, sc
      .from('circle_memberships')
      .select('other_id')
      .eq('user_id', e.circle_id)
      .eq('other_id', viewerId)
      .maybeSingle());
    if (memErr) throw new EventAccessUnavailableError('circle_memberships', memErr); return mem ? e : null;
  }

  if (visibility === 'trip') {
    if (!e.trip_id) return null;
    const { data: tripMem } = await sc
      .from('trip_members')
      .select('role, status, permissions')
      .eq('trip_id', e.trip_id)
      .eq('user_id', viewerId)
      .maybeSingle();
    if (!tripMem) return null;
    const tm = tripMem as any;
    const acceptedRoles = ['owner', 'co_host', 'member', 'viewer'];
    if (!acceptedRoles.includes(tm.role)) return null;
    if (tm.status != null && tm.status !== 'accepted' || retainedAccessOf(tm) === 'retained_record_only') return null;
    return e;
  }

  // invite_only / unknown: must have RSVP or role.
  const [rsvp, role] = await Promise.all([
    sc.from('event_rsvps').select('status').eq('event_id', eventId).eq('user_id', viewerId).maybeSingle(),
    sc.from('event_roles').select('role').eq('event_id', eventId).eq('user_id', viewerId).maybeSingle(),
  ]);
  return (rsvp as any).data || (role as any).data ? e : null;
}

/**
 * Check whether viewerId can read a trip.
 * The people on it read all of it; whoever else may open its page (openTrips)
 * reads the title.
 */
async function authorizeTrip(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  tripId: string,
  viewerId: string,
) {
  const { data: trip } = await sc
    .from('trips')
    .select('id, owner_id, visibility, title, trip_notes, original_language, status, end_date, timezone')
    .eq('id', tripId)
    .maybeSingle();
  if (!trip) return null;
  const gone = (trip as any).owner_id === null; if (!gone && (!(trip as any).owner_id || await isBlockedBetween(sc, viewerId, (trip as any).owner_id))) return null; // the organizer deleted the account: the people on the trip still read it, and nobody else

  if ((trip as any).owner_id === viewerId) return trip as any;

  // On the trip: all of it. Anybody else for whom its page opens gets the
  // title alone; that page never tells a visitor the notes.
  const isMember = await isAcceptedTripMember(sc, tripId, viewerId);
  if (!isMember) return (await openTrips(sc, viewerId, [trip as any])).has(tripId) ? { ...(trip as any), trip_notes: null } : null;

  return trip as any;
}

/**
 * Check whether viewerId can read a bio.
 * Public profiles are open; private profiles require a follow.
 */
async function authorizeBio(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  profileId: string,
  viewerId: string,
) {
  const { data: profile } = await sc
    .from('profiles')
    .select('id, is_private, bio, bio_original_language')
    .eq('id', profileId)
    .maybeSingle();
  if (!profile || !(profile as any).bio) return null;

  // Block check.
  // FAIL-CLOSED, shape 1: one viewer, one bio. Same `count ?? 0` defect as
  // authorizePost — an unreadable table counted as zero blocks.
  if (await isBlockedBetween(sc, viewerId, profileId)) return null;

  if (!(profile as any).is_private) return profile as any;
  if (profileId === viewerId) return profile as any;

  // Private profile: must follow
  const { count: followCount } = await sc
    .from('user_follows')
    .select('follower_id', { count: 'exact', head: true })
    .eq('follower_id', viewerId)
    .eq('following_id', profileId);
  if ((followCount ?? 0) > 0) return profile as any;

  return null;
}

// ── Entity content + authorization dispatcher ─────────────────────────────────

async function fetchAuthorizedEntityContent(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  entityType: ContentEntityType,
  entityId: string,
  viewerId: string,
): Promise<{ fields: TranslatedFields; sourceLanguage: string | null } | null> {
  switch (entityType) {
    case 'post': {
      const row = await authorizePost(sc, entityId, viewerId);
      if (!row) return null;
      return {
        fields: { content: row.content ?? '' },
        sourceLanguage: row.original_language ?? null,
      };
    }
    case 'comment': {
      const row = await authorizeComment(sc, entityId, viewerId);
      if (!row) return null;
      return {
        fields: { body: row.body ?? '' },
        sourceLanguage: row.original_language ?? null,
      };
    }
    case 'event': {
      const row = await authorizeEvent(sc, entityId, viewerId); const open = row ? await eventsStillOpenTo(sc, [row], viewerId) : []; if (!open) throw new EventAccessUnavailableError('event view', 'not read');
      if (!row || !open.length) return null; // the ban, age, trust and verified limits of its page
      const fields: TranslatedFields = { title: row.title ?? '' };
      if (row.description) fields.description = row.description;
      return { fields, sourceLanguage: row.original_language ?? null };
    }
    case 'trip': {
      const row = await authorizeTrip(sc, entityId, viewerId);
      if (!row) return null;
      const fields: TranslatedFields = { title: row.title ?? '' };
      if (row.trip_notes) fields.trip_notes = row.trip_notes;
      return { fields, sourceLanguage: row.original_language ?? null };
    }
    case 'bio': {
      const row = await authorizeBio(sc, entityId, viewerId);
      if (!row) return null;
      return {
        fields: { bio: row.bio },
        // bio_original_language is the auto-detected language of the bio text.
        // default_language is the user's own preference — never used here.
        sourceLanguage: row.bio_original_language ?? null,
      };
    }
    default:
      return null;
  }
}

// ── Route ─────────────────────────────────────────────────────────────────────

const platformTranslation = createAuthorizedTranslationService({
  enabled: () => TRANSLATION_ENABLED,
  async loadAuthorizedSubject(request) {
    const sc = getServiceClient();
    if (!sc) return null;
    const [entityType, entityId] = request.subjectId.split(':');
    if (!VALID_ENTITY_TYPES.has(entityType) || !isValidUuid(entityId ?? '')) return null;
    const content = await fetchAuthorizedEntityContent(sc, entityType as ContentEntityType, entityId, request.viewerId);
    if (!content) return null;
    const { data: preferences, error } = await sc.from('profiles').select('preferred_language')
      .eq('id', request.viewerId).maybeSingle();
    if (error || !preferences) return null;
    const target = (preferences as { preferred_language?: string }).preferred_language;
    return {
      revision: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
      protection: 'server-readable',
      sourceLanguage: content.sourceLanguage ?? '',
      fields: content.fields as Record<string, string>,
      preferences: { enabled: Boolean(target), targetLanguage: target },
    };
  },
});

/**
 * GET /api/content/:entityType/:entityId/translation?lang=<iso>
 *
 * Returns translated fields for the given entity. Caches results so repeated
 * calls for the same (entity, lang) pair are served without re-translating.
 *
 * Access control: the caller must be able to read the entity under normal
 * visibility / block / membership rules.  Unauthorized requests get 404
 * (same sentinel as the primary read routes — no existence leakage).
 *
 * Query params:
 *   lang  (required)  — ISO 639-1 target language code, e.g. "es"
 */
router.get('/content/:entityType/:entityId/translation', asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  res.setHeader('Cache-Control', 'private, no-store');

  const { entityType, entityId } = req.params;
  const targetLang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : '';

  if (!VALID_ENTITY_TYPES.has(entityType)) {
    sendError(res, 'invalid_payload', `Invalid entity type. Must be one of: ${[...VALID_ENTITY_TYPES].join(', ')}`);
    return;
  }

  if (!isValidUuid(entityId)) {
    sendError(res, 'invalid_payload', 'Invalid entity id');
    return;
  }

  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(targetLang)) {
    sendError(res, 'invalid_payload', 'lang query param is required (ISO 639-1 code, e.g. "es")');
    return;
  }

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, 'server_not_configured', 'Service client not ready');
    return;
  }

  // Fetch entity content with full authorization checks.
  const entityContent = await fetchAuthorizedEntityContent(sc, entityType as ContentEntityType, entityId, user.id);
  if (!entityContent) {
    // Return 404 regardless of reason — no existence/permission leakage.
    sendError(res, 'not_found', 'Entity not found');
    return;
  }

  const { fields, sourceLanguage } = entityContent;

  // If we could not detect the source language at write time, skip.
  if (!sourceLanguage) {
    res.json({ ok: true, skipped: true, reason: 'source_language_unknown' });
    return;
  }

  // Same language — nothing to translate.
  if (sourceLanguage === targetLang) {
    res.json({ ok: true, skipped: true, sourceLanguage, targetLanguage: targetLang });
    return;
  }

  // Filter out empty fields.
  const nonEmptyFields = Object.fromEntries(
    Object.entries(fields).filter(([, v]) => typeof v === 'string' && (v as string).trim().length > 0),
  ) as TranslatedFields;

  if (Object.keys(nonEmptyFields).length === 0) {
    res.json({ ok: true, skipped: true, reason: 'no_translatable_content' });
    return;
  }

  const result = await platformTranslation.translate({
    viewerId: user.id,
    subjectId: `${entityType}:${entityId}`,
    targetLanguage: targetLang,
  });

  if (result.status === 'denied') {
    sendError(res, 'not_found', 'Entity not found');
    return;
  }
  if (result.status === 'unavailable') {
    res.json({ ok: false, status: 'failed', error: 'translation_failed' });
    return;
  }
  if (result.status === 'skipped') {
    res.json({ ok: true, skipped: true, status: 'skipped', translatedFields: {} });
    return;
  }

  res.json({
    ok: true,
    status: result.status,
    sourceLanguage: result.sourceLanguage,
    targetLanguage: result.targetLanguage,
    translatedFields: result.fields,
    translationLabel: `Translated from ${languageDisplayName(result.sourceLanguage)}`,
    provider: result.provider,
    providerVersion: result.providerVersion,
  });
}));

export default router;
