import { watchTagDisplay, wakeTagDisplayWatchers } from '../lib/tagDisplayWatch.js';
/**
 * Tag routes
 *
 * GET  /api/tags/suggestions         — ranked @-mentionable user suggestions
 * GET  /api/me/tag-permission         — get caller's tag_permission setting
 * PATCH /api/me/tag-permission        — update tag_permission setting
 * DELETE /api/admin/tags/:id          — admin: remove a tag row
 */
import { Router } from 'express';
import { governDiscoveryPlaces } from '../lib/discoveryPlaceGovernance.js';
import { z } from 'zod';
import { privateNoStore, requireUser, sendError } from '../lib/http.js';
import { getServiceClient } from '../lib/supabase.js';
import { nameVisibilitySet, resolveHandle } from '../lib/publicIdentity.js';
import { isUuid } from '../lib/followDecisions.js';
import { reciprocalTagPeers, tagCreationStatus, tagPrivacyByRecipient } from '../services/tagging/tagRelationships.js';
import { resolveInteractionPermissions } from '../services/interactionPermissions.js';
import { isKillSwitchEngaged, isFlagEnabled } from '../lib/featureFlags.js';
import {
  assertMayTagSource,
  checkHourlyTagLimit,
  checkPerSourceMentionCap,
  MAX_MENTIONS,
  MAX_TAGS_PER_HOUR,
} from '../services/tagging/tagPolicy.js';
import { safeOrIlikeValue, escapeLikePattern } from '../lib/postgrestFilter.js';

import { requireAdmin } from "../lib/requireAdmin.js";
import { readBlockExclusions, isExcluded } from '../lib/exclusionSet.js';

const router = Router();

// ─── POST /api/tags — create a tag (tagger → tagged_user_id) ─────────────────
//
// Body: { source_type: 'post'|'comment'|'message', source_id: uuid, tagged_user_id: uuid }
// Permission engine enforces: block-both-directions → 403, tag_permission gate (canTag).

const VALID_SOURCE_TYPES = new Set(['post', 'comment', 'message', 'place_checkin', 'place_mention']);
// Location-type sources require a friend connection (stricter than default tag_permission).
const LOCATION_SOURCE_TYPES = new Set(['place_checkin', 'place_mention']);

const CreateTagSchema = z.object({
  source_type:    z.string().refine((v) => VALID_SOURCE_TYPES.has(v), 'source_type must be post, comment, or message'),
  source_id:      z.string().refine(isUuid, 'source_id must be a valid UUID'),
  tagged_user_id: z.string().refine(isUuid, 'tagged_user_id must be a valid UUID'),
});

