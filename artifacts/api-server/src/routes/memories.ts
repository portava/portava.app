import { insertInAppNotice } from "../services/notifications/insertInAppNotice.js"; import { identityWithheldAcrossBlocks } from "../services/telegraph/identityAcrossBlocks.js";
import { memoryEditBase } from '../services/memory/memoryEditBase.js';
/**
 * Memory System routes
 *
 * POST   /memories                       — create a memory
 * GET    /memories/:id                   — get a memory (privacy-gated)
 * PATCH  /memories/:id                   — update (owner only)
 * DELETE /memories/:id                   — soft-delete (owner only)
 *
 * POST   /memories/:id/items             — add item (photo/video)
 * DELETE /memories/:id/items/:itemId     — remove item
 *
 * GET    /memories/:id/tags              — list tags
 * PATCH  /memories/:id/tags/:userId      — approve / remove self-tag
 *
 * POST   /memories/:id/like              — like (idempotent)
 * DELETE /memories/:id/like              — unlike
 * POST   /memories/:id/save              — save (idempotent)
 * DELETE /memories/:id/save              — unsave
 * POST   /memories/:id/share             — share gate: readability, then the Telegraph MEMORY reference
 *
 * POST   /trips/:tripId/memory           — create-from-trip (owner only)
 * POST   /events/:eventId/memory         — handled in events.ts (stub upgraded below)
 *
 * GET    /users/:userId/memories         — public memory listing for a profile
 * GET    /memories                       — discovery feed (public only)
 */

import { Router } from "express";
import { z } from "zod";
import { parseListPage } from "../lib/moderationCounts.js";
import { isAcceptedTripMember, requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { parseMemoryPlaceScope, parseFeedCursor, formatFeedCursor, servedRowMatchesScope, rungsThatShowScope, type MemoryPlaceScope, type MemoryFeedCursor } from "../lib/memoryPlaceScope.js"; import { isFlagEnabled } from "../lib/featureFlags.js"; import { readMemoryPrecisionGate, precisionColumnSelectable, precisionClampApplies, PRECISION_GATE_UNREADABLE_MESSAGE } from "../lib/memoryPrecisionGate.js"; // §10: an unreadable precision gate clamps, never widens (verifier finding 7)
import {
  runMemorySearch,
  runCrewMemorySearch,
  searchCapabilities,
} from "../services/memory/memorySearchService.js";
import { sendPushWithRetry } from "../lib/pushWithRetry.js";
import { nameVisibilitySet, nameVisibleFor } from "../lib/publicIdentity.js";
import {
  loadParticipantVisibility,
  projectParticipants,
} from "../services/memory/memoryParticipantVisibility.js";
import { truncateDisplayName } from "../lib/displayName.js"; import { tripStatusAtRead } from "../domain/trips/invariants/tripStatus.js";
import { logger } from "../lib/logger.js";
import { linkOutcomeSignal } from "../compass/CompassOutcomeEngine.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  loadGemPlaceContext,
  gemCeilingAtPlace,
  UNDETERMINED_GEM_CEILING,
  type GemPlaceContext,
  stricterTier, type GemPoint, type LocationVisibilityTier,
} from "../lib/mediaLocationVisibility.js";
import {
  MEMORY_LOCATION_PRECISIONS,

  normalizeMemoryPrecisionForWrite,
  publicationPrecision,
  resolveMemoryLocationCeiling,
  coarsenMemoryLocation,
} from "../lib/memoryLocationPrecision.js"; import { loadAudienceCeilings, withAudienceCeiling, type AudienceCeilings } from "../services/memory/memoryVisibilityPolicies.js"; // §3.6 (3997, census H33): the owner's per-audience publication ceiling; on this line so no cited line moves
// §17 Command Bus and Domain Events. Every canonical Memory write below crosses
// this boundary: a typed command, an actor, an idempotency key, an audit row
// and — when the kernel is enabled — a domain event in the same transaction as
// the state change. See lib/memoryCommandBus.ts for what runs with the flag off.
import {
  lifecycleStateOf,
  readMemoryCommandEnvelope,
  sendMemoryCommandRejection,
} from "../lib/memoryCommandBus.js";
import { readPrimaryMemoryFacts, projectPrimaryMemory } from "../services/memoryProjections/primaryMemoryProjection.js";
// §13 compression hierarchy — see GET /memories/graph below.
// §18 projection registry — see GET /trips/:tripId/memories/recap below. Until
// this import existed, NOTHING outside src/test/ and the certification suite
// read the registry, which is the blanket reason every §18 row is BBW.
import {
  getProjectionDefinition,
  sourceVersionOf, recapExcludedOf,
  type MemorySourceRow,
} from "../services/memoryProjections/projectionRegistry.js";
import {
  buildCompressionHierarchy,
  deriveChapterThemes,
  unplacedAt,
  type CompressedNode,
  type GraphMoment,
} from "../services/memoryProjections/memoryGraph.js";
// §21 / §28.8. A Memory whose audience narrows, or which is deleted, must not
// survive inside a cached Compass projection. See
// services/memory/memoryAudienceRevocation.ts for why this is NOT the one-line
// `invalidateCompassCache(sc, user.id, …)` the highlights surface uses
// (routes/highlights.ts:977): the user whose cache holds a Memory is almost
// never the user who narrowed it, so the targets are resolved, not assumed.
import {
  audienceChanged,
  mergedAudience,
  revokeMemoryAudienceCaches,
} from "../services/memory/memoryAudienceRevocation.js"; import { namesAnotherPersonsFile, storedFileAddress } from "../lib/mediaPathOwnership.js";
import { runMemoryDeletionLifecycle } from "../services/memory/memoryDeletionLifecycle.js"; import { reprojectDerivativesAfterNarrowing } from "../services/memoryProjections/narrowingReprojection.js"; import { refuseWideningKeptPrivate, readRecapControls } from "../services/memory/memoryResurfacingControls.js"; import { hiddenItemKeys, itemKey } from "../services/memory/memoryItemVisibility.js"; import { clearsCanonicalOnPatch, correctPlaceHistory, placeCorrectionsForPatch, placesForViewer, recordPlaceCorrections } from "../services/memory/memoryCorrections.js"; import { memoryGraphLinkPath } from "../services/memory/memoryGraphShadow.js"; import { followMemoryRedirect } from "../services/memory/memoryIdRedirects.js"; import { withMemoryItemRenditions, withMemoryCoverRenditions, enqueueMemoryItemRenditions } from "../services/memory/memoryItemRenditions.js"; // one line: this file is cited by line
import {
  classifyMemoryMediaUrl, memoryItemMediaUrlAccepted, MEMORY_MEDIA_URL_REFUSAL,
  FOREIGN_MEDIA_REFUSAL,
} from "../services/memory/memoryMediaOrigin.js"; import { appStorageUrlInfo, configuredStorageOrigin } from "../lib/mediaUrl.js"; import { MEMORY_TYPES, OCCURRENCE_NAME_MAX, TRIP_MEMORY_TYPE, canonicalPayloadFor, memoryTypeForWrite, occurrenceNameForWrite, ownerTypeChoiceRefusal, readCanonicalGates, readStoredCanonicalFields, reconcileCanonicalFields, withCanonicalPayload, type CanonicalGates, type CanonicalPayload } from "../services/memory/memoryCanonicalFields.js"; // §4 MemoryType (3803, H40) and §9 occurrence-time place text (3804, H71); on this line so no cited line moves
import {
  authorizeParticipantCommand,
  commandTypeForPatch,
  dispatchMemoryCommand,
  guardLifecycle,
  loadMemoryForCommand,
  type CommandOutcome,
} from "../services/memory/MemoryDomainService.js";
const router = Router();
const UUID_RE = /^[0-9a-f-]{36}$/i;
function isUuid(s: string) { return UUID_RE.test(s); }

// ── Hidden-Gem location protection for memory reads (Media v2 P1b) ─────────────
//
// A memory carries an exact location_lat/location_lng that reaches non-owner
// viewers (the public discovery feed, and any shared/visible single memory). If
// that coordinate sits on a protected Hidden Gem it de-anonymizes a location the
// gem guard hides. So do its place_id and canonical_location_id, which anybody may
// look up. All are asked by position (gemCeilingAtPlace), never by the city: its
// owner types that, and with another text or none no gem was looked for at all.
// Fail-closed: a gem-lookup failure coarsens every non-owner read.

interface MemoryGemContext {
  near: GemPlaceContext; named?: ReadonlyMap<string, GemPoint>;
  determined: boolean; audience?: AudienceCeilings; // §3.6 (3997, H33): the owners' per-audience publication ceilings, read with the gems so every non-owner door that loads one has the other
}

async function loadMemoryGemContext(
  db: SupabaseClient,
  rows: any[], // as they will be served: after placesForViewer, because the owner's correction can name another place
): Promise<MemoryGemContext> {
  try {
    const named = await loadNamedLocations(db, rows);
    const near = await loadGemPlaceContext(db, [
      ...rows.map((r) => ({ placeId: r?.place_id ?? null, ...pointOf(r) })), ...named.values(),
    ]);
    return { near, named, determined: true, audience: await loadAudienceCeilings(db, rows) }; // never throws: an unreadable policy is a clamp, not an exception
  } catch {
    return { near: { gems: [] }, determined: false, audience: await loadAudienceCeilings(db, rows) };
  }
}

/**
 * Coarsen a raw memory row's location (snake_case) to the STRICTER of two
 * independent ceilings, for a non-owner viewer:
 *
 *   1. the Hidden-Gem ceiling — a property of the PLACE. "Is this coordinate
 *      sitting on a gem whose own guard hides it?" Fail-closed when the gem
 *      status could not be determined.
 *   2. the owner's §10 `location_precision` rung — a property of the OWNER'S
 *      CHOICE. "How precisely may this Memory of mine be published to anyone
 *      who is not me?" Read only when `memory_location_precision_enabled` is
 *      on, because production does not have the column (see migration 2338).
 *
 * These answer different questions and neither subsumes the other: a Memory at
 * an unremarkable address has no gem to protect it, and a Memory on a protected
 * gem is coarsened however permissive its owner's rung is.
 *
 * Owner bypass. Both ceilings absent ⇒ row returned unchanged, which with the
 * flag off is byte-for-byte the pre-2338 behaviour. Operates before mapMemory /
 * enrichMemories so the coarsened values flow through every projection.
 */
function protectMemoryRow(
  row: any,
  ctx: MemoryGemContext,
  viewerId: string,
  precisionEnabled: boolean,
): any {
  if (row?.owner_id === viewerId) return row; // owner sees their own exact
  const at = { placeId: row?.place_id ?? null, ...pointOf(row) };
  const named = ctx.named?.get(String(row?.canonical_location_id));
  const gemCeiling: LocationVisibilityTier | null = ctx.determined
    ? strictestOf(gemCeilingAtPlace(ctx.near, at), named ? gemCeilingAtPlace(ctx.near, named) : null)
    : UNDETERMINED_GEM_CEILING; // fail-closed
  // Flag off ⇒ 'exact' ⇒ contributes no constraint, so `ceiling` collapses to
  // exactly the gem ceiling and this function is a no-op wherever it was before.
  // Flag on ⇒ the row's rung; a row that does not carry the key, or carries
  // null / a value off the ladder, is clamped to 'hidden' — the read-side
  // normalization that keeps an unreadable policy from being served as 'exact'.
  const ownerPrecision = withAudienceCeiling(publicationPrecision(row, precisionEnabled), ctx.audience, row); // §3.6/§28.7 (3997, H33): never finer than the owner's ceiling for this Memory's audience
  const ceiling = resolveMemoryLocationCeiling(ownerPrecision, gemCeiling);
  if (ceiling == null) return row; // no constraint from either source → unchanged
  const d = coarsenMemoryLocation(row, ceiling);
  return {
    ...row, ...(ceiling === "place" ? {} : { place_id: null, canonical_location_id: null, event_id: null }), // §AL: a place / venue / event id IS a location at venue precision — served to a non-owner only at the exact / venue rung (an unreadable gate, a missing or off-ladder rung, or a gem ceiling coarser than a venue gives none)
    location_city: d.city,
    location_country: d.country,
    location_lat: d.lat, // coarse grid-snapped — never the exact stored coord
    location_lng: d.lng,
  };
}

// ── Feature flag ───────────────────────────────────────────────────────────────

// FL-04: removed the dead memoriesEnabled() helper — it was never called and
// failed OPEN, contradicting the fail-closed isFlagEnabled contract. The Memories
// routes are intentionally ungated (backend is live).

// ── Visibility helpers ─────────────────────────────────────────────────────────
//
// §23's `canReadMemory(userId, memoryId, surface)`, the accepted-crew rule and
// the bidirectional block check MOVED to `services/memory/memoryReadPolicy.ts`.
// Nothing in the ladder changed; what changed is that it is no longer
// module-private, which was the CEILING census-highlights-memories H205 stated
// on itself. §16's Compass accessors now call the same function rather than
// adding a fourth transcription of the rule to the repository.
import {
  VISIBILITY_VALUES,
  canOpenMemory, canReadMemory,
  canPublishMemory,
  acceptedCrewOfTrip, blockedAmong, isAcceptedMembershipRow,
  isBlocked,
  type MemoryReadSurface,
} from "../services/memory/memoryReadPolicy.js"; import { retainedAccessOf } from "../lib/tripRetainedRecordGuard.js"; import { readBlockDirections } from "../lib/exclusionSet.js"; // census-telegraph T220; on this line so no cited line moves

export type { MemoryReadSurface };


/**
 * The viewer's block set, in both directions, as an explicit result.
 *
 * Fail CLOSED, and the reason it returns a discriminated result rather than a
 * Set is that a Set has no way to say "I could not establish this". supabase-js
 * RESOLVES on a DB error, so `data ?? []` on an errored blocks query yields an
 * EMPTY set — nothing filtered — which reads at the call site exactly like "this
 * viewer has blocked nobody". That is how a transient blocks-table failure
 * turns into a feed that serves blocked owners' content (audit MEM·M6, and
 * §28.11: "never swallow projection/schema failures into plausible-looking
 * empty history without structured error state").
 */
async function loadBlockedIds(
  sc: any,
  viewerId: string,
): Promise<{ ok: true; ids: Set<string> } | { ok: false; error: unknown }> {
  // census-telegraph T220: both directions through the shared reader, readBlockDirections —
  // each read WHOLE by key — and EVERY failure (a returned error, a thrown read, an answer
  // that is not a row list, a row naming nobody) `ok: false`, kept in this function's shape.
  const blocks = await readBlockDirections(sc, viewerId);
  if (!blocks.ok) {
    return { ok: false, error: blocks.reason };
  }
  return {
    ok: true,
    ids: new Set<string>([
      ...blocks.ids, // both directions: everyone the viewer blocked, and everyone who blocked them
      // (this set feeds a DB-side `.not(owner_id in …)`; one range-less read per direction was cut at db-max-rows, and the owners past the cut were served)
    ]),
  };
}

// ── Schemas ────────────────────────────────────────────────────────────────────

const createMemorySchema = z.object({
  title: z.string().max(300).nullable().optional(),
  caption: z.string().max(2000).nullable().optional(),
  visibility: z.enum(VISIBILITY_VALUES).default("friends_only"),
  allowedUserIds: z.array(z.string().uuid()).max(200).optional().default([]),
  hiddenUserIds: z.array(z.string().uuid()).max(200).optional().default([]),
  tripId: z.string().uuid().nullable().optional(),
  eventId: z.string().uuid().nullable().optional(),
  placeId: z.string().max(200).nullable().optional(),
  locationCity: z.string().max(200).nullable().optional(),
  locationCountry: z.string().max(200).nullable().optional(),
  locationLat: z.number().min(-90).max(90).nullable().optional(),
  locationLng: z.number().min(-180).max(180).nullable().optional(),
  canonicalLocationId: z.string().uuid().nullable().optional(),
  // §10 — the owner's ceiling on how precisely this Memory may be published.
  // OPTIONAL, and left undefined the column keeps its DEFAULT 'exact', so a
  // client that has never heard of it creates exactly what it created before.
  locationPrecision: z.enum(MEMORY_LOCATION_PRECISIONS).optional(),
  startsAt: z.string().datetime({ offset: true }).nullable().optional(),
  endsAt: z.string().datetime({ offset: true }).nullable().optional(),
  state: z.enum(["draft", "published"]).default("published"),
  taggedUserIds: z.array(z.string().uuid()).max(50).optional().default([]), memoryType: z.enum(MEMORY_TYPES).optional(), placeDisplayNameAtOccurrence: z.string().max(OCCURRENCE_NAME_MAX).nullable().optional(), // §4 the owner's MemoryType (omitted = the 3803 DEFAULT, Q-H40); §9 a provider pick's name as the owner saw it (3804)
});

const memoryEditFieldsSchema = z.object({
  title: z.string().max(300).nullable().optional(),
  caption: z.string().max(2000).nullable().optional(),
  visibility: z.enum(VISIBILITY_VALUES).optional(),
  allowedUserIds: z.array(z.string().uuid()).max(200).optional(),
  hiddenUserIds: z.array(z.string().uuid()).max(200).optional(),
  placeId: z.string().max(200).nullable().optional(),
  locationCity: z.string().max(200).nullable().optional(),
  locationCountry: z.string().max(200).nullable().optional(),
  locationLat: z.number().min(-90).max(90).nullable().optional(),
  locationLng: z.number().min(-180).max(180).nullable().optional(),
  canonicalLocationId: z.string().uuid().nullable().optional(),
  locationPrecision: z.enum(MEMORY_LOCATION_PRECISIONS).optional(),
  startsAt: z.string().datetime({ offset: true }).nullable().optional(),
  endsAt: z.string().datetime({ offset: true }).nullable().optional(),
  state: z.enum(["draft", "published", "archived"]).optional(), memoryType: z.enum(MEMORY_TYPES).nullable().optional(), placeDisplayNameAtOccurrence: z.string().max(OCCURRENCE_NAME_MAX).nullable().optional(), // §4 MemoryType (null = no type); §9 occurrence text, applied ONLY with a change of place (memoryCanonicalFields)
});

const patchMemorySchema = memoryEditFieldsSchema.extend({
  expected: memoryEditFieldsSchema.extend({ state: z.enum(["draft", "published", "archived", "removed", "deleted"]).optional() }).strict().optional(),
}).strict();

const addItemSchema = z.object({
  mediaUrl: z.string().refine((v) => Boolean(appStorageUrlInfo(v)) || memoryItemMediaUrlAccepted(v, configuredStorageOrigin()), { message: MEMORY_MEDIA_URL_REFUSAL }), // Accept the canonical bare key returned by /media/upload and the existing absolute-URL policy; SQL verifies canonical ownership.
  mediaType: z.string().min(1).max(100).default("image/jpeg"),
  caption: z.string().max(500).nullable().optional(),
  position: z.number().int().min(0).default(0),
});

const patchTagSchema = z.object({
  action: z.enum(["approve", "remove"]),
});

// ── §17 command plumbing for the handlers below ───────────────────────────────

/**
 * Render a MemoryDomainService outcome that is NOT a success.
 *
 * Two refusal shapes, deliberately kept apart. A `rejection` is command-shaped
 * — a §5 illegal transition, a §23 capability refusal, the kernel being absent
 * — and carries a §24 reason code the client can switch on; lib/memoryCommandBus
 * .sendMemoryCommandRejection owns that mapping so every route answers the same
 * refusal the same way. An `http` error is everything else (an unreadable table,
 * a write that matched zero rows) and keeps the exact code, status and message
 * the handler used before this lane, so no existing client sees a new shape for
 * an old failure.
 */
function sendCommandFailure(
  req: any,
  res: any,
  outcome: Extract<CommandOutcome<unknown>, { ok: false }>,
): void {
  if ("rejection" in outcome) {
    sendMemoryCommandRejection(res, outcome.rejection, req.log);
    return;
  }
  const e = outcome.http;
  sendError(res, e.code as any, e.message, e.exposeDetail ? { exposeDetail: true } : undefined);
}

/**
 * Read the §19 Idempotency-Key header, or answer 400.
 *
 * Absent header => a fresh UUID, i.e. the request is not idempotent — exactly
 * what every Memory write did before this lane, so an unaware client is not
 * given a dedup window keyed on something it did not choose.
 */
function requireIdempotencyKey(req: any, res: any): string | null {
  const env = readMemoryCommandEnvelope(req);
  if (!env.ok) { sendError(res, "invalid_payload", env.message); return null; }
  return env.idempotencyKey;
}

// ── Notification helper ────────────────────────────────────────────────────────

async function notifyTagged(sc: any, memory: any, taggedUserId: string): Promise<void> {
  try {
    const { data: owner } = await sc
      .from("profiles")
      .select("name, handle, expo_push_token")
      .eq("id", memory.owner_id)
      .maybeSingle();

    const { data: tagged } = await sc
      .from("profiles")
      .select("expo_push_token")
      .eq("id", taggedUserId)
      .maybeSingle();

    if (tagged?.expo_push_token) {
      const ownerNameAllowed = await nameVisibleFor(sc, memory.owner_id); const across = await identityWithheldAcrossBlocks(sc, taggedUserId, [memory.owner_id]); // across a block the tagged person hears of the tag, which they may remove, and not who made it
      const ownerName = across.withhold(memory.owner_id) ? "Someone" : truncateDisplayName(ownerNameAllowed
        ? (owner?.name ?? (owner?.handle ? `@${owner.handle}` : "Someone"))
        : (owner?.handle ? `@${owner.handle}` : "Someone"));
      await sendPushWithRetry(sc, { userId: taggedUserId, tokens: [tagged.expo_push_token] }, {
        title: "You were tagged in a Memory",
        body: `${ownerName} tagged you in a memory. Tap to approve or remove.`,
        data: { screen: "memory", memoryId: memory.id, actionUrl: `/memory/${memory.id}` },
      });
    }

    // supabase-js resolves rather than throws on a DB error, so the old
    // `.then(()=>{}).catch(()=>{})` discarded a failed insert silently — and this
    // notification is how the tagged user learns they can approve/remove the tag.
    // Still non-fatal, but a failure is now visible in the server log.
    const { error: notifErr } = await insertInAppNotice(sc, {
      user_id: taggedUserId,
      actor_id: memory.owner_id,
      event_type: "trip.memory_tagged",
      category: "trips", action_url: `/memory/${memory.id}`, // testing-mode WP-06: the tap lands on the screen that hosts the approval
      title: "You were tagged in a Memory",
      body: "Tap to approve or remove the tag.",
      metadata: { memoryId: memory.id, memoryTitle: memory.title },
    });
    if (notifErr) {
      logger.warn({ err: notifErr, taggedUserId, memoryId: memory.id },
        "notifyTagged: notifications insert failed — tagged user not informed in-app");
    }
  } catch (err) {
    // Non-fatal, but observable.
    logger.warn({ err, taggedUserId, memoryId: memory?.id }, "notifyTagged: unexpected error");
  }
}

async function notifyLike(sc: any, memoryId: string, ownerId: string, likerId: string): Promise<void> {
  try {
    if (ownerId === likerId) return;
    const { data: liker } = await sc
      .from("profiles")
      .select("name, handle")
      .eq("id", likerId)
      .maybeSingle();
    const { data: owner } = await sc
      .from("profiles")
      .select("expo_push_token")
      .eq("id", ownerId)
      .maybeSingle();
    if (owner?.expo_push_token) {
      const likerNameAllowed = await nameVisibleFor(sc, likerId);
      const likerName = truncateDisplayName(likerNameAllowed
        ? (liker?.name ?? (liker?.handle ? `@${liker.handle}` : "Someone"))
        : (liker?.handle ? `@${liker.handle}` : "Someone"));
      await sendPushWithRetry(sc, { userId: ownerId, tokens: [owner.expo_push_token] }, {
        title: "New like on your Memory",
        body: `${likerName} liked your memory.`,
        data: { screen: "memory", memoryId },
      });
    }
  } catch {
    // Non-fatal
  }
}

// ── POST /memories ─────────────────────────────────────────────────────────────

