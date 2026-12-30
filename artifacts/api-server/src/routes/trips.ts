import { inviteAgain, mayInviteAgain, invitationRevision, replayInvitation, reviewedInvitation, respondLegacyInvitation, declineHost, canSendTripInviteNow, closeOwnJoinRequest } from "../domain/trips/commands/tripInviteResponse.js";
import { wholeTrailReviews } from '../lib/masterRanking/wholeTrail.js';
import { isAcceptedStatus, isPendingTripInvite, takesPartInTrip } from "../domain/trips/invariants/tripMembership.js";
import { tripHasEnded } from "../domain/trips/invariants/tripStatus.js";
import { TRIP_STAMP_TARGETS } from "../services/passport/tripStampProgress.js";
import { Router, type Request, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import { isBlockedBetween } from "../lib/blockGuard.js";
import {
  isTripKernelEnabled,
  readCommandEnvelope,
  executeTripCommand,
  sendKernelRejection,
  setTripVersionHeader,
  planCommandTypeForPatch,
  planStatusTransitionRefused,
  IDEMPOTENCY_KEY_HEADER, isTripFull, refusedPlace,
} from "../domain/trips/commands/tripKernel.js";
import { computeTripStatus } from "../domain/trips/invariants/tripStatus.js";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient, isServiceClientReady } from "../lib/supabase";
import { detectAndStoreLanguage, invalidateContentTranslations } from "../services/contentTranslation.js";
import { requireUser, isAcceptedTripMember, requireTripMember, tripIdsThatStand, sendError, canEditPlanItem, canEditPlan, type PlanEditPermission } from "../lib/http.js";
import { canEditTrip, canInviteParticipant, isTripOwner, planEditPermits } from "../domain/trips/policies/tripPolicy.js"; import { withdrawFromTripCall } from "../lib/calls/tripCallDeparture.js";
import {
  TRIP_PLAN_PRIVACY_SCOPES,
  visibilityForPrivacyScope, privacyScopeRefusal,
  type TripPlanPrivacyScope,
} from "../domain/trips/policies/tripPlanPrivacy.js";
import { isMissingColumnError } from "../lib/capability/schemaCapability.js";
import { isIanaTimeZoneName } from "../domain/trips/services/tripStageAnchors.js";
import { sendTripRefusal } from "../domain/trips/contracts/tripReasonCodes.js";
import { toCamel, readPlanItemsInOrder } from "./plan.js"; import { eventsBehindPlan, movedSign, signsOfItem } from "../server/trips/planSources.js"; import { planTimesById, planTimesForChange, planTimesForCreate, readTripZones, withPlanTime, withPlanTimes } from "../server/trips/planItemTimes.js"; import { comparable, comparesAsStored, daysInTheWay, storedMs } from "../domain/trips/services/PlanItemTime.js"; import { layoversAmong, overlapCounts } from "../domain/trips/policies/layoverInPlan.js"; import { leaveOutLayoverFields, refuseTakingOutLayoverRow } from "../server/trips/layoverPlanRow.js"; import { possibleDays } from "../lib/dailyBriefEngine.js"; import { withholdDecidedPlanItems, unreadPlanSources, redactWithheldPlanItem, planScopeAdmitsCrew } from "../domain/trips/policies/privateAnchorAccess.js"; import { asGemPlanItem, closedGemPlanItems, mayCopyGem, sentCopyId } from "../services/hiddenGems/gemPlanItems.js"; import { planItemAccessFor, readAcceptedTripMembers, privateItemEditRefusal, refusePrivateItemChange, columnsAskedBy, mayChangeOthersPlans, clearAnchorGrantsForItem, clearAnchorGrantsForMember, addedMeanwhile, findVisibleSourcedPlanItem } from "../server/trips/privateAnchorShares.js"; import { PLAN_ITEM_AUDIENCE_MAX, selectedScopeGate, writeCreatedAudience, saveChosenPeople, readPlanItemAudience, decidePlanPatchScope, finishAudienceWrite, audienceOnlyPatch, planPatchAnswer, leaveOutWithheldValues, GEMS_OF_PLAN_UNREAD } from "../server/trips/planItemAudience.js"; import { readTripVersion } from "../domain/trips/contracts/TripProjectionEnvelope.js"; import { refuseTripActionIfRestricted, readTripAcceptanceHost } from "../lib/tripTrustGate.js"; import { tripRetainedRecordWriteGuard } from "../lib/tripRetainedRecordGuard.js";
import { logTripActivity, findTripActivityByKey } from "../domain/trips/events/tripActivityLog.js";
import { announceClosedSeat, openTripChatSeat, syncTripChatMembers } from "../lib/chatSync.js";
import { refuseIfTrustRestricted } from "../lib/discoveryTrustGate.js";
import { sendTripPush } from "../domain/trips/policies/tripPush.js"; import { tellIfEnded, tellMemberLeft } from "../domain/trips/policies/trailPaymentNotice.js"; import { endSharesIfOver } from "../domain/trips/services/TripCrewSharingStanding.js"; import { tripMemberEventId } from "../services/notifications/causalEvents.js"; // census-telegraph T397
import { recordOpportunityCompletion } from "../domain/trips/services/tripOpportunityMetrics.js";
import { awardStamp, type StampLogger } from "../services/passport/StampAwardEngine.js"; import { readTripPresenceEvidence, countEvidencedCompletedTrips } from "../services/passport/tripCompletionPresence.js"; import { creditAndAskAfterTrip } from "../services/passport/tripEndAwards.js";
import { placelessAward, TRIP_CREATION_STAMP_LOCATION_TEXT } from "../services/passport/nonPresenceStampAwards.js";
import { buildConsumerProjection } from "../services/passport/PassportConsumerProjections.js";
import { nameVisibilitySet, sanitizeIdentity, nameVisibleFor } from "../lib/publicIdentity";
import { truncateDisplayName } from "../lib/displayName.js";
import { readBlockExclusions, isExcluded, sendExclusionsUnavailable } from "../lib/exclusionSet.js"; import { storedMediaRef } from "../lib/storedMediaRef.js"; import { identityWithheldAcrossBlocks } from "../services/telegraph/identityAcrossBlocks.js"; import { namesAnotherPersonsFile, OTHER_PERSONS_FILE_REFUSAL } from "../lib/mediaPathOwnership.js";
import { EDIT_AGAIN, nothingMatched, onlyAsJudged, readEditedTrip, settleEditedStatus, statusAfterWrite, versionJudged } from "../domain/trips/commands/tripEditStatus.js"; import {tripContinuity} from './tripContinuity.js'; import {tripLeave} from './tripLeave.js';
import { tripGroupReviews } from "../lib/masterRanking/groupReview.js";
import { publishSession, readSessionEditor } from "../lib/masterRanking/publish.js";
const router = Router(); router.use(tripRetainedRecordWriteGuard()); // census-trips §85.2 (verifier R3): routes/index.ts mounts this router FIRST among the trip routers, so this guard refuses a retained-record-only member's write on every /trips/:tripId router after it
router.use("/trips/:tripId/plan/whole-trails", wholeTrailReviews);
router.use("/trips/:tripId/plan/event-menu/group-reviews", tripGroupReviews);
router.get("/trips/:tripId/plan/event-menu/session", readSessionEditor("trip_planning"));
router.post("/trips/:tripId/plan/event-menu/session", publishSession("trip_planning"));
router.use("/trips/:tripId/continuity",tripContinuity); router.use("/trips/:tripId/leave",tripLeave);
/**
 * Trip Kernel gate (Trips spec §4; domain/trips/commands/tripKernel.ts; migration 2420).
 * Returns the service client when `trip_kernel_enabled` is TRUE, else null.
 * Null means: run the pre-kernel direct write exactly as before. The flag read
 * is fail-closed, so an unreadable feature_flags table is "off", never "on".
 */
async function tripKernel(): Promise<SupabaseClient | null> {
  const sc = getServiceClient();
  if (!sc) return null;
  return (await isTripKernelEnabled(sc)) ? sc : null;
}
import { apiShutdown } from "../lib/apiShutdown.js";
/**
 * Explicit column list for all trip selects.
 * Intentionally avoids SELECT * so new internal columns (e.g. internal_notes,
 * moderation_status) never accidentally reach clients.
 */
const TRIP_COLUMNS =
  "id, owner_id, title, destination_city, destination_country, destination_lat, " +
  "destination_lng, destination_place_id, start_date, end_date, status, visibility, " +
  "cover_url, cover_media_type, trip_type, timezone, travel_style, open_to_meet, trip_notes, " +
  "show_on_profile, show_in_discovery, allow_friend_suggestions, allow_trip_crew_invites, " +
  "allow_join_requests, show_exact_dates, show_destination_city, delayed_posting_default, " +
  "precise_location_visible, plan_edit_permission, progress, created_at, updated_at";

/**
 * The kernel returns the whole trips row (the receipt needs it for replay);
 * the HTTP response must expose exactly TRIP_COLUMNS, in that order, the way
 * the direct `.select(TRIP_COLUMNS)` did. Nothing internal reaches a client.
 */
const TRIP_COLUMN_LIST = TRIP_COLUMNS.split(",").map((c) => c.trim());
function pickTripColumns(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of TRIP_COLUMN_LIST) out[c] = row[c] === undefined ? null : row[c];
  return out;
}


// ── Trip-completion stamp awards ──────────────────────────────────────────────
// Called fire-and-forget (non-fatal) when a trip transitions → "completed", and by services/passport/tripEndAwards.ts when a trip is over by its dates. False: something was unreadable or unwritten, try again.
//
// Every award routes through POST /stamps/award (internal HTTP endpoint) so the
// endpoint is exercised by a real server-side trigger.  If INTERNAL_API_SECRET
// is not set (local dev without the env var) we fall back to calling awardStamp()
// directly — stamps still work, only the HTTP path is skipped.
//
// awardStamp() / the endpoint are fully idempotent via
// (userId:definitionId:sourceType:sourceId) key, so re-runs are safe.

async function callInternalStampAward(
  input: {
    userId: string;
    definitionSlug: string;
    sourceType: string;
    sourceId: string;
    city?: string;
    country?: string;
  },
  sc: SupabaseClient,
): Promise<void> {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) {
    // Env var not configured (e.g. local dev) — fall back to direct engine call
    await awardStamp(sc, input);
    return;
  }
  const port = process.env.PORT ?? "8080";
  await fetch(`http://localhost:${port}/api/stamps/award`, {
    method:  "POST",
    headers: {
      "Content-Type":     "application/json",
      "X-Internal-Secret": secret,
    },
    body: JSON.stringify(input),
  });
  // Non-fatal: HTTP errors are intentionally swallowed here — the caller uses
  // Promise.allSettled, so any individual failure does not block others.
}

export async function awardTripCompletionStamps(
  sc: SupabaseClient,
  tripId: string,
  ownerId: string | null, // null: the organizer deleted the account. The others still earn theirs
  trip: Record<string, any>,
  log?: StampLogger,
): Promise<boolean> {
  // Only accepted participants earn completion stamps — exclude pending invitees, and viewers, who only watch the trip.
  //
  // FAIL-CLOSED, and this one MINTS A PERMANENT USER-VISIBLE CLAIM. The read
  // used to leave `error` unbound, so an unreadable trip_members produced
  // memberIds = [owner] and memberCount = 1 — which then awarded
  // `solo_traveler` to the owner of a six-person trip and withheld
  // `group_tripper` and `good_host` from everyone who earned them. A stamp is
  // not a cache: it is a durable statement on someone's Passport about a trip
  // they took, and the wrong one cannot be un-awarded by a later successful
  // read. So a failure awards NOTHING and says so; the trip still completes,
  // because the completion is the user's and the stamps are ours.
  const { data: membersData, error: membersErr } = await sc
    .from("trip_members")
    .select("user_id, role, status, permissions")
    .eq("trip_id", tripId)
    .in("role", ["owner", "co_host", "member"]).eq("status", "accepted");

  if (membersErr || !Array.isArray(membersData)) {
    log?.warn?.(
      { err: membersErr?.message ?? "no rows", tripId },
      "awardTripCompletionStamps: trip_members unreadable — awarding NO completion stamps. " +
      "A party size read from a failed query would mint solo_traveler for a group trip.",
    );
    return false;
  }

  const memberIds: string[] = membersData.filter(takesPartInTrip).map((m: any) => m.user_id as string);
  if (ownerId && !memberIds.includes(ownerId)) memberIds.push(ownerId);
  const memberCount = memberIds.length;

  const city: string | undefined    = trip["destination_city"]    ?? undefined;
  const country: string | undefined = trip["destination_country"] ?? undefined;
  const startDate: string | undefined = trip["start_date"] ?? undefined;
  const endDate:   string | undefined = trip["end_date"]   ?? undefined;

  // Duration in full days (0 = same-day trip)
  let tripDays = 0;
  if (startDate && endDate) {
    const s = new Date(startDate + "T00:00:00Z");
    const e = new Date(endDate   + "T00:00:00Z");
    tripDays = Math.max(0, Math.round((e.getTime() - s.getTime()) / 86_400_000));
  }

  // Weekend trip: ≤3-day range that passes through at least one Sat (6) or Sun (0)
  let isWeekendTrip = false;
  if (tripDays <= 3 && startDate) {
    const s   = new Date(startDate + "T00:00:00Z");
    const end = endDate ? new Date(endDate + "T00:00:00Z") : new Date(s);
    for (const d = new Date(s); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      if (d.getUTCDay() === 0 || d.getUTCDay() === 6) { isWeekendTrip = true; break; }
    }
  }

  const awards: Array<{ userId: string; slug: string }> = [];

  // ── Per-member stamps ──────────────────────────────────────────────────────
  // Slugs use the v2 naming convention (first_trip_completed, weekend_wanderer,
  // solo_traveler, group_tripper) so they coexist cleanly with first_trip_created.
  for (const uid of memberIds) {
    awards.push({ userId: uid, slug: "first_trip_completed" });
    if (tripDays > 14)  awards.push({ userId: uid, slug: "long_haul" });
    if (isWeekendTrip)  awards.push({ userId: uid, slug: "weekend_wanderer" });
    if (country)        awards.push({ userId: uid, slug: "international_voyager" });
  }

  // ── Owner-only stamps ──────────────────────────────────────────────────────
  if (ownerId && memberCount === 1) awards.push({ userId: ownerId, slug: "solo_traveler" });
  if (ownerId && memberCount >= 3)  awards.push({ userId: ownerId, slug: "group_tripper" });
  // good_host: owner hosted a trip that completed with at least one other participant
  if (ownerId && memberCount >= 2)  awards.push({ userId: ownerId, slug: "good_host" });

  // Milestone stamps — count owner's completed trips (patch has already
  // committed). A FAILED COUNT IS NOT ZERO: `count ?? 0` silently withheld
  // road_warrior and frequent_flyer from someone who had earned them, and
  // because awardStamp is idempotent the milestone would only reappear on the
  // NEXT completed trip. The milestones are skipped explicitly and logged, so
  // the per-member stamps above still land.
  // H4: a milestone counts only completed trips the owner has occurrence
  // evidence for (services/passport/tripCompletionPresence.ts). The calendar
  // completes a plan nobody took; five of those are not five trips.
  const { count: completedCount, error: countErr } = !ownerId ? { count: 0, error: null } :
    await countEvidencedCompletedTrips(sc, ownerId);

  if (countErr || completedCount == null) {
    log?.warn?.(
      { err: countErr?.message ?? "count was null", ownerId },
      "awardTripCompletionStamps: completed-trip count unavailable — milestone stamps skipped. " +
      "A count read as 0 would withhold a milestone that was earned.",
    );
  } else if (ownerId) {
    const n = completedCount;
    if (n >= TRIP_STAMP_TARGETS.road_warrior) awards.push({ userId: ownerId, slug: "road_warrior" });
    if (n >= TRIP_STAMP_TARGETS.frequent_flyer) awards.push({ userId: ownerId, slug: "frequent_flyer" });
  }

  // H4: the calendar completes a trip, it does not prove anyone went. Only a member with occurrence evidence (a check-in on this trip) earns a completion stamp.
  const presence = await readTripPresenceEvidence(sc, tripId, memberIds);
  if (presence.unreadable.length > 0) log?.warn?.({ tripId, unreadable: presence.unreadable }, "awardTripCompletionStamps: presence evidence partly unreadable — members it would have shown present get no completion stamp");
  const settled = await Promise.allSettled(
    awards.filter(({ userId }) => presence.present.has(userId)).map(({ userId, slug }) =>
      awardStamp(sc, {
        userId,
        definitionSlug: slug,
        sourceType: "trips",
        sourceId: tripId,
        city,
        country,
      }, log).then((result) => ({ userId, slug, ...result })),
    ),
  );

  // Group awarded slugs by userId — send ONE notification per user, not one per stamp.
  const awardedByUser = new Map<string, string[]>();
  for (const r of settled) {
    if (r.status === "fulfilled" && r.value.awarded) {
      const { userId, slug } = r.value;
      if (!awardedByUser.has(userId)) awardedByUser.set(userId, []);
      awardedByUser.get(userId)!.push(slug);
    }
  }

  if (awardedByUser.size > 0) {
    const { NotificationService } = await import("../services/notifications/NotificationService.js");
    const { NotificationRouter }  = await import("../services/notifications/NotificationRouter.js");
    await Promise.allSettled(
      [...awardedByUser.entries()].map(async ([userId, slugs]) => {
        const notifSvc    = new NotificationService(sc);
        const notifRouter = new NotificationRouter(sc);
        const row = await notifSvc.create({
          userId,
          eventType:  "passport.stamp_earned",
          sourceType: "trips",
          sourceId:   tripId,
          params:     {
            location: city ?? country ?? "your trip",
            stamps:   slugs.join(","),
            count:    String(slugs.length),
          },
        });
        if (row) await notifRouter.route(row);
      }),
    );
  } return !countErr && completedCount != null && presence.unreadable.length === 0 && settled.every((r) => r.status === "fulfilled" && (r.value.awarded || !/unreadable|unavailable|failed|not_found|feature_disabled/.test(r.value.reason)));
}