router.post('/tags', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const parsed = CreateTagSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 'invalid_payload', parsed.error.issues.map((i) => i.message).join('; '));
    return;
  }

  const { source_type, source_id, tagged_user_id } = parsed.data;

  if (tagged_user_id === user.id) {
    sendError(res, 'invalid_payload', 'Cannot tag yourself');
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // Emergency stop: disable_tagging. Read through isKillSwitchEngaged, NOT
  // isFlagEnabled — for a stop, false-on-error means "do not stop", so the
  // switch would disengage exactly when the DB is unhealthy. An unreadable stop
  // is treated as engaged. Same response as a deliberate stop (the caller's
  // experience is identical: tagging is off); the message differs so operators
  // can tell the two apart in logs.
  if (await isKillSwitchEngaged(sc, 'disable_tagging')) {
    sendError(res, 'feature_disabled', 'Tagging is temporarily disabled');
    return;
  }

  // Permission engine — enforces:
  //   1. Block (either direction) → 403
  //   2. tag_permission policy (canTag / canTagPending)
  //   3. Location-type sources require friendship (stricter privacy for location context)
  let perms: Awaited<ReturnType<typeof resolveInteractionPermissions>>;
  try {
    perms = await resolveInteractionPermissions(sc, user.id, tagged_user_id, {});
  } catch (err) {
    req.log.error({ err }, 'permission engine failed for tag create');
    sendError(res, 'db_error', 'Permission check failed', { exposeDetail: true });
    return;
  }

  // Location-type sources require a friend connection regardless of tag_permission setting.
  // canSeeFriendOnlyPosts === isFriend (see permission engine), so it's the correct friendship proxy.
  if (LOCATION_SOURCE_TYPES.has(source_type) && !perms.canSeeFriendOnlyPosts) {
    sendError(res, 'forbidden', 'Location tags require a friend connection');
    return;
  }

  if (!perms.canTag && !perms.canTagPending) {
    sendError(res, 'forbidden', perms.reasonCodes.includes('blocked')
      ? 'Cannot tag a user you have blocked or who has blocked you'
      : 'This user does not allow tags from you');
    return;
  }

  // ── Source authorization ────────────────────────────────────────────────────
  // Previously absent entirely: the route checked that source_id parsed as a
  // UUID and never that the source existed or belonged to the caller. The
  // service client bypasses RLS, and tags_insert's WITH CHECK constrains the
  // TAGGER, never the source — so nothing anywhere stopped a tag being attached
  // to a stranger's post. Shared with TaggingService via tagPolicy.
  const authority = await assertMayTagSource(sc, user.id, source_type, source_id);
  if (!authority.ok) {
    sendError(res, authority.code === 'not_found' ? 'not_found' : 'forbidden', authority.message);
    return;
  }

  // ── The caps TaggingService already enforced, now enforced here too ─────────
  // Both fail closed: an uncountable budget is not an unlimited one.
  const perSource = await checkPerSourceMentionCap(sc, source_type, source_id, req.log);
  if (!perSource.ok) {
    sendError(res, perSource.code === 'exceeded' ? 'rate_limited' : 'db_error',
      perSource.code === 'exceeded'
        ? `This item already has the maximum of ${MAX_MENTIONS} tags`
        : 'Could not verify the per-item tag cap');
    return;
  }

  const hourly = await checkHourlyTagLimit(sc, user.id, req.log);
  if (!hourly.ok) {
    sendError(res, hourly.code === 'exceeded' ? 'rate_limited' : 'db_error',
      hourly.code === 'exceeded'
        ? `Tag limit reached (${MAX_TAGS_PER_HOUR} per hour). Try again later.`
        : 'Could not verify the hourly tag limit');
    return;
  }

  // approval_required: insert with status='pending' and return 202 Accepted
  const tagStatus = perms.canTagPending ? 'pending' : 'approved';

  const { data, error } = await sc
    .from('tags')
    .insert({ source_type, source_id, tagger_id: user.id, tagged_user_id, status: tagStatus })
    .select('id')
    .single();

  if (error) {
    if (error.code === '42501') { sendError(res, 'forbidden', 'This user does not allow tags from you'); return; }
    // Unique constraint violation → already tagged (idempotent)
    if ((error as any).code === '23505') {
      // supabase-js RESOLVES on a DB error, so an unbound `error` here fell
      // back to the `?? 'approved'` default and told the tagger their tag on
      // another user is LIVE (200, status approved) when the row it could not
      // read may still be 'pending' — i.e. awaiting that user's consent under
      // approval_required. Reporting someone else's pending consent as granted
      // is the one answer this branch must never guess at.
      const { data: existing, error: existingErr } = await sc
        .from('tags')
        .select('id, status, suppressed')
        .eq('source_type', source_type)
        .eq('source_id', source_id)
        .eq('tagged_user_id', tagged_user_id)
        .maybeSingle();
      if (existingErr) {
        req.log.error({ err: existingErr, source_type, source_id }, 'existing tag lookup failed after 23505 — cannot confirm tag status');
        sendError(res, 'db_error', 'Could not confirm the status of the existing tag');
        return;
      }
      if (!existing || existing.suppressed || !['pending', 'approved'].includes(existing.status)) { sendError(res, 'conflict', 'This tag is unavailable'); return; }
      const existingStatus = existing.status;
      res.status(existingStatus === 'pending' ? 202 : 200).json({
        tagId: (existing as any)?.id ?? null,
        alreadyTagged: true,
        status: existingStatus,
      });
      return;
    }
    req.log.error({ err: error }, 'tags insert failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  res.status(tagStatus === 'pending' ? 202 : 201).json({ tagId: (data as any).id, status: tagStatus });
});

// ─── GET /api/tags/suggestions ────────────────────────────────────────────────

/**
 * Returns up to 20 ranked suggestions matching the query prefix.
 * Entity types returned: user, trip, circle, place.
 *
 * User ranking: mutual-follows (friends) first → circle members → one-way follow → everyone else.
 * tag_permission enforcement at suggestion time:
 *   nobody        → excluded entirely
 *   friends_only  → only included when caller and profile are mutual follows
 *   interacted    → included when the profile follows the caller or both exchanged direct messages
 *   anyone        → always included (after block-list check)
 *
 * Query params:
 *   q        (required) — handle / name prefix
 *   surface  (optional) — 'post' | 'comment' | 'message'
 *   limit    (optional, max 20)
 */
router.get('/tags/suggestions', privateNoStore, async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  if (!q || q.length < 1) {
    sendError(res, 'invalid_payload', 'q is required');
    return;
  }

  const limit = Math.min(Number(req.query.limit ?? 10), 20);

  // surface: 'post' | 'comment' | 'message' — controls whether entity suggestions
  // (trips, circles, places) are included or only user @mentions are returned.
  // Defaults to 'post' so entity context is available unless caller says otherwise.
  const surface = typeof req.query.surface === 'string' ? req.query.surface : 'post';
  const includeEntities = surface !== 'message'; // messages only support @user mentions

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  // ── Block-list (both directions) ────────────────────────────────────────────
  //
  // FAIL-CLOSED, shape 2 (lib/exclusionSet.ts): this set gates only the USER
  // half of the suggestion list. Trips, circles, places and events are not
  // block-scoped, so an unreadable `blocks` table costs the caller the @mention
  // suggestions and nothing else — a narrower and more honest answer than
  // refusing the whole picker, and a far better one than the old
  // `(blockRows ?? [])`, which read a resolved DB error as "nobody is blocked"
  // and offered a blocked user as a mention target. `isExcluded` reports every
  // candidate as excluded when the set is unreadable, so `profiles` below
  // filters to empty and `userSuggestions` is [] with no further branching.
  const blockedSet = await readBlockExclusions(sc, user.id);
  if (!blockedSet.ok) {
    req.log.error(
      { reason: blockedSet.reason },
      'tags/suggestions: block list unreadable — omitting user suggestions',
    );
  }

  // ── User candidates: match on handle prefix OR name substring ────────────────
  // `qOr` is `q` with LIKE wildcards escaped and PostgREST's structural
  // characters removed. Interpolating `q` raw here let a comma close the first
  // predicate and open an attacker-chosen one, so the filter stopped being
  // "handles starting with q" and became whatever the caller wrote — a query
  // for `aa,handle.ilike.` returned every profile in the table.
  // `qLike` is the wildcard-escaped form for the `.ilike()` calls below, which
  // are structurally safe (the value is a bound argument) but still honour a
  // caller-supplied `%`, turning a bounded search into a full scan.
  const qOr = safeOrIlikeValue(q);
  const qLike = escapeLikePattern(q);

  const { data: rows, error } = await sc
    .from('profiles')
    .select('id, handle, name, avatar_url, tag_permission')
    .or(`handle.ilike.${qOr}%,name.ilike.%${qOr}%`)
    .neq('id', user.id)
    .order('handle', { ascending: true })
    .limit(limit * 5);

  if (error) {
    req.log.error({ err: error }, 'tags/suggestions query failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  const profiles = ((rows ?? []) as any[]).filter((p) => !isExcluded(blockedSet, p.id));
  const visibleIds = profiles.map((p: any) => p.id);

  // ── Relationship sets (ranking: crew > circle > mutual > any-follow > other) ──
  let iFollow   = new Set<string>();
  let followsMe = new Set<string>();
  let inCircle  = new Set<string>();
  let inCrew    = new Set<string>(); // trip co-members (highest proximity tier)

  if (visibleIds.length > 0) {
    const [{ data: authorFollows }, { data: followsAuthor }] = await Promise.all([
      sc.from('user_follows').select('following_id').eq('follower_id', user.id).in('following_id', visibleIds),
      sc.from('user_follows').select('follower_id').eq('following_id', user.id).in('follower_id', visibleIds),
    ]);
    iFollow   = new Set<string>((authorFollows ?? []).map((r: any) => r.following_id));
    followsMe = new Set<string>((followsAuthor ?? []).map((r: any) => r.follower_id));

    try {
      const { data: circleRows } = await sc
        .from('circle_memberships')
        .select('other_id')
        .eq('user_id', user.id)
        .in('other_id', visibleIds);
      for (const r of (circleRows ?? []) as any[]) inCircle.add(r.other_id);
    } catch { /* circle membership check is best-effort */ }

    // Crew = people who share a trip with the viewer
    try {
      const { data: myTripRows } = await sc
        .from('trip_members').select('trip_id').eq('user_id', user.id);
      const myTripIds = (myTripRows ?? []).map((r: any) => r.trip_id as string);
      if (myTripIds.length > 0) {
        const { data: crewRows } = await sc
          .from('trip_members').select('user_id')
          .in('trip_id', myTripIds)
          .in('user_id', visibleIds)
          .neq('user_id', user.id);
        for (const r of (crewRows ?? []) as any[]) inCrew.add(r.user_id);
      }
    } catch { /* trip_members may not exist on all deployments */ }
  }

  // rank 0 = crew (trip co-members), 1 = circle, 2 = mutual follow, 3 = any follow, 4 = other
  function rank(id: string): number {
    if (inCrew.has(id)) return 0;
    if (inCircle.has(id)) return 1;
    if (iFollow.has(id) && followsMe.has(id)) return 2;
    if (iFollow.has(id) || followsMe.has(id)) return 3;
    return 4;
  }

  const PER_TYPE_CAP = 10;

  // Universal display-name rule: batch-resolve which subjects opted in to showing
  // their real name. Hidden names must not be matchable — if the query matched only
  // the (hidden) name and not the handle, drop the row so searching a name cannot
  // reveal it belongs to a user who has not opted in.
  const allowedNames = await nameVisibilitySet(sc, visibleIds);

  // Apply tag_permission at suggestion time (friends_only and interacted enforced here)
  // Cap at PER_TYPE_CAP users to match per-type cap applied to entity suggestions
  const privacy = await tagPrivacyByRecipient(sc, profiles);
  const directPeers = privacy ? await reciprocalTagPeers(sc, user.id, profiles, followsMe, privacy) : new Set<string>();
  const userSuggestions = profiles
    .filter((p) => privacy && tagCreationStatus(p.tag_permission, privacy.get(p.id), iFollow.has(p.id), followsMe.has(p.id), directPeers.has(p.id)))
    .filter((p) => {
      // Hidden-name-not-searchable: keep only if the subject opted in, or the
      // query matched the handle (handle is always public).
      if (allowedNames.has(p.id)) return true;
      return ((p.handle as string | null) ?? '').toLowerCase().includes(q);
    })
    .map((p: any) => ({
      id: p.id,
      type: 'user' as const,
      handle: p.handle,
      name: allowedNames.has(p.id) ? (p.name ?? null) : null,
      avatarUrl: p.avatar_url ?? null,
      // Eligibility is already enforced above. The recipient's setting stays private.
      relationshipRank: rank(p.id),
    }))
    .sort((a, b) => a.relationshipRank - b.relationshipRank || a.handle.localeCompare(b.handle))
    .slice(0, PER_TYPE_CAP);

  // ── Entity suggestions: trips, circles, places, events (post/comment only) ──
  // surface='message' → only @user mentions are meaningful; skip entity lookup
  const entitySuggestions: any[] = [];
  if (includeEntities) {
    // Trips the caller is an ACCEPTED member of (wave 5, 2026-10-17: `trips` has title / destination_city, never name / destination, and that 42703 emptied this list on every call; an invited, declined, removed or departed row is not membership — test/tagSuggestionsTripEntities.test.ts)
    try {
      const { data: memberRows } = await sc
        .from('trip_members')
        .select('trip_id, trips(id, name:title, destination:destination_city, status)')
        .eq('user_id', user.id).eq('status', 'accepted')
        .limit(100);
      for (const r of (memberRows ?? []) as any[]) {
        const t = r.trips;
        if (t && (t.name ?? '').toLowerCase().includes(q)) {
          entitySuggestions.push({
            id: t.id, type: 'trip',
            name: t.name, destination: t.destination ?? null,
          });
        }
      }
    } catch { /* trip_members may not exist on all deployments */ }

    // Circles owned by the caller
    try {
      const { data: circleRows } = await sc
        .from('circles')
        .select('id, name')
        .eq('owner_id', user.id)
        .ilike('name', `%${qLike}%`)
        .limit(20);
      for (const c of (circleRows ?? []) as any[]) {
        entitySuggestions.push({ id: c.id, type: 'circle', name: c.name });
      }
    } catch { /* circles may not exist on all deployments */ }

    // Discovery places matching query
    try {
      const { data: placeRows } = await sc
        .from('discovery_places')
        .select('id, name, city, place_type')
        .ilike('name', `%${qLike}%`)
        .eq('status', 'active')
        .limit(10);
      const governedPlaces = await governDiscoveryPlaces(sc, placeRows ?? [], (place: any) => place.id);
      if (!governedPlaces.readable) throw new Error('Place visibility could not be checked');
      for (const p of governedPlaces.rows as any[]) {
        entitySuggestions.push({
          id: p.id, type: 'place',
          name: p.name, city: p.city ?? null, placeType: p.place_type ?? null,
        });
      }
    } catch { /* discovery_places may not exist on all deployments */ }

    // Events matching query
    try {
      const { data: eventRows } = await sc
        .from('events')
        .select('id, title, location_name, starts_at')
        .ilike('title', `%${qLike}%`)
        .limit(10);
      for (const e of (eventRows ?? []) as any[]) {
        entitySuggestions.push({
          id: e.id, type: 'event',
          name: e.title, location: e.location_name ?? null, startAt: e.starts_at ?? null,
        });
      }
    } catch { /* events table may not exist on all deployments */ }
  }

  // Cap each entity type at PER_TYPE_CAP before merging
  const typeCounts: Record<string, number> = {};
  const cappedEntities = entitySuggestions.filter((e) => {
    typeCounts[e.type] = (typeCounts[e.type] ?? 0) + 1;
    return typeCounts[e.type] <= PER_TYPE_CAP;
  });

  const suggestions = [...userSuggestions, ...cappedEntities].slice(0, limit);
  res.status(200).json({ suggestions });
});

// ─── GET /api/me/tag-permission ───────────────────────────────────────────────

router.get('/me/tag-permission', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { data, error } = await client
    .from('profiles')
    .select('tag_permission')
    .eq('id', user.id)
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, 'tag-permission fetch failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  const stored = TagPermissionWithApprovalSchema.safeParse({ tagPermission: data?.tag_permission });
  if (!stored.success) { sendError(res, 'db_error', 'Could not verify your tag setting'); return; }
  res.set('Cache-Control', 'private, no-store').status(200).json(stored.data);
});

// ─── PATCH /api/me/tag-permission ─────────────────────────────────────────────

const TagPermissionSchema = z.object({
  tagPermission: z.enum(['anyone', 'interacted', 'friends_only', 'nobody']),
}); const TagPermissionWithApprovalSchema = z.object({ tagPermission: z.enum(['anyone', 'interacted', 'friends_only', 'nobody', 'approval_required']) }); // census-discovery §81 (D-W10S2-8): 'approval_required' is choosable only behind its flag

router.patch('/me/tag-permission', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const parsed = ((await isFlagEnabled(client, TAG_PERMISSION_APPROVAL_REQUIRED_FLAG)) ? TagPermissionWithApprovalSchema : TagPermissionSchema).safeParse(req.body);
  if (!parsed.success) {
    sendError(res, 'invalid_payload', parsed.error.issues.map((i) => i.message).join('; '));
    return;
  }

  const { data, error } = await client
    .from('profiles')
    .update({ tag_permission: parsed.data.tagPermission })
    .eq('id', user.id)
    .select('tag_permission')
    .single();

  if (error) {
    req.log.error({ err: error }, 'tag-permission update failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  if (data?.tag_permission !== parsed.data.tagPermission) { sendError(res, 'db_error', 'Could not confirm your tag setting'); return; }
  void wakeTagDisplayWatchers();
  res.set('Cache-Control', 'private, no-store').status(200).json(parsed.data);
});

// ─── DELETE /api/tags/:id — tagged user removes their own @mention tag ────────

router.delete('/tags/:id', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const tagId = req.params.id;
  if (!isUuid(tagId)) {
    sendError(res, 'invalid_payload', 'Invalid tag id');
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }

  const { data: existing } = await sc
    .from('tags')
    .select('id, tagged_user_id')
    .eq('id', tagId)
    .maybeSingle();

  if (!existing) {
    sendError(res, 'not_found', 'Tag not found');
    return;
  }

  if ((existing as any).tagged_user_id !== user.id) {
    sendError(res, 'forbidden', 'You can only remove your own tags');
    return;
  }

  // Soft-delete: preserve the row so the unique constraint (source_type, source_id,
  // tagged_user_id) prevents a future re-tag from bypassing the suppression signal.
  const { error } = await sc
    .from('tags')
    .update({ suppressed: true, suppressed_at: new Date().toISOString() })
    .eq('id', tagId).eq('tagged_user_id', user.id);

  if (error) {
    req.log.error({ err: error }, 'tags/:id self-suppress failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  void wakeTagDisplayWatchers();
  res.status(200).json({ ok: true });
});

// ─── DELETE /api/admin/tags/:id ───────────────────────────────────────────────

router.delete('/admin/tags/:id', async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { sc } = admin;

  const tagId = req.params.id;
  if (!isUuid(tagId)) {
    sendError(res, 'invalid_payload', 'Invalid tag id');
    return;
  }

  const { data: existing } = await sc
    .from('tags')
    .select('id')
    .eq('id', tagId)
    .maybeSingle();

  if (!existing) {
    sendError(res, 'not_found', 'Tag not found');
    return;
  }

  const { error } = await sc.from('tags').delete().eq('id', tagId);

  if (error) {
    req.log.error({ err: error }, 'admin/tags/:id delete failed');
    sendError(res, 'db_error', error.message);
    return;
  }

  void wakeTagDisplayWatchers();
  res.status(200).json({ ok: true });
});

// ─── census-discovery §81 (DV-76; register D-W10S2-8, D-W10S2-9) ───────────────
//
// `approval_required` ("Ask me first"): §62.7 Q3 asked whether the pending path
// should be reachable or removed. It is kept and made reachable, because the
// spec's own Phase 0.3 names "pending tag visibility" as a thing to fix — it
// presupposes a pending state — and because it is a NEW choice a user makes
// for themselves: nobody's existing setting changes. The engine already maps
// it to `canTagPending`, TaggingService already writes `pending` for it, and
// `enrichSpans` already renders only `approved` tags. What was missing: the
// enum value (migration 3468), a way to choose it (PATCH above), and a way for
// the tagged user to APPROVE a pending tag (below). Rejecting is the existing
// `DELETE /api/tags/:id`. Both behind `tag_permission_approval_required_enabled`
// (3468, seeded FALSE): off, the PATCH refuses the value exactly as before and
// this route answers `feature_disabled`.

export const TAG_PERMISSION_APPROVAL_REQUIRED_FLAG = 'tag_permission_approval_required_enabled';
// Owner decision 10 fixes the relationship meaning independently of feature flags.

// ─── POST /api/tags/:id/approve — the tagged user approves a pending tag ───────

router.post('/tags/:id/approve', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  if (!(await isFlagEnabled(sc, TAG_PERMISSION_APPROVAL_REQUIRED_FLAG))) {
    sendError(res, 'feature_disabled', 'Approving tags is not enabled');
    return;
  }

  const tagId = req.params.id;
  if (!isUuid(tagId)) { sendError(res, 'invalid_payload', 'Invalid tag id'); return; }

  const { data: existing, error: readErr } = await sc
    .from('tags')
    .select('id, tagged_user_id, status, suppressed')
    .eq('id', tagId)
    .maybeSingle();
  if (readErr) { sendError(res, 'db_error', 'Could not read the tag'); return; }
  // One answer for "no such tag" and "not your tag", so a stranger cannot probe
  // which tag ids exist.
  if (!existing || (existing as any).tagged_user_id !== user.id) { sendError(res, 'not_found', 'Tag not found'); return; }
  if ((existing as any).suppressed === true) { sendError(res, 'conflict', 'This tag was removed'); return; }
  if ((existing as any).status === 'approved') { res.status(200).json({ ok: true, tagId, status: 'approved', alreadyApproved: true }); return; }
  if ((existing as any).status !== 'pending') { sendError(res, 'conflict', 'Only a pending tag can be approved'); return; }

  // Compare-and-set on `pending`: a concurrent removal or a second approval
  // cannot turn into a second state change.
  const { data: updated, error } = await sc
    .from('tags')
    .update({ status: 'approved' })
    .eq('id', tagId)
    .eq('tagged_user_id', user.id)
    .eq('status', 'pending')
    .select('id');
  if (error?.code === '42501') { sendError(res, 'forbidden', 'Your current setting keeps this tag hidden'); return; }
  if (error) { req.log.error({ err: error }, 'tag approve failed'); sendError(res, 'db_error', 'Could not approve the tag'); return; }
  if (!Array.isArray(updated) || updated.length !== 1) { sendError(res, 'conflict', 'The tag changed while it was being approved'); return; }
  res.status(200).json({ ok: true, tagId, status: 'approved' });
});

// ─── GET /api/me/tags/pending — the tagged user's "Ask me first" inbox ────────
// census-discovery §95 (lane W11-X3; DV-76's client hunk §81.4 R3, D-W11X3-4).
// The list the client's pending-tag inbox approves (POST …/approve above) or
// declines (DELETE /tags/:id). Behind the same flag as the approval: OFF it
// answers `feature_disabled`, which is also how the client learns whether to
// offer "Ask me first" at all — the one capability probe, answered by the
// server. Only the caller's own pending, unremoved tags; the tagger is named by
// @handle (publicIdentity's default rule), never by real name. An unreadable
// tags table is a 5xx, never an empty inbox.

export const PENDING_TAG_INBOX_LIMIT = 50;

router.get('/me/tags/pending', privateNoStore, async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  if (!(await isFlagEnabled(sc, TAG_PERMISSION_APPROVAL_REQUIRED_FLAG))) {
    sendError(res, 'feature_disabled', 'Approving tags is not enabled');
    return;
  }

  const { data, error } = await sc
    .from('tags')
    .select('id, source_type, source_id, tagger_id, tagged_user_id, status, suppressed, created_at')  // the live column; 0044's tagged_at was never applied (TaggingService.ts:246)
    .eq('tagged_user_id', user.id)
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(PENDING_TAG_INBOX_LIMIT);
  if (error || !Array.isArray(data)) { sendError(res, 'db_error', 'Could not read your pending tags'); return; }
  const rows = (data as any[]).filter((t) => t.tagged_user_id === user.id && t.status === 'pending' && t.suppressed !== true);

  const taggerIds = [...new Set(rows.map((t) => t.tagger_id).filter((x): x is string => typeof x === 'string'))];
  const handles = new Map<string, string | null>();
  if (taggerIds.length > 0) {
    const { data: profiles, error: pErr } = await sc.from('profiles').select('id, handle, username').in('id', taggerIds);
    if (!pErr && Array.isArray(profiles)) for (const p of profiles as any[]) handles.set(p.id, resolveHandle(p));
  }

  res.status(200).json({
    tags: rows.map((t) => ({
      id: t.id,
      sourceType: t.source_type,
      sourceId: t.source_id,
      taggedAt: t.created_at ?? null,
      taggerId: t.tagger_id,
      taggerHandle: handles.get(t.tagger_id) ?? null,
    })),
  });
});