router.post("/memories", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const parsed = createMemorySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }
  const d = parsed.data;

  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  // §5. A create names its own starting state. The schema admits draft or
  // published; neither is a transition, but naming them through the same
  // vocabulary is what lets the event payload carry a §5 `to_state` rather than
  // the legacy column value.
  const createState = lifecycleStateOf(d.state);

  // §23 `canPublishMemory(userId, memoryId, audience)`. It refuses only the
  // audiences canReadMemory could deliver to NOBODY - a crew audience with no
  // trip, a crew audience whose owner is not accepted crew, and a custom
  // audience with an empty list - so a user is never told their Memory is
  // shared with people it reaches none of. See
  // services/memory/memoryReadPolicy.ts for why those three and no others.
  const publishable = await canPublishMemory(
    sc,
    user.id,
    { owner_id: user.id, trip_id: d.tripId ?? null, allowed_user_ids: d.allowedUserIds },
    d.visibility,
  );
  if (!publishable.ok) {
    sendError(res, "conflict", publishable.message, { exposeDetail: true, reason: publishable.reason });
    return;
  } if (d.tripId && !(await isAcceptedTripMember(sc, d.tripId, user.id))) { /* also whoever has the record of an ended trip, whose page offers them these */ sendError(res, "forbidden", "You can only put a memory on a trip you are on, or were on until it ended."); return; }

  const precisionGate = await readMemoryPrecisionGate(sc); const precisionEnabled = precisionColumnSelectable(precisionGate); const precisionClamp = precisionClampApplies(precisionGate);

  // A client may not name a column this database does not have: PostgREST fails
  // the WHOLE insert on an unknown key (PGRST204), so an accepted-but-unwritable
  // field would take Memory creation to 100% failure. With the flag off, a
  // locationPrecision the client sent is dropped — the same posture
  // routes/highlights.ts documents for media_thumbnail_url.
  //
  // `undefined` rather than a conditional spread, deliberately. Measured against
  // the installed @supabase/supabase-js: an undefined property is dropped from
  // the request entirely — it appears neither in the JSON body nor in a
  // `columns=` parameter — so with the flag off this insert is byte-identical on
  // the wire to the pre-2338 one. A spread would have produced the same request
  // but a payload that `src/scripts/checkWritePathColumns.ts` cannot resolve
  // statically, which trades a real guarantee for a cosmetic one: that check is
  // the thing standing between this route and the PGRST204 outage above.
  // Write-side normalization: only an exact ladder value is ever named; anything
  // else leaves the column to its DEFAULT (whose value is the owner's pending
  // decision, not this route's).
  if (precisionGate === "unreadable" && d.locationPrecision !== undefined) { sendError(res, "degraded_unavailable", PRECISION_GATE_UNREADABLE_MESSAGE); return; } const precisionValue = precisionEnabled ? normalizeMemoryPrecisionForWrite(d.locationPrecision) : undefined; const canonGates = await readCanonicalGates(sc); const typeRefusal = ownerTypeChoiceRefusal(canonGates.memoryType, d.memoryType); if (typeRefusal) { sendError(res, typeRefusal.code, typeRefusal.message); return; } // §4 (3803): an owner's type is refused, never dropped, when it cannot be kept

  const insertRow = {
    location_precision: precisionValue, memory_type: memoryTypeForWrite(canonGates.memoryType, d.memoryType), place_display_name_at_occurrence: occurrenceNameForWrite(canonGates.occurrenceName, d.placeId, d.placeDisplayNameAtOccurrence), // undefined = not named (column absent, or nothing to say): the 3803 DEFAULT / 3804 trigger decide
    owner_id: user.id,
    title: d.title ?? null,
    caption: d.caption ?? null,
    visibility: d.visibility,
    allowed_user_ids: d.allowedUserIds,
    hidden_user_ids: d.hiddenUserIds,
    trip_id: d.tripId ?? null,
    event_id: d.eventId ?? null,
    place_id: d.placeId ?? null,
    location_city: d.locationCity ?? null,
    location_country: d.locationCountry ?? null,
    location_lat: d.locationLat ?? null,
    location_lng: d.locationLng ?? null,
    canonical_location_id: d.canonicalLocationId ?? null,
    starts_at: d.startsAt ?? null,
    ends_at: d.endsAt ?? null,
    state: d.state,
  };

  const created = await dispatchMemoryCommand<any>({
    sc,
    commandType: "CREATE_MEMORY",
    memoryId: null, // assigned by the kernel / the database
    actorUserId: user.id,
    idempotencyKey,
    payload: {
      to_state: createState,
      visibility: d.visibility,
      write: insertRow, tagged_user_ids: d.taggedUserIds, // 3911: the participants, tagged as PENDING in the kernel's own transaction (2711 ignores the key; the route then tags below, as before)
      select: precisionEnabled ? MEMORY_CREATE_SELECT_WITH_PRECISION : MEMORY_CREATE_SELECT,
    },
    legacy: async () => {
      const { data, error } = await sc
        .from("memories")
        .insert(insertRow)
        .select((precisionEnabled ? MEMORY_CREATE_SELECT_WITH_PRECISION : MEMORY_CREATE_SELECT) as any)
        .single();
      if (error) {
        req.log.error({ err: error }, "memories: create failed");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      return { ok: true, body: data };
    },
  });

  if (!created.ok) { sendCommandFailure(req, res, created); return; }
  const memory = created.body;

  // Tag users if provided. §17 ADD_PERSON — the participant set is part of the
  // Memory, and a replay of CREATE_MEMORY must not tag anyone twice, which is
  // why this is skipped on a duplicate: the original command already did it.
  const kernelTagged = created.taggedUserIds ?? null; if (kernelTagged !== null) { for (const uid of kernelTagged) notifyTagged(sc, memory, uid); } else if (d.taggedUserIds.length > 0 && !created.duplicate) { // 3911: an array is the kernel's answer — it tagged exactly these, in the create's transaction, and nothing is written here; null (2711, kernel off) keeps the pre-3911 insert below, and a replay is skipped as before
    const tagRows = d.taggedUserIds
      .filter((uid) => uid !== user.id)
      .map((uid) => ({
        memory_id: (memory as any).id,
        tagged_user_id: uid,
        status: "pending",
      }));

    if (tagRows.length > 0) {
      // `.then(undefined, () => {})` — MEASURED THIS SESSION: that is a
      // REJECTION handler, and supabase-js RESOLVES on a database error, so it
      // never ran for the failure it was written to absorb. The tag insert
      // failing meant nobody was tagged, no notification row was written, and
      // the route answered 201 with a `taggedUserIds` the caller had every
      // reason to believe had landed. Not fatal to the Memory — the Memory is
      // created and correct — so the response stays 201, but the failure is now
      // visible in the log and the per-user notification loop is skipped rather
      // than told about tags that do not exist.
      const { error: tagErr } = await sc.from("memory_tags").insert(tagRows);
      if (tagErr) {
        req.log.error({ err: tagErr, memoryId: (memory as any).id, count: tagRows.length },
          "memories: create tagged nobody — memory_tags insert failed");
      } else {
        for (const uid of d.taggedUserIds.filter((u) => u !== user.id)) {
          notifyTagged(sc, memory, uid);
        }
      }
    }
  }

  // Phase 14 — a memory made at a recommended event/place is the strongest
  // realized-outcome signal; link it back to the originating recommendation.
  const outcomeAnchorId = d.eventId ?? d.placeId ?? d.tripId ?? null;
  void linkOutcomeSignal(sc, user.id, outcomeAnchorId, "made_memory", "route:memory_create");

  const createdCanon = await reconcileCanonicalFields(sc, { memoryId: String((memory as any).id), ownerId: user.id, gates: canonGates, intended: { memoryType: memoryTypeForWrite(canonGates.memoryType, d.memoryType), occurrenceName: occurrenceNameForWrite(canonGates.occurrenceName, d.placeId, d.placeDisplayNameAtOccurrence) } }); if (!createdCanon.ok) { req.log.error({ memoryId: (memory as any).id, detail: createdCanon.detail }, "memories: create could not confirm the type / occurrence name — refusing rather than answering as if it held"); sendError(res, "degraded_unavailable", "Your Memory was saved, but its details could not be confirmed. Please try again."); return; } res.status(201).json({ memory: mapMemory(withCanonicalPayload(memory as object, createdCanon.payload), user.id) }); // §4/§9 (3803/3804): the kernel path names a fixed column list; this writes what the route meant. A retry is a duplicate of the same command and reconciles again
});

// ── Public Memories for one selected place ────────────────────────────────────
//
// The place is part of the query, so ordering, the page limit and the cursor all
// apply to Memories that belong to it. Three things keep this from leaking:
//   * the database only matches a stored location the owner's rung lets this
//     viewer see at that precision (migration 4377 / the PostgREST predicates);
//   * each candidate is then served exactly as the feed serves it (Hidden-Gem,
//     audience and correction ceilings included) and kept only if the SERVED row
//     still shows the place, so a coarsened field never decides membership;
//   * the cursor is the last row RETURNED, and one is emitted only when another
//     matching row follows, so neither it nor the page size says anything about
//     rows the viewer cannot see at this place.
// A stretch of 10 full batches without enough matches ends the request rather
// than scanning without bound.
const SCOPED_BATCH_MAX = 100;
const SCOPED_BATCH_ROUNDS = 10;

async function readScopedMemoryPage(a: {
  sc: any; log: RouteLog; viewerId: string; scope: MemoryPlaceScope; limit: number;
  cursor: MemoryFeedCursor | null; useProjection: boolean; precisionEnabled: boolean;
  clamp: boolean; blockedSet: Set<string>; openOwners: Set<string>;
}): Promise<{ ok: true; rows: any[]; nextCursor: string | null } | { ok: false; error?: undefined }> {
  const { sc, log, viewerId, scope, limit } = a;
  // The rung cannot be read, so every non-owner location is withheld: nothing
  // is published at any place. Own Memories are not covered by this shortcut.
  if (!a.useProjection && a.clamp && !a.precisionEnabled) return { ok: true, rows: [], nextCursor: null };

  const batchSize = Math.min(SCOPED_BATCH_MAX, Math.max(limit + 1, 25));
  const matched: any[] = [];
  let at = a.cursor?.at ?? null;
  let id = a.cursor?.id ?? null;
  let exhausted = false;

  for (let round = 0; round < SCOPED_BATCH_ROUNDS && matched.length <= limit && !exhausted; round++) {
    let raw: any[];
    if (a.useProjection) {
      const { data, error } = await (sc as any).rpc("memory_public_feed_scoped", {
        p_viewer: viewerId, p_limit: batchSize, p_cursor_at: at, p_cursor_id: id,
        p_canonical: scope.canonical, p_city: scope.city, p_country: scope.country,
      });
      if (error) { log.error({ err: error }, "memories: scoped public feed projection failed"); return { ok: false }; }
      raw = (data ?? []) as any[];
    } else {
      let q: any = sc
        .from("memories")
        .select((a.precisionEnabled ? MEMORY_SELECT_WITH_PRECISION : MEMORY_SELECT) as any)
        .eq("state", "published")
        .eq("visibility", "public")
        .not("hidden_user_ids", "cs", `{${viewerId}}`)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(batchSize);
      if (scope.canonical !== null) q = q.eq("canonical_location_id", scope.canonical);
      if (scope.city !== null) q = q.eq("location_city", scope.city);
      if (scope.country !== null) q = q.eq("location_country", scope.country);
      if (a.precisionEnabled) q = q.or(`owner_id.eq.${viewerId},location_precision.in.(${rungsThatShowScope(scope).join(",")})`);
      if (a.blockedSet.size > 0) q = q.not("owner_id", "in", leaveOut(a.blockedSet).first);
      if (at !== null) q = id !== null ? q.or(`created_at.lt.${at},and(created_at.eq.${at},id.lt.${id})`) : q.lt("created_at", at);
      const { data, error } = await q;
      if (error) { log.error({ err: error }, "memories: scoped discovery failed"); return { ok: false }; }
      raw = (data ?? []) as any[];
    }
    if (raw.length === 0) { exhausted = true; break; }
    if (raw.length < batchSize) exhausted = true;
    const last = raw[raw.length - 1];
    at = String(last.created_at); id = String(last.id);
    if (!(await openOwnersOf({ sc, log, viewerId, rows: raw, blockedSet: a.blockedSet, openOwners: a.openOwners, where: "memories at a place" }))) return { ok: false };
    const checks = await Promise.all(raw.map((m) => canReadMemory(sc, m, viewerId, "public_feed", undefined, undefined, { isOpen: (owner) => a.openOwners.has(owner) })));
    const candidates = raw.filter((m, i) => checks[i] && !a.blockedSet.has(m.owner_id as string));
    if (candidates.length === 0) continue;
    const served = await enrichMemories(sc, candidates, viewerId, a.clamp, log);
    if (!served.ok) return { ok: false };
    const byId = new Map<string, any>(served.rows.map((r: any) => [String(r.id), r]));
    for (const m of candidates) {
      const s = byId.get(String(m.id));
      if (s && servedRowMatchesScope({ canonical_location_id: s.canonicalLocationId, location_city: s.locationCity, location_country: s.locationCountry }, scope)) matched.push(m);
    }
  }

  if (matched.length === 0 && !exhausted) return { ok: false }; // could not finish the search: say so rather than say "none"
  const page = matched.slice(0, limit);
  const more = matched.length > limit || (!exhausted && page.length > 0);
  return { ok: true, rows: page, nextCursor: more ? formatFeedCursor(page[page.length - 1]) : null };
}

// ── GET /memories (discovery feed) ────────────────────────────────────────────

router.get("/memories", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // A request that names a place is answered for that place or refused. It is
  // never answered as the general feed: that would show every place for one.
  const placeScope = parseMemoryPlaceScope(req.query as Record<string, unknown>);
  if (placeScope.kind === "invalid") { sendError(res, "invalid_payload", placeScope.message); return; }
  const scoped = placeScope.kind === "scoped" ? placeScope.scope : null;
  const scopedLimit = scoped ? Number(typeof req.query.limit === "string" ? req.query.limit : 30) : null;
  if (scoped && (!Number.isInteger(scopedLimit) || (scopedLimit as number) < 1)) { sendError(res, "invalid_payload", "Choose a valid page size."); return; }
  const scopedCursor = scoped ? parseFeedCursor(typeof req.query.cursor === "string" ? req.query.cursor : (req.query.cursor === undefined ? null : "\u0000")) : null;
  if (scopedCursor === "bad") { sendError(res, "invalid_payload", "That page link is not valid."); return; }

  const limit = scoped ? Math.min(scopedLimit as number, 100) : Math.min(Number(req.query.limit ?? 30), 100);
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : null;

  const precisionGate = await readMemoryPrecisionGate(sc); const precisionEnabled = precisionColumnSelectable(precisionGate); const precisionClamp = precisionClampApplies(precisionGate);

  // ── Two defects lived in the shape this route used to have ─────────────────
  //
  // 1. `.limit(n)` ran in the DATABASE and the block filter ran afterwards in
  //    TypeScript, so a page silently shrank by however many blocked owners it
  //    happened to contain — request 30, receive 27. And because `nextCursor` is
  //    emitted only when `visible.length === limit`, that shrunken page also
  //    ENDED the feed: one blocked owner anywhere in the first page and the
  //    viewer's discovery feed simply stopped, with more rows behind it.
  //
  // 2. Far worse: the feed never consulted `hidden_user_ids` at all. Every
  //    OTHER read path routes through canReadMemory, whose comment states that
  //    "a hidden viewer is denied for EVERY visibility mode" (audit MEM·M1) —
  //    but the feed did not call it. A user the owner had explicitly hidden
  //    read that owner's public Memories in the global discovery feed. The fix
  //    for MEM·M1 landed inside the helper; the one path that bypassed the
  //    helper never got it.
  //
  // Both are the same architectural mistake, and the spec names it: §10 "public
  // search only queries public derivatives, never private canonical storage
  // followed by post-query filtering", restated as a prohibition in §28.6.
  // Post-query filtering is not merely inelegant — it is how a filter goes
  // missing, because nothing about the query says which predicates are owed.
  //
  // So every privacy predicate now runs INSIDE the query, and LIMIT applies to
  // the already-filtered set. Two ways to do that, and both are here:
  //
  //   • `memory_public_feed_projection_enabled` ON → the §18
  //     PublicMemoryProjection (migration 2338): one RPC, all predicates in
  //     SQL, and a return shape that does not even contain the owner's
  //     allow/hide lists.
  //   • OFF → the PostgREST path below, carrying the same predicates as query
  //     filters. It exists because production has neither the function nor the
  //     column, and the leak had to close there too.
  //
  // Both paths are exercised in src/test/memoriesPublicFeedPrivacy.test.ts, and
  // the derivative's SQL was additionally rehearsed against portava-ci with the
  // five-row fixture (public / only_me / draft / hidden-from-viewer / blocked
  // owner) that it must reduce to one.
  const blockList = await loadBlockedIds(sc, user.id);
  if (!blockList.ok) {
    req.log.error({ err: blockList.error }, "memories: block lookup failed — failing closed");
    sendError(res, "db_error", "Could not resolve block state");
    return;
  }
  const blockedSet = blockList.ids;

  const useProjection = await isFlagEnabled(sc, "memory_public_feed_projection_enabled");

  // One batch of the general feed, newest first, older than `before`. Both
  // paths carry every predicate described above.
  const readFeed = async (before: string | null, take: number): Promise<FeedBatch> => {
    if (useProjection) {
      const { data, error } = await (sc as any).rpc("memory_public_feed", { p_viewer: user.id, p_limit: take, p_cursor: before });
      if (error) { req.log.error({ err: error }, "memories: public feed projection failed"); return { ok: false, error }; }
      return { ok: true, rows: (data ?? []) as any[] };
    }
    let q = sc
      .from("memories")
      .select((precisionEnabled ? MEMORY_SELECT_WITH_PRECISION : MEMORY_SELECT) as any)
      .eq("state", "published")
      .eq("visibility", "public")
      // MEM·M1 on the surface that was missing it: a viewer the owner hid never
      // reaches the feed's result set in the first place.
      .not("hidden_user_ids", "cs", `{${user.id}}`)
      .order("created_at", { ascending: false })
      .limit(take);

    if (blockedSet.size > 0) {
      // As many of them as the address of the read has room for (lib/idParts.ts):
      // blocked people, and the closed accounts found on the way. The rows of
      // everybody else in the set are dropped after the read, and the page is
      // filled up behind them.
      (q as any) = (q as any).not("owner_id", "in", leaveOut(blockedSet).first);
    }
    if (before) {
      (q as any) = (q as any).lt("created_at", before);
    }

    const { data, error } = await q;
    if (error) { req.log.error({ err: error }, "memories: discovery failed"); return { ok: false, error }; }
    return { ok: true, rows: (data ?? []) as any[] };
  };

  // The owners of the page whose account was asked about and is open.
  const openOwners = new Set<string>();
  let page: { ok: true; rows: any[]; nextCursor: string | null } | { ok: false; error?: { message: string } };
  if (scoped) {
    page = await readScopedMemoryPage({
      sc, log: req.log, viewerId: user.id, scope: scoped, limit, cursor: scopedCursor as MemoryFeedCursor | null,
      useProjection, precisionEnabled, clamp: precisionClamp || useProjection, blockedSet, openOwners,
    });
  } else {
    // An owner whose account is closed (lib/contentOwnerAccounts.ts) is the one
    // condition the query cannot carry: it depends on when a suspension ends.
    // Their rows are dropped here, and the page is filled up behind them, so that
    // a page of closed accounts is not taken for the end of the feed.
    page = await readFeedOfOpenOwners({ sc, log: req.log, viewerId: user.id, limit, cursor, blockedSet, openOwners, read: readFeed });
  }
  if (!page.ok && page.error) { sendError(res, "db_error", page.error.message); return; }
  if (!page.ok) { sendError(res, "degraded_unavailable", "Could not load memories. Please try again."); return; }
  const rows = page.rows;

  // Defence in depth, not the filter. Every predicate above already ran in the
  // database; this re-asserts the verdict on the public surface so that a
  // future edit to either query cannot reintroduce the leak silently. It can
  // only ever remove rows, never add them, and on a correct query it removes
  // none — which is what the mutation test in memoriesPublicFeedPrivacy asserts.
  const feedChecks = await Promise.all(
    rows.map((m) => canReadMemory(sc, m, user.id, "public_feed", undefined, undefined, { isOpen: (owner) => openOwners.has(owner) })),
  );
  const visibleRaw = rows.filter((m, i) => feedChecks[i] && !blockedSet.has(m.owner_id as string));

  // Location protection (fail-closed): the stricter of the Hidden-Gem ceiling
  // and the owner's §10 precision rung. It is applied INSIDE `enrichMemories`
  // now — see that function's header for why it moved — so this handler states
  // the ceiling and not the mechanism.
  //
  // `|| useProjection` closes a flag-COMBINATION hazard. The derivative always
  // returns `location_precision` (it cannot exist without migration 2338), so a
  // database where someone turned the projection flag on and left the precision
  // flag off would serve rows that carry an owner's narrowed rung while ignoring
  // it — a privacy regression produced by a configuration nobody intended.
  // Neither flag may widen disclosure; only narrow it.
  const clampPrecision = precisionClamp || useProjection;
  // Kept as an alias rather than folded away: `visible` is read below for the
  // saved-collection lookup and the cursor, and both read only `id` and
  // `created_at`, which no coarsening touches. The coarsened rows are the ones
  // `enrichMemories` serializes.
  const visible = visibleRaw;

  const enriched = await enrichMemories(sc, visible, user.id, clampPrecision, req.log);
  if (!enriched.ok) {
    // §28.11 — the helper could not read `memory_items`, so every `cover` on
    // this page would have been `null`. It already logged with the table bound;
    // the refusal is here because only the handler holds `res`.
    sendError(res, "degraded_unavailable", "Could not load memories. Please try again.");
    return;
  }

  // Batch-fetch saved state for the viewer across these memories.
  //
  // §28.11, the DEGRADING half. This block used to be a bare
  // `try { ... } catch { /* non-fatal */ }` with BOTH errors discarded, and
  // supabase-js resolves on a database error — so an unreadable `collections`
  // made every Memory on the page read `isSaved: false` and nothing anywhere
  // recorded it. `isSaved` is a fact about the VIEWER's shelf, not about what
  // happened on the trip, so it degrades rather than refusing (the same
  // asymmetry `enrichMemories` and `GET /memories/:id` apply). What changes is
  // that the outage is now bound to its table and visible in the log.
  const memoryIds = visible.map((m: any) => m.id as string);
  const savedMemoryIds = new Set<string>();
  try {
    const { data: userCols, error: colErr } = await sc
      .from("collections")
      .select("id")
      .eq("owner_id", user.id);
    if (colErr) {
      req.log.error({ err: colErr, table: "collections" },
        "memories: collections read failed — serving the feed with every Memory reading as unsaved");
    }
    const colIds = ((userCols ?? []) as any[]).map((c) => c.id as string);
    if (colIds.length > 0 && memoryIds.length > 0) {
      const { data: savedItems, error: savedErr } = await sc
        .from("collection_items")
        .select("entity_id")
        .eq("entity_type", "memory")
        .in("collection_id", colIds)
        .in("entity_id", memoryIds);
      if (savedErr) {
        req.log.error({ err: savedErr, table: "collection_items" },
          "memories: collection_items read failed — serving the feed with every Memory reading as unsaved");
      }
      for (const s of (savedItems ?? []) as any[]) savedMemoryIds.add(s.entity_id as string);
    }
  } catch (err) {
    // The `catch` is kept for a THROWN client fault (a network reset, a bad
    // URL) — which is a different failure mode from the resolved-with-error one
    // above, and was the only one this block ever handled. It no longer
    // swallows: a caught throw is logged with the same table binding.
    req.log.error({ err, table: "collections" },
      "memories: saved-collection lookup threw — serving the feed with every Memory reading as unsaved");
  }

  res.json({
    memories: enriched.rows.map((m: any) => ({ ...m, isSaved: savedMemoryIds.has(m.id as string) })),
    nextCursor: page.nextCursor,
  });
});

// ── GET /memories/:id ─────────────────────────────────────────────────────────

const MEMORY_SELECT = "id, owner_id, title, caption, visibility, allowed_user_ids, hidden_user_ids, trip_id, event_id, place_id, location_city, location_country, location_lat, location_lng, canonical_location_id, starts_at, ends_at, state, created_at, updated_at";

/**
 * The create-from-trip narrower list (POST /trips/:tripId/memory). Module-level
 * and a bare literal for the same reason as the two above: a select list
 * assembled at the call site is one `check:write-path-columns` cannot resolve.
 */
const TRIP_MEMORY_SELECT = "id, owner_id, title, caption, visibility, trip_id, starts_at, ends_at, state, created_at";

/**
 * The same list plus the §10 precision rung.
 *
 * TWO SELECT CONSTANTS, NOT ONE WITH A CONDITIONAL SUFFIX BUILT AT THE CALL
 * SITE, so that both strings are greppable literals: `check:write-path-columns`
 * resolves string-literal select lists through the AST and would lose sight of
 * a list assembled from fragments, and losing sight of it is precisely how a
 * column reference outlives the migration that created it.
 *
 * Which one a route uses is decided by `memory_location_precision_enabled`, and
 * that flag is a SCHEMA-PRESENCE gate, not a product switch: production has not
 * run migration 2338, and in PostgREST one unknown column fails the WHOLE
 * statement with PGRST100 — a select naming `location_precision` there returns
 * zero rows, not an error anybody sees. Same failure class as migration 0164.
 */
/**
 * POST /memories returns a narrower row than the read paths (no allow/hide
 * lists, no updated_at). Same two-literal rule as MEMORY_SELECT.
 */
const MEMORY_CREATE_SELECT = "id, owner_id, title, caption, visibility, trip_id, event_id, place_id, location_city, location_country, location_lat, location_lng, canonical_location_id, starts_at, ends_at, state, created_at";
const MEMORY_CREATE_SELECT_WITH_PRECISION = "id, owner_id, title, caption, visibility, trip_id, event_id, place_id, location_city, location_country, location_lat, location_lng, canonical_location_id, location_precision, starts_at, ends_at, state, created_at";

const MEMORY_SELECT_WITH_PRECISION = "id, owner_id, title, caption, visibility, allowed_user_ids, hidden_user_ids, trip_id, event_id, place_id, location_city, location_country, location_lat, location_lng, canonical_location_id, location_precision, starts_at, ends_at, state, created_at, updated_at";