router.post("/trips", async (req, res) => {
  // requireUser does the readiness check, the header check and the JWT
  // verification — and, critically, the ban/suspend gate, which is enforced
  // NOWHERE else. Banning writes profiles.account_status and does not revoke
  // sessions, so a route that verifies the token itself lets a banned user keep
  // creating trips with the token they already hold.
  //
  // It verifies via Supabase Auth directly, which is what the old inline code
  // was for: it works regardless of whether PostgREST supports ECC P-256 JWT
  // verification.
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  // Lead ruling D-24a (2026-10-06): a hosting restriction does NOT stop a solo
  // trip, and a trip being created is its creator's alone by construction —
  // CreateTripSchema carries no members, so the one solo/group test
  // (lib/tripTrustGate.ts readTripShape) could only answer "solo" and there is
  // nothing to read. Creation therefore reads no restriction state. What makes
  // a trip a GROUP trip is inviting someone, and that door carries the hosting
  // gate (POST /trips/:tripId/invite; census-trips §85). This used to refuse
  // every creation under a hosting restriction, telling the person they could
  // not create trips at all — more than "You cannot host group trips" says.
  //
  //
  //
  //
  //
  //
  //
  //
  //
  //
  //

  const parsedBody = CreateTripSchema.safeParse(req.body);
  if (!parsedBody.success) {
    sendError(res, "invalid_payload", parsedBody.error.issues[0]?.message ?? "Invalid trip payload");
    return;
  }
  const { title, destinationCity, destinationCountry, startDate, endDate, visibility, coverUrl, coverMediaType, coverImageWidth, coverImageHeight, tripNotes, showHeaderPublicly } = parsedBody.data; if (namesAnotherPersonsFile(coverUrl, user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } // a cover is the caller's own upload, an https image or a file that names nobody

  // Date conflict check — applies even when title/city are absent (draft support)
  if (startDate && endDate && new Date(startDate) > new Date(endDate)) {
    res.status(400).json({ error: "invalid_payload", message: "end_date must be ≥ start_date" });
    return;
  }

  // Status is server-authoritative — never accept client-supplied status on create.
  // Trips without title/city are saved as drafts.
  const computedStatus = computeTripStatus(title ?? null, destinationCity ?? null, startDate ?? null, endDate ?? null, "planning");

  // Trip Kernel path (CREATE_TRIP, contract v2). requireUser above (identity +
  // ban gate) is the authorization; there is no aggregate to be a member of
  // yet. The kernel creates the row at version 1 with event sequence 1
  // (trip.created). Off => the direct insert below, exactly as before.
  const kernelCreate = await tripKernel(), sameTapId = tripIdOfTap(req, user.id);
  let kernelCreated: Record<string, unknown> | null = null;
  if (kernelCreate) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelCreate, {
      commandId: randomUUID(),
      tripId: sameTapId ?? randomUUID(),
      actorUserId: user.id,   // always from token; becomes owner_id
      expectedTripVersion: null,   // nothing to match against on a create
      idempotencyKey: env.idempotencyKey,
      type: "CREATE_TRIP",
      payload: {
        title,
        destination_city: destinationCity,
        destination_country: destinationCountry ?? null,
        start_date: startDate ?? null,
        end_date: endDate ?? null,
        status: computedStatus,
        visibility: visibility ?? "private",
        cover_url: coverUrl ?? null,
        cover_media_type: coverMediaType ?? null,
        cover_image_width: (coverImageWidth as number | null | undefined) ?? null,
        cover_image_height: (coverImageHeight as number | null | undefined) ?? null,
        trip_notes: tripNotes ?? null,
        // Typed by CreateTripSchema now, so absence is the only fallback case;
        // the old `typeof === "boolean"` test silently turned the STRING "false"
        // into the derived default instead of refusing it.
        show_header_publicly: showHeaderPublicly ?? ((visibility ?? "private") === "public"),
      },
    });
    if (sameTapId && (r.ok ? r.duplicate : r.reason === "TRIP_IDENTITY_ALREADY_EXISTS")) { await answerTripOfTap(res, client, sameTapId, user.id, req.log); return; }
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version); kernelCreated = pickTripColumns(r.result);
  }

  // trip-kernel:legacy-path — the flag-off twin of CREATE_TRIP above.
  const { data, error } = kernelCreated
    ? { data: kernelCreated, error: null }
    : await client
    .from("trips")
    .insert({ ...(sameTapId ? { id: sameTapId } : {}),
      owner_id: user.id,
      title,
      destination_city: destinationCity,
      destination_country: destinationCountry ?? null,
      start_date: startDate ?? null,
      end_date: endDate ?? null,
      status: computedStatus,
      visibility: visibility ?? "private",
      cover_url: coverUrl ?? null,
      cover_media_type: coverMediaType ?? null,
      cover_image_width: (coverImageWidth as number | null | undefined) ?? null,
      cover_image_height: (coverImageHeight as number | null | undefined) ?? null,
      trip_notes: tripNotes ?? null,
      // Public trips always show header publicly; respect client preference for private/buddies.
      show_header_publicly: typeof showHeaderPublicly === "boolean"
        ? showHeaderPublicly
        : (visibility ?? "private") === "public",
    })
    .select(TRIP_COLUMNS)
    .single();

  if (error) { if (sameTapId && error.code === "23505") { await answerTripOfTap(res, client, sameTapId, user.id, req.log); return; }
    req.log.error({ err: error }, "Failed to insert trip");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(201).json(data);

  // Language detection — fire-and-forget; sets trips.original_language for translation.
  const newTripIdForLang = (data as any)?.id;
  if (newTripIdForLang && (title ?? '').trim()) {
    const _sc = getServiceClient();
    if (_sc) {
      // `title` is `string | undefined` now that CreateTripSchema types it —
      // the guard above already proved it is a non-empty string, but the
      // compiler cannot see through `(title ?? '').trim()`, so narrow it here.
      const textToDetect = tripNotes ? `${title} ${tripNotes}` : (title ?? "");
      detectAndStoreLanguage(_sc, 'trip', newTripIdForLang, textToDetect, req.log).catch(() => {});
    }
  }

  // Wire chat sync: ensure trip chat thread exists with the owner as first member.
  const newTripId = (data as any)?.id;
  if (newTripId) {
    syncTripChatMembers(newTripId, client).catch(() => {});
  }

  // Fire-and-forget: award first_trip_created + trip_planner stamps when a user creates
  // their first non-draft trip. Fully idempotent via awardStamp's (user:def:source) key.
  if (newTripId && computedStatus !== "draft") {
    void (async () => {
      try {
        const { NotificationService } = await import("../services/notifications/NotificationService.js");
        const { NotificationRouter }  = await import("../services/notifications/NotificationRouter.js");

        // A plan is not a visit (census-highlights-memories H4/H239): the two
        // planning achievements carry NO destination — the place stays on the
        // trip. placelessAward's type cannot hold a city or country, and strips one.
        const settled = await Promise.allSettled([
          awardStamp(client, placelessAward({
            userId: user.id,
            definitionSlug: "first_trip_created",
            sourceType: "trips",
            sourceId: newTripId,
          })).then((r) => ({ slug: "first_trip_created", ...r })),
          // trip_planner: awarded for creating and publishing any trip plan
          awardStamp(client, placelessAward({
            userId: user.id,
            definitionSlug: "trip_planner",
            sourceType: "trips",
            sourceId: newTripId,
          })).then((r) => ({ slug: "trip_planner", ...r })),
        ]);

        const awardedSlugs = settled
          .filter((r) => r.status === "fulfilled" && (r as any).value.awarded)
          .map((r) => (r as any).value.slug as string);

        if (awardedSlugs.length > 0) {
          const notifSvc    = new NotificationService(client);
          const notifRouter = new NotificationRouter(client);
          const row = await notifSvc.create({
            userId:     user.id,
            eventType:  "passport.stamp_earned",
            sourceType: "trips",
            sourceId:   newTripId,
            params: {
              location: TRIP_CREATION_STAMP_LOCATION_TEXT,
              stamps:   awardedSlugs.join(","),
              count:    String(awardedSlugs.length),
            },
          });
          if (row) await notifRouter.route(row);
        }
      } catch {}
    })();
  }
});

/* ===========================================================================
 * GET /trips/:tripId/members  — list accepted trip members (for invite picker)
 * ===========================================================================
 * Returns profiles of all accepted members (role = owner|member), excluding
 * the caller. Caller must be an accepted trip member themselves. Across a block the row stays, without handle, name and photo.
 */
router.get("/trips/:tripId/members", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const ok = await isAcceptedTripMember(client, tripId, user.id);
  if (!ok) { sendError(res, "forbidden", "Not a trip member"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: rows, error: rowsErr } = await sc
    .from("trip_members")
    .select("user_id, role, status, permissions")
    .eq("trip_id", tripId)
    .in("role", ["owner", "co_host", "member", "viewer", "invited"]);
  const { data: trip, error: tripErr } = await sc.from("trips").select("owner_id, status, end_date, timezone").eq("id", tripId).maybeSingle(); if (rowsErr ?? tripErr) { sendError(res, "db_error", (rowsErr ?? tripErr)!.message); return; }

  const memberIds = (rows ?? [])
    .filter(r => r.role !== "invited" && isAcceptedStatus(r) && (r.permissions?.access !== "retained_record_only" || (trip != null && tripHasEnded(trip)))) // the record of a trip that goes on is no place on it
    .map((r: any) => r.user_id as string)
    .filter((id) => id !== user.id);

  const invitedIds = (rows ?? [])
    .filter(isPendingTripInvite)
    .map((r: any) => r.user_id as string)
    .filter((id) => id !== user.id);

  const allIds = [...memberIds, ...invitedIds]; const ownerId = (trip?.owner_id as string | null | undefined) ?? null; const across = await identityWithheldAcrossBlocks(sc, user.id, [...allIds, ownerId]);
  if (!across.unreadable && across.withhold(ownerId)) { sendError(res, "not_found", "Trip not found"); return; } if (across.unreadable) req.log.warn({ tripId }, "trips/members: blocks unreadable — nobody else is named"); // a block with the owner: what canViewTrip answers for the trip itself
  if (allIds.length === 0) { res.status(200).json({ members: [], invited: [] }); return; }

  const [{ data: profiles, error: profErr }, { data: theyFollowMe, error: theyFollowErr }, { data: iFollowThem, error: iFollowErr }] = await Promise.all([
    sc.from("profiles").select("id, handle, name, avatar_url").in("id", allIds),
    sc.from("user_follows").select("follower_id").eq("following_id", user.id).in("follower_id", allIds),
    sc.from("user_follows").select("following_id").eq("follower_id", user.id).in("following_id", allIds),
  ]);

  if (profErr) { sendError(res, "db_error", profErr.message); return; }
  if (theyFollowErr ?? iFollowErr) req.log.warn({ err: theyFollowErr ?? iFollowErr, tripId }, "trips/members: a follow read failed — that flag is null (not known), never false");
  const allowedNames = await nameVisibilitySet(sc, allIds);
  const profileMap: Record<string, any> = {};
  for (const p of profiles ?? []) profileMap[(p as any).id] = sanitizeIdentity(p as any, allowedNames, user.id);
  // null = not known, as GET /me/followers answers it; also for a member across a block.
  const followsYouSet = theyFollowErr ? null : new Set<string>((theyFollowMe ?? []).map((r: any) => r.follower_id as string));
  const youFollowSet = iFollowErr ? null : new Set<string>((iFollowThem ?? []).map((r: any) => r.following_id as string));

  const toUser = (id: string) => {
    const p = across.withhold(id) ? null : profileMap[id];
    return {
      id,
      handle: (p?.handle as string) ?? "",
      name: (p?.name as string) ?? "",
      avatarUrl: (p?.avatar_url as string | null) ?? null,
      followsYou: across.withhold(id) ? null : followsYouSet?.has(id) ?? null,
      youFollow: across.withhold(id) ? null : youFollowSet?.has(id) ?? null,
    };
  };

  res.status(200).json({
    members: memberIds.map(toUser),
    invited: invitedIds.map(toUser),
  });
});

/* ===========================================================================
 * GET /trips/:tripId/members/:userId/passport  — TABLE 22 Trips projection
 * ===========================================================================
 * Passport spec §21/§33: a Trip surface does NOT rebuild identity, trust or
 * travel style — it asks the ONE Passport projection system for the consumer
 * VARIANT that its TABLE 22 row describes ("Identity, relevant trust
 * eligibility, languages, travel style, host/guest context").
 *
 * This deliberately requests the `trips` variant rather than the full §29
 * aggregate: the variant is a strict NARROWING built by
 * PassportConsumerProjections from the same assembler output, so it can never
 * carry a field the full projection would have withheld from this viewer — and
 * it drops the stamps / memories / plans / availability / shared-context /
 * numeric-trust sections a crew list has no business receiving.
 *
 * "NARROWING" is relative to the PASSPORT AGGREGATE, and only to it. The
 * aggregate now honours TABLE 24 `show_real_name` itself: buildIdentity runs
 * the profile row through nameVisibilitySet + sanitizeIdentity before any
 * name-derived field is read, exactly as the sibling GET /trips/:tripId/members
 * above does. So a member who has hidden their real name from the crew list is
 * unnamed by this endpoint too, inherited from the assembler rather than
 * re-filtered here — a per-consumer name filter would be exactly the "rebuild
 * identity in the Trip surface" §21 forbids.
 *
 * Both the caller and the target must be accepted members of THIS trip, so the
 * viewer relationship the projection resolves (trip_crew / trip_host) is one
 * the caller genuinely holds; the projection layer then applies every block /
 * privacy rule on top.
 */
router.get("/trips/:tripId/members/:userId/passport", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId, userId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }
  if (!/^[0-9a-f-]{36}$/i.test(userId)) { sendError(res, "invalid_payload", "Invalid user id"); return; }

  const callerIsMember = await isAcceptedTripMember(client, tripId, user.id);
  if (!callerIsMember) { sendError(res, "forbidden", "Not a trip member"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // The target must be on this trip too — this endpoint is a crew-list read,
  // not a general passport lookup keyed by an arbitrary trip the caller is on.
  const targetIsMember = await isAcceptedTripMember(sc, tripId, userId);
  if (!targetIsMember) { sendError(res, "not_found", "Not a trip member"); return; }

  try {
    const projection = await buildConsumerProjection(sc, "trips", userId, user.id);
    if (!projection) { sendError(res, "not_found", "User not found"); return; }
    res.status(200).json({ passport: projection.restricted ? { ...projection, identity: { ...projection.identity, name: null, handle: null, avatarUrl: null } } : projection }); // the crew list names nobody across a block
  } catch (e: any) {
    req.log.error({ err: e }, "trip member passport projection failed");
    sendError(res, "db_error", e?.message ?? "Projection failed");
  }
});

/* ===========================================================================
 * GET /trips/:tripId/invitable-users  — grouped invite picker data
 * ===========================================================================
 * Returns trip members (groupMembers) + caller's friends not in the trip
 * (otherFollowers), so the invite picker can render two labelled sections.
 * Caller must be an accepted trip member.
 */
router.get("/trips/:tripId/invitable-users", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { tripId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) { sendError(res, "invalid_payload", "Invalid trip id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership) { sendError(res, "forbidden", "Not a trip member"); return; }

  const [{ data: memberRows, error: memberRowsErr }, { data: friendsAsA, error: friendsAErr }, { data: friendsAsB, error: friendsBErr }, blockedSet, { data: tripRow, error: tripRowErr }] = await Promise.all([
    sc.from("trip_members").select("user_id, role, status, permissions").eq("trip_id", tripId).in("role", ["owner", "co_host", "member", "viewer", "invited"]), sc.from("user_friendships").select("user_b").eq("user_a", user.id),
    sc.from("user_friendships").select("user_a").eq("user_b", user.id), readBlockExclusions(sc, user.id), sc.from("trips").select("owner_id, status, end_date, timezone").eq("id", tripId).maybeSingle()]);
  // §79: an unread crew list offered the trip's own crew as invitees and an unread friend list said "nobody to invite" — refuse.
  const rosterErr = memberRowsErr ?? friendsAErr ?? friendsBErr ?? tripRowErr; const ownerId = (tripRow as { owner_id?: string | null } | null)?.owner_id ?? null; // the organizer may have no trip_members row
  if (rosterErr) { req.log.error({ err: rosterErr }, "trips/invitable-users: roster unreadable"); sendError(res, "degraded_unavailable", "We could not load who you can invite right now. Please try again shortly."); return; }
  //
  // FAIL-CLOSED, shape 3 (lib/exclusionSet.ts): both halves of this response —
  // groupMembers and otherFollowers — are rosters of people, and the block set
  // scopes every id in both. There is no sub-part left to serve honestly, and
  // an empty picker is a false statement ("you have nobody to invite") that the
  // caller would act on. It refuses with `degraded_unavailable` (503,
  // retryable), the code this codebase already uses for "the check could not be
  // PERFORMED", not db_error (500).
  //
  // `blockResult.data ?? []` previously turned a resolved DB error into an
  // empty block set, so the invite picker offered people the caller blocked.
  if (!blockedSet.ok) {
    sendExclusionsUnavailable(req, res, blockedSet, "trips/invitable-users");
    return;
  }

  const recordOnly = new Set((memberRows ?? []).filter((r: any) => r.permissions?.access === "retained_record_only").map((r: any) => r.user_id as string)); // may not be invited to a meetup either
  const crewIds = (memberRows ?? []).filter((r: any) => r.role !== "invited" && isAcceptedStatus(r)).map((r: any) => r.user_id as string); // accepted crew, requireTripMember's rule (§79)
  const groupMemberIds = [...new Set([...crewIds, ...(ownerId ? [ownerId] : [])])].filter((id) => id !== user.id && !recordOnly.has(id) && !isExcluded(blockedSet, id));

  // Somebody who left can be invited again, and so can the holder of the record
  // of a trip that goes on. Nobody else with a row is crew or a candidate.
  const over = tripRow != null && tripHasEnded(tripRow), unavailable = new Set([...(memberRows ?? []).filter(r => !mayInviteAgain(r) || (over && recordOnly.has(r.user_id))).map(r => r.user_id), ownerId]);
  const otherFollowerIds = [
    ...(friendsAsA ?? []).map((r: any) => r.user_b as string),
    ...(friendsAsB ?? []).map((r: any) => r.user_a as string),
  ].filter((id) => id !== user.id && !unavailable.has(id) && !isExcluded(blockedSet, id));

  const allIds = [...groupMemberIds, ...otherFollowerIds]; const profileMap: Record<string, any> = {};
  if (allIds.length > 0) {
    const { data: profiles, error: profilesErr } = await sc.from("profiles").select("id, handle, name, avatar_url").in("id", allIds); // NOT enrichment: toUser drops ids without one (§79)
    if (profilesErr) { req.log.error({ err: profilesErr }, "trips/invitable-users: profiles unreadable"); sendError(res, "degraded_unavailable", "We could not load who you can invite right now. Please try again shortly."); return; }
    const allowedNames = await nameVisibilitySet(sc, allIds);
    for (const p of profiles ?? []) profileMap[(p as any).id] = sanitizeIdentity(p as any, allowedNames, user.id);
  }

  const toUser = (id: string) => {
    const p = profileMap[id];
    if (!p) return null;
    return { id: p.id as string, handle: p.handle as string, name: p.name as string, avatarUrl: (p.avatar_url as string | null) ?? null };
  };

  res.status(200).json({
    groupMembers:   groupMemberIds.map(toUser).filter(Boolean),
    otherFollowers: [...new Set(otherFollowerIds)].map(toUser).filter(Boolean),
  });
});

/* ===========================================================================
 * GET /me/trip-invites/pending  — list pending trip invitations for the caller
 * ===========================================================================
 * Returns every trip_members row where role = 'invited' for the current user,
 * enriched with trip details (name, destination, dates) and inviter profile.
 */
router.get("/me/trip-invites/pending", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Get all invited memberships for this user
  const { data: inviteHistory, error: invErr } = await sc
    .from("trip_members")
    .select("trip_id, created_at, role, status")
    .eq("user_id", user.id)
    .eq("role", "invited");

  if (invErr) { sendError(res, "db_error", invErr.message); return; }
  const inviteRows = (inviteHistory ?? []).filter(isPendingTripInvite);
  if (inviteRows.length === 0) {
    res.status(200).json({ invites: [] });
    return;
  }

  const tripIds = inviteRows.map((r: any) => r.trip_id as string);

  // Fetch trip details
  const { data: trips, error: tripsErr } = await readByIds(tripIds, (part) => sc
    .from("trips")
    .select("id, title, destination_city, destination_country, start_date, end_date, cover_url, cover_media_type, owner_id, visibility, trip_type, show_exact_dates, show_destination_city, status, timezone")
    .in("id", part));

  if (tripsErr) { sendError(res, "db_error", tripsErr.message); return; }

  const blocked = await readBlockExclusions(sc, user.id, { among: [...new Set((trips ?? []).map(t => t.owner_id).filter(Boolean))] });
  if (!blocked.ok) { sendExclusionsUnavailable(req, res, blocked, "trips/pending"); return; }
  const tripMap: Record<string, any> = {};
  for (const t of trips ?? []) {
    if (t.owner_id && !isTripOwner(t, {userId:user.id}) && !isExcluded(blocked,t.owner_id) && !tripHasEnded(t)) tripMap[t.id] = t;
  }

  // Count accepted members per trip (invite preview): any accepted role, status still on the trip — co-hosts were not counted, members who left were (§79).
  const { data: memberCountData, error: memberCountErr } = await readByIds(tripIds, (part) => sc
    .from("trip_members")
    .select("trip_id, status").in("trip_id", part)
    .in("role", ["owner", "co_host", "member", "viewer"]));

  const memberCountMap: Record<string, number> = {};
  if (memberCountErr) req.log.warn({ err: memberCountErr }, "pending invites: member counts unreadable — memberCount null");
  for (const mr of (memberCountErr ? [] : (memberCountData ?? []) as any[]).filter((r) => r.status == null || r.status === "accepted")) {
    const tid = (mr as any).trip_id as string;
    memberCountMap[tid] = (memberCountMap[tid] ?? 0) + 1;
  }

  // Collect unique owner IDs to resolve inviter profiles
  const ownerIds = [...new Set(Object.values(tripMap).map(t => t.owner_id as string))];
  const profileMap: Record<string, any> = {};
  if (ownerIds.length > 0) {
    const { data: profiles } = await readByIds(ownerIds, (part) => sc
      .from("profiles")
      .select("id, handle, name, avatar_url")
      .in("id", part));
    const allowedNames = await nameVisibilitySet(sc, ownerIds);
    for (const p of profiles ?? []) profileMap[(p as any).id] = sanitizeIdentity(p as any, allowedNames, user.id);
  }

  const invites = inviteRows
    .map((row: any) => {
      const trip = tripMap[row.trip_id];
      if (!trip || tripHasEnded(trip)) return null;
      const inviter = profileMap[trip.owner_id] ?? null;
      return {
        tripId:             trip.id,
        tripTitle:          trip.title,
        destinationCity:    trip.destination_city,
        destinationCountry: trip.destination_country ?? null,
        startDate:          trip.start_date ?? null,
        endDate:            trip.end_date ?? null,
        timezone:           trip.timezone ?? null,
        coverUrl:           trip.cover_url ?? null,
        coverMediaType:     trip.cover_media_type ?? null,
        invitedAt:          row.created_at,
        invitationRevision: invitationRevision(trip.id,user.id,trip.owner_id,row),
        visibility:         (trip.visibility as string) ?? null,
        memberCount:        memberCountMap[row.trip_id] ?? null,
        inviter: inviter ? {
          id:        inviter.id,
          name:      inviter.name,
          handle:    inviter.handle,
          avatarUrl: inviter.avatar_url ?? null,
        } : null,
      };
    })
    .filter(Boolean);

  res.status(200).json({ invites });
});