// Previously approved and pending tags remain available privately to their recipient.
router.get('/me/tags/hidden', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user, client } = auth;
  const cursor = req.query.cursor;
  if (cursor !== undefined && (typeof cursor !== 'string' || !isUuid(cursor))) {
    sendError(res, 'invalid_payload', 'Invalid cursor');
    return;
  }
  const { data: profile, error: profileError } = await client.from('profiles')
    .select('tag_permission').eq('id', user.id).maybeSingle();
  if (profileError || !profile) { sendError(res, 'db_error', 'Could not verify your tag setting'); return; }
  if (profile.tag_permission !== 'nobody') { sendError(res, 'forbidden', 'Hidden tags are available when Nobody is selected'); return; }

  const pageSize = 30;
  let query = client.from('tags').select('id, source_type, created_at, tagger_id, tagged_user_id', { count: 'exact' })
    .eq('tagged_user_id', user.id).eq('suppressed', false).in('status', ['approved', 'pending'])
    .order('id', { ascending: true }).limit(pageSize);
  if (typeof cursor === 'string') query = query.gt('id', cursor);
  const { data: page, error, count } = await query;
  if (error || !Array.isArray(page) || typeof count !== 'number' || !Number.isSafeInteger(count) ||
      count < page.length || (count > 0 && !page.length) ||
      page.some(row => row.tagged_user_id !== user.id || !isUuid(row.id))) {
    sendError(res, 'db_error', 'Could not load your hidden tags'); return;
  }
  const ids = [...new Set(page.map(row => row.tagger_id as string))];
  const handles = new Map<string, string>();
  if (ids.length) {
    const blockSet = await readBlockExclusions(client, user.id, { among: ids });
    const visible = ids.filter(id => !isExcluded(blockSet, id));
    if (visible.length) {
      const profiles = await client.from('profiles').select('id, handle').in('id', visible);
      if (!profiles.error) for (const row of profiles.data ?? []) {
        if (row.handle) handles.set(row.id, row.handle);
      }
    }
  }
  const tags = page.map(row => ({
    id: row.id, sourceType: row.source_type, taggedAt: row.created_at, taggerHandle: handles.get(row.tagger_id) ?? null,
  }));
  res.set('Cache-Control', 'private, no-store').json({ tags, nextCursor: count > tags.length ? tags[tags.length - 1].id : null });
});