/* ============================================================================
 * GET /memories/graph — §13's compression hierarchy over the caller's own
 * Memories, and the Life Chapters projected from it.
 *
 * CENSUS H104 / H105. Section D.1 filed both in group (b) — "the compression
 * hierarchy and Life Chapters are pure functions over `memories`; nothing calls
 * them". `services/memoryProjections/memoryGraph.ts` has been complete and
 * unreachable since it was written. This is the caller.
 *
 * OWNER-ONLY, AND THAT IS NOT A SIMPLIFICATION. §13's hierarchy is built over
 * a person's whole Memory set; there is no audience ladder that makes sense for
 * "a DAY node of somebody else's life", and a node carries `member_memory_ids`
 * for Memories whose individual visibility differs. So the only viewer is the
 * owner, the query is pinned to `owner_id = <caller>`, and there is no
 * `?userId=` parameter to get that wrong with.
 *
 * NOTHING IS COPIED UPWARD (§28.8 / H105). The response projects exactly the
 * `CompressedNode` shape: ids, counts, derived keys and the engine version. No
 * title, no caption, no media url appears anywhere in it, which is what makes a
 * Life Chapter a projection rather than a second copy of the Memory.
 *
 * TIME BASIS IS DECLARED, NOT ASSUMED. §3.1's `occurred_at` does not exist on
 * this schema (H17/H22), so a moment is placed by `starts_at` when the owner
 * gave one and by `created_at` when they did not — which is a RECORDING time,
 * not an occurrence time. The response says how many moments fell back
 * (`momentsOnRecordedTime`) rather than presenting a day bucket built from
 * upload timestamps as if it were a day of someone's life. `occurred_timezone`
 * does not exist either, so day and season buckets are UTC; that is stated in
 * `timezoneBasis` for the same reason.
 *
 * FAIL CLOSED ON THE COMPANION READ. supabase-js RESOLVES on a database error,
 * so `(data ?? [])` on an unreadable `memory_tags` yields a graph in which the
 * owner travelled alone — a confident, wrong answer with no companion chapter
 * in it. Both reads bind `.error` and the route refuses.
 * ============================================================================ */

/**
 * PostgREST puts `.in()` lists in the QUERY STRING. 2 000 uuids is ~74 KB of
 * URL and the request is rejected before it reaches the database — as a
 * transport error, which `(data ?? [])` would then read as "this Memory has no
 * tags". Every batched read on the two projection routes below is chunked at
 * this width, and every chunk's `.error` is checked.
 */
const IN_LIST_CHUNK = 200;

function chunkIds<T>(ids: readonly T[], size = IN_LIST_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size) as T[]);
  return out;
}

/** One page of a life. A person with more Memories than this gets the most recent. */
const GRAPH_MEMORY_LIMIT = 2000;

function countedGraphRows(data: unknown, count: unknown, complete: boolean): data is unknown[] {
  return Array.isArray(data) && typeof count === "number" && Number.isSafeInteger(count)
    && count >= data.length && (data.length > 0 || count === 0)
    && (!complete || count === data.length);
}

const graphMemorySchema = z.object({
  id: z.string().min(1),
  owner_id: z.string().min(1),
  state: z.enum(["draft", "published", "archived"]),
  trip_id: z.string().nullable(),
  place_id: z.string().nullable(),
  canonical_location_id: z.string().nullable(),
  starts_at: z.string().refine((value) => Number.isFinite(Date.parse(value))).nullable(),
  created_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
});

const graphTagSchema = z.object({
  memory_id: z.string().min(1),
  tagged_user_id: z.string().min(1),
  status: z.literal("approved"),
});

const graphBlockSchema = z.object({
  blocker_id: z.string().min(1),
  blocked_id: z.string().min(1),
});

/* ============================================================================
 * The SHARED_CREW half of POST /memories/search.
 *
 * WHY IT IS A SEPARATE RESPONSE SHAPE. A crew search can succeed PARTIALLY, and
 * the single-target shape has nowhere to say so: it carries hits, a count and a
 * projection id, and every one of those reads as complete. So the union adds
 * `members`, `withheldMembers` and `unionComplete`, and the whole point of this
 * change is that a client cannot render the hits without being handed the gap
 * beside them. The idiom is `unenforceableOnFeed` on
 * GET /highlights/resurfacing-controls.
 *
 * WHY A WITHHELD MEMBER IS NOT A 410. For one target, a revoked derivative IS
 * the answer and 410 `gone` is right. For a union it would let any single
 * member's privacy decision blank the crew's shared memory for everyone (a
 * denial-of-service shape) and would announce, by the refusal alone, that
 * somebody revoked something (a privacy leak by inference). See
 * `CREW_UNION_PARTIAL_POLICY` in services/memory/memorySearchService.ts, which
 * also records what the owner has still not decided.
 *
 * WHY A NON-MEMBER GETS 404 AND NOT 403. The same answer
 * GET /trips/:tripId/memories/recap gives one screen over: a 403 would confirm
 * the trip exists and that this person is not on it.
 * ============================================================================ */
async function serveCrewSearch(
  req: any,
  res: any,
  sc: any,
  viewerId: string,
  body: { intent: { tripId?: string }; query?: string | null; people?: string[]; place?: string | null; trip?: string | null; event?: string | null; dateRange?: any; memoryType?: string | null; limit?: number },
): Promise<void> {
  const result = await runCrewMemorySearch(sc, viewerId, {
    intent: { kind: "crew_trip", tripId: body.intent.tripId as string },
    query: body.query ?? null,
    people: body.people,
    place: body.place ?? null,
    trip: body.trip ?? null,
    event: body.event ?? null,
    dateRange: body.dateRange ?? null,
    memoryType: body.memoryType ?? null,
    limit: body.limit,
  });

  if (!result.ok) { if (result.reason === "entity_unresolved") { sendError(res, "not_found", "That place or person is not known. Nothing similar was searched in its place."); return; } // §28.3 (H262): "unknown" is not "no matches" and not "try again"
    switch (result.reason) {
      case "invalid_intent":
      case "filter_unsupported":
        sendError(res, "invalid_payload", result.detail);
        return;
      case "not_permitted":
        sendError(res, "not_found", "No crew memories for this trip");
        return;
      case "audience_unavailable":
        // A permission check that cannot establish its result must fail. An
        // unreadable gate served as a narrow union would be a total, silent,
        // plausible denial — and served as a WIDE one would be a disclosure.
        req.log.error({ detail: result.detail, viewerId }, "memories: crew search could not run the §23 audience ladder — refusing");
        sendError(res, "degraded_unavailable", "We could not search the crew's memories right now. Please try again.");
        return;
      default:
        req.log.error({ detail: result.detail, viewerId, reason: result.reason }, "memories: crew search could not establish the trip's crew — refusing rather than searching an empty crew");
        sendError(res, "degraded_unavailable", "We could not search the crew's memories right now. Please try again.");
        return;
    }
  }

  const v = result.value;
  if (!v.union_complete) {
    // Logged as well as returned: a union that is quietly partial for every
    // reader, every time, is an outage nobody is paged for.
    req.log.warn?.({
      viewerId, tripId: v.trip_id,
      withheld: v.withheld_members.map((m) => ({ memberId: m.memberId, reason: m.reason })),
      audienceWithheldCount: v.audience_withheld_count,
    }, "memories: crew search served a PARTIAL union");
  }

  res.status(200).json({
    hits: v.hits.map((h) => ({ memoryId: h.memory_id, score: h.score, dimensions: h.dimensions, row: h.row })),
    deterministicMatchCount: v.deterministic_match_count,
    semanticRerankApplied: v.semantic_rerank_applied,
    namespace: v.namespace,
    projectionId: v.projection_id,
    engineVersion: v.engine_version,
    tripId: v.trip_id,
    // Every member, served or not, each with `matchCount: null` rather than 0
    // when withheld — "we did not look" is not "this member has no memories".
    members: v.members,
    withheldMembers: v.withheld_members,
    unionComplete: v.union_complete, peopleComplete: v.people_complete, // §BQ: false only when block state was unreadable and every participant but the viewer was withheld
    crewSize: v.crew_size,
    audienceWithheldCount: v.audience_withheld_count,
    memberBound: v.member_bound,
    partialPolicy: v.partial_policy,
    capabilities: searchCapabilities(),
  });
}

/* ============================================================================
 * POST /memories/search — §15 Memory Retrieval and Search.
 *
 * Highlights/Memories Development Architecture Spec v1 §15, §18, §28.6.
 *
 * THE BLOCKER THIS CLOSES, quoted from the census (§15, H110–H114): the whole
 * retrieval engine is built — the §15 signature, deterministic filters ahead of
 * any reranking, the seven ranking dimensions, hard namespace isolation on the
 * way IN, and refusal-by-name for a revoked derivative — and "NO ROUTE IMPORTS
 * THE MODULE". Its only callers were the certification harness's in-memory
 * world. This handler is the first production caller.
 *
 * WHAT THE WIRE CARRIES, AND WHAT IT DOES NOT. A caller sends an INTENT —
 * "mine", "mine_place", "public" — never a namespace, an owner for a private
 * namespace, or a projection id. `resolveTarget` derives all three server-side
 * from the AUTHENTICATED viewer. `searchMemories` would refuse a
 * PRIVATE_PERSONAL request whose viewer is not the owner, and that check is
 * correct, but a route that passed a client-supplied triple through would make
 * that single equality the only thing between a stranger and somebody's private
 * timeline. See services/memory/memorySearchService.ts.
 *
 * WHY A `public` SEARCH STILL CHECKS THE BLOCK. The public derivative is
 * already filtered to published, public Memories by its builder, so nothing
 * private can come out of it. A block is not about privacy of the row, it is
 * about two people not reaching each other at all — §11 / §21, the same rule
 * GET /memories/people/:personId applies one screen over.
 * ============================================================================ */
router.post("/memories/search", async (req, res) => {
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const parsed = z
    .object({
      intent: z.object({
        kind: z.enum(["mine", "mine_place", "public", "crew_trip"]),
        placeId: z.string().optional(),
        ownerId: z.string().optional(),
        tripId: z.string().optional(),
      }),
      query: z.string().max(400).nullable().optional(),
      people: z.array(z.string()).max(50).optional(),
      place: z.string().nullable().optional(),
      trip: z.string().nullable().optional(),
      event: z.string().nullable().optional(),
      dateRange: z.object({ from: z.string().nullable().optional(), to: z.string().nullable().optional() }).nullable().optional(),
      memoryType: z.enum(MEMORY_TYPES).nullable().optional(), // §4: one of the thirteen, or the search is refused
      limit: z.number().int().positive().max(100).optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", "Invalid search request"); return; }
  const body = parsed.data; if (body.memoryType) { const searchCanon = await readCanonicalGates(sc); if (searchCanon.memoryType === "unreadable") { sendError(res, "degraded_unavailable", "We could not search your memories right now. Please try again."); return; } if (searchCanon.memoryType !== "on") { sendError(res, "invalid_payload", "Searching by Memory type is not available yet."); return; } } // H40 (3803): a type filter over derivatives that carry no type would answer a different question; refused, never served empty

  if (body.intent.kind === "crew_trip") {
    if (!body.intent.tripId || !isUuid(body.intent.tripId)) {
      sendError(res, "invalid_payload", "tripId must be a UUID");
      return;
    }
    await serveCrewSearch(req, res, sc, user.id, body);
    return;
  }

  if (body.intent.kind === "public") {
    if (!body.intent.ownerId || !isUuid(body.intent.ownerId)) {
      sendError(res, "invalid_payload", "ownerId must be a UUID");
      return;
    }
    if (body.intent.ownerId !== user.id && (await isBlocked(sc, user.id, body.intent.ownerId))) {
      // The same answer a blocked viewer gets everywhere else on this surface:
      // an empty result, not a 403. A 403 tells them a block exists.
      res.status(200).json({
        hits: [], deterministicMatchCount: 0, semanticRerankApplied: false,
        namespace: "PUBLIC", projectionId: "PublicMemoryProjection",
        engineVersion: searchCapabilities().engineVersion,
        capabilities: searchCapabilities(),
      });
      return;
    }
  }

  const result = await runMemorySearch(sc as any, user.id, {
    intent: body.intent as any,
    query: body.query ?? null,
    people: body.people,
    place: body.place ?? null,
    trip: body.trip ?? null,
    event: body.event ?? null,
    dateRange: body.dateRange ?? null,
    memoryType: body.memoryType ?? null,
    limit: body.limit,
  });

  if (!result.ok) { if (result.reason === "entity_unresolved") { sendError(res, "not_found", "That place or person is not known. Nothing similar was searched in its place."); return; } // §28.3 (H262): "unknown" is not "no matches" and not "try again"
    switch (result.reason) {
      case "invalid_intent":
      case "filter_unsupported":
        // A filter the derivative cannot answer is REFUSED by the engine rather
        // than dropped, and that refusal is passed through with its detail:
        // silently ignoring a predicate answers a different question than the
        // one asked and looks like a complete result.
        sendError(res, "invalid_payload", result.detail);
        return;
      case "derivative_revoked":
        // §18 / H114. "This index was revoked" is not "nothing matched", and a
        // person is told which. `gone` is the one status that says the thing
        // existed and deliberately does not any more.
        req.log.error({ detail: result.detail, viewerId: user.id }, "memories: search read a REVOKED derivative — refusing rather than returning an empty page");
        sendError(res, "gone", "Those memories are no longer searchable.");
        return;
      case "namespace_violation":
        // Unreachable through resolveTarget. Logged loudly if it ever happens,
        // because it would mean the intent-to-target mapping produced a pairing
        // the isolation check refused.
        req.log.error({ detail: result.detail, viewerId: user.id }, "memories: search produced a cross-namespace target — refusing");
        sendError(res, "forbidden", "That search is not permitted.");
        return;
      default:
        req.log.error({ detail: result.detail, viewerId: user.id, reason: result.reason }, "memories: search could not read its derivative — refusing rather than reporting an empty result");
        sendError(res, "degraded_unavailable", "We could not search your memories right now. Please try again.");
        return;
    }
  }

  res.status(200).json({
    hits: result.value.hits.map((h) => ({
      memoryId: h.memory_id,
      score: h.score,
      // §15 asks for named ranking dimensions, and a rank with no derivation is
      // not a rank. The per-dimension contributions travel with each hit so a
      // reader can see WHY a Memory ranked where it did.
      dimensions: h.dimensions,
      row: h.row,
    })),
    // How many the DETERMINISTIC filters selected, before ranking or limit.
    // §15 / H111: the structured filters decide membership and a semantic query
    // may only reorder what they already selected. This number is what makes
    // that visible — if it ever exceeds what the filters could have selected,
    // something added rows after the fact.
    deterministicMatchCount: result.value.deterministic_match_count,
    semanticRerankApplied: result.value.semantic_rerank_applied,
    namespace: result.value.namespace,
    projectionId: result.value.projection_id,
    engineVersion: result.value.engine_version, audienceWithheldCount: result.value.audience_withheld_count, peopleComplete: result.value.people_complete, // §23 at read time (H3-1): a hit this reader may not see is withheld, and counted; peopleComplete (census-highlights-memories §BU): false only when block state was unreadable and every person but the viewer was withheld from each hit's people
    capabilities: searchCapabilities(),
  });
});

router.get("/memories/graph", async (req, res) => {
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  try {
    const { data: rows, error, count } = await sc
      .from("memories")
      .select("id, owner_id, state, trip_id, place_id, canonical_location_id, starts_at, created_at", { count: "exact" })
      .eq("owner_id", user.id)
      .neq("state", "deleted")
      .neq("state", "removed")
      .order("starts_at", { ascending: false })
      .order("id", { ascending: true })
      .limit(GRAPH_MEMORY_LIMIT);
    const parsedRows = z.array(graphMemorySchema).safeParse(rows);
    if (error || !countedGraphRows(rows, count, false) || rows.length > GRAPH_MEMORY_LIMIT
      || !parsedRows.success || parsedRows.data.some((row) => row.owner_id !== user.id)
      || new Set(parsedRows.data.map((row) => row.id)).size !== parsedRows.data.length) {
      req.log.error({ err: error, ownerId: user.id }, "memories: graph read failed — refusing rather than projecting a partial life");
      sendError(res, "degraded_unavailable", "We could not build your memory graph. Please try again.");
      return;
    }

    const memoryRows = parsedRows.data;
    const ids = memoryRows.map((row) => row.id);

    const people = new Map<string, string[]>();
    for (const batch of chunkIds(ids)) {
      const { data: tagRows, error: tagErr, count: tagCount } = await sc
        .from("memory_tags")
        .select("memory_id, tagged_user_id, status", { count: "exact" })
        .in("memory_id", batch)
        .eq("status", "approved");
      const parsedTags = z.array(graphTagSchema).safeParse(tagRows);
      if (tagErr || !countedGraphRows(tagRows, tagCount, true) || !parsedTags.success
        || parsedTags.data.some((tag) => !batch.includes(tag.memory_id))
        || new Set(parsedTags.data.map((tag) => `${tag.memory_id}:${tag.tagged_user_id}`)).size !== parsedTags.data.length) {
        req.log.error({ err: tagErr, ownerId: user.id }, "memories: graph companion read failed — refusing rather than reporting a companion-free life");
        sendError(res, "degraded_unavailable", "We could not build your memory graph. Please try again.");
        return;
      }
      for (const tag of parsedTags.data) {
        const list = people.get(tag.memory_id) ?? [];
        list.push(tag.tagged_user_id);
        people.set(tag.memory_id, list);
      }
    }

    let onRecordedTime = 0;
    const moments: GraphMoment[] = memoryRows.map((r) => {
      const occurred = (r.starts_at as string | null) ?? (r.created_at as string | null) ?? "";
      if (!r.starts_at) onRecordedTime++;
      return {
        memory_id: r.id as string,
        owner_id: user.id,
        occurred_at: occurred,
        // §3.1's occurred_timezone does not exist on this schema (H17), so every
        // bucket is UTC and the response says so.
        utc_offset_minutes: 0,
        // §3.6 memory_episodes is not deployed (H8), so no moment carries an
        // episode id and the EPISODE level is legitimately empty rather than
        // fabricated from proximity here.
        episode_id: null,
        trip_id: (r.trip_id as string | null) ?? null,
        place_id: (r.canonical_location_id as string | null) ?? (r.place_id as string | null) ?? null,
        people: (people.get(r.id as string) ?? []).slice().sort(),
        // §8's score has no column to be stored in (H63), and a node never
        // projects it anyway.
        significance_score: null,
      };
    });

    const linked = await memoryGraphLinkPath(sc, { ownerId: user.id, moments, placeRows: memoryRows, log: req.log });
    if (!linked.ok) { sendError(res, "degraded_unavailable", "We could not build your memory graph. Please try again."); return; }
    const participantIds = [...new Set([...people.values()].flat())];
    // census-telegraph T220: the participants' blocks through the shared reader,
    // readBlockDirections scoped to them (`among`) — whose scoped read IS the read this
    // route made by hand: `select("blocker_id, blocked_id", { count: "exact" })`, the
    // viewer's column `.eq()`, the counter-party `.in()`, one chunk at a time — and which
    // holds each answer to its own filter as this route did (countedGraphRows,
    // graphBlockSchema, the scope test): a count that is missing or disagrees with the
    // rows, a row whose viewer column is not the viewer or whose counter-party is outside
    // its chunk, a row naming nobody, a returned error and a thrown read are each
    // `ok: false`, and each is the same 503. Chunks are BLOCK_AMONG_CHUNK (150) rather
    // than IN_LIST_CHUNK (200); the answer is the same set.
    const participantBlocks = await readBlockDirections(sc, user.id, {
      among: participantIds.filter((id) => id !== user.id),
    });
    if (!participantBlocks.ok) {
      sendError(res, "degraded_unavailable", "We could not build your memory graph. Please try again.");
      return;
    }
    // A block either way hides that participant: outgoing ∪ incoming, as the two
    // per-direction loops built it.
    const blockedIds = new Set<string>(participantBlocks.ids);
    const disclosed = projectParticipants({
      memoryOwnerId: user.id,
      memoryVisibility: null,
      viewerId: user.id,
      viewerIsCrew: false,
      blockedIds,
      nameAllowedIds: new Set(),
    }, participantIds.map((id) => ({ tagged_user_id: id, status: "approved" })));
    const disclosedIds = new Set(disclosed.participants.map((participant) => participant.userId));
    const safeMoments = linked.moments.map((moment) => ({
      ...moment,
      people: moment.people.filter((person) => disclosedIds.has(person) && people.get(moment.memory_id)?.includes(person)),
    }));
    const themes = deriveChapterThemes(safeMoments);
    const hierarchy = buildCompressionHierarchy(safeMoments, themes);

    const project = (n: CompressedNode) => ({
      level: n.level,
      id: n.id,
      key: n.key,
      startedAt: n.started_at,
      endedAt: n.ended_at,
      memberMemoryIds: n.member_memory_ids,
      childNodeIds: n.child_node_ids,
      memoryCount: n.memory_count,
    });

    res.json({
      graph: {
        levels: {
          EPISODE: hierarchy.levels.EPISODE.map(project),
          DAY: hierarchy.levels.DAY.map(project),
          TRIP: hierarchy.levels.TRIP.map(project),
          SEASON: hierarchy.levels.SEASON.map(project),
          LIFE_CHAPTER: hierarchy.levels.LIFE_CHAPTER.map(project),
        },
        chapters: hierarchy.levels.LIFE_CHAPTER.map((n) => ({
          id: n.id,
          key: n.key,
          label: themes.find((t) => t.key === n.key)?.label ?? n.key,
          memoryCount: n.memory_count,
        })),
        momentCount: moments.length,
        momentsOnRecordedTime: onRecordedTime,
        timezoneBasis: "utc",
        truncated: Number(count) > memoryRows.length,
        engineVersion: hierarchy.engine_version, ...(linked.source === "graph" ? { linkSource: "graph" } : {}),
        unplaced: {
          EPISODE: unplacedAt(safeMoments, "EPISODE").length,
          TRIP: unplacedAt(safeMoments, "TRIP").length,
        },
      },
    });
  } catch (error) {
    req.log.error({ err: error, ownerId: user.id }, "memories: graph input unavailable");
    sendError(res, "degraded_unavailable", "We could not build your memory graph. Please try again.");
  }
});

// §8 significance, derived from the rows this schema actually holds, and the
// gate that decides whether a score may cross a boundary. See
// services/memory/memorySignificanceDisclosure.ts: six of §8's eleven inputs
// have no source column and are DECLARED absent rather than defaulted, because
// a partial score that reads as a complete one is the decorated green this
// census exists to catch.
import {
  UNAVAILABLE_SIGNIFICANCE_INPUTS,
  deriveSignificance,
  discloseProjectionRows,
  significanceAudienceFor,
} from "../services/memory/memorySignificanceDisclosure.js";
import { SIGNIFICANCE_POLICY_VERSION } from "../services/memoryProjections/significance.js";

// ── §18 owner-scoped projections, reached by a caller ─────────────────────────
//
// H163 / H167 / H168. The §18 block's blanket reason for BBW is "defined in the
// registry and unreachable"; section J answered it for TripMemoryProjection
// with a NEW route rather than by changing a shipped response shape, and these
// three follow that pattern exactly. Nothing below alters an existing response.
//
// THE PROJECTION IS NOT THE PERMISSION. Every builder filters to
// `scope.owner_id`'s undeleted Memories and does not run §23's ladder. These
// three destinations are the owner's own: the scope owner IS the authenticated
// caller on all three, which is the authorization and is why no route here
// accepts a `?userId=`. §10's person ladder still runs before the builder sees
// a tag, because who may be NAMED on a Memory is a separate question from who
// may read it.
//
// CEILING, on the response and not only here: these projections are built per
// request and NOT registered. 2730 landed 2026-09-15 so the TABLE now exists;
// no read path writes it. `sourceVersion` travels on the response instead.
const TIMELINE_LIMIT = 500;
const PLACE_HISTORY_LIMIT = 500;
const SHARED_HISTORY_LIMIT = 500;

/**
 * Read the approved-and-disclosed tags for a set of Memories, chunked.
 *
 * §J item 5: `.in()` rides in the QUERY STRING, so an unchunked list of several
 * hundred uuids is rejected as a TRANSPORT error that `(data ?? [])` would then
 * read as "these Memories have no participants". Every chunk's `.error` is
 * bound; a failure is a refusal, never an empty list.
 */
async function readMemoryTags(
  sc: SupabaseClient,
  memoryIds: readonly string[],
): Promise<{ ok: true; tags: any[] } | { ok: false; error: unknown }> {
  const tags: any[] = [];
  for (const batch of chunkIds(memoryIds)) {
    const { data, error } = await sc
      .from("memory_tags")
      .select("memory_id, tagged_user_id, status")
      .in("memory_id", batch);
    if (error) return { ok: false, error };
    tags.push(...((data ?? []) as any[]));
  }
  return { ok: true, tags };
}

async function readMemoryItems(
  sc: SupabaseClient,
  memoryIds: readonly string[],
): Promise<{ ok: true; items: any[] } | { ok: false; error: unknown }> {
  const items: any[] = [];
  for (const batch of chunkIds(memoryIds)) {
    const { data, error } = await sc
      .from("memory_items")
      .select("id, memory_id, position")
      .in("memory_id", batch);
    if (error) return { ok: false, error };
    items.push(...((data ?? []) as any[]));
  }
  return { ok: true, items };
}

/**
 * §10's person ladder over a set of the SAME owner's Memories, per row.
 *
 * The ladder is loaded once for the whole set — its inputs are the owner, the
 * viewer and the participant ids — and re-decided per row on the only input
 * that varies, the Memory's own visibility.
 */
async function discloseParticipants(
  sc: SupabaseClient,
  ownerId: string,
  viewerId: string,
  rows: readonly any[],
  rawTags: readonly any[],
): Promise<Array<{ memory_id: string; tagged_user_id: string; status: string }>> {
  const participantIds = [...new Set(rawTags.map((t) => t.tagged_user_id as string))];
  const baseCtx = await loadParticipantVisibility(
    sc,
    { owner_id: ownerId, visibility: null, trip_id: null },
    viewerId,
    participantIds,
  );
  const out: Array<{ memory_id: string; tagged_user_id: string; status: string }> = [];
  for (const m of rows) {
    const mine = rawTags.filter((t) => t.memory_id === m.id);
    if (mine.length === 0) continue;
    const projected = projectParticipants(
      { ...baseCtx, memoryVisibility: (m.visibility as string | null) ?? null },
      mine as any,
    );
    for (const p of projected.participants) {
      out.push({ memory_id: m.id as string, tagged_user_id: p.userId, status: p.status ?? "" });
    }
  }
  return out;
}

// GET /memories/timeline — §18 MemoryTimelineProjection (H163), the one
// projection whose `emits_significance` is true because its audience is
// OWNER_PRIVATE (H64).
router.get("/memories/timeline", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: rows, error } = await sc
    .from("memories")
    .select(MEMORY_SELECT as any)
    .eq("owner_id", user.id)
    .neq("state", "deleted")
    .order("starts_at", { ascending: false })
    .limit(TIMELINE_LIMIT);
  if (error) {
    req.log.error({ err: error, ownerId: user.id }, "memories: timeline read failed — refusing rather than serving an empty life");
    sendError(res, "degraded_unavailable", "We could not build your timeline. Please try again.");
    return;
  }

  const owned = (rows ?? []) as any[];
  const ids = owned.map((r) => r.id as string);

  const tagRes = await readMemoryTags(sc, ids);
  if (!tagRes.ok) {
    req.log.error({ err: tagRes.error, ownerId: user.id }, "memories: timeline tag read failed — refusing rather than reporting a companion-free life");
    sendError(res, "degraded_unavailable", "We could not build your timeline. Please try again.");
    return;
  }
  const itemRes = await readMemoryItems(sc, ids);
  if (!itemRes.ok) {
    req.log.error({ err: itemRes.error, ownerId: user.id }, "memories: timeline item read failed — refusing rather than reporting a photograph-free life");
    sendError(res, "degraded_unavailable", "We could not build your timeline. Please try again.");
    return;
  }

  const disclosedTags = await discloseParticipants(sc, user.id, user.id, owned, tagRes.tags);

  const definition = getProjectionDefinition("MemoryTimelineProjection");
  if (!definition) { sendError(res, "db_error", "Projection definition missing"); return; }

  const scope = { owner_id: user.id, viewer_id: user.id };
  // §8. Derived from the owner's own rows, so a repeat visit is the owner's own
  // return and not a coincidence with a stranger. Every Memory here is
  // user-created, so `never_discard` is true on all of them and NOTHING below
  // drops a row for scoring low — §8's hard rule is a property of this route,
  // not only of the scorer.
  const significance = deriveSignificance(user.id, owned as any, disclosedTags as any);

  const sourceRows = owned as unknown as MemorySourceRow[];
  const built = definition.build({
    scope,
    memories: sourceRows,
    tags: disclosedTags as any,
    items: itemRes.items as any,
    significance,
  });
  const disclosed = discloseProjectionRows(definition, scope, built as any);

  const explanations: Record<string, unknown> = {};
  if (significanceAudienceFor(definition, scope) === "OWNER") {
    for (const [id, e] of significance) explanations[id] = e;
  }

  res.json({
    timeline: {
      projectionId: definition.id,
      builderVersion: definition.builder_version,
      destination: definition.destination,
      audience: definition.audience,
      sourceVersion: sourceVersionOf(sourceRows).digest,
      // Built, not registered (H174). 2730's table exists; no read writes it.
      registered: false,
      truncated: owned.length >= TIMELINE_LIMIT,
      rows: disclosed,
      significance: {
        policyVersion: SIGNIFICANCE_POLICY_VERSION,
        // §8's inputs that this schema cannot produce, each with its reason, so
        // a partial score is never served as a complete one.
        inputsUnavailable: UNAVAILABLE_SIGNIFICANCE_INPUTS,
        explanations,
      },
    },
  });
});