/* ===========================================================================
 * PATCH /trips/:tripId  — update trip plan-edit permission (owner only)
 * ===========================================================================
 * Accepts: { planEditPermission, planEditors? }
 * planEditors is the full replacement list of user IDs for specific_members mode.
 */
const PlanEditPermissionEnum = ["owner_only", "all_members", "specific_members"] as const;
const UUID_RE = /^[0-9a-f-]{36}$/i;

const TripStatusEnum = ["draft", "upcoming", "active", "planning", "completed", "cancelled", "archived"] as const;

/**
 * POST /trips body. census-trips TR51's testable claim is that "every trip write
 * parses a zod schema first"; measured 2026-09-11 that was false for eight
 * endpoints, this one among them — twelve fields came straight off `req.body`
 * and the only validation was startDate <= endDate. TR51 moved C -> W on that
 * measurement and this closes the flagship create.
 *
 * DELIBERATELY NOT STRICTER THAN PatchTripSchema. Every field below mirrors the
 * one this router has enforced on PATCH /trips/:tripId all along, so a client
 * able to patch a field can create with it and this cannot reject a payload the
 * API already accepted elsewhere. Unknown keys are STRIPPED rather than
 * rejected — zod's default, and exactly what the destructuring it replaces did.
 *
 * Every field is optional: a trip with no title or city is a DRAFT, which
 * computeTripStatus below depends on and which the client relies on.
 */
export const CreateTripSchema = z.object({
  title:              z.string().min(1).max(200).optional(),
  destinationCity:    z.string().max(100).optional(),
  destinationCountry: z.string().max(100).nullable().optional(),
  startDate:          z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endDate:            z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  visibility:         z.enum(["public", "private", "buddies", "invite"]).optional(),
  coverUrl:           storedMediaRef.nullable().optional(), // the bare post-media/<path> POST /media/upload returns: z.url() refused it, so a picked photo 400'd the whole save
  coverMediaType:     z.enum(["image", "video"]).nullable().optional(),
  coverImageWidth:    z.number().int().positive().nullable().optional(),
  coverImageHeight:   z.number().int().positive().nullable().optional(),
  tripNotes:          z.string().nullable().optional(),
  showHeaderPublicly: z.boolean().optional(),
});

export const PatchTripSchema = z.object({
  // Plan edit settings
  planEditPermission: z.enum(PlanEditPermissionEnum).optional(),
  planEditors:        z.array(z.string().regex(UUID_RE)).optional(),
  // Status (server-authoritative via computeTripStatus)
  status:             z.enum(TripStatusEnum).optional(),
  // Core trip fields
  title:                   z.string().min(1).max(200).optional(),
  destinationCity:         z.string().max(100).optional(),
  destinationCountry:      z.string().max(100).nullable().optional(),
  destinationLat:          z.number().nullable().optional(),
  destinationLng:          z.number().nullable().optional(),
  destinationPlaceId:      z.string().nullable().optional(),
  startDate:               z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endDate:                 z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  visibility:              z.enum(["public", "private", "buddies", "invite"]).optional(),
  tripType:                z.string().optional(),
  timezone:                z.string().nullable().optional(),
  travelStyle:             z.string().nullable().optional(),
  openToMeet:              z.boolean().optional(),
  coverUrl:                storedMediaRef.nullable().optional(), // the bare post-media/<path> POST /media/upload returns: z.url() refused it, so a picked photo 400'd the whole save
  coverMediaType:          z.enum(['image', 'video']).nullable().optional(),
  coverImageWidth:         z.number().int().positive().nullable().optional(),
  coverImageHeight:        z.number().int().positive().nullable().optional(),
  tripNotes:               z.string().nullable().optional(),
  showOnProfile:           z.boolean().optional(),
  showInDiscovery:         z.boolean().optional(),
  allowFriendSuggestions:  z.boolean().optional(),
  allowTripCrewInvites:    z.boolean().optional(),
  allowJoinRequests:       z.boolean().optional(),
  showExactDates:          z.boolean().optional(),
  showDestinationCity:     z.boolean().optional(),
  delayedPostingDefault:   z.boolean().optional(),
  preciseLocationVisible:  z.boolean().optional(),
  progress:                z.number().int().min(0).max(100).optional(),
  showHeaderPublicly:      z.boolean().optional(),
  // §5.1 trips.home_timezone (3768, census-trips TR77): kernel-only, see below.
  homeTimezone:            z.string().refine(isIanaTimeZoneName, "homeTimezone must be an IANA time zone name").nullable().optional(),
});

router.patch("/trips/:tripId", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const parsed = PatchTripSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const b = parsed.data;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Only the trip owner may change trip settings
  // `error` is bound because `!trip` is the OWNER CHECK's input. Unbound, a
  // failed read is indistinguishable from a deleted trip, and the caller is
  // told "Trip not found" — a confident, non-retryable claim assembled out of a
  // query that never answered. A trip that could not be read is unknown, not
  // absent (lib/http.ts TripAccessUnavailableError records the same rule).
  const { data: trip, error: tripErr } = await sc.from("trips").select("id, owner_id, title, destination_city, destination_country, start_date, end_date, status, timezone, plan_edit_permission, cover_url, version").eq("id", tripId).maybeSingle();
  if (tripErr) {
    req.log.error({ err: tripErr }, "update trip settings: trip unreadable");
    sendError(res, "degraded_unavailable", "We could not read this trip right now. Please try again shortly.");
    return;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }
  const t = trip as any;
  // §6.1 canEditTrip. The row is already in hand, so it is passed rather than
  // re-read; the RULE (owner only) is the policy module's, tested as a rule.
  const edit = await canEditTrip(sc, { userId: user.id }, tripId, { trip: { id: tripId, owner_id: t.owner_id } });
  if (!edit.allowed) { sendTripRefusal(res, "forbidden", edit.reason, edit.message); return; } if (namesAnotherPersonsFile(b.coverUrl, user.id, t.cover_url, { type: "trip", id: tripId })) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } // the edit screen sends the stored cover back with every edit, so that one is accepted

  // Date conflict check across current + incoming values
  const newStart = b.startDate !== undefined ? b.startDate : (t.start_date ?? null);
  const newEnd   = b.endDate   !== undefined ? b.endDate   : (t.end_date   ?? null);
  if (newStart && newEnd && new Date(newStart) > new Date(newEnd)) {
    sendError(res, "invalid_payload", "end_date must be ≥ start_date"); return;
  }

  // Build the patch object — only include fields explicitly provided
  const patch: Record<string, any> = { updated_at: new Date().toISOString() };
  if (b.title                  !== undefined) patch.title                    = b.title;
  if (b.destinationCity        !== undefined) patch.destination_city         = b.destinationCity;
  if (b.destinationCountry     !== undefined) patch.destination_country      = b.destinationCountry;
  if (b.destinationLat         !== undefined) patch.destination_lat          = b.destinationLat;
  if (b.destinationLng         !== undefined) patch.destination_lng          = b.destinationLng;
  if (b.destinationPlaceId     !== undefined) patch.destination_place_id     = b.destinationPlaceId;
  if (b.startDate              !== undefined) patch.start_date               = b.startDate;
  if (b.endDate                !== undefined) patch.end_date                 = b.endDate;
  if (b.visibility             !== undefined) patch.visibility               = b.visibility;
  if (b.tripType               !== undefined) patch.trip_type                = b.tripType;
  if (b.timezone               !== undefined) patch.timezone                 = b.timezone;
  if (b.travelStyle            !== undefined) patch.travel_style             = b.travelStyle;
  if (b.openToMeet             !== undefined) patch.open_to_meet             = b.openToMeet;
  if (b.coverUrl               !== undefined) patch.cover_url                = b.coverUrl;
  if (b.coverMediaType         !== undefined) patch.cover_media_type         = b.coverMediaType;
  if (b.coverImageWidth        !== undefined) patch.cover_image_width        = b.coverImageWidth;
  if (b.coverImageHeight       !== undefined) patch.cover_image_height       = b.coverImageHeight;
  if (b.tripNotes              !== undefined) patch.trip_notes               = b.tripNotes;
  if (b.showOnProfile          !== undefined) patch.show_on_profile          = b.showOnProfile;
  if (b.showInDiscovery        !== undefined) patch.show_in_discovery        = b.showInDiscovery;
  if (b.allowFriendSuggestions !== undefined) patch.allow_friend_suggestions = b.allowFriendSuggestions;
  if (b.allowTripCrewInvites   !== undefined) patch.allow_trip_crew_invites  = b.allowTripCrewInvites;
  if (b.allowJoinRequests      !== undefined) patch.allow_join_requests      = b.allowJoinRequests;
  if (b.showExactDates         !== undefined) patch.show_exact_dates         = b.showExactDates;
  if (b.showDestinationCity    !== undefined) patch.show_destination_city    = b.showDestinationCity;
  if (b.delayedPostingDefault  !== undefined) patch.delayed_posting_default  = b.delayedPostingDefault;
  if (b.preciseLocationVisible !== undefined) patch.precise_location_visible = b.preciseLocationVisible;
  if (b.planEditPermission     !== undefined) patch.plan_edit_permission     = b.planEditPermission;
  if (b.progress               !== undefined) patch.progress                 = b.progress;
  if (b.showHeaderPublicly     !== undefined) patch.show_header_publicly     = b.showHeaderPublicly;

  // Compute server-authoritative status from effective field values
  const judge = () => settleEditedStatus(patch, t, b, computeTripStatus(
    (b.title ?? t.title) as string | null,
    (b.destinationCity ?? t.destination_city) as string | null,
    (b.startDate !== undefined ? b.startDate : (t.start_date ?? null)) as string | null,
    (b.endDate !== undefined ? b.endDate : (t.end_date ?? null)) as string | null,
    b.status ?? t.status,
    (b.timezone ?? t.timezone ?? null) as string | null,
  )); // an edit of a title does not end the trip
  judge();
  // The state that this edit gives was worked out for a trip that changed meanwhile.
  const lookAgain = async () => (await readEditedTrip(sc, tripId, t, b)) && (judge(), true);

  // Trip Kernel path (UPDATE_TRIP, contract v2). The owner check above is the
  // authorization; the kernel re-checks owner, refuses a way out of a terminal
  // status (§3.1) and a start > end, and records which columns changed. Off
  // => the direct update below, exactly as before.
  const kernelPatch = await tripKernel();
  // 3768 (census-trips TR77): home_timezone has ONE writer, the kernel's
  // UPDATE_TRIP. With the kernel off there is no legacy twin to fall back to
  // (a direct write is what §4 forbids), so the request is refused before
  // anything is written rather than half-applied without it.
  if (b.homeTimezone !== undefined && !kernelPatch) {
    sendError(res, "conflict", "A home time zone can only be set through the trip kernel, which is not enabled here");
    return;
  }
  let kernelUpdated: Record<string, unknown> | null = null, repeated = false;
  if (kernelPatch) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const send = ({ updated_at: patchStamp, ...columnPatch }: Record<string, any>) => executeTripCommand(kernelPatch, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion ?? versionJudged(patch, t),
      idempotencyKey: env.idempotencyKey,
      type: "UPDATE_TRIP",
      payload: {
        patch: b.homeTimezone !== undefined ? { ...columnPatch, home_timezone: b.homeTimezone } : columnPatch,
        updated_at: patchStamp,
      },
    }); let r = await send(patch);
    for (let again = 0; again < EDIT_AGAIN && !r.ok && r.reason === "TRIP_VERSION_CONFLICT" && env.expectedTripVersion === null && await lookAgain(); again++) r = await send(patch);
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    kernelUpdated = pickTripColumns(r.result); repeated = r.duplicate;
    if (b.homeTimezone !== undefined) {
      const written = (r.result as Record<string, unknown> | null)?.["home_timezone"];
      kernelUpdated.home_timezone = typeof written === "string" ? written : null;
    }
  }

  // trip-kernel:legacy-path — the flag-off twin of UPDATE_TRIP above.
  const write = () => onlyAsJudged(sc
    .from("trips")
    .update(patch)
    .eq("id", tripId), patch, t)
    .select(TRIP_COLUMNS)
    .single();
  let { data: updated, error: patchErr } = kernelUpdated ? { data: kernelUpdated, error: null } : await write();
  for (let again = 0; again < EDIT_AGAIN && nothingMatched(patchErr) && await lookAgain(); again++) ({ data: updated, error: patchErr } = await write());

  if (patchErr) { if (nothingMatched(patchErr)) sendError(res, "conflict", "This trip was changed at the same time. Please try again."); else sendError(res, "db_error", patchErr.message); return; }

  // Replace plan_editors list when provided (always a full replacement)
  if (b.planEditors !== undefined) {
    const { error: delErr } = await sc.from("plan_editors").delete().eq("trip_id", tripId);
    if (delErr) { sendError(res, "db_error", delErr.message); return; }
    if (b.planEditors.length > 0) {
      const { error: insErr } = await sc.from("plan_editors").insert(b.planEditors.map((uid) => ({ trip_id: tripId, user_id: uid })));
      if (insErr) { sendError(res, "db_error", insErr.message); return; }
    }
  }

  // Post-attendance review prompt — fire-and-forget when trip transitions to completed
  if (patch.status === "completed" && t.status !== "completed") {
    void creditAndAskAfterTrip(sc, { ...(updated as any), id: tripId }, user.id).catch(() => {});
    //
    // The credit for taking part and the question "How was the trip?" are in
    // services/passport/tripEndAwards.ts since 2026-12-23, because a trip that is
    // over by its dates gives them too. The empty lines keep the line numbers of
    // this file: documents cite them.
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //
    //

    // Passport stamp awards — fire-and-forget, fully idempotent
    void awardTripCompletionStamps(sc, tripId, user.id, updated as Record<string, any>, req.log).catch(() => {});
  }

  // Translation: invalidate + re-detect when title/trip_notes change.
  if (b.title !== undefined || b.tripNotes !== undefined) {
    const scTx = getServiceClient();
    if (scTx) {
      invalidateContentTranslations(scTx, 'trip', tripId).catch(() => {});
      const textForDetect = [b.title ?? t.title, b.tripNotes ?? t.trip_notes]
        .filter(Boolean).join(' ');
      if (textForDetect.trim()) {
        detectAndStoreLanguage(scTx, 'trip', tripId, textForDetect, req.log).catch(() => {});
      }
    }
  }

  await endSharesIfOver(sc, tripId, await statusAfterWrite(sc, tripId, updated as any, repeated)); if (patch.status) await tellIfEnded(res, sc, tripId, user.id, t.status, patch.status); res.json(updated);
});


/* ===========================================================================
 * GET /trips/:tripId/plan-permission  — get current plan permission for caller
 * ===========================================================================
 * Returns { planEditPermission, planEditors, canEdit } for the calling user.
 */