router.post('/tags/display-watch', async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sc = getServiceClient();
  if (!sc) { sendError(res, 'server_not_configured', 'Service client not ready'); return; }
  const parsed = z.object({ after: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional() }).strict().safeParse(req.body);
  if (!parsed.success) { sendError(res, 'invalid_payload', 'Invalid display revision'); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  const connection = new AbortController();
  const closed = () => connection.abort();
  res.once('close', closed);
  try {
    const grant = await watchTagDisplay(sc, auth.user.id, parsed.data.after ?? null, connection.signal);
    if (connection.signal.aborted) return;
    if (!grant) { sendError(res, 'db_error', 'Could not verify tag visibility'); return; }
    res.json({ grant });
  } finally { res.off('close', closed); }
});

// The private Memory review shows only the recipient's own tag metadata.
// memory_id identifies their existing self-removal command. No Memory content,
// other participants, owner identity, source URL or visibility is returned.
router.get('/me/tags/hidden-memories', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;
  const cursor = req.query.cursor;
  if (cursor !== undefined && (typeof cursor !== 'string' || !isUuid(cursor))) {
    sendError(res, 'invalid_payload', 'Invalid cursor'); return;
  }
  const profile = await client.from('profiles').select('tag_permission').eq('id', user.id).maybeSingle();
  if (profile.error || !profile.data) { sendError(res, 'db_error', 'Could not verify your tag setting'); return; }
  if (profile.data.tag_permission !== 'nobody') { sendError(res, 'forbidden', 'Select Nobody to review hidden tags'); return; }

  let query = client.from('memory_tags').select('memory_id,tagged_user_id,status,created_at,memories!inner(state)', { count: 'exact' })
    .eq('tagged_user_id', user.id).in('status', ['pending', 'approved']).neq('memories.state', 'deleted')
    .order('memory_id', { ascending: true }).limit(30);
  if (typeof cursor === 'string') query = query.gt('memory_id', cursor);
  const { data, error, count } = await query;
  if (error || !Array.isArray(data) || count == null || count < data.length || (count > 0 && !data.length)
      || data.some(row => row.tagged_user_id !== user.id || !isUuid(row.memory_id)
        || !['approved', 'pending'].includes(row.status))) {
    sendError(res, 'db_error', 'Could not load your hidden Memory tags'); return;
  }
  const tags = data.map(row => ({ id: row.memory_id, status: row.status, taggedAt: row.created_at }));
  res.json({ tags, nextCursor: count > tags.length ? tags[tags.length - 1].id : null });
});

export default router;