// GET /memories/places/:placeId — §18 PlaceMemoryProjection (H167).
router.get("/memories/places/:placeId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { placeId } = req.params;
  if (!isUuid(placeId)) { sendError(res, "invalid_payload", "Invalid place id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // A Memory may name its place either way round: `place_id` is the legacy
  // reference and `canonical_location_id` the resolved one (§9). The builder
  // accepts both, so the read must too, or a merged entity would silently lose
  // half its history.
  const { data: rows, error } = await sc
    .from("memories")
    .select(MEMORY_SELECT as any)
    .eq("owner_id", user.id)
    .neq("state", "deleted")
    .or(`place_id.eq.${placeId},canonical_location_id.eq.${placeId}`)
    .limit(PLACE_HISTORY_LIMIT);
  if (error) {
    req.log.error({ err: error, ownerId: user.id, placeId }, "memories: place history read failed — refusing rather than reporting no history here");
    sendError(res, "degraded_unavailable", "We could not build your history at this place. Please try again.");
    return;
  }

  const corrected = await correctPlaceHistory(sc, { ownerId: user.id, placeId, rows: (rows ?? []) as any[], fetchMemories: (ids) => sc.from("memories").select(MEMORY_SELECT as any).eq("owner_id", user.id).neq("state", "deleted").in("id", ids) as any, now: new Date() }); if (!corrected.ok) { req.log.error({ ownerId: user.id, placeId, detail: corrected.detail }, "memories: place corrections unreadable — refusing rather than listing a Memory at a place its owner rejected"); sendError(res, "degraded_unavailable", "We could not build your history at this place. Please try again."); return; } const owned = corrected.rows; // §AP (3673): each Memory is placed by the owner's corrections (one line: cited by line)
  const definition = getProjectionDefinition("PlaceMemoryProjection");
  if (!definition) { sendError(res, "db_error", "Projection definition missing"); return; }

  const scope = { owner_id: user.id, viewer_id: user.id, place_id: placeId };
  const sourceRows = owned as unknown as MemorySourceRow[];
  const built = definition.build({ scope, memories: sourceRows, tags: [], items: [] });
  const disclosed = discloseProjectionRows(definition, scope, built as any);

  res.json({
    history: {
      placeId,
      projectionId: definition.id,
      builderVersion: definition.builder_version,
      destination: definition.destination,
      audience: definition.audience,
      sourceVersion: sourceVersionOf(sourceRows, [], [], undefined, undefined, corrected.versionEntries).digest,
      registered: false,
      // visit_index counts the visits this read returned. A truncated read
      // would number them from the wrong one, so the response says so.
      truncated: (rows ?? []).length >= PLACE_HISTORY_LIMIT,
      rows: disclosed,
    },
  });
});

// GET /memories/people/:personId — §18 PeopleMemoryProjection (H168).
router.get("/memories/people/:personId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { personId } = req.params;
  if (!isUuid(personId)) { sendError(res, "invalid_payload", "Invalid person id"); return; }
  // Your shared history with yourself is your timeline, and answering it here
  // would hand a caller the whole owner-private projection under a different
  // audience. Refuse rather than quietly serve it.
  if (personId === user.id) { sendError(res, "invalid_payload", "Not a shared history"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // §11 / §21: a block ends shared history in both directions. `isBlocked`
  // fails CLOSED on an unreadable `blocks`, so an outage refuses rather than
  // publishing a history the two people may no longer share.
  if (await isBlocked(sc, user.id, personId)) {
    sendError(res, "not_found", "No shared history");
    return;
  }

  const { data: tagRows, error: tagErr } = await sc
    .from("memory_tags")
    .select("memory_id, tagged_user_id, status")
    .eq("tagged_user_id", personId)
    .eq("status", "approved")
    .limit(SHARED_HISTORY_LIMIT);
  if (tagErr) {
    req.log.error({ err: tagErr, ownerId: user.id }, "memories: shared history tag read failed — refusing rather than reporting no shared history");
    sendError(res, "degraded_unavailable", "We could not build your shared history. Please try again.");
    return;
  }
  const approved = (tagRows ?? []) as any[];
  const memoryIds = [...new Set(approved.map((t) => t.memory_id as string))];

  const owned: any[] = [];
  for (const batch of chunkIds(memoryIds)) {
    const { data, error } = await sc
      .from("memories")
      .select(MEMORY_SELECT as any)
      .eq("owner_id", user.id)
      .neq("state", "deleted")
      .in("id", batch);
    if (error) {
      req.log.error({ err: error, ownerId: user.id }, "memories: shared history read failed — refusing rather than reporting no shared history");
      sendError(res, "degraded_unavailable", "We could not build your shared history. Please try again.");
      return;
    }
    owned.push(...((data ?? []) as any[]));
  }

  const definition = getProjectionDefinition("PeopleMemoryProjection");
  if (!definition) { sendError(res, "db_error", "Projection definition missing"); return; }

  const scope = { owner_id: user.id, viewer_id: user.id, person_id: personId };
  const sourceRows = owned as unknown as MemorySourceRow[];
  const built = definition.build({
    scope,
    memories: sourceRows,
    // Only the person's own approved tags reach the builder. The builder
    // re-checks `status === "approved"` itself; both are load-bearing, because
    // this read could later be widened and the builder is the invariant.
    tags: approved as any,
    items: [],
  });
  const disclosed = discloseProjectionRows(definition, scope, built as any);

  res.json({
    sharedHistory: {
      personId,
      projectionId: definition.id,
      builderVersion: definition.builder_version,
      destination: definition.destination,
      audience: definition.audience,
      sourceVersion: sourceVersionOf(sourceRows).digest,
      registered: false,
      truncated: approved.length >= SHARED_HISTORY_LIMIT,
      rows: disclosed,
    },
  });
});

router.get("/memories/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  let id = String(req.params.id ?? ""); // `let`: a merged-away id is re-pointed to its survivor below (§22, 3674/3676)
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const precisionGate = await readMemoryPrecisionGate(sc); const precisionEnabled = precisionColumnSelectable(precisionGate); const precisionClamp = precisionClampApplies(precisionGate);

  let { data: memoryRow, error } = await sc
    .from("memories")
    .select((precisionEnabled ? MEMORY_SELECT_WITH_PRECISION : MEMORY_SELECT) as any)
    .eq("id", id)
    .neq("state", "deleted")
    .maybeSingle();

  if (error) { sendError(res, "db_error", error.message); return; }
  let redirectedFrom: string | null = null; if (!memoryRow) { const hop = await followMemoryRedirect(sc, id, (target) => (precisionEnabled ? sc.from("memories").select(MEMORY_SELECT_WITH_PRECISION).eq("id", target).neq("state", "deleted").maybeSingle() : sc.from("memories").select(MEMORY_SELECT).eq("id", target).neq("state", "deleted").maybeSingle()) as any, req.log); if (!hop) { sendError(res, "not_found", "Memory not found"); return; } memoryRow = hop.row as typeof memoryRow; redirectedFrom = id; id = hop.to; } // §22 stable IDs (H194): a merged-away id serves its survivor through the SAME ladder below; a viewer who cannot read the survivor gets this same 404
  // The select list is chosen at runtime (see MEMORY_SELECT_WITH_PRECISION), so
  // the generated row type cannot be resolved statically here.
  const memory = memoryRow as any;

  // Its owner, or somebody whom no block and no audience keeps out. The answer
  // comes from one function, because a report of a memory is taken on the same
  // one (lib/reportTargetAccess.ts).
  if (!(await canOpenMemory(sc, memory, user.id))) {
    sendError(res, "not_found", "Memory not found");
    return;
  }

  const [items, tags, likeCount, likedByMe, saveCount, savedByMe] = await Promise.all([
    sc.from("memory_items").select("id, media_url, media_type, caption, position, created_at").eq("memory_id", id).order("position"),
    sc.from("memory_tags").select("tagged_user_id, status").eq("memory_id", id),
    sc.from("memory_likes").select("memory_id", { count: "exact", head: true }).eq("memory_id", id),
    sc.from("memory_likes").select("memory_id").eq("memory_id", id).eq("user_id", user.id).maybeSingle(),
    sc.from("memory_saves").select("memory_id", { count: "exact", head: true }).eq("memory_id", id),
    sc.from("memory_saves").select("memory_id").eq("memory_id", id).eq("user_id", user.id).maybeSingle(),
  ]);

  // §28.11, on the two reads that make a CLAIM ABOUT WHAT HAPPENED.
  //
  // supabase-js RESOLVES on a database error, so `items.data` and `tags.data`
  // were `null` for an unreadable table and the `?? []` below turned that into
  // "this Memory has no photographs" and "nobody was there" — a 200 that is
  // byte-identical to the truth. THE SIBLING PATH IN THIS FILE ALREADY REFUSED:
  // the trip recap binds both errors and answers `degraded_unavailable` with
  // "refusing rather than reporting a trip with no photographs" and "refusing
  // rather than reporting a trip nobody shared". Same two tables, same
  // question, and the single read answered it with a lie.
  if (items.error || tags.error) {
    const table = items.error ? "memory_items" : "memory_tags";
    req.log.error({ err: items.error ?? tags.error, memoryId: id, table },
      `memories: ${table} read failed — refusing rather than reporting a Memory with no photographs or no participants`);
    sendError(res, "degraded_unavailable", "Could not load this Memory. Please try again.");
    return;
  }

  const hiddenItems = memory.owner_id === user.id ? { ok: true as const, keys: new Set<string>() } : await hiddenItemKeys(sc, [id]); if (!hiddenItems.ok) { req.log.error({ memoryId: id, detail: hiddenItems.detail }, "memories: memory_items visibility read failed — refusing rather than serving photos whose audience could not be checked"); sendError(res, "degraded_unavailable", "Could not load this Memory. Please try again."); return; } const ownerProfile = await sc // §AM (3672): a photo kept only_me never reaches a non-owner
    .from("profiles")
    .select("id, name, handle, avatar_url")
    .eq("id", memory.owner_id)
    .maybeSingle();

  // The ENGAGEMENT reads degrade rather than refuse, and the asymmetry is
  // deliberate: a wrong like count is not a statement about the Memory's
  // history, an empty item list is. What was wrong is that the failure was
  // invisible EVERYWHERE — not in the response, not in the log. It is now in
  // the log. `memoriesSingleReadDegraded.test.ts` asserts both halves, so
  // neither can drift into the other by somebody copying the branch above.
  for (const [table, r] of [
    ["memory_likes", likeCount], ["memory_likes", likedByMe],
    ["memory_saves", saveCount], ["memory_saves", savedByMe],
    ["profiles", ownerProfile],
  ] as const) {
    if ((r as any).error) {
      req.log.error({ err: (r as any).error, memoryId: id, table },
        "memories: engagement read failed — serving the Memory with a degraded count");
    }
  }

  const ownerNameAllowed = memory.owner_id === user.id || await nameVisibleFor(sc, memory.owner_id);

  // Location protection (fail-closed) — the stricter of the Hidden-Gem ceiling
  // and the owner's §10 precision rung, for non-owner reads.
  const placedMemory = await placesForViewer(sc, [memory], user.id, new Date()); if (!placedMemory.ok) { req.log.error({ memoryId: memory.id, detail: placedMemory.detail }, "memories: place corrections unreadable for a non-owner read — refusing rather than showing a place its owner may have rejected"); sendError(res, "degraded_unavailable", "Could not load this Memory. Please try again."); return; } // H-16: a non-owner sees the place through the owner's corrections (3673)
  const singleMemoryGemCtx = await loadMemoryGemContext(sc, placedMemory.rows); const safeMemory = protectMemoryRow(placedMemory.rows[0], singleMemoryGemCtx, user.id, precisionClamp); const canonGates = await readCanonicalGates(sc); const canonRead = await readStoredCanonicalFields(sc, [String(memory.id)], canonGates, "serve"); if (!canonRead.ok) { req.log.error({ memoryId: memory.id, detail: canonRead.detail }, "memories: type / occurrence name unreadable — refusing rather than serving a Memory without them"); sendError(res, "degraded_unavailable", "Could not load this Memory. Please try again."); return; } const canonPayload = canonicalPayloadFor(user.id, canonGates, memory, safeMemory, canonRead); // H40/H71 (3803/3804): the occurrence name reaches a non-owner only with the unchanged stored place reference this viewer is served (H-16/H-17)

  // §10's person visibility ladder, and §23's `canSeeParticipant`. Before this,
  // EVERY memory_tags row went out with its `tagged_user_id` to every viewer
  // permitted to read the Memory — so a person who had not consented (`pending`)
  // was profile-linked to it, and a person who had used the one exit the product
  // offers (`removed`) was still shipped by id. See
  // services/memory/memoryParticipantVisibility.ts for the rung order and why
  // the rung is derived rather than stored.
  const tagRows = (tags.data ?? []) as any[];
  const participantIds = [...new Set(tagRows.map((t: any) => String(t.tagged_user_id ?? "")).filter(Boolean))];
  const participantCtx = await loadParticipantVisibility(sc, memory, user.id, participantIds);
  const participantProfiles = new Map<string, { name?: string | null; handle?: string | null }>();
  if (participantIds.length > 0) {
    // `error` is bound: an unreadable profiles table must not silently become
    // "nobody has a handle". It costs the handle, never the rung — the ladder
    // has already decided what may be shown before this map is consulted.
    const { data: profs, error: profErr } = await sc
      .from("profiles")
      .select("id, name, handle")
      .in("id", participantIds);
    if (profErr) req.log.error({ err: profErr, memoryId: id }, "memories: participant profile read failed");
    for (const pr of ((profs as any[]) ?? [])) {
      participantProfiles.set(String(pr.id), { name: pr.name ?? null, handle: pr.handle ?? null });
    }
  }
  const participants = projectParticipants(participantCtx, tagRows, participantProfiles);
  let telegraphSource: boolean | null = false;
  if (memory.owner_id === user.id) {
    const source = await sc.from('telegraph_memory_sources').select('memory_id').eq('memory_id', id).maybeSingle();
    // An absent migration/read failure is not proof there is no source.
    telegraphSource = source.error ? null : Boolean(source.data);
  }

  res.json({
    memory: {
      ...mapMemory(withCanonicalPayload(safeMemory, canonPayload), user.id), ...(redirectedFrom ? { redirectedFrom } : {}),
      ...(memory.owner_id === user.id ? { telegraphSource } : {}),
      items: await withMemoryItemRenditions(sc, user.id, ((items.data ?? []) as any[]).filter((it) => !hiddenItems.keys.has(itemKey(it.id))).map(mapItem), req.log), // H182: tiny/card/viewer renditions, only behind MEDIA_IMAGE_VARIANTS_ENABLED and 3980's two flags; the original always stays
      tags: participants.participants,
      anonymousParticipants: participants.anonymousCount,
      likeCount: likeCount.count ?? 0,
      likedByMe: Boolean(likedByMe.data),
      saveCount: saveCount.count ?? 0,
      savedByMe: Boolean(savedByMe.data),
      owner: ownerProfile.data ? {
        id: (ownerProfile.data as any).id,
        name: ownerNameAllowed ? (ownerProfile.data as any).name : null,
        handle: (ownerProfile.data as any).handle,
        avatarUrl: (ownerProfile.data as any).avatar_url ?? null,
      } : null,
    },
  });
});

// ── PATCH /memories/:id ───────────────────────────────────────────────────────

router.patch("/memories/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const parsed = patchMemorySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  if (Object.keys(parsed.data).every(key => key === "expected")) {
    sendError(res, "invalid_payload", "At least one field must be provided");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  const precisionGate = await readMemoryPrecisionGate(sc); const precisionEnabled = precisionColumnSelectable(precisionGate); const precisionClamp = precisionClampApplies(precisionGate);

  const loaded = await loadMemoryForCommand(sc, id);
  if (!loaded.ok) { sendCommandFailure(req, res, loaded); return; }
  const existing = loaded.row;
  if (existing.owner_id !== user.id) { sendError(res, "forbidden", "Not your memory"); return; }

  const d = parsed.data;
  if (!d.expected) { sendError(res, "conflict", "Reopen this Memory before saving so your changes can be checked.", { exposeDetail: true, reason: "MEMORY_EDIT_BASE_REQUIRED" }); return; }
 if (await refuseWideningKeptPrivate(sc, res, sendError, id, user.id, d.visibility)) return; const canonGates: CanonicalGates = await readCanonicalGates(sc); const patchTypeRefusal = ownerTypeChoiceRefusal(canonGates.memoryType, d.memoryType); if (patchTypeRefusal) { sendError(res, patchTypeRefusal.code, patchTypeRefusal.message); return; } // §AJ (3671): a KEEP_PRIVATE_FOREVER Memory is not widened past only_me; unreadable controls refuse (one line: cited by line) — and §4 (3803): an owner's type is refused, never dropped, when it cannot be kept

  // §21. The audience as it stands BEFORE the command, snapshotted rather than
  // re-read from `existing` afterwards. `existing` is the row object the write
  // path may have mutated in place, and a revocation that compares a row with
  // itself revokes nothing — silently, and only for the field that changed.
  const previousAudience = mergedAudience(existing as any, {});

  // §5. THE GUARD H50 SAYS WAS MISSING. Before this line the handler accepted
  // any of draft/published/archived as `state` and wrote it unconditionally —
  // published -> draft (un-publish, an arrow §5 does not draw), archived ->
  // draft, and, for a row a moderator had set to 'removed', removed ->
  // published, which puts moderator-removed content back into the discovery
  // feed. The guard runs whether or not the kernel flag is on, because it needs
  // no table that does not exist.
  const lifecycle = guardLifecycle(existing.state, d.state);
  if (!lifecycle.ok) { sendCommandFailure(req, res, lifecycle); return; }

  // §23 `canPublishMemory`, on the row AS IT WOULD BE. Evaluating the merged
  // row and not just `d.visibility` is the whole point: emptying an allow-list
  // while leaving the visibility field alone silently reduces the audience to
  // nobody without `visibility` appearing in the patch at all. Skipped entirely
  // when neither input is touched, so an unrelated caption edit costs no extra
  // read.
  if (d.visibility !== undefined || d.allowedUserIds !== undefined) {
    const merged = {
      id: existing.id as string,
      owner_id: existing.owner_id as string,
      trip_id: (existing.trip_id as string | null) ?? null,
      allowed_user_ids: d.allowedUserIds !== undefined
        ? d.allowedUserIds
        : ((existing.allowed_user_ids as string[] | null) ?? []),
    };
    const audience = d.visibility !== undefined ? d.visibility : (existing.visibility as string | null);
    const publishable = await canPublishMemory(sc, user.id, merged, audience);
    if (!publishable.ok) {
      sendError(res, "conflict", publishable.message, { exposeDetail: true, reason: publishable.reason });
      return;
    }
  }

  const patch: Record<string, unknown> = {};
  if (d.title !== undefined) patch.title = d.title;
  if (d.caption !== undefined) patch.caption = d.caption;
  if (d.visibility !== undefined) patch.visibility = d.visibility;
  if (d.allowedUserIds !== undefined) patch.allowed_user_ids = d.allowedUserIds;
  if (d.hiddenUserIds !== undefined) patch.hidden_user_ids = d.hiddenUserIds;
  if (d.placeId !== undefined) patch.place_id = d.placeId; if (clearsCanonicalOnPatch(existing, d)) patch.canonical_location_id = null; // H49 (§AO): a new place named without a canonical location drops the OLD place's one, which would otherwise resolve the Memory back to the old place
  if (d.locationCity !== undefined) patch.location_city = d.locationCity;
  if (d.locationCountry !== undefined) patch.location_country = d.locationCountry;
  if (d.locationLat !== undefined) patch.location_lat = d.locationLat;
  if (d.locationLng !== undefined) patch.location_lng = d.locationLng;
  if (d.canonicalLocationId !== undefined) patch.canonical_location_id = d.canonicalLocationId; if (d.memoryType !== undefined) patch.memory_type = d.memoryType; const patchOccurrenceName = d.placeId !== undefined && (d.placeId || null) !== ((existing.place_id as string | null) || null) ? occurrenceNameForWrite(canonGates.occurrenceName, d.placeId, d.placeDisplayNameAtOccurrence) : undefined; if (patchOccurrenceName !== undefined) patch.place_display_name_at_occurrence = patchOccurrenceName; // §4 (3803) the owner's type (gated above); §9 (3804) occurrence text ONLY with a NEW place — the same place keeps the text it was recorded with
  // Same schema-presence rule as create: never name the column unless the
  // database has it. See MEMORY_SELECT_WITH_PRECISION.
  if (precisionGate === "unreadable" && d.locationPrecision !== undefined) { sendError(res, "degraded_unavailable", PRECISION_GATE_UNREADABLE_MESSAGE); return; } if (precisionEnabled && d.locationPrecision !== undefined) {
    const rung = normalizeMemoryPrecisionForWrite(d.locationPrecision);
    if (rung !== undefined) patch.location_precision = rung;
  }
  if (d.startsAt !== undefined) patch.starts_at = d.startsAt;
  if (d.endsAt !== undefined) patch.ends_at = d.endsAt;
  if (d.state !== undefined) patch.state = d.state;
  // ONE captured instant, derived rather than re-read. `audienceWriteCommittedAt`
  // below is a second, DELIBERATE read taken after the write returns — it starts
  // the §24 revocation stopwatch, so folding it into this one would charge the
  // write's own duration to the revocation. Two reads with different jobs are
  // fine; a no-arg `new Date()` beside a `Date.now()` is not, because those two
  // silently disagree about what is supposed to be the same instant.
  const updatedAtMs = Date.now();
  patch.updated_at = new Date(updatedAtMs).toISOString();

  // §17. Which command this PATCH is — a lifecycle transition, an audience
  // change, a place correction, or a plain field edit. The name reaches the
  // audit row and the domain event's payload, which is what makes §24's
  // place_correction_rate countable at all.
  const commandType = commandTypeForPatch(d); // Corrections now commit inside the same kernel transaction as this edit.

  const outcome = await dispatchMemoryCommand<any>({
    sc,
    atomicEdit: true,
    commandType,
    memoryId: id,
    actorUserId: user.id,
    idempotencyKey,
    // §24 source version — the row as it was BEFORE this command.
    sourceVersion: existing.updated_at ?? null,
    payload: {
      patch,
      expected: memoryEditBase(d.expected),
      from_state: lifecycle.fromState,
      to_state: lifecycle.toState,
      select: (precisionEnabled ? MEMORY_SELECT_WITH_PRECISION : MEMORY_SELECT) + ",memory_type,place_display_name_at_occurrence",
    },

  });

  if (!outcome.ok) { sendCommandFailure(req, res, outcome); return; }
  const audienceWriteCommittedAt = Date.now();

  // §21 / §28.8. The write has happened; now revoke the derived artifacts that
  // still carry the OLD audience. This runs AFTER the command so a cache
  // eviction can never be the reason a legitimate edit fails, and it is awaited
  // rather than fired and forgotten so the response is not sent while a viewer
  // who just lost access can still be served the Memory out of a cache.
  //
  // `audienceChanged` gates it: a caption edit must not evict every follower's
  // Compass feed, and a Memory whose audience did not move has nothing to
  // revoke.
  const nextAudience = mergedAudience(previousAudience, patch);
  if (audienceChanged(previousAudience, nextAudience)) { const narrowed = await reprojectDerivativesAfterNarrowing(sc as any, { memoryId: id, now: new Date(audienceWriteCommittedAt), reason: "memory_visibility_changed", commandId: outcome.commandId, eventId: outcome.eventId }); if (!narrowed.ok || narrowed.revokedInstead > 0) req.log.error({ memoryId: id, narrowed }, "memories: §18 derivatives could not all be re-derived after an audience change (revoked instead, or unresolved)"); else if (narrowed.retainedShared > 0) req.log.warn({ memoryId: id, narrowed }, "memories: §18 a viewer-specific derivative still carries the Memory after an audience change (its viewer keeps access)"); // H189/H114: the registry's derivatives are re-derived from the committed audience (one line: cited by line)
    await revokeMemoryAudienceCaches(sc, {
      memoryId: id,
      ownerId: user.id,
      previous: previousAudience,
      next: nextAudience,
      reason: nextAudience.state === "archived" ? "memory_archived" : "memory_visibility_changed",
      log: req.log,
      // §24 `privacy_revocation_latency` is measured from the moment the
      // audience change COMMITTED — the owner's clock, not the eviction loop's.
      requestedAt: audienceWriteCommittedAt,
    });
  }

  res.json({ memory: mapMemory(withCanonicalPayload(outcome.body as object, {
    ...(canonGates.memoryType === "on" ? { memoryType: outcome.body.memory_type } : {}),
    ...(canonGates.occurrenceName === "on" ? { placeDisplayNameAtOccurrence: outcome.body.place_display_name_at_occurrence } : {}),
  }), user.id) });

});