router.get("/trips/:tripId/plan-permission", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId } = req.params;
  if (!UUID_RE.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const member = await isAcceptedTripMember(client, tripId, user.id);
  if (!member) { sendError(res, "not_member", "Not a trip member"); return; }

  // Both reads bind `error`. This handler is a hand-rolled copy of
  // lib/http.ts canEditPlan, and it had carried the EXACT two defects that
  // helper's own comment records as fixed there: an unreadable `trips` row was
  // reported to the user as "trip not found", and an unreadable `plan_editors`
  // produced `canEdit: false` with an empty editor list — "you may not edit
  // this trip", said because a query failed.
  //
  // Absent and unreadable are different facts and only one of them is an
  // answer. Both now answer 503, which is retryable; a 404 is not, and a client
  // told the trip does not exist will stop asking.
  const { data: trip, error: tripErr } = await sc
    .from("trips")
    .select("owner_id, plan_edit_permission")
    .eq("id", tripId)
    .maybeSingle();

  if (tripErr) {
    req.log?.warn?.({ err: tripErr.message, tripId }, "plan-permission: trips unreadable");
    sendError(res, "degraded_unavailable", "Could not read this trip");
    return;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }

  const perm    = ((trip as any).plan_edit_permission as PlanEditPermission) ?? "all_members";
  const ownerId = (trip as any).owner_id as string;

  const { data: editorRows, error: editorsErr } = await sc
    .from("plan_editors")
    .select("user_id")
    .eq("trip_id", tripId);

  if (editorsErr) {
    req.log?.warn?.({ err: editorsErr.message, tripId }, "plan-permission: plan_editors unreadable");
    sendError(res, "degraded_unavailable", "Could not read this trip's plan editors");
    return;
  }

  const editorIds = (editorRows ?? []).map((r: any) => r.user_id as string);

  let canEdit = false;
  if (user.id === ownerId)           canEdit = true;
  else if (perm === "all_members")   canEdit = true;
  else if (perm === "owner_only")    canEdit = false;
  else canEdit = editorIds.includes(user.id);

  res.json({ planEditPermission: perm, planEditors: editorIds, canEdit, isOwner: user.id === ownerId });
});

/* ===========================================================================
 * POST /trips/:tripId/invite  — trip owner invites a user
 * ===========================================================================
 * Reuses the existing trip_members table with role='invited'.
 * Friendship alone NEVER creates this row — only explicit owner invitation.
 */
// TR51 (§4.1 "command service validates schema"): the two membership writes
// parse a schema first, like the other 46. The messages are the ones the
// hand-rolled checks used to send, so no client sees a new sentence.
const InviteMemberSchema = z.object({ userId: z.string().uuid() });
const AddMemberSchema = z.object({ userId: z.string().uuid(), role: z.enum(["member", "invited"]).default("member") });

router.post("/trips/:tripId/invite", async (req, res) => {
  if (!isServiceClientReady) {
    res.status(503).json({ error: "server_not_configured" });
    return;
  }
  // requireUser (lib/http.ts) is the ONLY place the ban/suspend gate is applied,
  // and there is no session revocation on ban — profiles.account_status is the
  // whole mechanism. Hand-rolling auth.getUser() here skipped it, so a banned
  // user kept full write access to this route.
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) { res.status(400).json({ error: "invalid_payload", message: "Invalid trip id" }); return; }

  const parsedInvite = InviteMemberSchema.safeParse(req.body ?? {});
  if (!parsedInvite.success) { res.status(400).json({ error: "invalid_payload", message: "userId must be a valid UUID" }); return; }
  const userId = parsedInvite.data.userId;
  if (userId === user.id) { res.status(400).json({ error: "invalid_payload", message: "You cannot invite yourself" }); return; }

  // Only the trip owner may invite
  // `error` bound for the same reason as the first `trips` read in this file:
  // unreadable is not absent, and "Trip not found" is not a thing a failed read
  // may say.
  const { data: trip, error: tripErr } = await client.from("trips").select("owner_id, status, end_date, timezone").eq("id", tripId).maybeSingle();
  if (tripErr) {
    req.log.error({ err: tripErr }, "invite member: trip unreadable");
    sendError(res, "degraded_unavailable", "We could not read this trip right now. Please try again shortly.");
    return;
  }
  if (!trip) { res.status(404).json({ error: "not_found", message: "Trip not found" }); return; }
  if (tripHasEnded(trip)) { res.status(410).json({ error: "gone", message: "This trip has ended" }); return; }

  // §6.1 canInviteParticipant — owner only, as the kernel's INVITE_PARTICIPANT
  // capability is. Passed the row already read.
  const invite = await canInviteParticipant(client, { userId: user.id }, tripId, { trip: { id: tripId, owner_id: (trip as any).owner_id } });
  if (!invite.allowed) { sendTripRefusal(res, "forbidden", invite.reason, "Only the trip owner can invite members"); return; } if (await refuseIfTrustRestricted(res, getServiceClient() ?? client, user.id, "hosting")) return; // lead ruling D-24/D-24a: inviting someone makes it a group trip — hosting; unreadable → "try again"

  // Blocked-user guard: cannot invite a user with an active block in either
  // direction. Fail-closed shared helper — the previous .maybeSingle() raised on
  // the two-row mutual-block state and, with the error ignored, let the invite
  // through exactly when a mutual block existed. See lib/blockGuard.ts.
  if (await isBlockedBetween(client, user.id, userId)) {
    res.status(403).json({ error: "forbidden", message: "Cannot invite a blocked user" }); return;
  }

  // Idempotent: check existing membership.
  // supabase-js resolves on a DB error, so an unreadable trip_members returns
  // the same `null` "not a member" does. Reading that as "not a member" sends
  // an INVITE_PARTICIPANT / trip_members INSERT for someone who may already be
  // an accepted member or the owner — demoting an existing relationship to a
  // fresh "invited" row on the legacy path, and re-notifying them. The 200
  // already_member answer is exactly what we can no longer prove, so refuse.
  const { data: existing, error: existingErr } = await client.from("trip_members").select("role, status, created_at, permissions_version, permissions").eq("trip_id", tripId).eq("user_id", userId).maybeSingle();
  if (existingErr) {
    req.log.error({ err: existingErr, tripId, userId }, "trip invite: membership check unavailable");
    sendError(res, "degraded_unavailable", "We could not check this trip's members right now. Please try again shortly.");
    return;
  }
  if (existing && !mayInviteAgain(existing)) {
    if (!isAcceptedStatus(existing) && !isPendingTripInvite(existing)) {
      res.status(409).json({ error: "membership_inactive", message: "This membership is no longer active. No invitation was sent." });
      return;
    }
    res.status(200).json({ status: "already_member", role: existing.role, idempotent: true });
    return;
  }

  if (!await canSendTripInviteNow(client, res, user.id, userId)) return;

  // Trip Kernel path (INVITE_PARTICIPANT, contract v2). Owner + block checks
  // above are the authorization; the kernel re-checks owner and refuses a
  // second row for the same user. Off => the direct insert below.
  const kernelInvite = await tripKernel();
  let kernelInvited = false;
  if (existing) {
    if (!await inviteAgain(req,res,client,kernelInvite,tripId,user.id,userId,existing)) return;
    kernelInvited = true;
  } else if (kernelInvite) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelInvite, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "INVITE_PARTICIPANT",
      payload: { user_id: userId },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    kernelInvited = true;
  }

  // trip-kernel:legacy-path — the flag-off twin of INVITE_PARTICIPANT above.
  const { error } = kernelInvited ? { error: null } : await client.from("trip_members").insert({ trip_id: tripId, user_id: userId, role: "invited" });
  const refused = refusedRow(error); if (refused) { sendKernelRejection(res, refused, req.log); return; } if (error) { req.log.error({ err: error }, "trip invite: insert failed"); sendError(res, "db_error", error.message); return; }

  // Fire-and-forget: notify the invitee they've been invited.
  (async () => {
    try {
      const sc2 = getServiceClient();
      if (!sc2) return;
      const [{ data: tripRow }, { data: inviterRow }, { data: inviteeRow }, { data: seatRow, error: seatErr }] = await Promise.all([
        sc2.from("trips").select("title").eq("id", tripId).maybeSingle(),
        sc2.from("profiles").select("display_name, handle").eq("id", user.id).maybeSingle(),
        sc2.from("profiles").select("expo_push_token").eq("id", userId).maybeSingle(), sc2.from("trip_members").select("created_at").eq("trip_id", tripId).eq("user_id", userId).maybeSingle(),
      ]);
      const tripTitle   = (tripRow as any)?.title   ?? "a trip"; if (seatErr) req.log.warn({ err: seatErr, tripId }, "trip invite: invitation time unread, told under the membership's own id");
      const inviterNameAllowed = await nameVisibleFor(sc2, user.id);
      const inviterName = truncateDisplayName(inviterNameAllowed
        ? ((inviterRow as any)?.display_name ?? ((inviterRow as any)?.handle ? `@${(inviterRow as any).handle}` : "Someone"))
        : ((inviterRow as any)?.handle ? `@${(inviterRow as any).handle}` : "Someone"));
      // In-app notification FIRST — it is the ledger entry (census-telegraph T397).
      // notifRouter.route() is intentionally NOT called here; the push below is
      // sent via sendTripPush only when this row was written. Generic text only.
      const { NotificationService } = await import("../services/notifications/NotificationService.js");
      const notifSvc = new NotificationService(sc2);
      const row = await notifSvc.create({
        userId,
        eventType:  "trip.invite_received",
        sourceType: "trips",
        sourceId:   tripId,
        actorId:    user.id, ...invitationIdentity(tripId, userId, (seatRow as any)?.created_at), // T397: THIS invitation, whoever reports it
        // Privacy: params deliberately contain NO trip title or destination.
        params: { actor: inviterName, tripId },
      });
      if (row) await sendTripPush(sc2, { userId, tokens: [(inviteeRow as any)?.expo_push_token] }, {
        title: "Trip invitation",
        // Privacy: do not include the trip name or destination in the push body —
        // the invitee has not accepted yet and the content may be private.
        // Full details are available after the user opens the app.
        body:  "You received a trip invitation.",
        data:  { type: "trip_invite_received", tripId },
      });
    } catch { /* best-effort */ }
  })();

  res.status(201).json({ status: "invited", tripId, userId });
});

/* ===========================================================================
 * POST /trips/:tripId/accept-invite  — invitee accepts their trip invitation
 * ===========================================================================
 */
router.post("/trips/:tripId/accept-invite", async (req, res) => {
  // requireUser (lib/http.ts) is the ONLY place the ban/suspend gate is applied,
  // and there is no session revocation on ban — profiles.account_status is the
  // whole mechanism. Hand-rolling auth.getUser() here skipped it, so a banned
  // user kept full write access to this route.
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) { res.status(400).json({ error: "invalid_payload", message: "Invalid trip id" }); return; }

  // `error` bound (§79): an unread row was "No invitation found", a 404 the app does not retry. Unreadable is 503.
  const { data: membership, error: membershipErr } = await client.from("trip_members").select("role, status, created_at").eq("trip_id", tripId).eq("user_id", user.id).maybeSingle();
  if (membershipErr) { req.log.error({ err: membershipErr }, "accept invite: invitation unreadable"); sendError(res, "degraded_unavailable", "We could not read your invitation right now. Please try again shortly."); return; }
  const answer = { status: "accepted", tripId, role: "member" };
  if ((!membership || !isPendingTripInvite(membership)) &&
      await replayInvitation(req,res,client,tripId,user.id,user.id,"accept",answer)) return;
  if (!membership || (membership.role === "invited" && !isPendingTripInvite(membership))) { res.status(404).json({ error: "not_found", message: "No invitation found for this trip" }); return; }
  if ((membership as any).role !== "invited") { res.status(400).json({ error: "invalid_payload", message: `Already a ${(membership as any).role}` }); return; }
  const host = await readTripAcceptanceHost(res, client, tripId, user.id);
  if (!host) return;

  // Trip Kernel path (ACCEPT_INVITE, contract v2). The invitee is NOT accepted
  // crew, so the v1 crew re-check could never admit this command; v2 requires
  // exactly an 'invited' row for the actor. The legacy RPC verifies the same review.
  const review = reviewedInvitation(req,res,tripId,user.id,membership,host);
  if (!review) return;
  const kernelAccept = await tripKernel();
  if (kernelAccept) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelAccept, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "ACCEPT_INVITE",
      payload: { invitation: review.invitation },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    if (Number.isSafeInteger(r.version) && r.version > 0) setTripVersionHeader(res, r.version);
    if (r.duplicate) { res.status(200).json(answer); return; }
    await closeOwnJoinRequest(client, tripId, user.id);
  } else {
    const result = await respondLegacyInvitation(client, res, "accept", tripId, user.id, user.id, review);
    if (!result) return;
    if (result.duplicate) { res.status(200).json(answer); return; }
  }

  // Keep both side effects off the response path, but include them in a drain.
  const chatSync = syncTripChatMembers(tripId, client).catch((e) => req.log?.error({ err: e }, "syncTripChatMembers failed"));
  void apiShutdown.track(chatSync);
  // Notify the trip owner their invite was accepted (#129).
  void apiShutdown.track((async () => {
    try {
      const sc2 = getServiceClient();
      if (!sc2) return;
      const { data: tripRow } = await sc2.from("trips").select("title, owner_id").eq("id", tripId).maybeSingle();
      if (tripRow?.owner_id !== host || isTripOwner(tripRow as { owner_id: string }, { userId: user.id })) return; // skip if caller IS owner
      const [{ data: ownerRow }, { data: acceptorRow }] = await Promise.all([
        sc2.from("profiles").select("expo_push_token").eq("id", (tripRow as any).owner_id).maybeSingle(),
        sc2.from("profiles").select("display_name, handle").eq("id", user.id).maybeSingle(),
      ]);
      const acceptorNameAllowed = await nameVisibleFor(sc2, user.id);
      const acceptorName = truncateDisplayName(acceptorNameAllowed
        ? ((acceptorRow as any)?.display_name ?? ((acceptorRow as any)?.handle ? `@${(acceptorRow as any).handle}` : "Someone"))
        : ((acceptorRow as any)?.handle ? `@${(acceptorRow as any).handle}` : "Someone"));
      await sendTripPush(sc2, { userId: (tripRow as any).owner_id as string, tokens: [(ownerRow as any)?.expo_push_token] }, {
        title: (tripRow as any).title ?? "Your trip",
        body: `${acceptorName} joined your trip!`,
        data: { type: "trip_invite_accepted", tripId },
      });
    } catch { /* best-effort */ }
  })());

  res.status(200).json(answer);
});

/* ===========================================================================
 * POST /trips/:tripId/decline-invite  — invitee declines their trip invitation
 * ===========================================================================
 */
router.post("/trips/:tripId/decline-invite", async (req, res) => {
  // requireUser (lib/http.ts) is the ONLY place the ban/suspend gate is applied,
  // and there is no session revocation on ban — profiles.account_status is the
  // whole mechanism. Hand-rolling auth.getUser() here skipped it, so a banned
  // user kept full write access to this route.
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) { res.status(400).json({ error: "invalid_payload", message: "Invalid trip id" }); return; }

  // `error` bound for accept-invite's reason (§79).
  const { data: membership, error: membershipErr } = await client.from("trip_members").select("role, status, created_at").eq("trip_id", tripId).eq("user_id", user.id).maybeSingle();
  if (membershipErr) { req.log.error({ err: membershipErr }, "decline invite: invitation unreadable"); sendError(res, "degraded_unavailable", "We could not read your invitation right now. Please try again shortly."); return; }
  const answer = { status: "declined", tripId };
  if ((!membership || !isPendingTripInvite(membership)) &&
      await replayInvitation(req,res,client,tripId,user.id,user.id,"decline",answer)) return;
  if (!membership || (membership.role === "invited" && !isPendingTripInvite(membership))) { res.status(404).json({ error: "not_found", message: "No invitation found for this trip" }); return; }
  if ((membership as any).role !== "invited") { res.status(400).json({ error: "invalid_payload", message: "Cannot decline — you are already a member" }); return; }

  // Trip Kernel path (DECLINE_INVITE, contract v2): requires the actor's own
  // 'invited' row; deletes it as legacy does and records trip.participant_declined.
  const host = await declineHost(client, res, tripId);
  if (!host) return;
  const review = reviewedInvitation(req,res,tripId,user.id,membership,host);
  if (!review) return;
  const kernelDecline = await tripKernel();
  if (kernelDecline) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelDecline, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "DECLINE_INVITE",
      payload: { invitation: review.invitation },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    if (Number.isSafeInteger(r.version) && r.version > 0) setTripVersionHeader(res, r.version);
    if (r.duplicate) { res.status(200).json(answer); return; }
  } else {
    const result = await respondLegacyInvitation(client, res, "decline", tripId, user.id, user.id, review);
    if (!result) return;
    if (result.duplicate) { res.status(200).json(answer); return; }
  }

  // Fire-and-forget: notify trip owner that their invitation was declined.
  (async () => {
    try {
      const sc2 = getServiceClient();
      if (!sc2) return;
      const [{ data: tripRow }, { data: declinerRow }] = await Promise.all([
        sc2.from("trips").select("title, owner_id").eq("id", tripId).maybeSingle(),
        sc2.from("profiles").select("display_name, handle").eq("id", user.id).maybeSingle(),
      ]);
      const ownerId = (tripRow as any)?.owner_id as string | undefined;
      if (ownerId !== host || ownerId === user.id) return;
      const { data: ownerRow } = await sc2.from("profiles").select("expo_push_token").eq("id", ownerId).maybeSingle();
      const declinerNameAllowed = await nameVisibleFor(sc2, user.id); const across = await identityWithheldAcrossBlocks(sc2, ownerId, [user.id]); // across a block the owner hears that someone declined, not who
      const declinerName = across.withhold(user.id) ? "Someone" : truncateDisplayName(declinerNameAllowed
        ? ((declinerRow as any)?.display_name ?? ((declinerRow as any)?.handle ? `@${(declinerRow as any).handle}` : "Someone"))
        : ((declinerRow as any)?.handle ? `@${(declinerRow as any).handle}` : "Someone"));
      await sendTripPush(sc2, { userId: ownerId, tokens: [(ownerRow as any)?.expo_push_token] }, {
        title: "Invite declined",
        body:  `${declinerName} declined your invitation to ${(tripRow as any)?.title ?? "your trip"}`,
        data:  { type: "trip_invite_declined", tripId },
      });
    } catch { /* best-effort */ }
  })();

  res.status(200).json(answer);
});

/* ===========================================================================
 * GET /me/plan-editable-trips  — trips where caller has plan-edit permission
 * ===========================================================================
 * Returns only trips where the calling user can add/edit plan items.
 * Respects plan_edit_permission: owner_only | all_members | specific_members.
 */
router.get("/me/plan-editable-trips", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Get all trip memberships for this user (any accepted role — owner, member,
  // co_host, viewer). Must match the RLS trips_select policy and countUserTrips'
  // "not invited" definition, or accepted members with a co_host/viewer role
  // silently vanish from this picker even though they see the trip everywhere else.
  const { data: memberRows, error: memErr } = await sc
    .from("trip_members")
    .select("trip_id, role, permissions")
    .eq("user_id", user.id)
    .neq("role", "invited").eq("status", "accepted");

  if (memErr) { sendError(res, "db_error", memErr.message); return; }
  if (!memberRows || memberRows.length === 0) { res.json({ trips: [] }); return; }

  const tripIds = await tripIdsThatStand(sc, memberRows);

  // Fetch trip details including plan_edit_permission
  const { data: trips, error: tripsErr } = await readByIds(tripIds, (part) => sc
    .from("trips")
    .select("id, title, destination_city, destination_country, start_date, end_date, cover_url, cover_media_type, owner_id, plan_edit_permission, trip_type, timezone, trip_notes, show_on_profile, show_in_discovery, allow_friend_suggestions, allow_trip_crew_invites, allow_join_requests, show_exact_dates, show_destination_city, delayed_posting_default, precise_location_visible, destination_lat, destination_lng, destination_place_id")
    .in("id", part));

  if (tripsErr) { sendError(res, "db_error", tripsErr.message); return; }
  if (!trips || trips.length === 0) { res.json({ trips: [] }); return; }

  // Collect plan_editors for trips with specific_members permission
  const specificIds = trips
    .filter((t: any) => t.plan_edit_permission === "specific_members")
    .map((t: any) => t.id as string);

  const editorMap: Record<string, string[]> = {};
  if (specificIds.length > 0) {
    // An unread editor list dropped every specific_members trip from the
    // picker without a word (census-trips §79): refuse instead.
    const { data: editorRows, error: editorErr } = await readByIds(specificIds, (part) => sc.from("plan_editors").select("trip_id, user_id").in("trip_id", part));
    if (editorErr) { req.log.error({ err: editorErr }, "me/plan-editable-trips: plan_editors unreadable"); sendError(res, "degraded_unavailable", "We could not check which trips you can edit right now. Please try again shortly."); return; }
    for (const e of editorRows ?? []) {
      const eid = (e as any).trip_id as string;
      if (!editorMap[eid]) editorMap[eid] = [];
      editorMap[eid].push((e as any).user_id as string);
    }
  }

  // §6.2's plan-edit rule, decided by the policy module (TR102), not spelled here.
  const editable = (trips as any[]).filter((trip) => planEditPermits(trip, user.id, editorMap[trip.id] ?? []));

  res.json({
    trips: editable.map((t: any) => ({
      id:                 t.id,
      title:              t.title,
      destinationCity:    t.destination_city,
      destinationCountry: t.destination_country ?? null,
      startDate:          t.start_date ?? null,
      endDate:            t.end_date ?? null,
      coverUrl:           t.cover_url ?? null,
      coverMediaType:     t.cover_media_type ?? null,
    })),
  });
});

// ── Zod schemas for plan items ────────────────────────────────────────────────

const UUID = /^[0-9a-f-]{36}$/i;

const CATEGORIES = ["accommodation","activity","dining","transport","free_time","meeting_point","other"] as const;
const STATUSES   = ["confirmed","tentative","done","cancelled"] as const;
const SOURCE_TYPES = ["manual","place","meetup"] as const;

const CreatePlanItemSchema = z.object({
  title:             z.string().min(1).max(200),
  category:          z.enum(CATEGORIES).default("activity"),
  status:            z.enum(STATUSES).default("tentative"),
  sourceType:        z.enum(SOURCE_TYPES).default("manual"),
  sourceId:          z.string().optional(),
  dayDate:           z.string().optional(),
  startsAt:          z.string().optional(),
  endsAt:            z.string().optional(),
  locationName:      z.string().max(300).optional(),
  lat:               z.number().nullable().optional(),
  lng:               z.number().nullable().optional(),
  locationIsPrivate: z.boolean().default(false),
  notes:             z.string().max(1000).optional(),
  sortOrder:         z.number().int().default(0),
  lockType:          z.enum(["fixed", "flexible", "optional"]).default("flexible"),
  // §6.3's six scopes (2770). OPTIONAL, with no default here on purpose: when
  // the caller names none, the write below omits the column entirely and the
  // row lands on 2770's own default — which is also what the kernel's
  // `coalesce(v_payload->>'privacy_scope', 'crew')` does. A default in this
  // schema would make every create name a column a pre-2770 database does not
  // have, turning a new optional field into a hard dependency on a migration.
  privacyScope:      z.enum(TRIP_PLAN_PRIVACY_SCOPES).optional(), selectedMemberIds: z.array(z.string().regex(UUID)).max(PLAN_ITEM_AUDIENCE_MAX).optional(), // census-trips §96 (OD-1012-PRIV-5): the people the AUTHOR selects for a `selected_participants` plan
});

const UpdatePlanItemSchema = z.object({
  title:             z.string().min(1).max(200).optional(),
  category:          z.enum([...CATEGORIES, "layover"]).optional(), // "layover" only as its traveller's form sends it back (leaveOutLayoverFields)
  status:            z.enum(STATUSES).optional(),
  dayDate:           z.string().nullable().optional(),
  startsAt:          z.string().nullable().optional(),
  endsAt:            z.string().nullable().optional(), readIn: z.string().max(100).nullable().optional(), // readIn: PlanTimePatch in server/trips/planItemTimes.ts
  locationName:      z.string().max(300).nullable().optional(),
  lat:               z.number().nullable().optional(),
  lng:               z.number().nullable().optional(),
  locationIsPrivate: z.boolean().optional(),
  notes:             z.string().max(1000).nullable().optional(),
  sortOrder:         z.number().int().optional(),
  lockType:          z.enum(["fixed", "flexible", "optional"]).optional(),
  /**
   * §6.3's six scopes (2770). There is deliberately NO `visibility` key beside
   * it: 2770 ties the two by CHECK and 2772 makes UPDATE_PLAN refuse a direct
   * `visibility` patch, so the only coherent thing a caller can send is the
   * scope. `visibility` is derived from it below.
   */
  privacyScope:      z.enum(TRIP_PLAN_PRIVACY_SCOPES).optional(), selectedMemberIds: z.array(z.string().regex(UUID)).max(PLAN_ITEM_AUDIENCE_MAX).optional(), // census-trips §96: replaces a `selected_participants` plan's selection; its AUTHOR only
  /** The item's `updatedAt` as the caller last saw it: a change made since then refuses this one. Omit it to write whatever was changed before. Not looked at when only the chosen people change. */
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
});

const ReorderSchema = z.object({
  sortOrder: z.number().int(),
});

// Optimize Today (§11) accepts a whole-day ordering, not one item at a time.
const ReorderBatchSchema = z.object({
  orderedItemIds: z.array(z.string().regex(UUID)).min(1).max(200),
  timeline: z.boolean().optional(),
});
// ── Conflict detection helper ─────────────────────────────────────────────────

export function computeWarnings(
  items: any[],
  tripStartDate: string | null | undefined,
  tripEndDate: string | null | undefined,
  cancelledSourceIds: Set<string> = new Set(), layovers: ReadonlyMap<string, boolean> = new Map(), // of layoversAmong, asked of the rows as stored
): Map<string, string[]> {
  const warnMap = new Map<string, string[]>();
  for (const item of items) warnMap.set(item.id, []);

  // 1. Duplicate source_id across active items
  const sourceCount = new Map<string, number>();
  for (const item of items) {
    if (item.source_id) sourceCount.set(sentCopyId(item.source_id), (sourceCount.get(sentCopyId(item.source_id)) ?? 0) + 1);
  }
  for (const item of items) {
    if (item.source_id && (sourceCount.get(sentCopyId(item.source_id)) ?? 0) > 1) {
      warnMap.get(item.id)!.push("duplicate");
    }
  }

  // 2. Time overlap: items on same day, or running into it from an earlier one, with truly overlapping time windows (not just start proximity)
  const placed: Array<{ item: any; from: string; to: string }> = [];
  for (const item of items) {
    const day = item.plan_time?.day ?? item.day_date; if (day && item.starts_at && comparesAsStored(item)) { // the day it is shown on; no overlap is claimed from an hour nobody can place
      placed.push({ item, from: day, to: daysInTheWay(item, day).at(-1)! });
    }
  }
  // Each two are compared once, however many days they share: many long plans would take minutes otherwise.
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const { item: a, from, to } = placed[i], b = placed[j].item;
      // No day in common. A layover of the reader's is compared on every day: it can last past midnight.
      if ((to < placed[j].from || placed[j].to < from) && !layovers.get(a.id) && !layovers.get(b.id)) continue;
      const spans = comparable(a, b); if (!spans) continue; // a written hour and an instant whose moments are not both known
      const [{ start: aStart }, { start: bStart }] = spans;
      // Default 1-hour duration when ends_at is absent, or only a date
      const aEnd = spans[0].end ?? aStart + 3_600_000;
      const bEnd = spans[1].end ?? bStart + 3_600_000;
      if (aStart < bEnd && bStart < aEnd && overlapCounts(layovers, { id: a.id, ...spans[0] }, { id: b.id, ...spans[1] })) {
        if (!warnMap.get(a.id)!.includes("time_overlap")) warnMap.get(a.id)!.push("time_overlap");
        if (!warnMap.get(b.id)!.includes("time_overlap")) warnMap.get(b.id)!.push("time_overlap");
      }
    }
  }

  // 3. Outside trip dates
  if (tripStartDate && tripEndDate) {
    const start = new Date(tripStartDate + "T00:00:00Z").getTime();
    const end   = new Date(tripEndDate   + "T23:59:59Z").getTime();
    for (const item of items) {
      const days = (item.location_withheld && item.plan_time?.day ? [item.plan_time.day as string] : possibleDays(item)).map((day) => new Date(day + "T00:00:00Z").getTime()); // as the plan shows it: the stored day of a booking can be another one
      if (days.length > 0) {
        if (days.every((ms) => ms < start || ms > end)) warnMap.get(item.id)!.push("outside_trip_dates");
      }
    }
  }

  // 4. Unmapped location: has a location name but no coordinates (can't appear on map).
  //    An item with NO location info at all (no name, no coordinates) is not warned —
  //    the user simply hasn't set a location for it, which isn't a data problem.
  //    This is a distinct code from the old single "missing_location" warning: that
  //    warning previously fired whenever coordinates were absent regardless of whether
  //    a location name was known, producing a "No location" badge on items that clearly
  //    display a location name — a direct self-contradiction in the UI.
  for (const item of items) {
    const hasCoords = item.lat != null && item.lng != null;
    if (item.location_name && !hasCoords) {
      warnMap.get(item.id)!.push("unmapped_location");
    }
  }

  // 5. Cancelled source: the meetup or the event of an item was called off
  for (const item of items) {
    if ((item.source_type === "meetup" || item.source_type === "event") && item.source_id && cancelledSourceIds.has(item.source_id)) {
      warnMap.get(item.id)!.push("cancelled_source");
    }
  }

  return warnMap;
}

// ── GET /trips/:tripId/plan ───────────────────────────────────────────────────

router.get("/trips/:tripId/plan", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId } = req.params;
  if (!UUID.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const member = await isAcceptedTripMember(client, tripId, user.id);
  if (!member) { sendError(res, "not_member", "You must be an accepted trip member to view the plan"); return; }

  // Fetch trip metadata (dates + plan permission).
  //
  // `error` is bound because it decides whether the WARNINGS below are a
  // measurement or an assumption. computeWarnings() treats a null start/end as
  // "this trip has no dates", so an unreadable `trips` row used to produce a
  // plan with no `outside_trip_dates` warning on any item — indistinguishable
  // from a plan whose items are all inside the trip. A failed read is not a
  // clean plan; refuse and let the client retry.
  const { data: trip, error: tripErr } = await client
    .from("trips")
    .select("start_date,end_date,owner_id,plan_edit_permission")
    .eq("id", tripId)
    .maybeSingle();
  if (tripErr) {
    req.log.error({ err: tripErr }, "get trip plan: trip metadata unreadable");
    sendError(res, "degraded_unavailable", "We could not read this trip's dates right now, so the plan cannot be checked against them. Please try again shortly.");
    return;
  }
  const tripStartDate = (trip as any)?.start_date ?? null;
  const tripEndDate   = (trip as any)?.end_date   ?? null;

  // Resolve caller's edit permission for this trip
  const editAllowed = await canEditPlan(client, tripId, user.id);
  const canEdit = editAllowed === true;

  // perf-trim: explicit column list replaces SELECT * — only columns consumed by toCamel()
  // are fetched; removed_at is a filter (WHERE), not needed in the result set.
  //
  // The select lives in plan.ts beside the column constants rather than here:
  // this file IMPORTS them, and check:write-path-columns cannot resolve an
  // imported identifier, so a `.select()` written here is a blind spot the
  // live column check silently skips. See readPlanItemsInOrder's header.
  const { data, error } = await readPlanItemsInOrder(client, tripId, () => {
    req.log.warn({ tripId }, "trip plan: privacy_scope absent — 2770_trip_plans_spec_columns.sql is not applied to this database; serving the plan without §6.3 scopes");
  });

  if (error) { req.log.error({ err: error }, "get trip plan"); sendError(res, "db_error", error.message); return; }

  // Cast to any[] — explicit SELECT string causes Supabase TS to infer GenericStringError
  // for narrowed column sets; the DB-side trim is still in effect at runtime.
  // census-trips §81: another member's private place is listed as a slot, not a place.
  const access = await planItemAccessFor(getServiceClient() ?? client, tripId, user.id); const rows = withholdDecidedPlanItems((data as any[]) ?? [], access); if (!rows) { sendError(res, "degraded_unavailable", GEMS_OF_PLAN_UNREAD); return; } // not "Private plan": it may be their own place

  // Fetch cancelled meetup IDs for cancelled_source advisory warning
  const meetupSourceIds = rows
    .filter((i) => i.source_type === "meetup" && i.source_id)
    .map((i) => i.source_id as string);
  const cancelledMeetupIds = new Set<string>();
  if (meetupSourceIds.length > 0) {
    const { data: meetups, error: meetupsErr } = await client
      .from("meetups")
      .select("id, status")
      .in("id", meetupSourceIds);
    // Same reasoning as the trip read above, one step further: an unreadable
    // `meetups` read left this set EMPTY, and an empty set is exactly what "no
    // source meetup was cancelled" looks like. The plan then rendered an item
    // whose meetup had been cancelled as an ordinary, warning-free item.
    if (meetupsErr) {
      req.log.error({ err: meetupsErr }, "get trip plan: source meetups unreadable");
      sendError(res, "degraded_unavailable", "We could not check whether the events behind this plan are still on. Please try again shortly.");
      return;
    }
    for (const m of (meetups ?? [])) {
      if ((m as any).status === "cancelled") cancelledMeetupIds.add(m.id);
    }
  }
  const events = await eventsBehindPlan(getServiceClient() ?? client, rows, user.id); /* null: unread. A plan is shown without its events (its hours are too), and says that it is not complete */
  const warnMap = computeWarnings(rows, tripStartDate, tripEndDate, new Set([...cancelledMeetupIds, ...(events?.calledOff ?? [])]), layoversAmong((data as any[]) ?? [], user.id)); const may = await mayChangeOthersPlans(getServiceClient() ?? client, tripId, user.id, (data as any[]) ?? []); // beside somebody else's private plan alone

  res.json({
    items: rows.map((row) => ({ ...toCamel(row, { warnings: warnMap.get(row.id) ?? [] }), ...movedSign(events, row.id), ...may(row.id) })),
    canEdit, ...(!events || unreadPlanSources(access, (data as any[]) ?? []).length ? { incomplete: true } : {}), /* as in planPatchAnswer */ ...(canEdit ? { tripZones: await readTripZones(getServiceClient() ?? client, tripId) } : {}), // by which the edit form says in which zone a new hour is read; null: could not be read
  });
});

// ── GET /trips/:tripId/plan/map — only items with safe public coordinates ──────

router.get("/trips/:tripId/plan/map", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId } = req.params;
  if (!UUID.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const member = await isAcceptedTripMember(client, tripId, user.id);
  if (!member) { sendError(res, "not_member", "You must be an accepted trip member to view the map"); return; }

  const { data, error } = await client
    .from("trip_plan_items")
    .select("*")
    .eq("trip_id", tripId)
    .is("removed_at", null)
    .order("sort_order", { ascending: true });

  if (error) { req.log.error({ err: error }, "get trip plan map"); sendError(res, "db_error", error.message); return; } const gemItems = (data ?? []).some(mayCopyGem) ? await closedGemPlanItems(getServiceClient() ?? client, tripId, user.id) : null; if (gemItems?.unread) { sendError(res, "degraded_unavailable", GEMS_OF_PLAN_UNREAD); return; } // "My circle" gems, for the submitter's circle only

  // Only items with safe PUBLIC coordinates: this shared map shows no private place to anyone, its creator included (that is the map projection's privateAnchors layer, which applies grants).
  const mapItems = (await withPlanTimes(getServiceClient() ?? client, tripId, data ?? [])) // census-trips §81: `=== false`, so an UNSET privacy (null) is private here, not public
    .filter((row) => row.location_is_private === false && !gemItems?.closed?.has(row.id) && planScopeAdmitsCrew(row) && row.lat != null && row.lng != null) // §90 (TR116): and only a plan whose §6.3 scope is the crew's
    .map((row) => toCamel(row, {}));

  res.json({ items: mapItems });
});

// ── POST /trips/:tripId/plan/items ────────────────────────────────────────────