// ── DELETE /memories/:id ──────────────────────────────────────────────────────

router.delete("/memories/:id", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  const loaded = await loadMemoryForCommand(sc, id);
  if (!loaded.ok) { if (await deletedBefore(sc, id, user.id)) { res.status(204).end(); return; } sendCommandFailure(req, res, loaded); return; }
  const existing = loaded.row;
  if (existing.owner_id !== user.id) { sendError(res, "forbidden", "Not your memory"); return; }

  // §21. Snapshot the audience before the soft delete, for the same reason the
  // PATCH handler does: the row object is mutated by the write path.
  const audienceBeforeDelete = mergedAudience(existing as any, {});

  // §5. `:642` wrote state:"deleted" directly with no transition check. A
  // 'removed' (moderator) row reaching this handler now gets a refusal instead
  // of a soft-delete that would hide the moderation verdict behind the owner's
  // own delete.
  const lifecycle = guardLifecycle(existing.state, "deleted");
  if (!lifecycle.ok) { sendCommandFailure(req, res, lifecycle); return; }

  // Soft-delete by design: the memory becomes invisible everywhere (every read
  // path filters `state != 'deleted'`) but the row, its items and their media
  // are retained, e.g. so support can recover an accidental deletion. This is
  // NOT a privacy hole on account deletion: executeAccountDeletion sweeps
  // memories by owner_id with no state filter and removes the items' storage
  // objects, so soft-deleted memories are hard-erased when the account goes
  // (audit MEM·H2).
  //
  // §21's full deletion lifecycle (DELETION_REQUESTED -> PUBLIC_REVOKED ->
  // DERIVATIVES_PURGED -> RAW_EVIDENCE_PURGED -> DELETED) is NOT built: there is
  // no derivative registry to revoke against (§18, NOT-BUILT). This command
  // emits memory.deleted so that registry, when it exists, has the one event it
  // needs to start from — which is the whole reason the outbox goes in first.
  const outcome = await dispatchMemoryCommand<{ id: string }>({
    sc,
    commandType: "DELETE_MEMORY",
    memoryId: id,
    actorUserId: user.id,
    idempotencyKey,
    // §24 source version — the row as it was BEFORE this command.
    sourceVersion: existing.updated_at ?? null,
    payload: { from_state: lifecycle.fromState, to_state: lifecycle.toState },
    legacy: async () => {
      // ONE clock read for the stamp, derived rather than re-read below.
      // `deleteCommittedAt` further down is a second, DELIBERATE read taken
      // after the write returns — it starts the §24 revocation stopwatch.
      const deletedAtMs = Date.now();
      // THE WRITE THAT MAKES THE DELETION REAL, AND ITS RESULT WAS THROWN AWAY.
      //
      // No `error` binding and no `.select()`: supabase-js RESOLVES on a
      // failure, so a rejected update produced 204 "deleted" for a memory still
      // published, still on the owner's profile and still in the discovery
      // feed. An UPDATE without .select() also returns `data: null`, so even a
      // bound `error` would not have said whether any row was touched.
      // `.select("id")` is what turns this into an answer. Deleting your own
      // content is the operation that must not lie.
      const { data: deleted, error: delErr } = await sc
        .from("memories")
        .update({ state: "deleted", updated_at: new Date(deletedAtMs).toISOString() })
        .eq("id", id)
        .eq("owner_id", user.id)
        .select("id");
      if (delErr) {
        req.log.error({ err: delErr, memoryId: id }, "memories: delete failed");
        return { ok: false, http: { code: "db_error", message: delErr.message } };
      }
      if (!deleted || (deleted as any[]).length === 0) {
        req.log.error({ memoryId: id, ownerId: user.id }, "memories: delete matched zero rows — memory NOT deleted");
        return { ok: false, http: { code: "db_error", message: "The memory could not be deleted. Please try again.", exposeDetail: true } };
      }
      return { ok: true, body: { id } };
    },
  });

  if (!outcome.ok) { if (await deletedBefore(sc, id, user.id)) { res.status(204).end(); return; } sendCommandFailure(req, res, outcome); return; }
  const deleteCommittedAt = Date.now();

  // §21's five states, run and reported. Before this, per-Memory deletion was
  // one UPDATE and a 204 — no named step, no report, no retry (census H193,
  // group (a); H190's "§21's five-step deletion lifecycle still does not
  // exist"). PUBLIC_REVOKED is the step that evicts the cached Compass
  // projection: a feed assembled thirty seconds ago still contains this Memory
  // and is served from `compass_feed_cache` for up to four hours.
  //
  // `memory_evidence` is migration 2320 (written, not applied everywhere); a
  // run that cannot complete is recorded in memory_deletion_dead_letters (3670).
  // 2730 landed 2026-09-15 — see memoryDeletionLifecycle.ts for the three outcomes.
  //
  // The report is LOGGED, not returned: DELETE answers 204 and changing that is
  // a client contract change. A caller is never told a deletion failed when the
  // canonical row really is gone; an operator is.
  const deletionReport = await runMemoryDeletionLifecycle(sc, {
    memoryId: id,
    ownerId: user.id,
    actorUserId: user.id,
    previous: audienceBeforeDelete,
    log: req.log,
    requestedAt: deleteCommittedAt, commandId: outcome.commandId, eventId: outcome.eventId, // §24 (H223): step 3's projection log lines name the DELETE_MEMORY command
  });
  req.log.info({ report: deletionReport }, "memories: §21 deletion lifecycle");

  res.status(204).send();
});

// ── POST /memories/:id/items ──────────────────────────────────────────────────

router.post("/memories/:id/items", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const parsed = addItemSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  const loaded = await loadMemoryForCommand(sc, id);
  if (!loaded.ok) { sendCommandFailure(req, res, loaded); return; }
  if (loaded.row.owner_id !== user.id) { sendError(res, "forbidden", "Not your memory"); return; }

  // §20 / census H181 — a Memory item may not claim another user's storage
  // object. `mediaUrl` was `z.string().url()` and nothing else: the same
  // unchecked client assertion `src/test/storyMediaOwnership.test.ts` documents
  // for POST /stories. Refused BEFORE the command so nothing is written and no
  // audit row claims a media attachment that did not happen.
  //
  // Only a path inside our own storage whose owner segment is a DIFFERENT user
  // is refused. An `external` URL is untouched — this route has always accepted
  // those and whether it should is a product decision, not a defect. See
  // services/memory/memoryMediaOrigin.ts.
  const origin = classifyMemoryMediaUrl(storedFileAddress(parsed.data.mediaUrl), user.id); if (origin.verdict !== "foreign_storage" && namesAnotherPersonsFile(parsed.data.mediaUrl, user.id)) { sendError(res, "invalid_payload", FOREIGN_MEDIA_REFUSAL, { exposeDetail: true }); return; } // every address form of our storage, as one path; also refused: an image the server made for a trip, event or place
  if (origin.verdict === "foreign_storage") {
    req.log.error(
      { memoryId: id, actorUserId: user.id, bucket: origin.bucket, path: origin.path },
      "memories: refused a media item whose storage path belongs to another user",
    );
    sendError(res, "invalid_payload", FOREIGN_MEDIA_REFUSAL, { exposeDetail: true });
    return;
  }
  if (origin.verdict === "unattributable_storage") {
    req.log.warn(
      { memoryId: id, actorUserId: user.id, bucket: origin.bucket, path: origin.path },
      "memories: media item points at one of our objects whose owner cannot be derived from its path — accepted, unattributed",
    );
  }

  // §17 ADD_MEDIA. §19 H176/H177 are already correct here and stay correct: the
  // Memory exists before any media and a failed item write leaves its facts
  // intact. What the command adds is the idempotency key — §19's "enqueue media
  // uploads independently ... sync command with idempotency key" is exactly the
  // retry that used to produce a duplicate item on every network stutter.
  const outcome = await dispatchMemoryCommand<any>({
    sc,
    commandType: "ADD_MEDIA",
    memoryId: id,
    actorUserId: user.id,
    idempotencyKey,
    // §24 source version — the row as it was BEFORE this command.
    sourceVersion: loaded.row.updated_at ?? null,
    payload: {
      media_type: parsed.data.mediaType,
      position: parsed.data.position,
      // media_url and caption are deliberately NOT in the command payload's
      // top level: the kernel takes them from `write` and never copies them
      // into the event (§23 privacy-filtered event payloads).
      write: {
        memory_id: id,
        media_url: parsed.data.mediaUrl,
        media_type: parsed.data.mediaType,
        caption: parsed.data.caption ?? null,
        position: parsed.data.position,
      },
    },
  });

  if (!outcome.ok) { sendCommandFailure(req, res, outcome); return; }

  void enqueueMemoryItemRenditions(sc, { mediaUrl: parsed.data.mediaUrl, mediaType: parsed.data.mediaType, ownerId: user.id }, { log: req.log }); res.status(201).json({ item: mapItem(outcome.body) }); // H182 (wave 5): the image ladder for a stored Memory photo, behind the reader's own switch and 3980 flags; never fails the attach
});

// ── DELETE /memories/:id/items/:itemId ───────────────────────────────────────

router.delete("/memories/:id/items/:itemId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id, itemId } = req.params;
  if (!isUuid(id) || !isUuid(itemId)) { sendError(res, "invalid_payload", "Invalid id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  const loaded = await loadMemoryForCommand(sc, id);
  if (!loaded.ok) { sendCommandFailure(req, res, loaded); return; }
  if (loaded.row.owner_id !== user.id) { sendError(res, "forbidden", "Not your memory"); return; }

  // Fetch the item to get its media_url before deleting.
  //
  // `error` is bound: supabase-js RESOLVES on a database error, so an
  // unreadable memory_items answered "Item not found" — a 404 for an outage,
  // and worse, a 404 that tells the owner their media is already gone. §28.11.
  const { data: item, error: itemErr } = await sc
    .from("memory_items")
    .select("id, media_url")
    .eq("id", itemId)
    .eq("memory_id", id)
    .maybeSingle();

  if (itemErr) {
    req.log.error({ err: itemErr, memoryId: id, itemId }, "memories: item read failed");
    sendError(res, "db_error", itemErr.message);
    return;
  }
  if (!item) { if (await itemIsGone(sc, id, itemId, user.id)) { res.status(204).end(); return; } sendError(res, "not_found", "Item not found"); return; }

  // §17 REMOVE_MEDIA. The storage delete below stays OUTSIDE the command: it is
  // not a canonical write, it cannot participate in the transaction, and §21
  // ("Delete media asset — remove asset and derivatives; Memory may survive if
  // other evidence remains") makes it a consequence of the command rather than
  // part of it. Ordering is what keeps that honest — the row goes first, and if
  // the row does not go, the bytes stay.
  const outcome = await dispatchMemoryCommand<{ id: string }>({
    sc,
    commandType: "REMOVE_MEDIA",
    memoryId: id,
    actorUserId: user.id,
    idempotencyKey,
    // §24 source version — the row as it was BEFORE this command.
    sourceVersion: loaded.row.updated_at ?? null,
    payload: { item_id: itemId },
    legacy: async () => {
      // Delete the DB row first so the item is immediately inaccessible.
      //
      // The result of this delete was discarded, and the storage object is
      // removed UNCONDITIONALLY below. So a failed row delete did not merely
      // leave the item in place: it left the row pointing at bytes that had just
      // been erased, i.e. a permanently broken item in the memory, and answered
      // 204. Ordering makes the check load-bearing — nothing downstream can
      // repair it.
      const { data: removed, error: rmErr } = await sc
        .from("memory_items").delete().eq("id", itemId).eq("memory_id", id).select("id");
      if (rmErr) {
        req.log.error({ err: rmErr, memoryId: id, itemId }, "memories: item delete failed — storage object left in place");
        return { ok: false, http: { code: "db_error", message: rmErr.message } };
      }
      if (!removed || (removed as any[]).length === 0) {
        req.log.error({ memoryId: id, itemId }, "memories: item delete matched zero rows — storage object left in place");
        return { ok: false, http: { code: "db_error", message: "The item could not be removed. Please try again.", exposeDetail: true } };
      }
      return { ok: true, body: { id: itemId } };
    },
  });

  if (!outcome.ok) { if (await itemIsGone(sc, id, itemId, user.id)) { res.status(204).end(); return; } sendCommandFailure(req, res, outcome); return; }

  // Delete the storage object — derive path from public URL.
  // URL format: https://<host>/storage/v1/object/public/post-media/<path>
  // Storage path format: memories/{userId}/{filename}
  // Security: only delete objects that begin with the owner's path prefix.
  // media_url is a client-supplied value at insert time, so an adversary could
  // craft a URL pointing to another user's object.  Enforcing the path prefix
  // means only files uploaded by this user (path = `memories/${user.id}/...`) can ever
  // be removed via this code path.
  //
  // THE `try/catch` HERE USED TO BE THE ONLY HANDLING, AND IT NEVER RAN.
  // supabase-storage-js RESOLVES with `{ data: null, error }` on a failed
  // removal — it does not throw — so the catch below was written for an
  // exception that never arrives, and `await remove(...)` discarded its error.
  // The row is already gone at this point, which makes the discarded error the
  // whole of §25's "partial media deletion" chaos case: the item is
  // unreachable, the bytes are still publicly served, and nothing anywhere
  // recorded that the two had diverged.
  //
  // The response stays 204. The canonical command DID succeed and re-running it
  // would 404; turning a storage failure into a client error would be a lie in
  // the other direction. What changes is that the orphan is now findable:
  // error-level, with the storage path and the §24 `failureClass`. §21 asks for
  // deletion to be "observable, retryable, dead-lettered on repeated downstream
  // failure" — there is no dead-letter table (census H193), so this is the
  // observable half, and it is honest about being only that.
  try {
    const mediaUrl: string = (item as any).media_url ?? "";
    const marker = "/object/public/post-media/";
    const markerIdx = mediaUrl.indexOf(marker);
    if (markerIdx !== -1) {
      const storagePath = canonicalStorageObject("post-media", mediaUrl.slice(markerIdx + marker.length))?.path;
      const ownerPrefix = `memories/${user.id}/`;
      if (storagePath && storagePath.startsWith(ownerPrefix)) {
        const { error: storageErr } = await sc.storage.from("post-media").remove([storagePath]);
        if (storageErr) {
          req.log.error(
            { err: storageErr, memoryId: id, itemId, storagePath, failureClass: "storage_object_orphaned" },
            "memories: item row deleted but its storage object could not be removed — the bytes are orphaned and still served",
          );
        }
      } else {
        req.log.warn({ storagePath, userId: user.id }, "memories: storage path does not match owner prefix — skipping delete");
      }
    }
  } catch (storageErr) {
    // Kept for a genuine throw (a malformed client, a transport error). It is
    // no longer the only thing standing between a failed removal and silence.
    req.log.error(
      { err: storageErr, memoryId: id, itemId, failureClass: "storage_object_orphaned" },
      "memories: item row deleted but the storage removal threw — the bytes are orphaned and still served",
    );
  }

  res.status(204).send();
});

// ── GET /memories/:id/tags ────────────────────────────────────────────────────

router.get("/memories/:id/tags", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: memory, error: memoryErr } = await sc
    .from("memories")
    .select("id, owner_id, visibility, allowed_user_ids, hidden_user_ids, trip_id, state")
    .eq("id", id)
    .neq("state", "deleted")
    .maybeSingle();

  if (memoryErr) {
    req.log.error({ err: memoryErr, memoryId: id }, "memories: memory read failed");
    sendError(res, "db_error", memoryErr.message);
    return;
  }
  if (!memory) { sendError(res, "not_found", "Memory not found"); return; }

  const isOwner = memory.owner_id === user.id;
  const isTagged = !isOwner && (await sc
    .from("memory_tags")
    .select("memory_id")
    .eq("memory_id", id)
    .eq("tagged_user_id", user.id)
    .maybeSingle()
  ).data != null;

  const opens = isOwner || (!(await isBlocked(sc, user.id, memory.owner_id)) && await canReadMemory(sc, memory, user.id, "single"));
  if (!opens && !isTagged) {
    sendError(res, "not_found", "Memory not found"); return;
  }

  const { data, error } = await sc
    .from("memory_tags")
    .select("tagged_user_id, status, created_at")
    .eq("memory_id", id);

  if (error) { sendError(res, "db_error", error.message); return; }

  // The same ladder as the single read, from the same function. Two
  // transcriptions of a privacy rule drift, and the drift is silent.
  const tagRows = ((data ?? []) as any[]).filter((t) => opens || t.tagged_user_id === user.id); // somebody tagged on a memory that is closed to them sees their own tag, to answer or remove it, and nobody else
  const participantIds = [...new Set(tagRows.map((t: any) => String(t.tagged_user_id ?? "")).filter(Boolean))];
  const participantCtx = await loadParticipantVisibility(sc, memory, user.id, participantIds);
  const participantProfiles = new Map<string, { name?: string | null; handle?: string | null }>();
  if (participantIds.length > 0) {
    const { data: profs, error: profErr } = await sc
      .from("profiles")
      .select("id, name, handle")
      .in("id", participantIds);
    if (profErr) req.log.error({ err: profErr, memoryId: id }, "memories: participant profile read failed");
    for (const pr of ((profs as any[]) ?? [])) {
      participantProfiles.set(String(pr.id), { name: pr.name ?? null, handle: pr.handle ?? null });
    }
  }
  const participants = projectParticipants(participantCtx, tagRows, participantProfiles);

  res.json({ tags: participants.participants, anonymousParticipants: participants.anonymousCount });
});

// ── PATCH /memories/:id/tags/:userId — approve or remove self-tag ────────────

router.patch("/memories/:id/tags/:userId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid id"); return; }

  const parsed = patchTagSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  // §17 ADD_PERSON (consent) / REMOVE_PERSON.
  //
  // THIS HANDLER USED TO OPEN WITH `if (userId !== user.id) forbidden`, so the
  // Memory's OWNER could not remove a person from their own Memory, and no other
  // route could either. See authorizeParticipantCommand in
  // services/memory/MemoryDomainService.ts for the spec lines: Appendix A step 7
  // (line 776) walks the owner through removing a participant, §23 line 597/610
  // makes the participant set an owner-editable canonical fact, and §10 line 338
  // ("being tagged does not make another user a co-owner") is why the tagged
  // person's presence is not a veto. Approval stays the tagged person's alone —
  // §5 line 226, "only after participant consent".
  //
  // The Memory must be loaded before the tag, because the owner's identity is
  // the thing being authorized against and it is not on the tag row.
  const loaded = await loadMemoryForCommand(sc, id);
  if (!loaded.ok) { sendCommandFailure(req, res, loaded); return; }

  const command = parsed.data.action === "approve" ? "ADD_PERSON" : "REMOVE_PERSON";
  const authorized = authorizeParticipantCommand(command, user.id, loaded.row.owner_id, userId);
  if (!authorized.ok) { sendCommandFailure(req, res, authorized); return; }

  // `error` is bound: an unreadable memory_tags answered "Tag not found", i.e.
  // told a person their tag does not exist because the table was down. §28.11.
  const { data: tag, error: tagErr } = await sc
    .from("memory_tags")
    .select("memory_id, tagged_user_id, status")
    .eq("memory_id", id)
    .eq("tagged_user_id", userId)
    .maybeSingle();

  if (tagErr) {
    req.log.error({ err: tagErr, memoryId: id }, "memories: tag read failed");
    sendError(res, "db_error", tagErr.message);
    return;
  }
  if (!tag) { sendError(res, "not_found", "Tag not found"); return; }
  if (parsed.data.action === "approve" && (tag as any).status === "removed") { sendError(res, "conflict", TAG_TAKEN_OUT); return; }
  const newStatus = parsed.data.action === "approve" ? "approved" : "removed";

  const outcome = await dispatchMemoryCommand<{ status: string }>({
    sc,
    commandType: command,
    memoryId: id,
    actorUserId: user.id,
    idempotencyKey,
    // §24 source version — the row as it was BEFORE this command.
    sourceVersion: loaded.row.updated_at ?? null,
    payload: { tagged_user_id: userId, status: newStatus, actor_role: authorized.actorRole },
    legacy: async () => {
      // `.select()`: an UPDATE without it returns data:null, so `error === null`
      // did not mean a row changed. Approving or removing a tag is a consent
      // decision; reporting it as applied when nothing was written leaves the
      // tag standing while the person believes it is gone.
      const refused = newStatus === "approved" ? await tagRefusedAcrossBlock(sc, user.id, loaded.row.owner_id) : null; if (refused) return { ok: false, http: refused }; let saving = sc.from("memory_tags")
        .update({ status: newStatus })
        .eq("memory_id", id)
        .eq("tagged_user_id", userId); if (newStatus === "approved") saving = saving.neq("status", "removed");
      const { data: updatedTag, error } = await saving.select("memory_id");
      if (error?.code === "42501" && /tag approval disabled/i.test(String(error.message))) return { ok: false, http: { code: "conflict", message: TAGGING_IS_OFF } }; if (error) {
        req.log.error({ err: error, memoryId: id }, "memories: tag update failed");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      if (updatedTag?.length === 0 && newStatus === "approved") return { ok: false, http: await whyNotApproved(sc, id, userId) }; // taken out, or blocked, after the read above
      if (!updatedTag || (updatedTag as any[]).length === 0) {
        req.log.error({ memoryId: id, userId, newStatus }, "memories: tag update matched zero rows — the tag is unchanged");
        return { ok: false, http: { code: "db_error", message: "Your tag could not be updated. Please try again.", exposeDetail: true } };
      }
      return { ok: true, body: { status: newStatus } };
    },
  });

  if (!outcome.ok) {
    // 4475 can observe removal after the route read. A genuinely missing tag still follows the usual 404 path.
    if ("rejection" in outcome && outcome.rejection.reason === "MEMORY_TAG_NOT_FOUND" && outcome.rejection.detail === "removed") {
      sendError(res, "conflict", TAG_TAKEN_OUT);
      return;
    }
    sendCommandFailure(req, res, outcome);
    return;
  }

  res.json({ status: newStatus });
});