router.post("/trips/:tripId/plan/items", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId } = req.params;
  if (!UUID.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const permitted = await canEditPlan(client, tripId, user.id);
  if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
  if (!permitted) { sendError(res, "forbidden", "You do not have permission to add plan items on this trip"); return; } if (await refuseTripActionIfRestricted(res, getServiceClient() ?? client, tripId, user.id, "change_shared_plan")) return; // census-trips §84 / TRV2-08 (lane C reading)

  const parsed = CreatePlanItemSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const b = parsed.data; const audienceSc = getServiceClient() ?? client; const scopeGate = await selectedScopeGate(audienceSc, b.privacyScope, b.selectedMemberIds, user.id, true, () => readAcceptedTripMembers(audienceSc, tripId), (store) => privacyScopeRefusal(b.privacyScope, store)); if (!scopeGate.ok) { res.status(scopeGate.status).json(scopeGate.body); return; } // census-trips §90/§96 (TR116, OD-1012-PRIV-5): selected_participants is stored WITH its author's selection, or refused

  // Duplicate guard for sourced items
  if (b.sourceId) { const gemItem = await asGemPlanItem(audienceSc, user.id, tripId, b); if (gemItem === "unread") { sendError(res, "degraded_unavailable", "We could not check this place right now. Please try again shortly."); return; } Object.assign(b, gemItem); // a gem that is not public, sent as a place, is stored as the gem's item
    // The 409 below is the only duplicate protection on the legacy
    // (kernel-off) path, whose INSERT runs unconditionally. An unreadable
    // trip_plan_items resolves as `{ data: null }` — the same shape as "no
    // duplicate" — so ignoring `error` turns a retry into a second copy of the
    // same sourced item in the itinerary. Refuse; the add is safe to retry.
    // Lead ruling D-65 (census-trips §87.3): only an item this caller may see is a duplicate — another member's
    // PRIVATE sourced item is theirs alone, and a 409 naming it would say where they privately plan to be.
    const { item: dup, error: dupErr } = await findVisibleSourcedPlanItem(client, tripId, user.id, b.sourceType, b.sourceId);
    if (dupErr) {
      req.log.error({ err: dupErr, tripId, sourceType: b.sourceType, sourceId: b.sourceId }, "plan item: duplicate check unavailable");
      sendError(res, "degraded_unavailable", "We could not check the plan for duplicates right now. Please try again shortly.");
      return;
    }
    if (dup) { res.status(409).json({ error: "duplicate", message: "This item is already in the plan" }); return; }
  }

  // §6.3 (2770, census-trips TR116). `visibility` is DERIVED, never asked for:
  // 2770's CHECK makes a scope and a disagreeing visibility impossible, so a
  // caller who named both could only be refused by the database. When no scope
  // is named the column is omitted and the row lands on 2770's default
  // (`crew`), which derives the same `members` this route has always written —
  // so a client that has not been updated sees no change at all.
  const scope: TripPlanPrivacyScope | null = b.privacyScope ?? null; const time = await planTimesForCreate(audienceSc, tripId, b); if (!time.ok) { sendError(res, time.code, time.message); return; } Object.assign(b, time.patch);
  const derivedVisibility = scope === null ? "members" : visibilityForPrivacyScope(scope);

  // Trip Kernel path (§4.1 ADD_PLAN). Authorization above is unchanged; the
  // kernel writes the row, the event, the outbox row and the receipt in one
  // transaction and bumps trips.version. Off => the direct insert below.
  const kernel = await tripKernel();
  if (kernel) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,   // always from token
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "ADD_PLAN",
      payload: {
        title:               b.title,
        category:            b.category,
        status:              b.status,
        source_type:         b.sourceType,
        source_id:           b.sourceId ?? null,
        day_date:            b.dayDate ?? null,
        starts_at:           b.startsAt ?? null,
        ends_at:             b.endsAt ?? null,
        location_name:       b.locationName ?? null,
        lat:                 b.lat ?? null,
        lng:                 b.lng ?? null,
        location_is_private: b.locationIsPrivate ?? false,
        notes:               b.notes ?? null,
        sort_order:          b.sortOrder,
        lock_type:           b.lockType,
        // Both keys, on purpose. A kernel carrying 2772 DERIVES `visibility`
        // from `privacy_scope` and ignores the key sent here; a kernel that
        // stops at 2590 has no `privacy_scope` branch and reads `visibility`.
        // Sending the derived pair means the same command produces the same
        // row on either, instead of silently widening a `private` plan to
        // `members` on the older one.
        ...(scope === null ? {} : { privacy_scope: scope }),
        visibility:          derivedVisibility,
      },
    });
    if (!r.ok) { if (b.sourceType && b.sourceId && await addedMeanwhile(client, r.code, tripId, user.id, b.sourceType, b.sourceId)) { res.status(409).json({ error: "duplicate", message: "This item is already in the plan" }); return; } sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    const made = r.result as Record<string, any>, people = await saveChosenPeople(audienceSc, { itemId: String(made?.id ?? ""), authorId: user.id, memberIds: scopeGate.memberIds, key: env.idempotencyKey, again: r.duplicate }, made, req.log); if (people.failed) { res.status(503).json(people.failed); return; } const stored = people.newer ? (await readPlanItemAudience(audienceSc, made.id)) ?? [] : scopeGate.memberIds; /* they have chosen anew since */ res.status(201).json({ ...toCamel(await withPlanTime(audienceSc, tripId, made)), ...(stored ? { selectedMemberIds: stored } : {}) }); // §96: a failed selection leaves the plan its author's alone
    return;
  }

  // trip-kernel:legacy-path — flag-off twin of the plan-item command above.
  const { data: item, error } = await client
    .from("trip_plan_items")
    .insert({
      trip_id:             tripId,
      creator_id:          user.id,   // always from token
      title:               b.title,
      category:            b.category,
      status:              b.status,
      source_type:         b.sourceType,
      source_id:           b.sourceId ?? null,
      day_date:            b.dayDate ?? null,
      starts_at:           b.startsAt ?? null,
      ends_at:             b.endsAt ?? null,
      location_name:       b.locationName ?? null,
      lat:                 b.lat ?? null,
      lng:                 b.lng ?? null,
      location_is_private: b.locationIsPrivate ?? false,
      notes:               b.notes ?? null,
      sort_order:          b.sortOrder,
      lock_type:           b.lockType,
      ...(scope === null ? {} : { privacy_scope: scope }),
      visibility:          derivedVisibility,
    })
    .select("*")
    .single();

  if (error) {
    // A named scope on a database without 2770 is the one new failure this
    // field can cause, and it must not read as a generic write fault: the
    // request is well-formed and will succeed once the migration is applied,
    // so it is retryable and the operator is told which file provides the
    // column. Every other error keeps the shape it had.
    if (scope !== null && isMissingColumnError(error)) {
      req.log.error({ err: error, tripId, privacyScope: scope }, "plan item: privacy_scope absent — 2770_trip_plans_spec_columns.sql is not applied to this database");
      sendError(res, "degraded_unavailable", "Plan privacy scopes are not available on this deployment yet. Please try again shortly.");
      return;
    }
    if (b.sourceType && b.sourceId && await addedMeanwhile(client, error.code, tripId, user.id, b.sourceType, b.sourceId)) { res.status(409).json({ error: "duplicate", message: "This item is already in the plan" }); return; } req.log.error({ err: error }, "create plan item");
    sendError(res, "db_error", error.message);
    return;
  }

  const audienceFailed = await writeCreatedAudience(audienceSc, item, user.id, scopeGate.memberIds, req.log); if (audienceFailed) { res.status(503).json(audienceFailed); return; } res.status(201).json({ ...toCamel(await withPlanTime(audienceSc, tripId, item)), ...(scopeGate.memberIds ? { selectedMemberIds: scopeGate.memberIds } : {}) }); // §96
});

/** census-trips §81.3: drop every grant on a plan item that stopped being private or was removed. Logged, never fatal: the read-time rule already denies such a grant. */
async function clearGrantsOnItem(tripId: string, itemId: string, req: any): Promise<void> {
  const sc = getServiceClient();
  if (!sc || !(await clearAnchorGrantsForItem(sc, itemId))) req.log?.warn?.({ tripId, itemId }, "private-anchor grants not cleared for this item; the read-time rule still denies them");
}

// ── PATCH /trips/:tripId/plan/items/:itemId ───────────────────────────────────

router.patch("/trips/:tripId/plan/items/:itemId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId, itemId } = req.params;
  if (!UUID.test(tripId) || !UUID.test(itemId)) { sendError(res, "invalid_payload", "Invalid ID"); return; }

  const parsed = UpdatePlanItemSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const patch = parsed.data; const audienceSc = getServiceClient() ?? client; // census-trips §90/§96: the scope and the selection are decided once the item's author is known (decidePlanPatchScope)

  // Check trip-level plan edit permission first
  const permitted = await canEditPlan(client, tripId, user.id);
  if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
  if (!permitted) { sendError(res, "forbidden", "You do not have permission to edit plan items on this trip"); return; } if (await refuseTripActionIfRestricted(res, getServiceClient() ?? client, tripId, user.id, "change_shared_plan")) return; // census-trips §84 / TRV2-08 (lane C reading)

  const auth = await canEditPlanItem(client, tripId, itemId, user.id);
  if (!auth.permitted && auth.code !== "forbidden") { sendError(res, auth.code, auth.message); return; } if (await refusePrivateItemChange(res, audienceSc, { tripId, itemId, userId: user.id }, columnsAskedBy(patch))) return; if (!auth.permitted) { sendError(res, auth.code, auth.message); return; } const scopeDecision = await decidePlanPatchScope(audienceSc, { tripId, itemId, actorId: user.id, creatorId: auth.creatorId, privacyScope: patch.privacyScope, selectedMemberIds: patch.selectedMemberIds }, () => readAcceptedTripMembers(audienceSc, tripId)); if (!scopeDecision.ok) { res.status(scopeDecision.status).json(scopeDecision.body); return; } let audienceToWrite = scopeDecision.memberIds; // §96 (OD-1012-PRIV-5): the organizer narrows, never widens, never names people
  // Two requests can arrive in the other order than they were made. The one that names the state it was made on
  // is refused once that state is gone; `expectedUpdatedAtChecked` tells the caller that this was looked at.
  const seenAt = patch.expectedUpdatedAt;
  const checked = seenAt ? { expectedUpdatedAtChecked: true } : {};
  const refuseOvertaken = (what = "This plan was changed after you last saw it.") => { res.status(409).json({ error: "conflict", reason: "TRIP_PLAN_VERSION_CONFLICT", message: `${what} Check it and choose again.` }); };
  const now = Date.now(); // never the time it replaces, or the write before this one would still fit
  const dbPatch: Record<string, any> = { updated_at: new Date(seenAt && Date.parse(seenAt) === now ? now + 1 : now).toISOString() };
  if (patch.title             !== undefined) dbPatch.title               = patch.title;
  if (patch.category          !== undefined) dbPatch.category            = patch.category;
  if (patch.status            !== undefined) dbPatch.status              = patch.status;
  if (patch.dayDate           !== undefined) dbPatch.day_date            = patch.dayDate;
  if (patch.lockType          !== undefined) dbPatch.lock_type           = patch.lockType;
  if (patch.startsAt          !== undefined) dbPatch.starts_at           = patch.startsAt;
  if (patch.endsAt            !== undefined) dbPatch.ends_at             = patch.endsAt;
  if (patch.locationName      !== undefined) dbPatch.location_name       = patch.locationName;
  if (patch.lat               !== undefined) dbPatch.lat                 = patch.lat;
  if (patch.lng               !== undefined) dbPatch.lng                 = patch.lng;
  if (patch.locationIsPrivate !== undefined) dbPatch.location_is_private = patch.locationIsPrivate;
  if (patch.notes             !== undefined) dbPatch.notes               = patch.notes;
  if (patch.sortOrder         !== undefined) dbPatch.sort_order          = patch.sortOrder;
  // §6.3 (2770, census-trips TR116). The scope moves and `visibility` follows
  // it in the same statement — 2770's CHECK refuses the pair apart, and 2772
  // derives it on the kernel path, so writing both here is what makes the
  // flag-off twin land on the row the command would have written.
  // Both keys reach the kernel patch too: a kernel carrying 2772 derives
  // `visibility` and ignores the key; one that stops at 2590 has no
  // `privacy_scope` branch and applies `visibility`. Same command, same row,
  // either way.
  if (patch.privacyScope      !== undefined) {
    dbPatch.privacy_scope = patch.privacyScope;
    dbPatch.visibility    = visibilityForPrivacyScope(patch.privacyScope);
  }

  const kept = await leaveOutWithheldValues(audienceSc, itemId, user.id, patch, dbPatch, () => planItemAccessFor(audienceSc, tripId, user.id)); if (!kept.ok) { sendError(res, "degraded_unavailable", GEMS_OF_PLAN_UNREAD); return; } // an app that saves every field sends back the slot it was shown
  // Somebody else's private plan was refused above, all but its order, and all but finishing one whose creator has left the trip.
  // What locates or names that one stays its creator's (census-trips §81), and the answer the caller gets back is the withheld slot.
  if (Object.keys(dbPatch).length === 1 && audienceToWrite) { const only = await audienceOnlyPatch(audienceSc, itemId, user.id, audienceToWrite); if (!only.ok) { res.status(only.status).json(only.body); return; } const own = await planPatchAnswer(audienceSc, await withPlanTime(audienceSc, tripId, only.row), { isAuthor: true, itemId, tripId, withheld: false, audienceWritten: audienceToWrite, loadAccess: () => planItemAccessFor(audienceSc, tripId, user.id) }); const signs = own.kind === "row" ? await signsOfItem(audienceSc, own.row, user.id) : null; res.json({ ...(own.kind === "row" ? { ...toCamel(own.row, { warnings: signs!.warnings }), ...signs!.sign } : own.body), selectedMemberIds: audienceToWrite }); return; } const privateEdit = await privateItemEditRefusal(audienceSc, tripId, itemId, user.id, Object.keys(dbPatch)); if (privateEdit.refusal) { sendError(res, privateEdit.refusal.code, privateEdit.refusal.message); return; } // §96: a people-only PATCH writes no plan column; the scope keys were decided by decidePlanPatchScope
  const time = await planTimesForChange(client, audienceSc, tripId, itemId, patch); const layover = await leaveOutLayoverFields(res, audienceSc, { tripId, itemId, userId: user.id }, { patch, dbPatch, time }); if (!layover) return; if (!time.ok) { sendError(res, time.code, privateEdit.withheld && time.code === "invalid_payload" ? "This time cannot be saved for this plan." : time.message); return; } delete patch.dayDate; delete patch.startsAt; delete patch.endsAt; delete patch.readIn; delete dbPatch.day_date; delete dbPatch.starts_at; delete dbPatch.ends_at; Object.assign(patch, time.patch); if (patch.dayDate !== undefined) dbPatch.day_date = patch.dayDate; if (patch.startsAt !== undefined) dbPatch.starts_at = patch.startsAt; if (patch.endsAt !== undefined) dbPatch.ends_at = patch.endsAt; /* the time keys that are written, encoded for the kind the row will have; after the refusal above, since an answer about the time tells of the item's source */ const answer = async (row: any) => { const a = await planPatchAnswer(audienceSc, await withPlanTime(audienceSc, tripId, row), { isAuthor: scopeDecision.isAuthor, itemId, tripId, withheld: privateEdit.withheld, audienceWritten: audienceToWrite, loadAccess: () => planItemAccessFor(audienceSc, tripId, user.id) }); if (a.kind === "body") return a.body; const { warnings, sign } = await signsOfItem(audienceSc, a.row, user.id); return { ...toCamel(a.row, { warnings }), ...sign, ...a.extra, ...(await mayChangeOthersPlans(audienceSc, tripId, user.id, [row]))(row.id) }; }; /* §96: decided on the row AFTER the write, for this caller */ const unchanged = kept.row ?? (audienceToWrite ? null : layover.row); if (unchanged && Object.keys(dbPatch).length === 1) { res.json(await answer(unchanged)); return; } if (patch.locationIsPrivate === false) { const scGrants = getServiceClient(); if (!scGrants || !(await clearAnchorGrantsForItem(scGrants, itemId))) { sendError(res, "degraded_unavailable", "We could not stop sharing this private place right now, so it was not made public. Please try again shortly."); return; } } // §81.3: grants go BEFORE the item goes public — a grant left behind would revive if it went private again

  // Trip Kernel path (§3.3: a status change is a command, not a column write).
  // The command type is derived from the patch; the kernel refuses a transition
  // out of `done` / `cancelled` and writes state + event atomically.
  const kernel = await tripKernel();
  if (kernel) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const { updated_at: updatedAt, ...columnPatch } = dbPatch;
    let expectedTripVersion = env.expectedTripVersion; const again = seenAt && req.get(IDEMPOTENCY_KEY_HEADER) ? await editedWithKey(kernel, { tripId, itemId, userId: user.id, key: env.idempotencyKey }) : false; if (again === null) { sendError(res, "degraded_unavailable", "We could not check whether this was saved already, so nothing was saved. Please try again shortly."); return; }
    if (seenAt && !again) { // a repetition of the same request is answered from its receipt: it was overtaken by itself
      // The kernel compares trip versions, and every plan command raises the version. So the version is read BEFORE
      // the item: a change that lands after the item was read makes the kernel refuse.
      const version = await readTripVersion(kernel, tripId);
      const { data: same, error: sameErr } = await kernel.from("trip_plan_items").select("id").eq("id", itemId).eq("updated_at", seenAt).maybeSingle();
      if (version === null || sameErr) { sendError(res, "degraded_unavailable", "We could not check whether this plan was changed in the meantime, so nothing was saved. Please try again shortly."); return; }
      if (!same) { refuseOvertaken(); return; }
      expectedTripVersion ??= version;
    }
    const send = (sameTime?: number) => executeTripCommand(kernel, {
      commandId: randomUUID(), tripId,
      actorUserId: user.id,
      expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      ...(sameTime === undefined ? {
      type: planCommandTypeForPatch(patch),
      payload: { item_id: itemId, patch: columnPatch, updated_at: updatedAt } } : { type: planCommandTypeForPatch({ status: patch.status }), payload: { item_id: itemId, patch: columnPatch, updated_at: updatedAt, expected_plan_version: sameTime } }),
    }); const sameTime = await versionWithSameTime(kernel, itemId, patch); let r = await send(sameTime); if (!r.ok && sameTime !== undefined && r.reason === "TRIP_PLAN_VERSION_CONFLICT") r = await send(); // it was given another time meanwhile, so this one is new
    if (!r.ok && seenAt && r.reason === "TRIP_VERSION_CONFLICT") { refuseOvertaken("This plan, or something else in this trip, was changed at the same moment, so nothing was saved."); return; }
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    // §21.1 opportunity_completed_total — a §13 opportunity's plan, done.
    recordOpportunityCompletion(planCommandTypeForPatch(patch), r.result, tripId, r.duplicate);
    setTripVersionHeader(res, r.version);
    const people = await saveChosenPeople(audienceSc, { itemId, authorId: user.id, memberIds: audienceToWrite, key: env.idempotencyKey, again: r.duplicate }, r.result, req.log); if (people.failed) { res.status(503).json(people.failed); return; } if (people.newer) audienceToWrite = null; /* they have chosen anew since: `answer` names those */ const current = r.duplicate || people.newer ? (await audienceSc.from("trip_plan_items").select("*").eq("id", itemId).maybeSingle()).data : null; res.json({ ...(await answer(current ?? r.result)), ...(r.duplicate ? changedSince(columnPatch, r.result, current, privateEdit.withheld) : checked) }); // §96
    return;
  }

  // §3.3 holds in the flag-off twin too (census-trips TR47, TR48): an arrow
  // out of a terminal state is refused with the kernel path's own reason and
  // shape; a request carrying an Idempotency-Key the audit already holds for
  // this item is answered with the row as it stands, nothing written twice;
  // and the write it does make is audited as `plan_item_updated`. What the
  // twin cannot give is the kernel's receipt and event — that is what the
  // flag is for.
  const refused = planStatusTransitionRefused(auth.status, patch.status);
  if (refused) {
    res.status(409).json({
      error: "invalid_state_transition",
      message: `A ${refused.from} plan item cannot become ${refused.to}`,
      reason: "TRIP_PLAN_INVALID_TRANSITION", from: refused.from, to: refused.to,
    });
    return;
  }
  const legacyEnv = readCommandEnvelope(req);
  if (!legacyEnv.ok) { sendError(res, "invalid_payload", legacyEnv.message); return; }
  const suppliedKey = req.get(IDEMPOTENCY_KEY_HEADER) ? legacyEnv.idempotencyKey : null;
  if (suppliedKey) {
    const seen = await findTripActivityByKey(client, tripId, "plan_item_updated", suppliedKey);
    if (seen && (seen.metadata as any)?.item_id === itemId) {
      const { data: current, error: curErr } = await client.from("trip_plan_items").select("*").eq("id", itemId).maybeSingle();
      if (curErr) { sendError(res, "db_error", curErr.message); return; }
      if (current) { const people = await saveChosenPeople(audienceSc, { itemId, authorId: user.id, memberIds: audienceToWrite, key: suppliedKey, again: true }, current, req.log); if (people.failed) { res.status(503).json(people.failed); return; } if (people.newer) audienceToWrite = null; res.json({ ...(await answer(current)), ...changedSince(dbPatch, dbPatch, current, privateEdit.withheld) }); return; }
    }
  }

  // trip-kernel:legacy-path — flag-off twin of the plan-item command above.
  const write = client
    .from("trip_plan_items")
    .update(dbPatch)
    .eq("id", itemId);
  // The time is compared in the UPDATE itself, so no other change can come between the check and the write.
  const { data: updated, error } = await (seenAt ? write.eq("updated_at", seenAt) : write)
    .select("*")
    .single();

  // PGRST116: the UPDATE matched no row, so nothing was written.
  if (seenAt && (error ? error.code === "PGRST116" : !updated)) { refuseOvertaken(); return; }
  if (error) {
    // Same reasoning as the create path: a named scope on a database without
    // 2770 is retryable and names the file that provides the column, and
    // nothing else changes shape.
    if (patch.privacyScope !== undefined && isMissingColumnError(error)) {
      req.log.error({ err: error, tripId, itemId, privacyScope: patch.privacyScope }, "plan item: privacy_scope absent — 2770_trip_plans_spec_columns.sql is not applied to this database");
      sendError(res, "degraded_unavailable", "Plan privacy scopes are not available on this deployment yet. Please try again shortly.");
      return;
    }
    req.log.error({ err: error }, "update plan item");
    sendError(res, "db_error", error.message);
    return;
  }

  await logTripActivity(client, tripId, user.id, "plan_item_updated", {
    item_id: itemId,
    changed_keys: Object.keys(dbPatch).filter((k) => k !== "updated_at"),
    status_from: auth.status ?? null,
    status_to: patch.status ?? null,
    idempotency_key: suppliedKey,
  });

  const people = suppliedKey ? await saveChosenPeople(audienceSc, { itemId, authorId: user.id, memberIds: audienceToWrite, key: suppliedKey, again: false }, updated, req.log) : { failed: await finishAudienceWrite(audienceSc, itemId, user.id, audienceToWrite, updated, req.log), newer: false }; if (people.failed) { res.status(503).json(people.failed); return; } if (people.newer) audienceToWrite = null; res.json({ ...(await answer((people.newer ? (await audienceSc.from("trip_plan_items").select("*").eq("id", itemId).maybeSingle()).data : null) ?? updated)), ...checked }); // §96
});

// ── PATCH /trips/:tripId/plan/items/:itemId/remove — soft-delete ──────────────

router.patch("/trips/:tripId/plan/items/:itemId/remove", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId, itemId } = req.params;
  if (!UUID.test(tripId) || !UUID.test(itemId)) { sendError(res, "invalid_payload", "Invalid ID"); return; }

  const permitted = await canEditPlan(client, tripId, user.id);
  if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
  if (!permitted) { sendError(res, "forbidden", "You do not have permission to edit plan items on this trip"); return; } if (await refuseTripActionIfRestricted(res, getServiceClient() ?? client, tripId, user.id, "change_shared_plan")) return; // census-trips §84 / TRV2-08 (lane C reading)

  const auth = await canEditPlanItem(client, tripId, itemId, user.id);
  if (!auth.permitted && auth.code !== "forbidden") { sendError(res, auth.code, auth.message); return; } if (await refusePrivateItemChange(res, getServiceClient() ?? client, { tripId, itemId, userId: user.id }, ["removed_at"])) return; if (!auth.permitted) { sendError(res, auth.code, auth.message); return; } if (await refuseTakingOutLayoverRow(res, getServiceClient() ?? client, { tripId, itemId, userId: user.id })) return;

  // Trip Kernel path (REMOVE_PLAN): same soft-delete, as a command.
  const kernel = await tripKernel();
  if (kernel) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "REMOVE_PLAN",
      payload: { item_id: itemId, removed_at: new Date().toISOString() },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    await clearGrantsOnItem(tripId, itemId, req); // §81.3
    res.json({ status: "removed", itemId });
    return;
  }

  // Soft-delete only — source record is NOT deleted
  // trip-kernel:legacy-path — flag-off twin of the plan-item command above.
  const { error } = await client
    .from("trip_plan_items")
    .update({ removed_at: new Date().toISOString() })
    .eq("id", itemId);

  if (error) { req.log.error({ err: error }, "remove plan item"); sendError(res, "db_error", error.message); return; }

  await clearGrantsOnItem(tripId, itemId, req); // §81.3: a removed item takes its grants with it, so nothing revives
  res.json({ status: "removed", itemId });
});

// ── DELETE /trips/:tripId/plan/items/:itemId — REST soft-delete ───────────────

router.delete("/trips/:tripId/plan/items/:itemId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId, itemId } = req.params;
  if (!UUID.test(tripId) || !UUID.test(itemId)) { sendError(res, "invalid_payload", "Invalid ID"); return; }

  const permitted = await canEditPlan(client, tripId, user.id);
  if (permitted === null) { sendError(res, "not_found", "Trip not found"); return; }
  if (!permitted) { sendError(res, "forbidden", "You do not have permission to edit plan items on this trip"); return; } if (await refuseTripActionIfRestricted(res, getServiceClient() ?? client, tripId, user.id, "change_shared_plan")) return; // census-trips §84 / TRV2-08 (lane C reading)

  const auth = await canEditPlanItem(client, tripId, itemId, user.id);
  if (!auth.permitted && auth.code !== "forbidden") { sendError(res, auth.code, auth.message); return; } if (await refusePrivateItemChange(res, getServiceClient() ?? client, { tripId, itemId, userId: user.id }, ["removed_at"])) return; if (!auth.permitted) { sendError(res, auth.code, auth.message); return; } if (await refuseTakingOutLayoverRow(res, getServiceClient() ?? client, { tripId, itemId, userId: user.id })) return;

  // Trip Kernel path (REMOVE_PLAN): the REST spelling of the same command.
  const kernel = await tripKernel();
  if (kernel) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "REMOVE_PLAN",
      payload: { item_id: itemId, removed_at: new Date().toISOString() },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    await clearGrantsOnItem(tripId, itemId, req); // §81.3
    res.status(204).send();
    return;
  }

  // trip-kernel:legacy-path — flag-off twin of the plan-item command above.
  const { error } = await client
    .from("trip_plan_items")
    .update({ removed_at: new Date().toISOString() })
    .eq("id", itemId);

  if (error) { req.log.error({ err: error }, "delete plan item"); sendError(res, "db_error", error.message); return; }

  await clearGrantsOnItem(tripId, itemId, req); // §81.3: a removed item takes its grants with it, so nothing revives
  res.status(204).send();
});

// ── POST /trips/:tripId/plan/items/:itemId/reorder — plan-edit permission ─────

/* ===========================================================================
 * POST /trips/:tripId/members  — owner directly adds a user as a member
 * ===========================================================================
 * Body: { userId: string, role?: "member" | "invited" }
 * Only the trip owner may call this. Idempotent if the user already has the
 * requested role.
 */
router.post("/trips/:tripId/members", async (req, res) => {
  // requireUser (lib/http.ts) is the ONLY place the ban/suspend gate is applied,
  // and there is no session revocation on ban — profiles.account_status is the
  // whole mechanism. Hand-rolling auth.getUser() here skipped it, so a banned
  // user kept full write access to this route.
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) { res.status(400).json({ error: "invalid_payload", message: "Invalid trip id" }); return; }

  const parsedMember = AddMemberSchema.safeParse(req.body ?? {});
  if (!parsedMember.success) {
    const issue = parsedMember.error.issues[0];
    res.status(400).json({ error: "invalid_payload", message: issue?.path[0] === "role" ? "role must be 'member' or 'invited'" : "userId must be a valid UUID" });
    return;
  }
  const { userId, role } = parsedMember.data;
  if (userId === user.id) { res.status(400).json({ error: "invalid_payload", message: "Cannot add yourself" }); return; }

  // `error` bound for the same reason as the first `trips` read in this file:
  // unreadable is not absent, and "Trip not found" is not a thing a failed read
  // may say.
  const { data: trip, error: tripErr } = await client.from("trips").select("owner_id, status, end_date, timezone").eq("id", tripId).maybeSingle();
  if (tripErr) {
    req.log.error({ err: tripErr }, "add member: trip unreadable");
    sendError(res, "degraded_unavailable", "We could not read this trip right now. Please try again shortly.");
    return;
  }
  if (!trip) { res.status(404).json({ error: "not_found", message: "Trip not found" }); return; }
  // §6.1 canInviteParticipant: adding a member IS inviting them. Owner only.
  const add = await canInviteParticipant(client, { userId: user.id }, tripId, { trip: { id: tripId, owner_id: (trip as any).owner_id } });
  if (!add.allowed) { sendTripRefusal(res, "forbidden", add.reason, "Only the trip owner can add members"); return; } if (await refuseIfTrustRestricted(res, getServiceClient() ?? client, user.id, "hosting")) return; // verifier R2 (1867c97df): adding a member makes it a group trip — hosting, solo or not

  // `existing` picks the WRITE, not just the response: SET_PARTICIPANT_ROLE vs
  // ADD_PARTICIPANT for the kernel, UPDATE vs INSERT on the legacy path. An
  // unreadable trip_members resolves as `{ data: null }`, exactly like "not a
  // member", so a failed read turns an intended role CHANGE into an attempted
  // add — the existing row keeps its old role (a silently un-applied
  // demotion/promotion) while the caller is told "added". Refuse instead.
  const { data: existing, error: existingErr } = await client.from("trip_members").select("role, status, created_at, permissions_version, permissions").eq("trip_id", tripId).eq("user_id", userId).maybeSingle();
  if (existingErr) {
    req.log.error({ err: existingErr, tripId, userId }, "trip member add: membership check unavailable");
    sendError(res, "degraded_unavailable", "We could not check this trip's members right now. Please try again shortly.");
    return;
  }
  if (tripHasEnded(trip)) { res.status(410).json({error:"gone",message:"This trip has ended"}); return; }
  const blocked = await readBlockExclusions(client,user.id,{among:[userId]});
  if (!blocked.ok) { sendExclusionsUnavailable(req,res,blocked,"trips/add-member"); return; }
  if (isExcluded(blocked,userId)) { sendError(res,"forbidden","Cannot add this traveler."); return; }
  if (existing && role === "invited" && mayInviteAgain(existing)) {
    if (!await canSendTripInviteNow(client,res,user.id,userId)) return;
    if (await inviteAgain(req,res,client,await tripKernel(),tripId,user.id,userId,existing)) {
      res.status(201).json({status:"added",tripId,userId,role});
    }
    return;
  }
  if (existing?.status === "invited" && role !== "invited") {
    res.status(409).json({error:"acceptance_required",message:"The traveler must accept their invitation."}); return;
  }
  if (existing && (mayInviteAgain(existing) || (!isAcceptedStatus(existing) && !isPendingTripInvite(existing)))) {
    res.status(409).json({error:"membership_inactive",message:"This membership is no longer active."}); return;
  }
  if (existing && existing.role === role) { res.status(200).json({ status: "already_member", role, idempotent: true }); return; }

  // A direct addition or invitation must respect the same decline as /invite.
  if (!await canSendTripInviteNow(client, res, user.id, userId)) return;

  // Trip Kernel path (SET_PARTICIPANT_ROLE when a row exists, ADD_PARTICIPANT
  // when it does not; contract v2). The owner check above is the
  // authorization; the kernel re-checks owner and refuses touching the
  // owner's own row. Off => the direct update / insert below.
  const kernelMember = await tripKernel();
  let kernelMembered = false;
  if (kernelMember) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelMember, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: existing ? "SET_PARTICIPANT_ROLE" : "ADD_PARTICIPANT",
      payload: { user_id: userId, role },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    kernelMembered = true;
  }

  if (existing) {
    if (!kernelMembered && !await giveRoleUnderLock(req, res, client, tripId, user.id, userId, role, existing)) { if (res.headersSent) return;
      // trip-kernel:legacy-path — the flag-off twin of SET_PARTICIPANT_ROLE above, on a database without 4473.
      const query = client.from("trip_members").update({ role }).eq("trip_id", tripId).eq("user_id", userId);
      const { data, error } = existing.created_at
        ? await query.eq("created_at",existing.created_at).eq("status",existing.status).select("user_id").maybeSingle()
        : await query;
      if (!error && existing.created_at && !data) {
        res.status(409).json({error:"membership_changed",message:"Refresh the guest list."}); return;
      }
      if (error) { req.log.error({ err: error }, "trip member role update failed"); sendError(res, "db_error", error.message); return; }
    }
    syncTripChatMembers(tripId, client).catch((e) => req.log?.error({ err: e }, "syncTripChatMembers failed"));
    res.status(200).json({ status: "updated", tripId, userId, role });
    return;
  }

  // trip-kernel:legacy-path — the flag-off twin of ADD_PARTICIPANT above.
  const { error } = kernelMembered ? { error: null } : await client.from("trip_members").insert({ trip_id: tripId, user_id: userId, role });
  const refused = refusedRow(error); if (refused) { sendKernelRejection(res, refused, req.log); return; } if (error) { req.log.error({ err: error }, "trip member add: insert failed"); sendError(res, "db_error", error.message); return; }

  syncTripChatMembers(tripId, client).catch((e) => req.log?.error({ err: e }, "syncTripChatMembers failed"));

  res.status(201).json({ status: "added", tripId, userId, role });
});

/* ===========================================================================
 * DELETE /trips/:tripId/members/:userId  — owner removes a member from a trip
 * ===========================================================================
 * Only the trip owner may call this. The owner cannot remove themselves.
 */
router.delete("/trips/:tripId/members/:userId", async (req, res) => {
  // requireUser (lib/http.ts) is the ONLY place the ban/suspend gate is applied,
  // and there is no session revocation on ban — profiles.account_status is the
  // whole mechanism. Hand-rolling auth.getUser() here skipped it, so a banned
  // user kept full write access to this route.
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client, user } = auth;

  const { tripId, userId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) { res.status(400).json({ error: "invalid_payload", message: "Invalid trip id" }); return; }
  if (!/^[0-9a-f-]{36}$/i.test(userId)) { res.status(400).json({ error: "invalid_payload", message: "Invalid user id" }); return; }

  if (userId === user.id) { res.status(400).json({ error: "invalid_payload", message: "Cannot remove yourself" }); return; }

  // `error` bound for the same reason as the first `trips` read in this file:
  // unreadable is not absent, and "Trip not found" is not a thing a failed read
  // may say.
  const { data: trip, error: tripErr } = await client.from("trips").select("owner_id").eq("id", tripId).maybeSingle();
  if (tripErr) {
    req.log.error({ err: tripErr }, "remove member: trip unreadable");
    sendError(res, "degraded_unavailable", "We could not read this trip right now. Please try again shortly.");
    return;
  }
  if (!trip) { res.status(404).json({ error: "not_found", message: "Trip not found" }); return; }
  const removeAuth = await canEditTrip(client, { userId: user.id }, tripId, { trip: { id: tripId, owner_id: (trip as any).owner_id } });
  if (!removeAuth.allowed) { sendTripRefusal(res, "forbidden", removeAuth.reason, "Only the trip owner can remove members"); return; }

  // The same rule one line further in, and it matters more here: the ROLE this
  // read returns is what stops the trip owner being removed. An unreadable
  // trip_members row answered "Member not found", which is at least honest in
  // outcome; but the row could equally have been the owner's, and the branch
  // below that refuses on role === 'owner' would never have been reached.
  const { data: memberRow, error: memberErr } = await client.from("trip_members").select("role, status, created_at").eq("trip_id", tripId).eq("user_id", userId).maybeSingle();
  if (memberErr) {
    req.log.error({ err: memberErr }, "remove member: membership unreadable");
    sendError(res, "degraded_unavailable", "We could not check this member's role right now. Please try again shortly.");
    return;
  }
  if (!memberRow) { res.status(404).json({ error: "not_found", message: "Member not found on this trip" }); return; }
  if ((memberRow as any).role === "owner") { res.status(400).json({ error: "invalid_payload", message: "Cannot remove the trip owner" }); return; }

  if (!isAcceptedStatus(memberRow)) {
    res.status(409).json({error:"membership_inactive",message:"Refresh the guest list. Cancel pending invitations in Requests."});
    return;
  }

  // Trip Kernel path (REMOVE_PARTICIPANT, contract v2). The owner check above
  // is the authorization; the kernel re-checks owner, refuses removing the
  // owner's row, and records the role at removal. Off => the direct delete.
  const kernelRemove = await tripKernel(); const chatSeat = await openTripChatSeat(client, tripId, userId); // the removal closes it
  let kernelRemoved = false;
  if (kernelRemove) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernelRemove, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "REMOVE_PARTICIPANT",
      payload: { user_id: userId },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    kernelRemoved = true;
  }

  // trip-kernel:legacy-path — the flag-off twin of REMOVE_PARTICIPANT above.
  if (!kernelRemoved) {
    const query = client.from("trip_members").delete().eq("trip_id", tripId).eq("user_id", userId);
    const { data, error } = memberRow.created_at
      ? await query.eq("created_at",memberRow.created_at).eq("status",memberRow.status).select("user_id").maybeSingle()
      : await query;
    if (!error && memberRow.created_at && !data) {
      res.status(409).json({error:"membership_changed",message:"Refresh the guest list."}); return;
    }
    if (error) { req.log.error({ err: error }, "trip member remove: delete failed"); sendError(res, "db_error", error.message); return; }
  }

  syncTripChatMembers(tripId, client).catch((e) => req.log?.error({ err: e }, "syncTripChatMembers failed")).then(() => announceClosedSeat(client, chatSeat, userId)); // open phones are told, as when somebody leaves
  const scCall = getServiceClient(), outOfCall = scCall && withdrawFromTripCall(scCall, tripId, userId); // starts now; the parts below do not wait for the call provider
  const [{ revokeAccessForMember }, { endLiveShares }] = await Promise.all([import("../domain/trips/services/TripCrewLiveShareService.js"), import("../domain/trips/services/TripCrewSharingStanding.js")]); if (!(await endLiveShares(client, { tripId, userId }, "removed_from_trip"))) req.log?.error({ tripId, userId }, "removed from the trip, but their own live share was not stopped"); // they are told that it ended; left on, it would show again if they came back before its end
  const accessRevoked = await revokeAccessForMember(client, tripId, userId).then(() => true, (e: unknown) => { req.log?.error({ err: e }, "revokeAccessForMember failed"); return false; }); // the sweep tries again

  { const scClear = getServiceClient(); if (!scClear || !(await clearAnchorGrantsForMember(scClear, tripId, userId))) req.log?.warn?.({ tripId, userId }, "private-anchor grants not cleared for a removed member; the read-time rule still denies them"); } // census-trips §81.3
  { const scPay = getServiceClient(); if (scPay) void tellMemberLeft(scPay, tripId, userId); } await outOfCall; res.status(200).json({ status: "removed", tripId, userId, ...(accessRevoked ? {} : { accessRevoked }) });
});