// ── POST /memories/:id/like ───────────────────────────────────────────────────

router.post("/memories/:id/like", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: memory, error: memoryErr } = await sc
    .from("memories")
    .select("id, owner_id, visibility, allowed_user_ids, hidden_user_ids, trip_id, state")
    .eq("id", id)
    .neq("state", "deleted")
    .maybeSingle();

  if (memoryErr) {
    req.log.error({ err: memoryErr, memoryId: id }, "memories: memory read failed");
    sendError(res, "db_error", memoryErr.message);
    return;
  }
  if (!memory) { sendError(res, "not_found", "Memory not found"); return; }

  if (memory.owner_id !== user.id) {
    const blocked = await isBlocked(sc, user.id, memory.owner_id);
    if (blocked) { sendError(res, "not_found", "Memory not found"); return; }
    const ok = await canReadMemory(sc, memory, user.id, "single");
    if (!ok) { sendError(res, "not_found", "Memory not found"); return; }
  }

  const { error } = await sc
    .from("memory_likes")
    .upsert({ memory_id: id, user_id: user.id }, { onConflict: "memory_id,user_id" });

  if (error && (error as any).code !== "23505") {
    sendError(res, "db_error", error.message);
    return;
  }

  const { count, error: countErr } = await sc.from("memory_likes").select("memory_id", { count: "exact", head: true }).eq("memory_id", id);
  if (countErr) req.log.warn({ err: countErr, memoryId: id }, "memories: like count unreadable after a successful like");

  notifyLike(sc, id, memory.owner_id, user.id);

  // Phase 14 — link like back to the originating Compass recommendation.
  void linkOutcomeSignal(sc, user.id, id, "liked", "route:memory_like");

  res.json({ likedByMe: true, likeCount: countErr ? null : (count ?? 0) });
});

// ── DELETE /memories/:id/like ─────────────────────────────────────────────────

router.delete("/memories/:id/like", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Discarded, so a failed delete answered 200 { likedByMe: false } with the
  // like still stored — the client renders an empty heart until the next
  // refresh contradicts it.
  const { error: unlikeErr } = await sc
    .from("memory_likes").delete().eq("memory_id", id).eq("user_id", user.id);
  if (unlikeErr) {
    req.log.error({ err: unlikeErr, memoryId: id }, "memories: unlike write failed");
    sendError(res, "db_error", "Could not remove the like. Please try again.", { exposeDetail: true });
    return;
  }

  // `count ?? 0` on an errored count is a fabricated zero; report null instead.
  const { count, error: countErr } = await sc.from("memory_likes").select("memory_id", { count: "exact", head: true }).eq("memory_id", id);
  if (countErr) req.log.warn({ err: countErr, memoryId: id }, "memories: like count unreadable after a successful unlike");

  res.json({ likedByMe: false, likeCount: countErr ? null : (count ?? 0) });
});

// ── POST /memories/:id/save ───────────────────────────────────────────────────

router.post("/memories/:id/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: memory, error: memoryErr } = await sc
    .from("memories")
    .select("id, owner_id, visibility, allowed_user_ids, hidden_user_ids, trip_id, state")
    .eq("id", id)
    .neq("state", "deleted")
    .maybeSingle();

  if (memoryErr) {
    req.log.error({ err: memoryErr, memoryId: id }, "memories: memory read failed");
    sendError(res, "db_error", memoryErr.message);
    return;
  }
  if (!memory) { sendError(res, "not_found", "Memory not found"); return; }

  if (memory.owner_id !== user.id) {
    const blocked = await isBlocked(sc, user.id, memory.owner_id);
    if (blocked) { sendError(res, "not_found", "Memory not found"); return; }
    const ok = await canReadMemory(sc, memory, user.id, "single");
    if (!ok) { sendError(res, "not_found", "Memory not found"); return; }
  }

  const { error } = await sc
    .from("memory_saves")
    .upsert({ memory_id: id, user_id: user.id }, { onConflict: "memory_id,user_id" });

  if (error && (error as any).code !== "23505") {
    sendError(res, "db_error", error.message);
    return;
  }

  res.json({ savedByMe: true });
});

// ── DELETE /memories/:id/save ─────────────────────────────────────────────────

router.delete("/memories/:id/save", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { error: unsaveErr } = await sc
    .from("memory_saves").delete().eq("memory_id", id).eq("user_id", user.id);
  if (unsaveErr) {
    req.log.error({ err: unsaveErr, memoryId: id }, "memories: unsave write failed");
    sendError(res, "db_error", "Could not remove the save. Please try again.", { exposeDetail: true });
    return;
  }

  res.json({ savedByMe: false });
});

// ── POST /memories/:id/share ──────────────────────────────────────────────────

router.post("/memories/:id/share", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }

  await answerMemoryShare(req, res, auth.user.id, id); // testing-mode WP-06 (HM-F13): the gate, at the foot of this file
});

// ── POST /trips/:tripId/memory — create-from-trip ─────────────────────────────