router.post("/trips/:tripId/plan/items/:itemId/reorder", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId, itemId } = req.params;
  if (!UUID.test(tripId) || !UUID.test(itemId)) { sendError(res, "invalid_payload", "Invalid ID"); return; }

  const parsed = ReorderSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "sortOrder must be an integer"); return; }

  // Reorder is owner-only: any accepted member can view/add/edit, but only
  // the trip owner may change the global sort order.
  const auth = await canEditPlanItem(client, tripId, itemId, user.id, true);
  if (!auth.permitted) { sendError(res, auth.code, auth.message); return; } if (await refuseTripActionIfRestricted(res, getServiceClient() ?? client, tripId, user.id, "change_shared_plan")) return; // census-trips §84 / TRV2-08 (lane C reading)

  // Trip Kernel path (REORDER_PLAN, one item).
  const kernel = await tripKernel();
  if (kernel) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion,
      idempotencyKey: env.idempotencyKey,
      type: "REORDER_PLAN",
      payload: { items: [{ item_id: itemId, sort_order: parsed.data.sortOrder }], updated_at: new Date().toISOString() },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    res.json({ status: "reordered", itemId, sortOrder: parsed.data.sortOrder });
    return;
  }

  // trip-kernel:legacy-path — flag-off twin of the plan-item command above.
  const { data: updated, error } = await client
    .from("trip_plan_items")
    .update({ sort_order: parsed.data.sortOrder, updated_at: new Date().toISOString() })
    .eq("id", itemId)
    .eq("trip_id", tripId)
    .select("id")
    .maybeSingle();

  if (error) { req.log.error({ err: error }, "reorder plan item"); sendError(res, "db_error", error.message); return; }
  if (!updated) { sendError(res, "not_found", "Plan item not found in this trip"); return; }

  res.json({ status: "reordered", itemId, sortOrder: parsed.data.sortOrder });
});

// ── POST /trips/:tripId/plan/reorder — batch reorder (owner-only) ──────────────
//
// Optimize Today (§11) accepts a whole-day re-ordering, not one item at a time.
// This is the Trips write path that acceptance persists through, so the Trip Map
// is never left claiming a reorder it never saved. Like the single-item reorder,
// it is OWNER-ONLY: only the trip owner may change the global sort order.
//
// SLOT-PRESERVING. The provided ids are reassigned only among the sort_order
// SLOTS they already collectively occupy (their current sort_order values, sorted
// ascending and re-paired to the accepted order). Plan items NOT in the list —
// other days, unmapped or private items — keep their exact sort_order, so
// accepting a map reorder never silently moves a stop the user did not see on the
// map. §11: "the map should not silently rewrite the canonical Trip."
router.post("/trips/:tripId/plan/reorder", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { client, user } = ctx;

  const { tripId } = req.params;
  if (!UUID.test(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const parsed = ReorderBatchSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "orderedItemIds must be a non-empty array of item ids"); return; }
  const orderedItemIds = parsed.data.orderedItemIds;
  if (new Set(orderedItemIds).size !== orderedItemIds.length) {
    sendError(res, "invalid_payload", "orderedItemIds must not contain duplicates"); return;
  }

  // Owner-only (matches the single-item reorder): the global sort order is the
  // trip owner's prerogative, not any accepted member's.
  // `error` bound for the same reason as the first `trips` read in this file:
  // unreadable is not absent, and "Trip not found" is not a thing a failed read
  // may say.
  const timelineKernel = parsed.data.timeline ? await tripKernel() : null;
  const { data: trip, error: tripErr } = await client.from("trips").select(timelineKernel ? "owner_id, version" : "owner_id").eq("id", tripId).maybeSingle<{ owner_id: string; version?: number }>();
  if (tripErr) {
    req.log.error({ err: tripErr }, "bulk reorder: trip unreadable");
    sendError(res, "degraded_unavailable", "We could not read this trip right now. Please try again shortly.");
    return;
  }
  if (!trip) { sendError(res, "not_found", "Trip not found"); return; }
  const reorderAuth = await canEditTrip(client, { userId: user.id }, tripId, { trip: { id: tripId, owner_id: trip.owner_id } });
  if (!reorderAuth.allowed) { sendTripRefusal(res, "forbidden", reorderAuth.reason, "Only the trip owner can reorder plan items"); return; } if (await refuseTripActionIfRestricted(res, getServiceClient() ?? client, tripId, user.id, "change_shared_plan")) return; // census-trips §85 (verifier R4): the batch reorder is the same act as the single-item one

  // Current sort_order of exactly the requested items, scoped to this trip and
  // excluding soft-deleted rows.
  const { data: rows, error: readErr } = await client
    .from("trip_plan_items")
    .select("id, sort_order, day_date, starts_at, ends_at, source_type, source_id, updated_at")
    .in("id", orderedItemIds)
    .eq("trip_id", tripId)
    .is("removed_at", null);
  if (readErr) { req.log.error({ err: readErr }, "reorder batch read"); sendError(res, "db_error", readErr.message); return; }

  const found = new Map(
    (rows ?? []).map((r) => [(r as { id: string }).id, (r as { sort_order: number }).sort_order] as const),
  );
  // Every id must belong to this trip and still be live — refuse to reorder a set
  // that references an item from another trip or a removed one.
  const missing = orderedItemIds.filter((id) => !found.has(id));
  if (missing.length > 0) {
    sendError(res, "invalid_payload", "One or more items are not live plan items on this trip"); return;
  }

  // The slots these items collectively hold, ascending, re-paired to the accepted
  // order. Items outside the list keep their slots untouched.
  const slots = orderedItemIds.map((id) => found.get(id) as number).sort((a, b) => a - b);

  // Timeline reads sort by day and start first. A change of time requires
  // rescheduling. On a tie (new items default to zero), split only the
  // requested slots. Map requests retain their existing slot contract.
  if (parsed.data.timeline) {
    const times = [...(await planTimesById(getServiceClient() ?? client, tripId, rows)).values()];
    if (times.some(time => time.unread)) { sendError(res, "degraded_unavailable", "We could not check the times of these stops right now. Please try again shortly."); return; }
    if (times.some(time => time.day !== times[0].day || time.order !== times[0].order)) {
      sendError(res, "invalid_payload", "Only stops at the same time can change order."); return;
    }
    for (let i = 1; i < slots.length; i++) {
      slots[i] = Math.max(slots[i], slots[i - 1] + 1);
    }
    if (slots[slots.length - 1] > 2147483647) {
      slots[slots.length - 1] = 2147483647;
      for (let i = slots.length - 2; i >= 0; i--) slots[i] = Math.min(slots[i], slots[i + 1] - 1);
    }
  }
  const receipt = parsed.data.timeline ? { slots } : {};

  // Trip Kernel path (REORDER_PLAN, whole set): one command, one event, one
  // version bump for the accepted order. Items already in their slot are not
  // sent; an all-in-place order issues no command at all (nothing changed).
  const kernel = parsed.data.timeline ? timelineKernel : await tripKernel();
  if (kernel) {
    const env = readCommandEnvelope(req);
    if (!env.ok) { sendError(res, "invalid_payload", env.message); return; }
    // Sampled before the slot read so the command rejects an intervening edit.
    const version = trip.version;
    if (timelineKernel && !Number.isSafeInteger(version)) {
      sendError(res, "degraded_unavailable", "Reload the trip before changing the timeline."); return;
    }
    const kernelStamp = new Date().toISOString();
    const items: Array<{ item_id: string; sort_order: number }> = [];
    for (let i = 0; i < orderedItemIds.length; i += 1) {
      const itemId = orderedItemIds[i];
      const nextSort = slots[i];
      if (found.get(itemId) === nextSort) continue;
      items.push({ item_id: itemId, sort_order: nextSort });
    }
    if (items.length === 0) {
      res.json({ status: "reordered", count: 0, order: orderedItemIds, ...receipt });
      return;
    }
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      expectedTripVersion: env.expectedTripVersion ?? (timelineKernel ? version! : null),
      idempotencyKey: env.idempotencyKey,
      type: "REORDER_PLAN",
      payload: { items, updated_at: kernelStamp },
    });
    if (!r.ok) { sendKernelRejection(res, r, req.log); return; }
    setTripVersionHeader(res, r.version);
    res.json({ status: "reordered", count: items.length, order: orderedItemIds, ...receipt });
    return;
  }

  if (parsed.data.timeline) {
    const stamps = new Map((rows ?? []).map(row => [row.id, row.updated_at] as const));
    const changed = orderedItemIds.flatMap((id, i) => found.get(id) === slots[i] ? [] :
      [{ id, before: found.get(id)!, after: slots[i], stamp: stamps.get(id) }]);
    const result = await writeTimeline(client, tripId, changed);
    if (result === "conflict") { sendError(res, "conflict", "The timeline changed. Reload it and try again."); return; }
    if (result !== "ok") { sendError(res, "degraded_unavailable", "We could not confirm the order. Reload the timeline."); return; }
    res.json({ status: "reordered", count: changed.length, order: orderedItemIds, ...receipt });
    return;
  }

  const updates: Array<{ itemId: string; sortOrder: number }> = [];
  const stamp = new Date().toISOString();
  for (let i = 0; i < orderedItemIds.length; i += 1) {
    const itemId = orderedItemIds[i];
    const nextSort = slots[i];
    if (found.get(itemId) === nextSort) continue; // already in place — no write
    const { error: upErr } = await legacySlotWrite(client, tripId, itemId, nextSort, stamp);
    if (upErr) { req.log.error({ err: upErr }, "reorder batch update"); sendError(res, "db_error", upErr.message); return; }
    updates.push({ itemId, sortOrder: nextSort });
  }

  res.json({ status: "reordered", count: updates.length, order: orderedItemIds, ...receipt });
});

export default router;

/**
 * One invitation, one notification. trip_members.created_at is the invitation's generation: a retry of the same
 * request finds the same one, while an invitation sent again after a cancellation or a removal is news of its own,
 * so neither the causal id nor the general duplicate window may match what was told about the earlier one.
 */
function invitationIdentity(tripId: string, userId: string, invitedAt: unknown): { causalEventId: string | undefined; dedupNotBefore?: string } {
  const at = typeof invitedAt === "string" ? Date.parse(invitedAt) : NaN;
  if (!Number.isFinite(at)) return { causalEventId: tripMemberEventId(tripId, userId, "invited") };
  return { causalEventId: tripMemberEventId(tripId, userId, `invited:${at}`), dedupNotBefore: new Date(at).toISOString() };
}

// The one kernel-off write of a batch reorder. The map order and the timeline
// both go through it; REORDER_PLAN is the command that replaces it when on.
function legacySlotWrite(client: SupabaseClient, tripId: string, id: string, to: number, stamp: string) {
  // trip-kernel:legacy-path — flag-off twin of REORDER_PLAN (whole set).
  return client.from("trip_plan_items")
    .update({ sort_order: to, updated_at: stamp })
    .eq("id", id).eq("trip_id", tripId);
}

// The legacy client cannot transact across rows. Compensate confirmed writes
// in reverse order, leaving a subsequent editor's changes intact.
async function writeTimeline(client: SupabaseClient, tripId: string,
  changes: Array<{ id: string; before: number; after: number; stamp: string }>) {
  const stamp = new Date().toISOString();
  async function move(id: string, from: number, to: number, expected: string) {
    try {
      const { data, error } = await legacySlotWrite(client, tripId, id, to, stamp)
        .eq("sort_order", from).eq("updated_at", expected).is("removed_at", null).select("id");
      if (error || !data) return "failed";
      return data.length === 1 ? "ok" : "conflict";
    } catch {
      return "failed";
    }
  }
  const applied: typeof changes = [];
  for (const row of changes) {
    const result = await move(row.id, row.before, row.after, row.stamp);
    if (result !== "ok") {
      // The last write may have committed before its reply was lost. Only
      // undo it if both our stamp and our requested position are still there.
      if (result === "failed") await move(row.id, row.after, row.before, stamp);
      let restored = true;
      for (const prior of applied.reverse()) {
        if (await move(prior.id, prior.after, prior.before, stamp) !== "ok") restored = false;
      }
      return restored ? result : "failed";
    }
    applied.push(row);
  }
  return "ok";
}

import { readByIds } from "../lib/idParts.js";

/**
 * The trip of one tap on "Create". A repeat with the same Idempotency-Key names the same trip, whichever way writes it,
 * so a trip whose answer was lost is not there twice. The caller's own id is in it: a key of somebody else is another
 * trip. Null without a key: an app that sends none creates a trip with every request, as before.
 */
function tripIdOfTap(req: Request, userId: string): string | null {
  const key = (req.get(IDEMPOTENCY_KEY_HEADER) ?? "").trim();
  if (key.length < 1 || key.length > 200) return null;
  const h = createHash("sha256").update(JSON.stringify(["trip", userId, key])).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The answer to a repeat: the trip as it is now. What follows a new trip was started by the first request. */
async function answerTripOfTap(res: Response, sc: SupabaseClient, tripId: string, userId: string, log: { error(...args: unknown[]): void }): Promise<void> {
  const { data, error } = await sc.from("trips").select(TRIP_COLUMNS).eq("id", tripId).eq("owner_id", userId).maybeSingle();
  if (error) { log.error({ err: error, tripId }, "create trip: the trip of an earlier request could not be read"); sendError(res, "degraded_unavailable", "We could not read this trip right now. Please try again shortly."); return; }
  if (!data) { sendError(res, "not_found", "Trip not found"); return; }
  res.status(201).json(data);
}

/**
 * 4473: the organizer gives a role to somebody who is on the trip or invited to it, in the order of every membership write:
 * the trip, then the member. A plain update takes the member first, and could wait for an acceptance that waits for it.
 * True: it is stored. False with an answer sent: it is refused. False without one: the database does not know the function.
 */
async function giveRoleUnderLock(req: Request, res: Response, sc: SupabaseClient, tripId: string, host: string, person: string, role: string, seen: Record<string, any>): Promise<boolean> {
  const { data, error } = await sc.rpc("trip_legacy_role_change", { p_trip: tripId, p_host: host, p_person: person, p_role: role,
    p_seen: { role: seen.role, status: seen.status ?? null, created_at: seen.created_at ?? null } });
  if (error && ["PGRST202", "42883", "SCHEMA_MISSING", "SCHEMA_UNKNOWN"].includes(error.code)) return false;
  if (!error && data?.ok === true) return true;
  if (error || typeof data?.reason !== "string") { req.log.error({ err: error ?? data }, "trip member role update failed"); sendError(res, "db_error", error?.message); return false; }
  sendKernelRejection(res, { ok: false, reason: data.reason, contractVersion: null }, req.log);
  return false;
}

/** Has this person changed this plan with this key already? Null: that could not be read. */
async function editedWithKey(sc: any, edit: { tripId: string; itemId: string; userId: string; key: string }): Promise<boolean | null> {
  const { data, error } = await sc.from("trip_command_receipts").select("actor_user_id, result_json").eq("trip_id", edit.tripId).eq("idempotency_key", edit.key).maybeSingle();
  return error ? null : data?.actor_user_id === edit.userId && data?.result_json?.id === edit.itemId;
}

/**
 * Confirming a plan with a time beside it: the version of the plan when that time is the one it has. Such a request gives
 * it no new time, and is not refused for an overlap that was there before: the plan form of an app that sends every field
 * would be. Undefined: it is another time, or that is not known, and it is compared with the rest of the trip.
 */
async function versionWithSameTime(sc: any, itemId: string, patch: { status?: string; startsAt?: string | null; endsAt?: string | null }): Promise<number | undefined> {
  if (patch.status !== "confirmed" || (patch.startsAt === undefined && patch.endsAt === undefined)) return undefined;
  const { data } = await sc.from("trip_plan_items").select("version, starts_at, ends_at").eq("id", itemId).maybeSingle();
  const minute = (value: string | null) => (value === null ? null : Math.floor((storedMs(value) ?? NaN) / 60_000));
  const same = (sent: string | null | undefined, stored: string | null) => sent === undefined || minute(sent) === minute(stored);
  return data && typeof data.version === "number" && same(patch.startsAt, data.starts_at) && same(patch.endsAt, data.ends_at) ? data.version : undefined;
}

/**
 * A repetition is answered with the plan as it is now. When something that this request had written was changed after it,
 * the answer says so: whoever sends it again is still looking at what they wrote. Not of a plan that is withheld from them.
 */
function changedSince(asked: Record<string, unknown>, written: Record<string, unknown> | null, current: Record<string, unknown> | null, withheld: boolean): { changedSince?: true } {
  if (!written || !current || withheld) return {};
  const value = (row: Record<string, unknown>, key: string) => { const v = row[key] ?? null; return (key === "starts_at" || key === "ends_at") && typeof v === "string" ? (storedMs(v) ?? NaN) : v; };
  return Object.keys(asked).some((key) => key !== "updated_at" && key in written && value(written, key) !== value(current, key)) ? { changedSince: true } : {};
}

/** A place or an invitation that the database refused to add, in the words that the kernel has for it: the same tap came twice at once, or the trip is full, or what 4473 says. Null: it is another error. */
function refusedRow(error: { code?: string; message?: string } | null | undefined): ReturnType<typeof refusedPlace> {
  const reason = error?.code === "23505" ? "TRIP_PARTICIPANT_ALREADY_EXISTS" : isTripFull(error) ? "TRIP_PARTICIPANT_CAPACITY_REACHED" : null;
  return reason ? { ok: false, reason, contractVersion: null } : refusedPlace(error);
}