router.post("/trips/:tripId/memory", async (req, res) => {
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!isUuid(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // §19. The eighth Memory-creating path, and the last one that did not read
  // the envelope. Placed before any read so a malformed key is refused without
  // the server having looked at anything.
  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  // `.error` IS BOUND ON BOTH READS BELOW, and the difference is not cosmetic.
  //
  // supabase-js RESOLVES on a database error. The two reads here used to be
  // `const { data: trip }` and `const { data: members }`, so an unreadable
  // `trips` answered 404 "Trip not found" for a trip that exists, and — far
  // worse — an unreadable `trip_members` produced `members === null`,
  // `crewIds === []`, and the handler WENT ON TO WRITE a canonical Memory with
  // `visibility: 'trip_crew'` and no participant at all. §22 forbids
  // fabricating participant links; an empty crew the server never managed to
  // read is exactly that, and it is durable. §28.11 forbids the shape in
  // general: a failure must not become plausible-looking empty history.
  //
  // The refusal is `degraded_unavailable` (503, retryable) — this codebase's
  // established answer for "the check could not be performed", as distinct from
  // "the check was performed and failed". Nothing is written on either arm; the
  // client retries and gets ONE Memory, not a second one.
  const { data: trip, error: tripErr } = await sc
    .from("trips")
    .select("id, owner_id, title, destination_city, destination_country, start_date, end_date, status, timezone")
    .eq("id", tripId)
    .maybeSingle();

  if (tripErr) {
    req.log.error({ err: tripErr, tripId }, "create-from-trip: trips read failed — refusing rather than answering not_found");
    sendError(res, "degraded_unavailable", "Could not read the trip. Please try again.");
    return;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }
  if ((trip as any).owner_id !== user.id) { sendError(res, "forbidden", "Only the trip owner can create a memory"); return; }

  if (tripStatusAtRead(trip as any) !== "completed") { // the status the app is told: stored 'completed', or past the last day in the trip's zone
    sendError(res, "forbidden", "A Memory of a trip can be made only when the trip is over, and not when it was cancelled or archived.");
    return;
  }

  const { data: members, error: membersErr } = await sc
    .from("trip_members")
    .select("user_id, role, status, permissions")
    .eq("trip_id", tripId)
    .in("role", ["owner", "member"]);

  if (membersErr || !Array.isArray(members)) {
    req.log.error({ err: membersErr, tripId }, "create-from-trip: trip_members read failed — refusing BEFORE the write");
    sendError(res, "degraded_unavailable", "Could not read the trip crew. Please try again.");
    return;
  }

  // Preserve the original member-only tagging scope. A former member or a
  // blocked traveler must not receive a new tag or its notification. Nor may a holder of the trip's record alone, who is no crew of this Memory.
  const eligible = [...new Set(members.filter((m) => isAcceptedMembershipRow(m) && retainedAccessOf(m) !== "retained_record_only")
    .map(m => m.user_id as string).filter(id => id && id !== user.id))];
  const excluded = await blockedAmong(sc, user.id, eligible);
  if (!excluded.ok) {
    sendError(res, "degraded_unavailable", "Could not verify the trip crew. Please try again.");
    return;
  }
  const crewIds = eligible.filter(id => !excluded.blocked.has(id));
  // One live trip Memory per trip — a retry or second tap answers it, never a second row (answerExistingTripMemory, at the foot).
  if (await answerExistingTripMemory(req, res, sc, tripId, user.id)) return; const tripCanonGates = await readCanonicalGates(sc); // §4 (3803): a Memory of a whole trip is a TRIP, written wherever the column exists

  const tripInsertRow = {
    owner_id: user.id,
    title: (trip as any).title,
    caption: null,
    visibility: "trip_crew",
    allowed_user_ids: [],
    hidden_user_ids: [],
    trip_id: tripId,
    starts_at: (trip as any).start_date ? new Date((trip as any).start_date).toISOString() : null,
    ends_at: (trip as any).end_date ? new Date((trip as any).end_date).toISOString() : null,
    state: "draft", memory_type: memoryTypeForWrite(tripCanonGates.memoryType, TRIP_MEMORY_TYPE),
  };

  // §17. This insert used to be a bare `sc.from("memories").insert(...)` — the
  // one canonical-Memory write in this file that never crossed the command
  // boundary, so it had no commandId, no audit line and no idempotency key
  // while the other six did. It goes through the same dispatch as POST
  // /memories now: kernel when `memory_kernel_enabled` is on, the identical
  // direct write when it is off, and an audit line either way.
  const created = await dispatchMemoryCommand<any>({
    sc,
    commandType: "CREATE_MEMORY",
    memoryId: null,
    actorUserId: user.id,
    idempotencyKey,
    payload: {
      to_state: lifecycleStateOf("draft"),
      visibility: "trip_crew",
      write: tripInsertRow, one_per_trip: true, ...(crewIds.length <= KERNEL_TAG_LIMIT ? { tagged_user_ids: crewIds } : {}), // 3911: the crew, tagged in the kernel's transaction; a crew past the kernel's bound keeps the route's own insert below
      select: TRIP_MEMORY_SELECT,
    },
    legacy: async () => {
      const once = await insertTripMemoryOnce(sc, tripInsertRow); if (once) return once; const { data, error } = await sc
        .from("memories")
        .insert(tripInsertRow)
        .select(TRIP_MEMORY_SELECT as any)
        .single();
      if (error) {
        req.log.error({ err: error }, "create-from-trip failed");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      return { ok: true, body: data };
    },
  });

  if (!created.ok && ("rejection" in created ? created.rejection.reason === "MEMORY_TRIP_MEMORY_EXISTS" : created.http.code === "conflict") && await answerExistingTripMemory(req, res, sc, tripId, user.id)) return; /* another device made it in between */ if (!created.ok) { sendCommandFailure(req, res, created); return; }
  const memory = created.body;

  const memoryId = (memory as any).id;
  let taggedCount = 0;

  // `!created.duplicate` for the same reason POST /memories skips it: a replayed
  // command must not tag the crew a second time — the original command already
  // did, and the receipt is what says so.
  const crewKernelTagged = created.taggedUserIds ?? null; if (crewKernelTagged !== null) { taggedCount = crewKernelTagged.length; for (const uid of crewKernelTagged) notifyTagged(sc, memory, uid); } else if (crewIds.length > 0 && !created.duplicate) { // 3911: the count is what the kernel tagged; null keeps the pre-3911 insert below
    const tagRows = crewIds.map((uid) => ({ memory_id: memoryId, tagged_user_id: uid, status: "pending" }));
    // Same defect as the create route: `.then(undefined, cb)` is a REJECTION
    // handler and supabase-js RESOLVES on a database error, so a failed insert
    // was invisible — and here the route went on to answer
    // `taggedCount: crewIds.length`, a number describing rows that did not
    // exist. The count is now what actually landed.
    const { error: tagErr } = await sc.from("memory_tags").insert(tagRows);
    if (tagErr) {
      req.log.error({ err: tagErr, memoryId, count: tagRows.length },
        "create-from-trip: memory_tags insert failed — no crew member was tagged");
      taggedCount = 0;
    } else {
      taggedCount = tagRows.length;
      for (const uid of crewIds) {
        notifyTagged(sc, memory, uid);
      }
    }
  }

  const tripCanon = await reconcileCanonicalFields(sc, { memoryId: String(memoryId), ownerId: user.id, gates: tripCanonGates, intended: { memoryType: memoryTypeForWrite(tripCanonGates.memoryType, TRIP_MEMORY_TYPE) } }); if (!tripCanon.ok) { req.log.error({ memoryId, detail: tripCanon.detail }, "create-from-trip: the TRIP type could not be confirmed — refusing rather than answering as if it held"); sendError(res, "degraded_unavailable", "Your trip Memory was saved, but its details could not be confirmed. Please try again."); return; } res.status(201).json({ memory: mapMemory(withCanonicalPayload(memory as object, tripCanon.payload), user.id), taggedCount }); // §4 (3803): the kernel path takes the DEFAULT; this writes TRIP
});

// ── GET /trips/:tripId/memory — fetch memory linked to a trip ─────────────────

router.get("/trips/:tripId/memory", async (req, res) => {
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!isUuid(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Resolve the trip owner first.  The create-from-trip route (POST /trips/:tripId/memory)
  // requires caller == trip owner, so the canonical trip memory always has owner_id == trip.owner_id.
  // Scoping to that owner prevents an unrelated crew member's trip-linked memory from being surfaced.
  //
  // `.error` bound for the same reason as the POST twin: an unreadable `trips`
  // used to answer 404 "Trip not found", which is a claim about the world made
  // out of a failure to look at it (§28.11).
  const { data: trip, error: tripErr } = await sc
    .from("trips")
    .select("id, owner_id")
    .eq("id", tripId)
    .maybeSingle();

  if (tripErr) {
    req.log.error({ err: tripErr, tripId }, "trip-memory: trips read failed — refusing rather than answering not_found");
    sendError(res, "degraded_unavailable", "Could not read the trip. Please try again.");
    return;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }

  const tripOwnerId = (trip as any).owner_id as string; if (tripOwnerId === null) { sendError(res, "not_found", "No memory for this trip"); return; } // it was the organizer's, and went with the account

  const precisionGate = await readMemoryPrecisionGate(sc); const precisionEnabled = precisionColumnSelectable(precisionGate); const precisionClamp = precisionClampApplies(precisionGate);

  const { data: memory, error } = await sc
    .from("memories")
    .select((precisionEnabled ? MEMORY_SELECT_WITH_PRECISION : MEMORY_SELECT) as any)
    .eq("trip_id", tripId)
    .eq("owner_id", tripOwnerId)
    .neq("state", "deleted")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) { req.log.error({ err: error }, "trip-memory: query failed"); sendError(res, "db_error", error.message); return; }
  if (memory && (memory as any).state === "removed" && tripOwnerId === user.id) {
    sendError(res, "forbidden", "This trip Memory is unavailable."); return;
  }
  if (!memory || (memory as any).state === "removed") {
    sendError(res, "not_found", "No memory for this trip", tripOwnerId === user.id ? { reason: "trip_memory_absent" } : undefined);
    return;
  }

  if ((memory as any).owner_id !== user.id) {
    const blocked = await isBlocked(sc, user.id, (memory as any).owner_id);
    if (blocked) { sendError(res, "not_found", "No memory for this trip"); return; }
    const ok = await canReadMemory(sc, memory, user.id, "trip");
    if (!ok) { sendError(res, "not_found", "No memory for this trip"); return; }
  }

  const memoryId = (memory as any).id;
  const ownerId = (memory as any).owner_id;

  const [coverRow, likeCount, likedByMe, ownerProfile] = await Promise.all([
    sc.from("memory_items").select("id, media_url, media_type").eq("memory_id", memoryId).eq("position", 0).order("created_at").order("id"), // several photos can stand first: "Save to a Memory" puts the first photo of every post there
    sc.from("memory_likes").select("memory_id", { count: "exact", head: true }).eq("memory_id", memoryId),
    sc.from("memory_likes").select("memory_id").eq("memory_id", memoryId).eq("user_id", user.id).maybeSingle(),
    sc.from("profiles").select("id, name, handle, avatar_url").eq("id", ownerId).maybeSingle(),
  ]);

  // §28.11, the same rule this file applies on GET /memories/:id and inside
  // `enrichMemories`: a failed `memory_items` read is never served as "this
  // Memory has no photograph". `coverRow.data` is empty both when the read
  // failed and when the Memory genuinely has no position-0 item, and the
  // cover below cannot tell those apart.
  if (coverRow.error) {
    req.log.error({ err: coverRow.error, memoryId, table: "memory_items" },
      "trip-memory: memory_items read failed — refusing rather than reporting a Memory with no photograph");
    sendError(res, "degraded_unavailable", "Could not load this memory. Please try again.");
    return;
  }

  // The engagement and author reads degrade, bound and logged — the asymmetry
  // stated in full at the equivalent branch in GET /memories/:id.
  for (const [table, r] of [
    ["memory_likes", likeCount], ["memory_likes", likedByMe], ["profiles", ownerProfile],
  ] as const) {
    if ((r as any).error) {
      req.log.error({ err: (r as any).error, memoryId, table },
        "trip-memory: engagement read failed — serving the Memory with a degraded field");
    }
  }

  const ownerNameAllowed = ownerId === user.id || await nameVisibleFor(sc, ownerId); const coverHidden = ownerId === user.id ? { ok: true as const, keys: new Set<string>() } : await hiddenItemKeys(sc, [memoryId]); if (!coverHidden.ok) { req.log.error({ memoryId, detail: coverHidden.detail }, "trip-memory: memory_items visibility read failed — refusing rather than serving a cover whose audience could not be checked"); sendError(res, "degraded_unavailable", "Could not load this memory. Please try again."); return; } const cover = ((coverRow.data ?? []) as any[]).find((item) => !coverHidden.keys.has(itemKey(item.id))); // §AM (3672): the first one that this person may see

  // Location protection (fail-closed) — the stricter of the Hidden-Gem ceiling
  // and the owner's §10 precision rung, for non-owner reads.
  const placedTripMemory = await placesForViewer(sc, [memory as any], user.id, new Date()); if (!placedTripMemory.ok) { req.log.error({ memoryId, detail: placedTripMemory.detail }, "memories: place corrections unreadable for a non-owner read — refusing rather than showing a place its owner may have rejected"); sendError(res, "degraded_unavailable", "Could not load this Memory. Please try again."); return; } // H-16
  const tripMemoryGemCtx = await loadMemoryGemContext(sc, placedTripMemory.rows); const safeTripMemory = protectMemoryRow(placedTripMemory.rows[0], tripMemoryGemCtx, user.id, precisionClamp);

  res.json({
    memory: {
      ...mapMemory(safeTripMemory, user.id),
      likeCount: likeCount.count ?? 0,
      likedByMe: Boolean(likedByMe.data),
      cover: cover ? { mediaUrl: cover.media_url, mediaType: cover.media_type } : null,
      owner: ownerProfile.data ? {
        id: (ownerProfile.data as any).id,
        name: ownerNameAllowed ? (ownerProfile.data as any).name : null,
        handle: (ownerProfile.data as any).handle,
        avatarUrl: (ownerProfile.data as any).avatar_url ?? null,
      } : null,
    },
  });
});

/* ============================================================================
 * GET /trips/:tripId/memories/recap — §18 TripMemoryProjection, consumed.
 *
 * CENSUS H166. The §18 block of this census carries one blanket reason for
 * every row in it: "No route, lib or service outside `src/test/` and
 * `src/services/memoryCertification/` imports the registry". H.7 corrected
 * H166's evidence and left the gap stated exactly — "`TripMemoryProjection`
 * builds a LIST of a trip's Memories and nothing consumes it". This consumes
 * it.
 *
 * A NEW ROUTE, NOT A CHANGED ONE. `GET /trips/:tripId/memory` returns a single
 * `{ memory }` object and a shipped client reads that shape (D.1 group (b)
 * declined to change it on this lane's authority). Nothing about that route
 * moves here.
 *
 * THE PROJECTION IS NOT THE PERMISSION. `TripMemoryProjection.build` filters
 * to the scope owner's undeleted Memories on the trip; it does NOT run §23's
 * audience ladder, and it must not be asked to — the registry is a shaping
 * layer, not an authorization layer. So the ladder runs FIRST, per row, through
 * the same `canReadMemory(..., "trip")` the sibling route uses, and only the
 * rows it admits are handed to the builder. The builder's own owner filter then
 * runs on top, which is why another crew member's Memory cannot appear even if
 * the ladder admitted it.
 *
 * WHAT THE WHITELIST BUYS. `TRIP_FIELDS` has eight members and none of them is
 * `caption`, `location_lat` or `location_lng`. Serving the projection instead
 * of the row is what makes that structural rather than a matter of remembering
 * which keys to delete — the disclosure failure this census keeps finding.
 *
 * PARTICIPANTS GO THROUGH THE §10 LADDER BEFORE THE BUILDER SEES THEM. The
 * projection's `people` field is built from `approvedTagsFor`, which is consent
 * but not disclosure policy: a participant this viewer has blocked, or whose
 * rung is ANONYMOUS_COUNT, must not be named. `projectParticipants` decides
 * that once, and only the ids it keeps are handed in as tags.
 *
 * FAIL CLOSED ON EVERY INPUT. A recap assembled from an unreadable
 * `memory_items` is a recap in which nobody took any photographs, and a recap
 * assembled from an unreadable `memories` is an empty trip. Both refuse.
 * ============================================================================ */

/** A trip is a bounded thing; this is a guard against a pathological one. */
const TRIP_RECAP_LIMIT = 500;

router.get("/trips/:tripId/memories/recap", async (req, res) => {
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!isUuid(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: trip, error: tripErr } = await sc
    .from("trips").select("id, owner_id").eq("id", tripId).maybeSingle();
  if (tripErr) {
    req.log.error({ err: tripErr, tripId }, "trip-recap: trips read failed — refusing rather than answering not_found");
    sendError(res, "degraded_unavailable", "Could not read the trip. Please try again.");
    return;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }
  const tripOwnerId = (trip as any).owner_id as string; if (tripOwnerId === null) { sendError(res, "not_found", "No recap for this trip"); return; } // it is made of the organizer's Memories, and they went with the account

  // AUDIENCE: §18 names this projection's audience TRIP_RECAP. Accepted crew
  // only — the same `acceptedCrewOfTrip` rule the visibility ladder uses, which
  // fails closed on an unreadable trip_members.
  const crew = await acceptedCrewOfTrip(sc, tripId);
  if (!crew.ok) {
    req.log.error({ err: crew.error, tripId }, "trip-recap: crew read failed — withholding the recap");
    sendError(res, "not_found", "No recap for this trip");
    return;
  }
  if (!crew.ids.has(user.id)) { sendError(res, "not_found", "No recap for this trip"); return; }

  if (user.id !== tripOwnerId && await isBlocked(sc, user.id, tripOwnerId)) {
    sendError(res, "not_found", "No recap for this trip");
    return;
  }

  const { data: rows, error } = await sc
    .from("memories")
    .select(MEMORY_SELECT as any)
    .eq("trip_id", tripId)
    .eq("owner_id", tripOwnerId)
    .neq("state", "deleted")
    .neq("state", "removed")
    .limit(TRIP_RECAP_LIMIT);
  if (error) {
    req.log.error({ err: error, tripId }, "trip-recap: memories read failed — refusing rather than serving an empty trip");
    sendError(res, "degraded_unavailable", "Could not build the trip recap. Please try again.");
    return;
  } const owners = await askOwners(sc, user.id, [tripOwnerId], req.log, "trip recap"); if (owners.unreadable) { sendError(res, "degraded_unavailable", "Could not build the trip recap. Please try again."); return; }
  if (!owners.isOpen(tripOwnerId)) { sendError(res, "not_found", "No recap for this trip"); return; }
  // §23, per row, BEFORE the builder. `canReadMemory` is async, so this is a
  // filter over resolved verdicts rather than an `Array.prototype.filter`.
  const candidates = (rows ?? []) as any[];
  const relationships = new Map<string, Promise<boolean>>();
  const verdicts = await Promise.all(
    candidates.map((m) => canReadMemory(sc, m, user.id, "trip", relationships, { tripId, ids: crew.ids }, owners)),
  );
  const readable = candidates.filter((_m, i) => verdicts[i]);
  const memoryIds = readable.map((m) => m.id as string);

  const items: any[] = [];
  const tags: any[] = [];
  for (const batch of chunkIds(memoryIds)) {
    const [itemRes, tagRes] = await Promise.all([
      sc.from("memory_items").select("id, memory_id, position").in("memory_id", batch),
      sc.from("memory_tags").select("memory_id, tagged_user_id, status").in("memory_id", batch),
    ]);
    if (itemRes.error) {
      req.log.error({ err: itemRes.error, tripId }, "trip-recap: memory_items read failed — refusing rather than reporting a trip with no photographs");
      sendError(res, "degraded_unavailable", "Could not build the trip recap. Please try again.");
      return;
    }
    if (tagRes.error) {
      req.log.error({ err: tagRes.error, tripId }, "trip-recap: memory_tags read failed — refusing rather than reporting a trip nobody shared");
      sendError(res, "degraded_unavailable", "Could not build the trip recap. Please try again.");
      return;
    }
    items.push(...((itemRes.data ?? []) as any[]));
    tags.push(...((tagRes.data ?? []) as any[]));
  }

  // §10's person ladder, once for the whole recap. Every Memory here shares the
  // trip and the owner, so the only per-row input is the Memory's own
  // visibility — which is overridden per row below rather than re-loaded.
  const participantIds = [...new Set(tags.map((t) => t.tagged_user_id as string))];
  const baseCtx = await loadParticipantVisibility(
    sc,
    { owner_id: tripOwnerId, visibility: null, trip_id: tripId },
    user.id,
    [...participantIds, tripOwnerId],
  );
  // This second membership read belongs to the participant projection. It
  // must also retire the entire response if access changed while reading tags.
  if (!baseCtx.viewerIsCrew || baseCtx.blockedIds.has(tripOwnerId)) {
    sendError(res, "not_found", "No recap for this trip");
    return;
  }
  const disclosedTags: Array<{ memory_id: string; tagged_user_id: string; status: string }> = [];
  for (const m of readable) {
    const mine = tags.filter((t) => t.memory_id === m.id);
    if (mine.length === 0) continue;
    const projected = projectParticipants(
      { ...baseCtx, memoryVisibility: (m.visibility as string | null) ?? null },
      mine as any,
    );
    for (const p of projected.participants) {
      // The builder's `approvedTagsFor` keys on status === "approved", so a
      // participant the ladder kept is passed through with the status it
      // actually has — the ladder narrows the list, it never promotes a tag.
      disclosedTags.push({ memory_id: m.id as string, tagged_user_id: p.userId, status: p.status ?? "" });
    }
  }

  const definition = getProjectionDefinition("TripMemoryProjection");
  if (!definition) { sendError(res, "db_error", "Projection definition missing"); return; }

  const protectedRecap = await protectRecapRows(sc, readable, user.id); if (!protectedRecap) { req.log.error({ tripId }, "trip-recap: place corrections unreadable — refusing rather than showing a place its owner may have rejected"); sendError(res, "degraded_unavailable", "Could not build the trip recap. Please try again."); return; } const sourceRows = protectedRecap as unknown as MemorySourceRow[]; /* H-16 */ const recapHidden = tripOwnerId === user.id ? { ok: true as const, keys: new Set<string>() } : await hiddenItemKeys(sc, memoryIds); if (!recapHidden.ok) { req.log.error({ tripId }, "trip-recap: memory_items visibility read failed — refusing rather than counting photos whose audience could not be checked"); sendError(res, "degraded_unavailable", "Could not build the trip recap. Please try again."); return; } const recapControls = await readRecapControls(sc, tripOwnerId, memoryIds); if (recapControls.state === "unreadable") { req.log.error({ tripId }, "trip-recap: memory_resurfacing_preferences unreadable — refusing rather than serving a recap that may carry a Memory its owner kept out of recaps"); sendError(res, "degraded_unavailable", "Could not build the trip recap. Please try again."); return; } // §AK (3671): DO_NOT_INCLUDE_IN_RECAPS / KEEP_PRIVATE_FOREVER; unreadable controls refuse, never an empty recap
  const built = definition.build({
    scope: { owner_id: tripOwnerId, viewer_id: user.id, trip_id: tripId },
    memories: sourceRows,
    tags: disclosedTags as any,
    items: items.filter((it) => !recapHidden.keys.has(itemKey(it.id))) as any, recapExcluded: recapExcludedOf(recapControls),
  });

  res.json({
    recap: {
      tripId,
      projectionId: definition.id,
      builderVersion: definition.builder_version,
      destination: definition.destination,
      audience: definition.audience,
      // §18 "every derivative is registered with source Memory version". The
      // registry TABLE exists (2730, applied 2026-09-15) and no read path
      // writes it (H174), so the version travels on the response instead of
      // being stored — a caller can still tell one build of this recap from another.
      sourceVersion: sourceVersionOf(sourceRows, [], [], recapControls).digest,
      rows: built,
    },
  });
});

// ── GET /users/:userId/memories ───────────────────────────────────────────────

router.get("/users/:userId/memories", async (req, res) => {
  res.set("Cache-Control", "private, no-store").vary("Authorization");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;
  const { userId } = req.params;
  if (!isUuid(userId)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const isOwnProfile = user.id === userId;

  if (!isOwnProfile) {
    const blocked = await isBlocked(sc, user.id, userId);
    if (blocked) { res.json({ memories: [] }); return; }
  }

  const { limit } = parseListPage(req.query, 30, 100);
  const cursor = parseProfileCursor(req.query.cursor);
  if (cursor === false) { sendError(res, "invalid_payload", "Invalid album cursor"); return; }

  const precisionGate = await readMemoryPrecisionGate(sc);
  const precisionEnabled = precisionColumnSelectable(precisionGate);
  const precisionClamp = precisionClampApplies(precisionGate);
  const page = await profileMemoryPage(sc, userId, user.id, limit, cursor, precisionEnabled);
  if (!page.ok) {
    if (page.error) req.log.error({ err: page.error }, "user memories failed");
    sendError(res, page.code, "Could not verify this page of memories. Reload to continue.");
    return;
  }
  const visible = page.visible;

  // Location protection is applied by `enrichMemories`, which is the single
  // serialization point every LIST response on this surface goes through. Before
  // 2026-09-13 this handler was the one of four reads that did not perform it at
  // all, so a Memory sitting on a protected Hidden Gem was served COARSE from
  // `GET /memories` and EXACT from here — the same row, the same viewer, two
  // disclosures decided by which handler was reached. The fix is where it is so
  // that a fifth list read cannot repeat it by omission.
  const enriched = await enrichMemories(sc, visible, user.id, precisionClamp, req.log);
  if (!enriched.ok) {
    // §28.11 — see the same branch on GET /memories.
    sendError(res, "degraded_unavailable", "Could not load memories. Please try again.");
    return;
  }

  res.json({
    memories: enriched.rows,
    nextCursor: page.nextCursor,
  });
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function mapMemory(r: any, viewerId?: string) {
  // All primary read and command responses cross the same H1 fact/projection
  // boundary. Existing callers still authorize and coarsen location first.
  return projectPrimaryMemory(readPrimaryMemoryFacts(r), viewerId);
}

function mapItem(r: any) {
  return {
    id: r.id,
    mediaUrl: r.media_url,
    mediaType: r.media_type,
    caption: r.caption ?? null,
    position: r.position,
    createdAt: r.created_at,
  };
}

/** The minimum of a pino logger this module needs. Structural, so a handler's
 *  `req.log` and a test double satisfy it without either importing the other. */
type RouteLog = { error: (obj: unknown, msg?: string) => void };

/**
 * What `enrichMemories` answers.
 *
 * It is a DISCRIMINATED result and not an array, because the failure it has to
 * report is exactly the one §28.11 names: a `memory_items` read that failed
 * looks, in an array of rows, identical to a page of Memories that have no
 * photographs. A caller handed an array cannot tell those apart; a caller
 * handed `{ ok: false }` cannot fail to.
 */
type EnrichedMemories =
  | { readonly ok: true; readonly rows: any[] }
  | { readonly ok: false; readonly table: "memory_items" | "memory_corrections" };
/**
 * Serialize a LIST of Memory rows for one viewer.
 *
 * THE LOCATION PROTECTION LIVES HERE, AND THAT IS THE POINT. It used to be the
 * caller's job: `GET /memories` ran `protectMemoryRow` over its page before
 * handing it over, `GET /users/:userId/memories` did not, and nothing about the
 * call site said the second one owed anything. The result was live — a Memory
 * whose coordinates sit on a `protected` Hidden Gem (a DEPLOYED table, not a
 * pending migration) was coarsened to the city grid by the discovery feed and
 * served at its exact point by the profile listing, to the same viewer.
 *
 * Moving it inside the one list serializer makes the guarantee structural: a
 * future list read cannot omit it without also omitting the serializer, and
 * it cannot be applied TWICE by accident either — coarsening is a grid snap,
 * not an idempotent clamp, so a doubly-protected row would move again.
 *
 * `precisionEnabled` is the §10 rung's schema-presence gate, passed by the
 * caller because only the caller knows whether the row it read carries the
 * column (see MEMORY_SELECT_WITH_PRECISION and the feed's flag-combination
 * note). The Hidden-Gem ceiling is NOT gated on anything: it is independent,
 * fail-closed, and it is the half that was leaking.
 */
async function enrichMemories(
  sc: any,
  rows: any[],
  viewerId: string,
  precisionEnabled: boolean,
  log?: RouteLog,
): Promise<EnrichedMemories> {
  if (rows.length === 0) return { ok: true, rows: [] };

  const placedRows = await placesForViewer(sc, rows, viewerId, new Date()); if (!placedRows.ok) { log?.error({ detail: placedRows.detail }, "memories: place corrections unreadable for a non-owner read — refusing rather than showing a place its owner may have rejected"); return { ok: false, table: "memory_corrections" }; } // H-16: every list a non-owner reads
  const gemCtx = await loadMemoryGemContext(sc, placedRows.rows); const safeRows = placedRows.rows.map((m) => protectMemoryRow(m, gemCtx, viewerId, precisionEnabled));

  const ids = rows.map((m) => m.id as string);
  const ownerIds = [...new Set(rows.map((m) => m.owner_id as string))];

  const [likeRows, savedRows, coverRows, ownerRows, allowedNames] = await Promise.all([
    sc.from("memory_likes").select("memory_id, user_id").in("memory_id", ids),
    sc.from("memory_saves").select("memory_id").eq("user_id", viewerId).in("memory_id", ids),
    sc.from("memory_items")
      .select("id, memory_id, media_url, media_type")
      .in("memory_id", ids)
      .eq("position", 0),
    sc.from("profiles").select("id, name, handle, avatar_url").in("id", ownerIds),
    nameVisibilitySet(sc, ownerIds),
  ]);

  // §28.11, on the ONE read here that makes a CLAIM ABOUT WHAT HAPPENED.
  //
  // This is §M.6's rule, applied to the list paths §M.6 did not reach. An
  // unreadable `memory_items` left `coverRows.data` null, and the `?? null`
  // below turned that into "every Memory on this page has no photograph" — a
  // 200 byte-identical to the truth for a Memory that really has none. The
  // single read `GET /memories/:id` already refuses on exactly this table, and
  // one file must not answer the same question two ways.
  //
  // The refusal is returned to the CALLER rather than sent from here: this is a
  // helper with no `res`, and a helper that could only log would leave both
  // handlers unable to tell an empty page from a broken one — which is the
  // defect, not the fix.
  if (coverRows.error) {
    log?.error({ err: coverRows.error, table: "memory_items", count: ids.length },
      "memories: memory_items read failed — refusing rather than reporting Memories with no photographs");
    return { ok: false, table: "memory_items" };
  }

  // The ENGAGEMENT and IDENTITY reads degrade rather than refuse, and the
  // asymmetry is the same one §M.6 asserted on the single read: a wrong like
  // count, or a Memory that reads as unsaved, is not a statement about the
  // Memory's history; an empty item list is. What was wrong is that the failure
  // was invisible EVERYWHERE. It is now in the log, bound to its table.
  for (const [table, r] of [
    ["memory_likes", likeRows], ["memory_saves", savedRows], ["profiles", ownerRows],
  ] as const) {
    if ((r as any)?.error) {
      log?.error({ err: (r as any).error, table, count: ids.length },
        `memories: ${table} read failed — serving the page with a degraded ${table === "profiles" ? "author" : "engagement"} field`);
    }
  }

  const likeCounts: Record<string, number> = {};
  const likedByMeSet = new Set<string>();
  for (const r of (likeRows.data ?? []) as any[]) {
    likeCounts[r.memory_id] = (likeCounts[r.memory_id] ?? 0) + 1;
    if (r.user_id === viewerId) likedByMeSet.add(r.memory_id);
  }

  const savedSet = new Set<string>((savedRows.data ?? []).map((r: any) => r.memory_id as string)); const notMine = rows.filter((m) => m.owner_id !== viewerId).map((m) => m.id as string); const hiddenCovers = notMine.length === 0 ? { ok: true as const, keys: new Set<string>() } : await hiddenItemKeys(sc, notMine); if (!hiddenCovers.ok) { log?.error({ detail: hiddenCovers.detail, table: "memory_items" }, "memories: memory_items visibility read failed — refusing rather than serving covers whose audience could not be checked"); return { ok: false, table: "memory_items" }; } // §AM (3672)
  const coverMap: Record<string, { mediaUrl: string; mediaType: string }> = {};
  for (const r of ((coverRows.data ?? []) as any[]).filter((c) => !hiddenCovers.keys.has(itemKey(c.id)))) {
    coverMap[r.memory_id] = { mediaUrl: r.media_url, mediaType: r.media_type };
  } const coverRenditions = await withMemoryCoverRenditions(sc, viewerId, coverMap, log as { warn?: (o: object, m: string) => void } | undefined); // H182 (wave 5): list covers select renditions as GET /memories/:id does; the original mediaUrl always stays

  const ownerMap: Record<string, { id: string; name: string | null; handle: string | null; avatarUrl: string | null }> = {};
  for (const r of (ownerRows.data ?? []) as any[]) {
    const nameAllowed = r.id === viewerId || allowedNames.has(r.id as string);
    ownerMap[r.id] = { id: r.id, name: nameAllowed ? r.name : null, handle: r.handle, avatarUrl: r.avatar_url ?? null };
  }

  return {
    ok: true,
    rows: safeRows.map((m) => ({
      ...mapMemory(m, viewerId),
      likeCount: likeCounts[m.id] ?? 0,
      likedByMe: likedByMeSet.has(m.id),
      savedByMe: savedSet.has(m.id),
      cover: coverRenditions[m.id] ?? coverMap[m.id] ?? null,
      owner: ownerMap[m.owner_id] ?? null,
    })),
  };
}

// ── GET /users/:userId/memories/highlights ────────────────────────────────────
//
// §18 ProfileHighlightProjection (H165), reached by a caller. §E.5 filed this
// row risk-blocked because "each changes a live response shape"; nothing here
// changes one. `GET /users/:userId/memories` is byte-identical and this is a
// LONGER path, so the shipped route cannot match it.
//
// WHY THE PROJECTION IS OVER `memories` AND NOT `highlights`: the definition
// declares `source_tables: ["memories", "memory_items"]`. §12's thesis is that
// a Highlight is a disposable projection over Memories, and the `highlights`
// table is the 24-hour Stories product §1 names as a non-goal.
//
// THREE GATES, IN THIS ORDER, AND EACH DOES SOMETHING THE OTHERS CANNOT:
//   1. the block check, on the pair, before anything is read;
//   2. §23's ladder per row, which knows about blocks and relationship classes
//      the builder has no notion of;
//   3. the builder's own audience filter, which is published-only, public or
//      explicitly allow-listed, and never a hidden viewer.
// The builder is the invariant and the ladder is the authorization; neither is
// asked to be the other.
//
// LOCATION IS COARSENED BEFORE THE BUILDER SEES IT. §H found three profile
// reads that published more than their siblings; a fourth profile read that
// skipped `protectMemoryRow` would be the same defect in a new place.
// PROFILE_HIGHLIGHT_FIELDS carries `location_city` / `location_country`, and a
// Hidden-Gem or §10 precision ceiling can empty both.
const PROFILE_HIGHLIGHT_LIMIT = 200;

router.get("/users/:userId/memories/highlights", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { userId } = req.params;
  if (!isUuid(userId)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Fails CLOSED on an unreadable `blocks`: an outage refuses the profile
  // rather than publishing it to somebody who may have been blocked.
  if (user.id !== userId && await isBlocked(sc, user.id, userId)) {
    sendError(res, "not_found", "No profile highlights");
    return;
  }

  const { data: rows, error } = await sc
    .from("memories")
    .select(MEMORY_SELECT as any)
    .eq("owner_id", userId)
    .neq("state", "deleted")
    .order("starts_at", { ascending: false })
    .limit(PROFILE_HIGHLIGHT_LIMIT);
  if (error) {
    req.log.error({ err: error, ownerId: userId }, "memories: profile highlights read failed — refusing rather than serving an empty profile");
    sendError(res, "degraded_unavailable", "We could not build this profile. Please try again.");
    return;
  }

  const owned = (rows ?? []) as any[]; const owners = await askOwners(sc, user.id, [userId], req.log, "profile highlights"); if (owners.unreadable) { sendError(res, "degraded_unavailable", "We could not build this profile. Please try again."); return; }
  if (!owners.isOpen(userId)) { sendError(res, "not_found", "No profile highlights"); return; }
  // §23, per row, BEFORE the builder.
  const verdicts = await Promise.all(
    owned.map((m) => (m.owner_id === user.id ? Promise.resolve(true) : canReadMemory(sc, m, user.id, "profile", undefined, undefined, owners))),
  );
  const readable = owned.filter((_m, i) => verdicts[i]);

  const precisionGate = await readMemoryPrecisionGate(sc); const precisionEnabled = precisionColumnSelectable(precisionGate); const precisionClamp = precisionClampApplies(precisionGate);
  const gemCtx = await loadMemoryGemContext(sc, readable);
  const safeRows = readable.map((m) => protectMemoryRow(m, gemCtx, user.id, precisionClamp));

  const itemRes = await readMemoryItems(sc, safeRows.map((m) => m.id as string));
  if (!itemRes.ok) {
    req.log.error({ err: itemRes.error, ownerId: userId }, "memories: profile highlight item read failed — refusing rather than reporting a photograph-free profile");
    sendError(res, "degraded_unavailable", "We could not build this profile. Please try again.");
    return;
  }

  const profileHidden = userId === user.id ? { ok: true as const, keys: new Set<string>() } : await hiddenItemKeys(sc, safeRows.map((m) => m.id as string)); if (!profileHidden.ok) { req.log.error({ ownerId: userId }, "memories: memory_items visibility read failed — refusing rather than counting photos whose audience could not be checked"); sendError(res, "degraded_unavailable", "We could not build this profile. Please try again."); return; } const definition = getProjectionDefinition("ProfileHighlightProjection"); // §AN (3672): a hidden photo is not counted for a non-owner
  if (!definition) { sendError(res, "db_error", "Projection definition missing"); return; }

  const scope = { owner_id: userId, viewer_id: user.id };
  const sourceRows = safeRows as unknown as MemorySourceRow[];
  const built = definition.build({ scope, memories: sourceRows, tags: [], items: (itemRes.items as any[]).filter((it) => !profileHidden.keys.has(itemKey(it.id))) as any });
  const disclosed = discloseProjectionRows(definition, scope, built as any);

  res.json({
    profileHighlights: {
      userId,
      projectionId: definition.id,
      builderVersion: definition.builder_version,
      destination: definition.destination,
      audience: definition.audience,
      sourceVersion: sourceVersionOf(sourceRows).digest,
      // Built per request, not registered (H174) — 2730's table is deployed.
      registered: false,
      truncated: owned.length >= PROFILE_HIGHLIGHT_LIMIT,
      rows: disclosed,
    },
  });
});

// ── GET /me/saved-memories — the collection POST /memories/:id/save fills ─────
//
// Testing-mode WP-06 (flow HM-F13). `memory_saves` had a writer and no list
// reader, so "save to your collection" stored a row nobody could find again.
//
// A SAVE IS NOT A GRANT. Every row is re-judged NOW by §23's `canReadMemory`
// (surface "single" — the same addressed read `GET /memories/:id` runs) and the
// block check, so a Memory the owner has since narrowed, or whose owner has
// blocked the saver, drops off the shelf instead of being served from a stale
// save. Serialized through `enrichMemories`, the single list serialization
// point, so location protection and the owner-only audience lists apply here
// exactly as on every other list.
//
// DV-83: an unreadable `memory_saves` or `memories` is a 503, never an empty
// shelf — "you saved nothing" is a statement a failed read cannot make.
const SAVED_MEMORIES_LIMIT = 100;

router.get("/me/saved-memories", asyncHandler(async (req: any, res: any) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: saves, error: savesErr } = await sc
    .from("memory_saves")
    .select("memory_id, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(SAVED_MEMORIES_LIMIT);
  if (savesErr) {
    req.log.error({ err: savesErr, userId: user.id }, "memories: saved list read failed — refusing rather than reporting an empty shelf");
    sendError(res, "degraded_unavailable", "We could not load your saved memories. Please try again.");
    return;
  }
  const order = ((saves ?? []) as any[]).map((r) => r.memory_id as string);
  if (order.length === 0) { res.json({ memories: [], truncated: false }); return; }

  const precisionGate = await readMemoryPrecisionGate(sc); const precisionEnabled = precisionColumnSelectable(precisionGate); const precisionClamp = precisionClampApplies(precisionGate);
  const rows: any[] = [];
  for (const batch of chunkIds(order)) {
    const { data, error } = await (precisionEnabled // two literal selects, not a ternary inside one, so check:write-path-columns can verify both column lists
      ? sc.from("memories").select(MEMORY_SELECT_WITH_PRECISION as any)
      : sc.from("memories").select(MEMORY_SELECT as any))
      .in("id", batch)
      .neq("state", "deleted");
    if (error) {
      req.log.error({ err: error, userId: user.id }, "memories: saved memories read failed — refusing rather than reporting an empty shelf");
      sendError(res, "degraded_unavailable", "We could not load your saved memories. Please try again.");
      return;
    }
    rows.push(...((data ?? []) as any[]));
  }
  const accounts = await askOwners(sc, user.id, rows.map((m) => m.owner_id as string), req.log, "saved memories"); if (accounts.unreadable) { sendError(res, "degraded_unavailable", "We could not load your saved memories. Please try again."); return; }
  // Block check once per owner; `isBlocked` fails CLOSED on an unreadable table.
  const owners = [...new Set(rows.map((m) => m.owner_id as string).filter((o) => o !== user.id))];
  const blockedOwners = new Set<string>();
  for (const ownerId of owners) {
    if (await isBlocked(sc, user.id, ownerId)) blockedOwners.add(ownerId);
  }
  const readable = await Promise.all(rows.map((m) => (
    blockedOwners.has(m.owner_id as string) ? Promise.resolve(false) : canReadMemory(sc, m, user.id, "single", undefined, undefined, accounts)
  )));
  const byId = new Map(rows.filter((_, i) => readable[i]).map((m) => [m.id as string, m]));
  const visible = order.map((id) => byId.get(id)).filter((m): m is any => Boolean(m));

  const enriched = await enrichMemories(sc, visible, user.id, precisionClamp, req.log);
  if (!enriched.ok) {
    sendError(res, "degraded_unavailable", "We could not load your saved memories. Please try again.");
    return;
  }
  res.json({
    memories: enriched.rows.map((m: any) => ({ ...m, savedByMe: true })),
    truncated: order.length >= SAVED_MEMORIES_LIMIT,
  });
}));

// ── POST /memories/:id/share — the share gate (testing-mode WP-06, HM-F13) ───
//
// This route answered `{ ok: true }` for any well-formed id and did nothing: a
// Memory the caller could not read, a blocked owner's, a deleted one — all
// "shared". It is now the GATE a share passes before it is made. The share
// itself is a Telegraph §5 object REFERENCE the client posts into a thread
// (`POST /threads/:id/share`), resolved per reader at read time by
// services/telegraph/shareables.ts, so a later narrowing, block or deletion is
// honoured in the chat; nothing is copied here and nothing is written.
//
// Readability is the save route's, exactly: owner always; otherwise the block
// check (fail-closed) and §23's canReadMemory "single". A refusal is the same
// not_found a Memory that does not exist gets, so the gate is not an oracle.
async function answerMemoryShare(req: any, res: any, userId: string, id: string): Promise<void> {
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  const { data: memory, error } = await sc
    .from("memories")
    .select("id, owner_id, visibility, allowed_user_ids, hidden_user_ids, trip_id, state")
    .eq("id", id)
    .neq("state", "deleted")
    .maybeSingle();
  if (error) {
    req.log.error({ err: error, memoryId: id }, "memories: share gate read failed — refusing rather than approving a share");
    sendError(res, "db_error", "Could not check this Memory. Please try again.", { exposeDetail: true });
    return;
  }
  if (!memory) { sendError(res, "not_found", "Memory not found"); return; }
  if ((memory as any).owner_id !== userId) {
    if (await isBlocked(sc, userId, (memory as any).owner_id)) { sendError(res, "not_found", "Memory not found"); return; }
    if (!(await canReadMemory(sc, memory, userId, "single"))) { sendError(res, "not_found", "Memory not found"); return; }
  }
  res.json({
    ok: true,
    share: {
      objectType: "MEMORY",
      objectId: id,
      deepLink: `/memory/${id}`,
      public: (memory as any).visibility === "public" && (memory as any).state === "published",
    },
  });
}

/**
 * POST /trips/:tripId/memory's duplicate guard. Answers (and returns true) when
 * this owner already has a live Memory for this trip; returns false when there
 * is none and the create should proceed.
 *
 * WHY THE ROUTE NEEDS ONE. §19's idempotency key dedupes only on the kernel
 * path, and `memory_kernel_enabled` is false on the hosted testing deployment,
 * so every create there is the legacy direct write (census H175). A retry after
 * a dropped response therefore wrote a SECOND trip-crew Memory and tagged the
 * whole crew again, while GET /trips/:tripId/memory only ever shows the newest.
 * The rule is the one that GET already encodes — "the canonical trip memory",
 * owner-scoped, newest live row — so the answer here is exactly what that read
 * would return. A deleted Memory does not count, so a person who deleted their
 * trip Memory can make a new one.
 *
 * FAIL CLOSED. supabase-js RESOLVES on a database error; an unread `memories`
 * must not be taken as "none exists" and turned into a second row, so it
 * refuses with `degraded_unavailable` (503, retryable) and writes nothing.
 */
async function answerExistingTripMemory(req: any, res: any, sc: any, tripId: string, ownerId: string): Promise<boolean> {
  const { data: rows, error } = await sc
    .from("memories")
    .select(TRIP_MEMORY_SELECT as any)
    .eq("trip_id", tripId)
    .eq("owner_id", ownerId)
    .neq("state", "deleted")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) {
    req.log.error({ err: error, tripId }, "create-from-trip: existing trip Memory unreadable — refusing BEFORE the write");
    sendError(res, "degraded_unavailable", "Could not check for this trip's Memory. Please try again.");
    return true;
  }
  const existing = ((rows ?? []) as any[])[0];
  if (!existing) return false;
  if (existing.state === "removed") {
    sendError(res, "forbidden", "This trip Memory is unavailable.");
    return true;
  }
  res.status(200).json({ memory: mapMemory(existing, ownerId), taggedCount: 0, existing: true });
  return true;
}

// Imported at the TAIL so no line above moves; ESM hoists it.
import { asyncHandler } from "../lib/asyncHandler.js";

// ── POST /memories/from-layover/:sessionId — census-layover L275 ─────────────
//
// Layover spec §25: "convert a COMPLETED session into an optional
// stamp/postcard/memory". The stamp half is the elected Passport seam on
// `DELETE /airport/sessions/:id`; this is the memory half, asked for by the
// traveller from the end-of-layover sheet and never written on their behalf.
// What the row may and may not carry is services/memory/layoverMemory.ts's
// header: a city, a country and the layover's window — never a coordinate.
//
// Shaped exactly like `POST /trips/:tripId/memory`, the path it mirrors: every
// read binds `.error` (an unreadable table is 503, never "not found" and never
// a write), the create crosses the §17 boundary with the §19 key, and one live
// Memory per layover — a retry or a second tap answers the existing one.
router.post("/memories/from-layover/:sessionId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { sessionId } = req.params;
  if (!isUuid(sessionId)) { sendError(res, "invalid_payload", "Invalid layover id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  // A literal, so check:write-path-columns can read it. `airport_profiles(...)`
  // is the FK embed; the airport's lat/lng are deliberately NOT selected.
  const { data: session, error: sessionErr } = await sc
    .from("layover_sessions")
    .select("id, user_id, status, canonical_city_id, arrival_time, departure_time, manual_city, manual_country, manual_airport_name, manual_iata, airport_profiles(city, country, name, iata_code)")
    .eq("id", sessionId)
    .maybeSingle();
  if (sessionErr) {
    req.log.error({ err: sessionErr, sessionId }, "memory-from-layover: layover_sessions read failed — refusing rather than answering not_found");
    sendError(res, "degraded_unavailable", "Could not read the layover. Please try again.");
    return;
  }
  const eligible = layoverMemoryEligibility(session as unknown as LayoverSessionForMemory | null, user.id);
  if (!eligible.ok) {
    if (eligible.code === "not_found") { sendError(res, "not_found", "Layover not found"); return; }
    sendError(res, "conflict", "Only a layover that ended with your flight can be kept as a Memory.", {
      exposeDetail: true, reason: "layover_not_completed",
    });
    return;
  }

  const row = layoverMemoryRow(session as unknown as LayoverSessionForMemory, user.id);
  for (const k of LAYOVER_MEMORY_FORBIDDEN_KEYS) {
    // Belt and braces for §3 L19: a future edit to the builder that starts
    // carrying a coordinate fails here, loudly, instead of persisting one.
    if (k in row) { sendError(res, "db_error", "Refused to persist operational location data"); return; }
  }
  // What is written, spelled out key by key so check:write-path-columns can read
  // every column (a row returned by an imported builder is a blind spot to it).
  // Typed as LayoverMemoryRow, so a key missing here or extra here is a type
  // error, and a key the builder carries that is not listed here is never written.
  const layoverInsertRow: LayoverMemoryRow = {
    owner_id: row.owner_id,
    title: row.title,
    caption: row.caption,
    visibility: row.visibility,
    allowed_user_ids: row.allowed_user_ids,
    hidden_user_ids: row.hidden_user_ids,
    canonical_location_id: row.canonical_location_id,
    location_city: row.location_city,
    location_country: row.location_country,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    state: row.state,
  };

  const { data: existingRows, error: existingErr } = await sc
    .from("memories")
    .select(MEMORY_CREATE_SELECT)
    .eq("owner_id", user.id)
    .eq("starts_at", row.starts_at)
    .eq("ends_at", row.ends_at)
    // The TITLE too: owner + the two instants alone could answer an unrelated
    // Memory that happens to share them (a manual one, or a trip Memory whose
    // dates fall on the same midnights) as "this layover's Memory". The builder
    // derives the title deterministically from the session, so a retry still
    // matches; only a rename between a lost response and its retry does not,
    // and that costs a second private draft, never a wrong answer.
    .eq("title", row.title as string)
    .neq("state", "deleted")
    .order("created_at", { ascending: false })
    .limit(1);
  if (existingErr) {
    req.log.error({ err: existingErr, sessionId }, "memory-from-layover: existing Memory unreadable — refusing BEFORE the write");
    sendError(res, "degraded_unavailable", "Could not check for this layover's Memory. Please try again.");
    return;
  }
  const existing = ((existingRows ?? []) as any[])[0];
  if (existing) {
    res.status(200).json({ memory: mapMemory(existing, user.id), existing: true });
    return;
  }

  const created = await dispatchMemoryCommand<any>({
    sc,
    commandType: "CREATE_MEMORY",
    memoryId: null,
    actorUserId: user.id,
    idempotencyKey,
    payload: {
      to_state: lifecycleStateOf("draft"),
      visibility: "only_me",
      write: layoverInsertRow,
      select: MEMORY_CREATE_SELECT,
    },
    legacy: async () => {
      const { data, error } = await sc
        .from("memories")
        .insert(layoverInsertRow)
        .select(MEMORY_CREATE_SELECT)
        .single();
      if (error) {
        req.log.error({ err: error, sessionId }, "memory-from-layover: insert failed");
        return { ok: false, http: { code: "db_error", message: error.message } };
      }
      return { ok: true, body: data };
    },
  });
  if (!created.ok) { sendCommandFailure(req, res, created); return; }

  res.status(201).json({ memory: mapMemory(created.body, user.id), existing: false });
});

// Imported at the TAIL with the route that uses them, so no line above moves.
import {
  LAYOVER_MEMORY_FORBIDDEN_KEYS,
  layoverMemoryEligibility,
  layoverMemoryRow,
  type LayoverMemoryRow,
  type LayoverSessionForMemory,
} from "../services/memory/layoverMemory.js";

export default router;

/**
 * §AL — the trip recap's rows, protected for a non-owner exactly as every other
 * non-owner read in this file is: the owner's §10 rung and the Hidden-Gem
 * ceiling coarsen the location, and a place / venue / event id is served only
 * at the exact / venue rung. The recap read selects no `location_precision`
 * (MEMORY_SELECT), so with the gate on the rung is read here, by id; a rung that
 * cannot be read stays missing, which publicationPrecision clamps to 'hidden'.
 * The owner's own recap is unchanged.
 */
async function protectRecapRows(sc: any, rows: any[], viewerId: string): Promise<any[] | null> {
  if (rows.every((r) => r.owner_id === viewerId)) return rows;
  const gate = await readMemoryPrecisionGate(sc);
  let withRung = rows;
  if (precisionColumnSelectable(gate)) {
    const rung = new Map<string, unknown>();
    for (const batch of chunkIds(rows.map((r) => r.id as string))) {
      const { data, error } = await sc.from("memories").select("id, location_precision").in("id", batch);
      if (error) break; // unread ⇒ missing ⇒ 'hidden' for every row (fail closed)
      for (const r of (data ?? []) as any[]) rung.set(r.id, r.location_precision);
    }
    withRung = rows.map((r) => (rung.has(r.id) ? { ...r, location_precision: rung.get(r.id) } : r));
  }
  const placed = await placesForViewer(sc, withRung, viewerId, new Date()); if (!placed.ok) return null; // H-16: a crew member's recap shows places through the owner's corrections; unreadable ⇒ the route refuses
  const gemCtx = await loadMemoryGemContext(sc, placed.rows); return placed.rows.map((r) => protectMemoryRow(r, gemCtx, viewerId, precisionClampApplies(gate)));
}

// ── POST /memories/:id/items/from-post — census-media MD385, ruling D-26j ─────
// "Save to a Memory" from the caller's OWN post. Appended at the end of the
// file so no cited line above moves. The decisions are
// services/memory/memoryFromOwnMedia.ts's; insertion is dispatched through
// MemoryDomainService and the shared SQL item writer (lib/memoryTableOwnership.ts).
import {
  gateMemoryFromOwnMedia,
  resolveOwnPostMedia,
  MAX_POST_MEDIA_INDEX,
} from "../services/memory/memoryFromOwnMedia.js";
import { recordMemoryCreatedFromMediaSignal } from "../lib/mediaAnalytics.js";

const fromOwnPostSchema = z.object({
  postId: z.string().uuid(),
  /** Which of the post's own media; the URL is never taken from the client. */
  mediaIndex: z.number().int().min(0).max(MAX_POST_MEDIA_INDEX).default(0),
  caption: z.string().max(500).nullable().optional(),
  position: z.number().int().min(0).default(0),
}).strict();

router.post("/memories/:id/items/from-post", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid memory id"); return; }
  const parsed = fromOwnPostSchema.safeParse(req.body ?? {});
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Flag, then storage. Absent storage refuses: an item without its source link
  // is the one thing this route must never write.
  const gate = await gateMemoryFromOwnMedia(sc);
  if (!gate.ok) {
    if (gate.reason === "disabled") { sendError(res, "feature_disabled"); return; }
    req.log.error({ memoryId: id, reason: gate.reason, detail: gate.detail }, "memories from-post: refused before anything was read");
    sendError(res, "degraded_unavailable", "Saving to a Memory is not available right now.");
    return;
  }

  const idempotencyKey = requireIdempotencyKey(req, res);
  if (idempotencyKey === null) return;

  const loaded = await loadMemoryForCommand(sc, id);
  if (!loaded.ok) { sendCommandFailure(req, res, loaded); return; }
  if (loaded.row.owner_id !== user.id) { sendError(res, "forbidden", "Not your memory"); return; }

  const source = await resolveOwnPostMedia(sc, { viewerId: user.id, postId: parsed.data.postId, mediaIndex: parsed.data.mediaIndex });
  if (!source.ok) {
    if (source.reason === "not_found") { sendError(res, "not_found", "No post of yours with that id"); return; }
    if (source.reason === "no_such_media") { sendError(res, "invalid_payload", "That post has no media at that position"); return; }
    req.log.error({ memoryId: id, detail: source.detail }, "memories from-post: the source post could not be read — refusing");
    sendError(res, "degraded_unavailable", "Could not read that post. Please try again.");
    return;
  }
  const { postId, mediaUrl, mediaType } = source.value;

  const outcome = await dispatchMemoryCommand<any>({
    sc,
    commandType: "ADD_MEDIA",
    memoryId: id,
    actorUserId: user.id,
    idempotencyKey,
    sourceVersion: loaded.row.updated_at ?? null,
    payload: {
      media_type: mediaType,
      position: parsed.data.position,
      write: { memory_id: id, media_url: mediaUrl, media_type: mediaType, caption: parsed.data.caption ?? null, position: parsed.data.position, source_post_id: postId }, // 3911: the source link in the kernel's own INSERT, judged there by 3999's guard
    },
  });
  if (!outcome.ok) { sendCommandFailure(req, res, outcome); return; }

  const row = outcome.body;

  recordMemoryCreatedFromMediaSignal(sc, { userId: user.id, postId }); void enqueueMemoryItemRenditions(sc, { mediaUrl, mediaType, ownerId: user.id }, { log: req.log }); // H182 (wave 5): the copied photo gets its ladder too
  res.status(201).json({ item: { ...mapItem(row), sourcePostId: postId } });
});

/**
 * 3911's bound on one CREATE_MEMORY's participants (memory_kernel_execute
 * refuses a longer `tagged_user_ids` as MEMORY_COMMAND_MALFORMED). POST /memories
 * is bounded at 50 by its schema; a trip crew larger than this is not sent to the
 * kernel, so the route's own insert tags it, exactly as before 3911.
 */
const KERNEL_TAG_LIMIT = 1000;

// Cap the work of a single request independently of the owner's timeline.
// Exhaustion is explicitly unavailable, never proof of an empty audience.
const PROFILE_SCAN_LIMIT = 500;
type ProfileCursor = { created: string; id?: string };
const PROFILE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;
const PROFILE_ID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Older clients may still hold a timestamp. Keep database precision, including
// microseconds, and validate both components before constructing a filter.
function parseProfileCursor(raw: unknown): ProfileCursor | false | null {
  if (raw === undefined || raw === "") return null;
  if (typeof raw !== "string") return false;
  const composite = raw.startsWith("profile:");
  const parts = composite ? raw.slice(8).split("|") : [raw];
  const [created, id] = parts;
  if (!created || !PROFILE_TIMESTAMP.test(created) || !Number.isFinite(Date.parse(created))) return false;
  if (!composite) return { created };
  return parts.length === 2 && id && PROFILE_ID.test(id) ? { created, id } : false;
}

async function profileMemoryPage(
  sc: any, ownerId: string, viewerId: string, limit: number, cursor: ProfileCursor | null, precision: boolean,
): Promise<{ ok: true; visible: any[]; nextCursor: string | null }
  | { ok: false; code: "db_error" | "degraded_unavailable" | "conflict"; error?: unknown }> {
  const relationships = new Map<string, Promise<boolean>>();
  const visible: any[] = [];
  let after = cursor;
  // Read the last shared row again on continuation. A revoked boundary
  // invalidates the displayed page. Internal scans advance past hidden rows
  // without ever returning their identifiers or dates to a viewer.
  let anchor = cursor?.id;
  const unavailable = { ok: false, code: "degraded_unavailable" } as const; const owners = await askOwners(sc, viewerId, [ownerId], undefined, "memories of a profile"); if (owners.unreadable) return unavailable;
  let remaining = PROFILE_SCAN_LIMIT; if (!owners.isOpen(ownerId)) return anchor ? { ok: false, code: "conflict" } : { ok: true, visible: [], nextCursor: null }; // the owner's account: a page that was shown before it closed is over
  while (remaining > 0) {
    const batch = Math.min(remaining, Math.max(30, limit + (anchor ? 2 : 1)));
    let query = sc.from("memories")
      .select(precision ? MEMORY_SELECT_WITH_PRECISION : MEMORY_SELECT)
      .eq("owner_id", ownerId).neq("state", "deleted")
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(batch);
    if (ownerId !== viewerId) query = query.eq("state", "published").neq("visibility", "only_me");
    if (after?.id) {
      query = query.or(`created_at.lt.${after.created},and(created_at.eq.${after.created},id.${anchor ? "lte" : "lt"}.${after.id})`);
    } else if (after) {
      query = query.lt("created_at", after.created);
    }
    const { data, error } = await query;
    if (error) return { ok: false, code: "db_error", error };
    if (!Array.isArray(data) || data.length > batch || data.some(row => row?.owner_id !== ownerId)) return unavailable;
    remaining -= data.length;
    const checks = await Promise.all(data.map(row => canReadMemory(sc, row, viewerId, "profile", relationships, undefined, owners)));
    if (anchor && (data[0]?.id !== anchor || !checks[0])) return { ok: false, code: "conflict" };
    for (let i = anchor ? 1 : 0; i < data.length; i++) {
      if (!checks[i]) continue;
      if (visible.length === limit) {
        const last = visible[limit - 1];
        const nextCursor = `profile:${last.created_at}|${last.id}`;
        if (!parseProfileCursor(nextCursor)) return unavailable;
        return { ok: true, visible, nextCursor };
      }
      visible.push(data[i]);
    }
    if (data.length < batch) return { ok: true, visible, nextCursor: null };
    const last = data[data.length - 1];
    const next = parseProfileCursor(`profile:${last.created_at}|${last.id}`);
    if (!next || next.id === after?.id) return unavailable;
    after = next;
    anchor = undefined;
  }
  // Do not describe an incomplete visibility scan as the end of the collection.
  return unavailable;
}

import { canonicalStorageObject } from "../lib/mediaUrl.js";

// ── Where a Memory is, for the gem check above ────────────────────────────────

/** A numeric column arrives as a number or as text. */
const numberOrNull = (value: unknown): number | null => (value == null ? null : Number(value));
const pointOf = (row: any): GemPoint => ({ lat: numberOrNull(row?.location_lat), lng: numberOrNull(row?.location_lng) });
const strictestOf = (a: LocationVisibilityTier | null, b: LocationVisibilityTier | null): LocationVisibilityTier | null =>
  a && b ? stricterTier(a, b) : a ?? b;

/** A whole town or more: its centre says nothing about a place in it. */
const WIDE_LOCATION_KINDS: readonly string[] = ["country", "region", "city", "town"];

/** The positions of the registry's locations these rows name. Throws when they cannot be read. */
async function loadNamedLocations(db: SupabaseClient, rows: any[]): Promise<Map<string, GemPoint>> {
  const ids = [...new Set(rows.map((r) => r?.canonical_location_id).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const { data, error } = await db.from("canonical_locations").select("id, kind, lat, lng").in("id", ids);
  if (error) throw error;
  return new Map(((data ?? []) as any[]).filter((l) => !WIDE_LOCATION_KINDS.includes(l.kind))
    .map((l) => [String(l.id), { lat: numberOrNull(l.lat), lng: numberOrNull(l.lng) }]));
}

// ── The public lists and the accounts of their owners ─────────────────────────

import { askOwners } from "../lib/contentOwnerAccounts.js";

type FeedBatch = { ok: true; rows: any[] } | { ok: false; error: { message: string } };
interface OwnerSets {
  /** Whose rows the next batch leaves out: blocked, or a closed account. */
  blockedSet: Set<string>;
  /** Who was asked about and is open. */
  openOwners: Set<string>;
}

/**
 * Asks for the accounts of one batch's owners, in one read, and sorts them into
 * the two sets. False when the accounts could not be read: the list then says so,
 * because it cannot tell a short list from a hidden one.
 */
async function openOwnersOf(a: OwnerSets & { sc: any; log: RouteLog; viewerId: string; rows: any[]; where: string }): Promise<boolean> {
  const ids = a.rows.map((m) => m.owner_id as string).filter((id) => !a.openOwners.has(id));
  const owners = await askOwners(a.sc, a.viewerId, ids, a.log, a.where);
  for (const id of ids) (owners.isOpen(id) ? a.openOwners : a.blockedSet).add(id);
  return !owners.unreadable;
}

/** The most batches one request reads, and the largest: `memory_public_feed` returns no more than 100. */
const FEED_ROUNDS = 10;
const FEED_BATCH_MAX = 100;

/**
 * One page of the general feed without the memories of closed accounts.
 *
 * A page they shortened is filled from behind them. It would otherwise look
 * like the last page, and one banned person would end everybody's feed.
 */
async function readFeedOfOpenOwners(a: OwnerSets & {
  sc: any; log: RouteLog; viewerId: string; limit: number; cursor: string | null;
  read: (before: string | null, take: number) => Promise<FeedBatch>;
}): Promise<{ ok: true; rows: any[]; nextCursor: string | null } | { ok: false; error?: { message: string } }> {
  const rows: any[] = [];
  let before = a.cursor;
  for (let round = 0; round < FEED_ROUNDS; round++) {
    const take = round === 0 ? a.limit : FEED_BATCH_MAX;
    const batch = await a.read(before, take);
    if (!batch.ok) return batch;
    if (!(await openOwnersOf({ ...a, rows: batch.rows, where: "memories feed" }))) return { ok: false };

    rows.push(...batch.rows.filter((m) => !a.blockedSet.has(m.owner_id as string)));
    if (rows.length >= a.limit) return { ok: true, rows: rows.slice(0, a.limit), nextCursor: rows[a.limit - 1]?.created_at ?? null };
    if (!(batch.rows.length >= take)) return { ok: true, rows, nextCursor: null };
    before = String(batch.rows[batch.rows.length - 1].created_at);
  }
  return { ok: true, rows, nextCursor: before }; // still behind closed accounts: the next page goes on from here
}

import { leaveOut } from "../lib/idParts.js";

/** An approval that comes after the name was taken out of the memory. */
const TAG_TAKEN_OUT = "This tag was taken out of the memory, so it can't be approved any more.";

import { TAGGING_IS_OFF, memoryKernelClient } from "../lib/memoryCommandBus.js";

/** Without the kernel: an approval across a block is answered as a tag that is not there, as the kernel answers it. */
async function tagRefusedAcrossBlock(sc: any, viewerId: string, ownerId: string): Promise<{ code: string; message: string } | null> {
  const among = await blockedAmong(sc, viewerId, [ownerId]);
  if (!among.ok) return { code: "degraded_unavailable", message: "Your tag could not be updated. Please try again." };
  return among.blocked.size > 0 ? { code: "not_found", message: "Tag not found" } : null;
}

/**
 * The owner deleted this memory before: the same tap again, or one more, is told so. Not for one that was merged into
 * another: its photos are still there.
 */
async function deletedBefore(sc: any, memoryId: string, ownerId: string): Promise<boolean> {
  const { data, error } = await sc.from("memories").select("id").eq("id", memoryId).eq("owner_id", ownerId).eq("state", "deleted").maybeSingle();
  if (error || !data) return false;
  const merged = await sc.from("memory_id_redirects").select("old_memory_id").eq("old_memory_id", memoryId).maybeSingle();
  return !merged.error && !merged.data;
}

/** Without the kernel: the approval changed no row. The name was taken out, or the database holds a block between the two. */
async function whyNotApproved(sc: any, memoryId: string, taggedId: string): Promise<{ code: string; message: string }> {
  const { data, error } = await sc.from("memory_tags").select("status").eq("memory_id", memoryId).eq("tagged_user_id", taggedId).maybeSingle();
  if (error) return { code: "degraded_unavailable", message: "Your tag could not be updated. Please try again." };
  return data?.status === "removed" ? { code: "conflict", message: TAG_TAKEN_OUT } : { code: "not_found", message: "Tag not found" };
}

/**
 * The owner took this photo out before. The kernel keeps a record of that. Without the kernel there is none: then a photo that
 * is in no memory of this owner is gone for them. Whether somebody else has one with this id is never told.
 */
async function itemIsGone(sc: any, memoryId: string, itemId: string, ownerId: string): Promise<boolean> {
  if (await memoryKernelClient(sc)) {
    const { data, error } = await sc.from("memory_command_receipts").select("command_id").eq("actor_user_id", ownerId).eq("memory_id", memoryId).eq("command_type", "REMOVE_MEDIA").eq("result_json->>id", itemId).limit(1);
    return !error && Array.isArray(data) && data.length > 0;
  }
  const item = await sc.from("memory_items").select("id, memory_id").eq("id", itemId).maybeSingle();
  if (item.error || !item.data) return !item.error;
  if (item.data.memory_id === memoryId) return false;
  const holder = await sc.from("memories").select("id, owner_id").eq("id", item.data.memory_id).maybeSingle();
  return !holder.error && Boolean(holder.data) && holder.data.owner_id !== ownerId;
}

/** The Memory of a trip, made once: the look and the write are one step in the database (4475). Null where it does not have that yet. */
async function insertTripMemoryOnce(sc: any, row: Record<string, unknown>): Promise<{ ok: true; body: any } | { ok: false; http: { code: string; message: string } } | null> {
  if (typeof sc.rpc !== "function") return null;
  const { data, error } = await sc.rpc("insert_trip_memory_once", { p_row: row });
  if (error?.code === "PGRST202" || error?.code === "42883") return null;
  if (error) return { ok: false, http: { code: "db_error", message: String(error.message) } };
  return data?.created === true ? { ok: true, body: data.memory } : { ok: false, http: { code: "conflict", message: "This trip already has a memory. Please open the trip again." } };
}
