/**
 * Events routes
 *
 * ── Discovery / personal feeds ─────────────────────────────────────────────
 * GET    /api/events                              — list/discover events (city-filtered)
 * GET    /api/events/city/:city                   — events for a specific city
 * GET    /api/events/nearby                       — bounding-box proximity events
 * GET    /api/events/search                       — text search across title/description/city
 * GET    /api/events/me                           — my upcoming (hosting + joined)
 * GET    /api/events/hosting                      — events I'm hosting
 * GET    /api/events/joined                       — events I'm attending (Going RSVP)
 * GET    /api/events/saved                        — events I've saved
 * GET    /api/events/invites                      — pending invites for me
 * GET    /api/events/requests                     — my outgoing join requests
 *
 * ── Drafts ──────────────────────────────────────────────────────────────────
 * GET    /api/events/drafts                       — list my draft events
 * POST   /api/events/drafts                       — autosave draft (incomplete data OK)
 * PATCH  /api/events/drafts/:draftId              — update autosave draft
 * DELETE /api/events/drafts/:draftId              — delete draft
 * POST   /api/events/drafts/:draftId/publish      — validate + publish draft as event
 *
 * ── Share-link preview (static path, before /:id) ──────────────────────────
 * GET    /api/events/share-link/:token/preview    — preview event from share token
 *
 * ── Core CRUD ───────────────────────────────────────────────────────────────
 * POST   /api/events                              — create event
 * GET    /api/events/:id                          — get event detail
 * PATCH  /api/events/:id                          — update event (host/co_host only)
 * DELETE /api/events/:id                          — cancel / soft-delete
 *
 * ── Lifecycle ───────────────────────────────────────────────────────────────
 * POST   /api/events/:id/publish                  — publish draft → open
 * POST   /api/events/:id/cancel                   — cancel (explicit)
 * POST   /api/events/:id/postpone                 — postpone (back to draft)
 * POST   /api/events/:id/complete                 — mark completed
 * POST   /api/events/:id/archive                  — archive
 *
 * ── RSVP / Attendance ───────────────────────────────────────────────────────
 * POST   /api/events/:id/rsvp                     — upsert RSVP status
 * DELETE /api/events/:id/rsvp                     — leave event / cancel RSVP
 * POST   /api/events/:id/close-rsvps              — host closes RSVPs
 * POST   /api/events/:id/reopen-rsvps             — host reopens RSVPs
 * GET    /api/events/:id/attendees                — full attendee list (host/mod)
 * PATCH  /api/events/:id/attendees/:userId/status — host updates attendee status
 * DELETE /api/events/:id/attendees/:userId        — host removes attendee
 *
 * ── Waitlist ────────────────────────────────────────────────────────────────
 * POST   /api/events/:id/waitlist                 — join waitlist
 * DELETE /api/events/:id/waitlist                 — leave waitlist
 * POST   /api/events/:id/waitlist/accept          — accept waitlist offer
 * GET    /api/events/:id/waitlist                 — view waitlist (host/mod)
 *
 * ── Join requests ───────────────────────────────────────────────────────────
 * POST   /api/events/:id/requests                 — request to join invite-only event (legacy)
 * GET    /api/events/:id/requests                 — list join requests (host only)
 * PATCH  /api/events/:id/requests/:userId         — approve / deny join request (legacy)
 * POST   /api/events/:id/join-request             — request to join (new path)
 * POST   /api/events/:id/join-requests/:requestId/approve  — approve request
 * POST   /api/events/:id/join-requests/:requestId/decline  — decline request
 * POST   /api/events/:id/join-requests/:requestId/cancel   — requester cancels
 *
 * ── Roles ───────────────────────────────────────────────────────────────────
 * POST   /api/events/:id/roles                    — assign role (host only)
 * DELETE /api/events/:id/roles/:userId            — remove role (host only)
 *
 * ── Invites & Co-hosts ──────────────────────────────────────────────────────
 * POST   /api/events/:id/invite                   — invite a user
 * POST   /api/events/:id/invites/:inviteId/accept  — accept invite
 * POST   /api/events/:id/invites/:inviteId/decline — decline invite
 * POST   /api/events/:id/cohosts                  — add co-host
 * DELETE /api/events/:id/cohosts/:userId          — remove co-host
 * PATCH  /api/events/:id/cohosts/:userId/permissions — update co-host permissions
 *
 * ── Check-in & Attendance ───────────────────────────────────────────────────
 * POST   /api/events/:id/checkin                  — attendee self check-in
 * POST   /api/events/:id/attendance/:userId       — host confirms attendance
 * POST   /api/events/:id/noshow/:userId           — host marks no-show
 *
 * ── Save / Share ────────────────────────────────────────────────────────────
 * POST   /api/events/:id/save                     — save event
 * DELETE /api/events/:id/save                     — unsave event
 * POST   /api/events/:id/share-link               — create share link
 * DELETE /api/events/:id/share-link/:linkId       — revoke share link
 *
 * ── Content ─────────────────────────────────────────────────────────────────
 * GET    /api/events/:id/posts                    — list event posts
 * POST   /api/events/:id/posts                    — create event post (host/cohost/attendee)
 * GET    /api/events/:id/media                    — list event media
 * POST   /api/events/:id/media                    — upload event media
 * GET    /api/events/:id/comments                 — list event updates (attendees)
 * POST   /api/events/:id/comments                 — post comment (host/cohost/attendee)
 *
 * ── Convenience attendance shortcuts ─────────────────────────────────────────
 * POST   /api/events/:id/join                     — shortcut: RSVP going (full gate checks)
 * POST   /api/events/:id/leave                    — shortcut: cancel RSVP and remove attendee
 *
 * ── Safety / Moderation ─────────────────────────────────────────────────────
 * POST   /api/events/:id/report                   — report event
 * POST   /api/events/:id/report-user/:userId      — report user in event context
 * POST   /api/events/:id/block-user/:userId       — host blocks user from event
 * GET    /api/events/:id/activity                 — activity log (host/mod)
 * GET    /api/events/:id/safety-summary           — safety summary (host/admin)
 *
 * ── Reminders ───────────────────────────────────────────────────────────────
 * GET    /api/events/:id/reminders                — list my reminders for this event
 * POST   /api/events/:id/reminders                — create reminder
 * PATCH  /api/events/:id/reminders/:reminderId    — update reminder
 * DELETE /api/events/:id/reminders/:reminderId    — delete reminder
 *
 * ── Reviews ─────────────────────────────────────────────────────────────────
 * POST   /api/events/:id/reviews                  — submit review
 * GET    /api/events/:id/reviews                  — list reviews
 * DELETE /api/events/:id/reviews                  — delete own review
 *
 * ── Memory / Chat / Updates ─────────────────────────────────────────────────
 * POST   /api/events/:id/memory                   — convert completed event to memory
 * POST   /api/events/:id/chat                     — create/get chat thread (host/cohost)
 * POST   /api/events/:id/chat/join                — join event chat (Going RSVPs)
 * POST   /api/events/:id/updates                  — post host update / pin
 *
 * ── Agenda items ─────────────────────────────────────────────────────────────
 * GET    /api/events/:id/agenda-items             — list agenda items (host/cohost/RSVP'd attendee)
 * POST   /api/events/:id/agenda-items             — attach a place/note to an event (host/cohost/attendee)
 *
 * ── Cross-system integrations ────────────────────────────────────────────────
 * POST   /api/events/:id/add-to-trip              — add event as trip plan item (member only)
 * POST   /api/events/:id/link-circle              — link event to a circle (host only)
 * POST   /api/events/:id/telegraph-thread         — create/get event chat thread (host/cohost)
 *
 * ── Profile tab ─────────────────────────────────────────────────────────────
 * GET    /api/users/:userId/events                — events for a user profile tab
 */

/**
 * ── Inventory matrix ──────────────────────────────────────────────────────────
 *
 * Feature                        | Files / Routes                              | Tables                                   | Status        | Action taken
 * -------------------------------|---------------------------------------------|------------------------------------------|---------------|-------------------------------
 * Event CRUD                     | events.ts POST/GET/PATCH/DELETE /events/:id | events, event_roles                      | complete      | Full CRUD + formatEvent field-gating
 * Draft autosave                 | events.ts CRUD /events/drafts/*             | event_drafts                             | complete      | Save/update/delete + publish path
 * Draft → publish                | events.ts POST /events/drafts/:id/publish   | events, event_drafts, event_activity_log | complete      | Spam/prohibited/duplicate checks added
 * Publish validation             | checkProhibitedContent/checkTicketUrl/      | event_activity_log                       | complete      | All publish paths (create+publishNow,
 *                                | checkDuplicateEvent                         |                                          |               |   /publish, drafts/:id/publish)
 * RSVP / attendance              | events.ts POST/DELETE /events/:id/rsvp      | event_rsvps, event_attendees             | complete      | Capacity + waitlist enforcement
 * Waitlist                       | events.ts /events/:id/waitlist/*            | event_waitlist                           | complete      | Position tracking, offer expiry
 * Join/leave shortcuts           | events.ts POST /events/:id/join,leave       | event_rsvps, event_attendees, waitlist   | complete      | Capacity gate + waitlist redirect
 * Join requests                  | events.ts /events/:id/join-request(s)/*     | event_join_requests                      | complete      | Approve/decline/cancel
 * Roles                          | events.ts /events/:id/roles                 | event_roles                              | complete      | Assign/remove host/co_host/mod/etc.
 * Invites                        | events.ts /events/:id/invite, /invites/*    | event_invites                            | complete      | Invite, accept, decline
 * Co-hosts                       | events.ts /events/:id/cohosts/*             | event_cohosts                            | complete      | Add/remove + permissions
 * Check-in / no-show             | events.ts /events/:id/checkin,attendance,   | event_attendee_states                    | complete      | Self check-in + host confirm/no-show
 *                                |   noshow                                    |                                          |               |
 * Event posts (participant-only) | events.ts GET/POST /events/:id/posts        | event_posts                              | complete      | Participant gate (host/cohost/going/maybe)
 * Event media (participant-only) | events.ts GET/POST /events/:id/media        | event_media                              | complete      | Participant gate
 * Comments/updates (part.-only)  | events.ts GET/POST /events/:id/comments     | event_updates                            | complete      | Participant gate
 * Save / share-link              | events.ts /events/:id/save, share-link      | event_saves, event_share_links           | complete      | Create/delete/revoke
 * Reports / moderation           | events.ts /events/:id/report,report-user,   | event_reports, event_roles               | complete      | Block user, activity log
 *                                |   block-user, activity                      |                                          |               |
 * Safety summary                 | events.ts GET /events/:id/safety-summary    | event_reports, event_attendee_states,    | complete      | Host-only (co_host excluded)
 *                                |                                             |   event_roles                            |               |
 * goingAttendees privacy         | events.ts GET /events/:id                   | event_rsvps, event_roles, profiles       | complete      | Participant-scoped (empty [] for outsiders)
 * priceUrl / safetyNotes gate    | formatEvent()                               | events                                   | complete      | priceUrl: host/participant; safetyNotes: host only
 * Discovery / feeds              | events.ts GET /events, /city, /nearby,      | events, event_rsvps, event_saves         | complete      | City/bbox/search/me/hosting/joined/saved
 *                                |   /search, /me, /hosting, /joined, /saved   |                                          |               |
 * Reminders                      | events.ts CRUD /events/:id/reminders        | event_reminders                          | complete      | Full CRUD
 * Reviews                        | events.ts CRUD /events/:id/reviews          | event_reviews                            | complete      | Create/list/delete
 * Memory / chat                  | events.ts POST /events/:id/memory, /chat    | event_memories (stub), event_chat        | complete      | Memory convert + chat thread + join
 * Lifecycle (publish/cancel/etc) | events.ts POST /events/:id/publish,cancel,  | events, event_activity_log               | complete      | State machine + activity log on all
 *                                |   postpone,complete,archive,close-rsvps,    |                                          |               |   transitions
 *                                |   reopen-rsvps                              |                                          |               |
 * Age/trust eligibility gate     | checkEventEligibility()                     | profiles (age/trust_score)               | complete      | Applied on RSVP, join, and GET detail
 * Blocked-user rejection         | isBlocked()                                 | blocks                                   | complete      | Applied on GET detail + RSVP paths
 * RLS policies                   | migrations/0080_events_extension.sql        | all events_* tables                      | complete      | Fixed over-permissive USING(true);
 *                                |                                             |                                          |               |   added event_attendees table
 * event_attendees table          | migrations/0080_events_extension.sql        | event_attendees                          | complete      | Added per-spec; upserted on RSVP/join
 * Spam / prohibited content      | checkProhibitedContent, checkTicketUrl,     | —                                        | complete      | Regex + allowlist + 3-hour window
 *                                | checkDuplicateEvent                         |                                          |               |   duplicate detection
 * Cross-system integrations      | events.ts /add-to-trip, /link-circle,       | trip_plan_items, events, messages         | complete      | add-to-trip inserts plan item; link-circle
 *                                |   /telegraph-thread                         |                                          |               |   updates circle_id; telegraph-thread wires chat
 * Agenda items                   | events.ts GET+POST /events/:id/agenda-items | event_agenda_items                       | complete      | Host/cohost or RSVP'd attendee; GET lists ordered items
 */

import { insertInAppNotice } from "../services/notifications/insertInAppNotice.js";
import { readCountryScope, countryPatterns } from "../lib/destinationScope.js";
import { sessionIdFromAccessToken } from "../lib/deviceSessionGate.js";
import { legacyPage, pageWithoutReceipt, recordCardAction, evidenceResponse, menuWriteContext } from "../lib/masterRanking/legacyEvidence.js";
import { sendEventMenu } from "../lib/masterRanking/sendEventMenu.js";
import { createHmac, randomUUID } from "node:crypto"; import { onceId } from "./meetups.js";
import { Router } from "express";
import { z } from "zod";
import { isLiveTripMember, requireTripMember, requireUser, sendError, tripIdsThatStand, type ApiErrorCode } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js"; import { addedMeanwhile, findVisibleSourcedPlanItem } from "../server/trips/privateAnchorShares.js"; // census-trips §87.3 (D-65)
import { errorText, logger } from "../lib/logger.js"; import { readEventViewAccess, savedEventIds, whoIsPartOf, whoMayHearOfEvent, EventAccessUnavailableError } from "../lib/eventViewAccess.js"; import { HOURS_WITHOUT_AN_END, pagedEventWindow, afterPlace, byStart, eventWindow, openPlace, sealPlace, SORT_WHAT_IS_FOUND, eastOf } from "../lib/eventListWindow.js"; import { withoutBlockedMembers } from "../lib/circleMembers.js"; import { retainedAccessOf } from "../lib/tripRetainedRecordGuard.js"; import { refuseHostWriteUnderModeration, guardHostVisibilityWrite, recordHostVisibilityChange, decideRestoredEventVisibility, type HostVisibilityGuard } from "../lib/eventModerationClaim.js"; // the moderation hold (wave 5)
import { detectAndStoreLanguage, invalidateContentTranslations } from "../services/contentTranslation.js";
import { nameVisibilitySet, sanitizeIdentity } from "../lib/publicIdentity.js";
import { isFlagEnabled, isKillSwitchEngaged } from "../lib/featureFlags.js"; import { readFlagState } from "../lib/capability/schemaCapability.js";  // census-trust §30: eventTrustGatesRun
import { isBlockedBetween } from "../lib/blockGuard.js"; import { withdrawFromEventCall } from "../lib/calls/eventCallDeparture.js";
import {
  decideEventTransition,
  eventTransitionRefusalMessage,
  isEventStartTransition,
  EVENT_START_TRANSITION_FLAG,
  type EventState,
} from "../lib/eventLifecycle.js";
import { affectedRows } from "../lib/affectedRows.js"; import { EVENT_WORDS } from "../lib/rentaBuddyScanner.js";
import { timezoneForCoords } from "../lib/inputAssistance/geoResolver.js";
import {
  resolveGateAge,
  gateAgeFrom,
  ageForFailClosedFilter,
  AGE_NOT_VERIFIED_ADULT_MESSAGE,
  AGE_CHECK_UNAVAILABLE_MESSAGE,
} from "../lib/gateAge.js";
import { readVerifiedAgeSignal } from "../lib/travelerVerification.js";
import { tripKernelClient, executeTripCommand, TRIP_VERSION_RESPONSE_HEADER } from "../domain/trips/commands/tripKernel.js";
import { isExcluded, readBlockExclusions, sendExclusionsUnavailable, readPairExclusion, type ExclusionSet } from "../lib/exclusionSet.js"; import { onlySuggestable } from "../lib/chosenVisibility.js"; import { identityWithheldAcrossBlocks } from "../services/telegraph/identityAcrossBlocks.js"; // a person across a block keeps their row in an event list, without handle, name and photo
import { appStorageUrlInfo } from "../lib/mediaUrl.js"; import { namesAnotherPersonsFile, isOwnStoredRef, OTHER_PERSONS_FILE_REFUSAL } from "../lib/mediaPathOwnership.js"; import { COHOST_COVER_ACTION } from "../lib/sharedCover.js"; import { postMediaModerationHold, postMediaHoldRefusal } from "../lib/media/postMediaModerationHold.js"; // census-media MD269 (a), lead ruling D-82
import { pushOfferWithdrawals } from "../lib/eventOfferWithdrawals.js"; import { sendPushWithRetry } from "../lib/pushWithRetry.js"; import { EVENT_TIME_CHANGED, plannersWhoMayOpen } from "../server/trips/planSources.js"; import { WAITLIST_OFFER_BODY, offerEventStands } from "../lib/pushRetrySafety.js"; import { pushWaitlistOffer } from "../lib/eventOfferPush.js"; import { readEveryRow } from "../lib/moderationCounts.js"; const ATTENDEE_ID_CHUNK = 100; // getAttendeeRecipients pages every RSVP (wave 5); same line: events.ts is cited by line
import { linkOutcomeSignal } from "../compass/CompassOutcomeEngine.js";
import {
  recordTrustEvent,
  recordEventHostCancelledTrustEvent,
  recordEventReviewTrustEvent,
} from "../services/trust/TrustEventService.js";
import { rankCandidates } from "../lib/portavaRank.js";
import type { RankCandidate, ViewerContext } from "../lib/portavaRank.js";
import { logImpression } from "../lib/rankLog.js";
import { getDisplayTrustScores, getTrustProfileResult } from "../services/trust/TrustScoreService.js"; import { refuseTripActionIfRestricted } from "../lib/tripTrustGate.js";
import {
  toPrivateEventPreview,
  toAuthorizedEventView,
} from "../lib/privacy/eventSerializers.js";

import { publishReviewedSource } from "../lib/masterRanking/publish.js";
const router = Router();
router.post("/events/:eventId/reviewed-menu-source", publishReviewedSource);
const UUID_RE = /^[0-9a-f-]{36}$/i;

/**
 * The event states a BROWSE surface may return.
 *
 * Deliberately excludes draft, cancelled and archived: those are host-private
 * and canViewEvent refuses them on the detail endpoint, so any list that
 * returned them would disagree with the detail view about who may see what.
 * Declared once here because GET /api/events derives its caller-supplied
 * `state` filter from it — an unvalidated value used to reach the query
 * directly.
 */
export const BROWSE_STATES = ["open", "full", "waitlist", "started", "completed"];
function isUuid(s: string) { return UUID_RE.test(s); }

// ── Permission helpers ────────────────────────────────────────────────────────

async function getEventRole(
  sc: any,
  eventId: string,
  userId: string,
): Promise<"host" | "co_host" | "moderator" | "banned" | null> {
  const { data: ev, error: evErr } = await sc.from("events").select("host_id").eq("id", eventId).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // a failed read was "no role": 403 (wave 5) — now 503
  if (!ev) return null;
  if ((ev as any).host_id === userId) return "host";
  const { data: r, error: rErr } = await sc
    .from("event_roles")
    .select("role")
    .eq("event_id", eventId)
    .eq("user_id", userId)
    .maybeSingle(); if (rErr) throw new EventAccessUnavailableError("event_roles", rErr); // a co-host's failed role read was "no role" (wave 5)
  const role = (r as any)?.role ?? null; if (role !== "co_host" && role !== "moderator") return role; const blocks = await readBlockExclusions(sc, userId, { among: [(ev as any).host_id].filter(Boolean) }); if (!blocks.ok) throw new EventAccessUnavailableError("blocks", blocks.reason); return isExcluded(blocks, (ev as any).host_id) ? null : role; // across a block with the host a helper has no role: the event page is closed to them
}

/**
 * Live count of users OTHER than the host who have committed ('going') to an
 * event. Read from event_rsvps, not the cached events.going_count (BUG AY:
 * that counter drifts). Feeds recordEventHostCancelledTrustEvent's trigger
 * rule; a read failure is reported as null so the emitter can decline rather
 * than charge on an unknown.
 */
async function countCommittedAttendees(sc: any, eventId: string, hostId: string): Promise<number | null> {
  const { data, error } = await sc
    .from("event_rsvps")
    .select("user_id")
    .eq("event_id", eventId)
    .eq("status", "going");
  if (error) return null;
  return ((data as any[]) ?? []).filter((r: any) => r.user_id !== hostId).length;
}

/**
 * Host cancellation → EVENT_HOST_CANCELLED. Called by both host-cancel routes
 * (DELETE /events/:id and POST /events/:id/cancel — one action, two verbs)
 * AFTER the transition to 'cancelled' is written. The trigger rule (published
 * state, ≥1 committed attendee) and the provenance live in
 * TrustEventService.recordEventHostCancelledTrustEvent; this only gathers the
 * facts. Fire-and-forget: a cancel must not fail because trust bookkeeping did.
 * Never called from the admin moderation path — an admin cancel is not the
 * host's act.
 */
function emitHostCancelledTrustEvent(
  sc: any,
  req: any,
  ev: { id: string; hostId: string; priorState: string; startsAt: string | null; reason: string | null },
): void {
  void (async () => {
    try {
      const committed = await countCommittedAttendees(sc, ev.id, ev.hostId);
      if (committed === null) {
        req.log?.warn({ eventId: ev.id }, "host-cancel trust event: committed-attendee read failed — not recorded");
        return;
      }
      await recordEventHostCancelledTrustEvent(sc, {
        hostId: ev.hostId,
        eventId: ev.id,
        priorState: ev.priorState,
        committedAttendees: committed,
        startsAt: ev.startsAt,
        reason: ev.reason,
      });
    } catch (err) {
      req.log?.warn({ err, eventId: ev.id }, "host-cancel trust event failed (non-fatal)");
    }
  })();
}

async function isHostOrCoHost(sc: any, eventId: string, userId: string): Promise<boolean> {
  const role = await getEventRole(sc, eventId, userId);
  return role === "host" || role === "co_host";
}

async function canManageAttendance(
  sc: any, eventId: string, userId: string, permission: "manage_rsvps" | "post_updates" | null = "manage_rsvps",
): Promise<boolean> {
  const role = await getEventRole(sc, eventId, userId);
  if (role === "host" || role === "moderator") return true;
  if (role !== "co_host") return false;
  if (permission === null) return true; // activity log uses the role alone
  const { data, error } = await sc.from("event_cohosts").select("permissions")
    .eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("event_cohosts", error);
  // /roles also assigns co_host without a companion permissions row.
  return data === null || data?.permissions?.[permission] === true;
}

/**
 * Is there a block in either direction?
 *
 * Delegates to lib/blockGuard.isBlockedBetween rather than repeating the query.
 * This function used to run its own copy and DISCARD `error`, so an unreadable
 * `blocks` table read as "not blocked" and admitted the pair — on a path whose
 * only caller is checkEventEligibility, an authorization gate. The shared
 * helper answered `true` when it could not read — which these routes served as
 * 404 / 403 / a silently shorter list. Wave 5: unreadable now THROWS (503).
 */
async function isBlocked(sc: any, userA: string, userB: string): Promise<boolean> {
  if (!userA || !userB) return false; const pair = await readPairExclusion(sc, userA, userB); if (!pair.ok) throw new EventAccessUnavailableError("blocks", pair.reason); return pair.ids.size > 0; // wave 5 (event reads): an empty id is "not blocked", as isBlockedBetween answers it
}

/** Get going_count for event — `null` when event_rsvps cannot be read (census-trust §30.8: was 0, so every capacity check admitted) */
async function getGoingCount(sc: any, eventId: string): Promise<number | null> {
  const { data, error } = await sc
    .from("event_rsvps")
    .select("user_id")
    .eq("event_id", eventId)
    .eq("status", "going");
  return error ? null : ((data as any[]) ?? []).length;
}

/**
 * Keep event_attendees in sync with event_rsvps.
 * Call after every RSVP upsert/delete — non-fatal (swallows errors).
 * - going/maybe/interested → upsert into event_attendees
 * - cant_go / null (remove) → delete from event_attendees; without a going or maybe the place in the event's call and chat ends too
 */
async function syncAttendee(sc: any, eventId: string, userId: string, status: string | null): Promise<void> {
  if (status && status !== "cant_go") {
    await sc.from("event_attendees")
      .upsert({ event_id: eventId, user_id: userId }, { onConflict: "event_id,user_id" })
      .then(undefined, () => {});
  } else {
    await sc.from("event_attendees")
      .delete()
      .eq("event_id", eventId)
      .eq("user_id", userId)
      .then((r: any) => { if (r?.error) logger.error({ err: r.error, eventId, userId }, "attendee row left behind after leaving"); }, () => {});
  } if (status !== "going" && status !== "maybe") { await withdrawFromEventCall(sc, eventId, userId); await leaveEventChat(sc, eventId, userId); }
}

/** Auto-transition event state based on capacity */
/**
 * The score attributed to a user who has NO trust_profiles row.
 *
 * This is a SUBSTITUTION, not a measurement, and it decides real access. As of
 * 2026-09-07 production holds 2 trust_profiles rows for 58 profiles and 22
 * events carrying trust_score_min: 20 of those thresholds are <= 50, so this
 * substitution silently admits everyone and the gate does nothing; 2 are above
 * it (max 65), so it silently DENIES 56 of 58 users from those events for want
 * of a profile they were never given. The engine is not off -- measured, it has
 * been on since 2026-07-17 -- its emitters are starved (5 trust_events in 52
 * days).
 *
 * Whether an unscored user should be admitted or denied is an OWNER decision,
 * so the value is unchanged here and today's behaviour is preserved exactly.
 * What changes is that the substitution is now named, greppable and documented
 * instead of a bare `?? 50` in three places. PR #467 replaces this whole idea
 * with `applicable: false` on the Passport side; this constant is the seam
 * where the same treatment reaches the event gates.
 */
export const TRUST_SCORE_WHEN_NO_PROFILE = 50;

/**
 * Is a waitlist offer still live on this event?
 *
 * The only caller is syncEventState, which reopens a full/waitlisted event to
 * "open" when the answer is false. The slot is RESERVED for whoever holds the
 * offer, so a false answer gives their place away.
 *
 * The read discarded `error`, so an unreadable event_waitlist answered "no
 * offer" and released the reservation. It now answers TRUE when it cannot read:
 * the event stays full/waitlist, which is the recoverable direction — the next
 * sync reopens it once the table is readable, whereas a wrongly-released slot
 * has already been taken by someone else.
 */
async function hasActiveWaitlistOffer(sc: any, eventId: string): Promise<boolean> {
  const { data, error } = await sc
    .from("event_waitlist")
    .select("user_id")
    .eq("event_id", eventId)
    .gt("offer_expires_at", new Date().toISOString())
    .limit(1);
  if (error) return true;
  return ((data as any[]) ?? []).length > 0;
}

/**
 * Result of trying to seat a user on an event's waitlist.
 *
 * `{ ok: false }` is DELIBERATELY distinct from `alreadyPresent`. Seating
 * someone needs two reads — "is this user already queued?" and "what is the
 * highest position taken?" — and supabase-js RESOLVES on a DB error, so a
 * table that cannot be read comes back as `{ data: null }`: the exact shape
 * "no such row" has. Six copies of this block read it as "no row" and then:
 *
 *   1. INSERT a SECOND event_waitlist row for a user who is already queued, and
 *   2. compute `nextPos = (null?.position ?? 0) + 1 = 1`, seating them at the
 *      FRONT of the queue ahead of everyone actually waiting, and
 *   3. stamp `events.waitlist_count = 1` over a queue of any length.
 *
 * All three are writes the route cannot take back, so an unreadable table has
 * to abort the seating instead of guessing. The insert's own error is checked
 * for the same reason: reporting "you have been added to the waitlist" after a
 * failed INSERT tells the user they hold a place they do not hold.
 */
type WaitlistAdd =
  | { ok: true; position: number; alreadyPresent: boolean }
  | { ok: false; error?: { code?: string } };

async function addToEventWaitlist(sc: any, eventId: string, userId: string, tries = 5): Promise<WaitlistAdd> {
  const { data: existing, error: existingErr } = await sc
    .from("event_waitlist")
    .select("position")
    .eq("event_id", eventId)
    .eq("user_id", userId)
    .maybeSingle();
  if (existingErr) return { ok: false };
  if (existing) return { ok: true, position: (existing as any).position, alreadyPresent: true };

  const { data: maxPos, error: maxPosErr } = await sc
    .from("event_waitlist")
    .select("position")
    .eq("event_id", eventId)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (maxPosErr) return { ok: false };

  const nextPos = ((maxPos as any)?.position ?? 0) + 1;
  const { error: insertErr } = await sc
    .from("event_waitlist")
    .insert({ event_id: eventId, user_id: userId, position: nextPos });
  if (insertErr) return insertErr.code === "23505" && tries > 1 ? addToEventWaitlist(sc, eventId, userId, tries - 1) : { ok: false, error: insertErr }; // somebody else, or another request for them, was put there meanwhile: look again

  return { ok: true, position: nextPos, alreadyPresent: false };
}

/**
 * A queue insert the database refused because the person was banned after the
 * door's own checks (P4339, the standing guard) is a definite answer, not an
 * outage: it is answered as the other admission refusals are. Anything else is
 * sendWaitlistUnavailable, as before.
 */
function sendWaitlistFailure(req: any, res: any, eventId: string, where: string, seated: WaitlistAdd, recorded = ""): void {
  if (!seated.ok && (seated.error?.code === "P4339" || seated.error?.code === "P4356")) { sendAdmissionFailure(res, seated.error, recorded); return; }
  sendWaitlistUnavailable(req, res, eventId, where);
}

/**
 * A door read the event as full or waitlisted and queued its person. A seat
 * freed between that read and the queue insert was already released by its
 * own request (the queue was empty then, so the event reopened), and nobody
 * offers it to the person just queued. Offer it now through the same
 * flag-aware claim the doors use; the claim counts Going rows and live offers
 * under the event lock, so it offers nothing when no seat is free.
 */
async function offerSeatFreedBeforeQueueing(sc: any, eventId: string, req?: any): Promise<void> {
  const { data: ev, error } = await sc.from("events").select("state, max_attendees").eq("id", eventId).maybeSingle();
  if (error) { req?.log?.warn?.({ err: error, eventId }, "queue insert: event state unreadable — a seat freed meanwhile is offered by the next sync"); return; }
  if (["full", "waitlist"].includes((ev as any)?.state)) { await syncEventState(sc, eventId); return; } if ((ev as any)?.state !== "open") return; /* offers can go without word (an account erased, a sweep that could not read): a free place is offered now */ if ((ev as any).max_attendees === null) { offerPlacesToQueue(sc, eventId); return; } // the limit was taken away meanwhile: there is a place for everybody
  await offerFreedSeatToQueue(sc, eventId);
}

/**
 * A retry, or a duplicate delivery, of an admission whose seat is already
 * committed: complete what a lost reply skipped that is still stale — the
 * count, and the state where it does not fit the count: an open event that is full, or a full one with a free place for the queue.
 * A consistent event is not written (a retry stays a no-op), nothing is logged
 * twice, and an unreadable event leaves everything as it is.
 */
async function settleCommittedSeat(sc: any, eventId: string): Promise<void> {
  const going = await getGoingCount(sc, eventId);
  const { data: ev, error } = await sc.from("events").select("state, going_count, max_attendees").eq("id", eventId).maybeSingle();
  if (error) { logger.warn({ err: error, eventId }, "admission retry: event unreadable — its count and state are left as they are"); return; }
  if (!ev || going === null) return;  // census-trust §30.8: an unread count is not stamped
  if ((ev as any).going_count !== going) await sc.from("events").update({ going_count: going }).eq("id", eventId);
  const full = (ev as any).max_attendees != null && going >= (ev as any).max_attendees; if (full === ((ev as any).state === "open")) await syncEventState(sc, eventId);
}

/** The release a removed Going RSVP owes, run again where it may have been skipped: count, then the flag-aware sync. */
async function settleReleasedSeat(sc: any, eventId: string): Promise<void> {
  const going = await getGoingCount(sc, eventId);
  const { data: ev, error } = await sc.from("events").select("going_count").eq("id", eventId).maybeSingle();
  if (error) logger.warn({ err: error, eventId }, "release retry: event unreadable — the count is left as it is; the sync below decides the seat");
  else if (ev && going !== null && (ev as any).going_count !== going) await sc.from("events").update({ going_count: going }).eq("id", eventId);  // census-trust §30.8: an unread count is not stamped
  await syncEventState(sc, eventId); await offerEachPlace(sc, eventId, ["full", "waitlist"]);  // writes only a changed state; every seat really free is offered, also while another offer is live
}

/** The refusal every caller of addToEventWaitlist sends when it returns !ok. */
function sendWaitlistUnavailable(req: any, res: any, eventId: string, where: string): void {
  req.log?.error({ eventId, where }, "event waitlist seating unavailable: table could not be read/written");
  sendError(
    res,
    "degraded_unavailable",
    "The waitlist could not be updated right now. Please try again shortly.",
  );
}

/**
 * Recount an event's waitlist and write `events.waitlist_count`, never `updated_at` (open event lists and reviews are bound to it).
 *
 * The count read is checked because `((rows as any[]) ?? []).length` turns an
 * unreadable event_waitlist into 0 and then PERSISTS that zero over the real
 * count — the row survives long after the outage, and every capacity decision
 * downstream reads it. A failed recount leaves the previous (stale but true)
 * count alone.
 */
async function recountEventWaitlist(sc: any, eventId: string, req: any, extra?: Record<string, unknown>): Promise<void> {
  const { data: rows, error } = await sc.from("event_waitlist").select("user_id").eq("event_id", eventId);
  if (error) {
    req.log?.warn({ err: error, eventId }, "waitlist recount failed; leaving events.waitlist_count unchanged");
    return;
  }
  await sc.from("events").update({ waitlist_count: (rows as any[]).length, ...(extra ?? {}) }).eq("id", eventId);
}

/**
 * The ONE way any route writes `events.state`.
 *
 * Every caller passes the state it read and the state it wants; the pair is put
 * to `decideEventTransition` (lib/eventLifecycle.ts) before anything is written,
 * and the UPDATE is made CONDITIONAL on the row still being in the state that
 * was decided on — so a cancel that lands between the read and the write wins
 * instead of being clobbered, and the same request replayed twice writes once.
 *
 * `.select("id")` is not decoration: without it supabase returns no rows and a
 * write that matched NOTHING is indistinguishable from one that matched. The
 * zero-row case is reported as `contended`, never as success.
 *
 * `.error` is checked because supabase-js RESOLVES on a database error — the
 * archive route discarded it and answered `{ok:true}` for a write the database
 * refused.
 */
type EventStateWriteOutcome =
  | { ok: true; from: string; to: EventState }
  | { ok: false; code: ApiErrorCode; message: string };

async function writeEventState(
  sc: any,
  eventId: string,
  from: unknown,
  to: EventState,
  extraPatch: Record<string, unknown> = {},
): Promise<EventStateWriteOutcome> {
  const decision = decideEventTransition(from, to);
  if (!decision.allowed) {
    return {
      ok: false,
      code: "invalid_state_transition",
      message: eventTransitionRefusalMessage(decision),
    };
  }
  const { data, error } = await sc
    .from("events")
    .update({ state: to, updated_at: isCapacityMove(decision) ? undefined : new Date().toISOString(), ...extraPatch })
    .eq("id", eventId)
    .eq("state", decision.from)
    .select("id");
  if (error) return { ok: false, code: "db_error", message: String(error.message ?? error) };
  if (!Array.isArray(data) || data.length === 0) {
    return {
      ok: false,
      code: "conflict",
      message: "The event changed while this request was in flight — reload and try again",
    };
  }
  if (["draft", "cancelled", "archived"].includes(to)) await withdrawFromEventCall(sc, eventId); return { ok: true, from: decision.from, to }; // then it is open to its staff only
}

async function syncEventState(sc: any, eventId: string, holdFreedSeat: boolean | "offered" = false): Promise<void> {
  const { data: ev, error: evErr } = await sc
    .from("events")
    .select("state, max_attendees, waitlist_enabled")
    .eq("id", eventId)
    .maybeSingle();
  if (evErr) { logger.warn({ err: evErr, eventId }, "event capacity sync: event unreadable — state left as it was"); return; } if (!ev || !["open", "full", "waitlist"].includes((ev as any).state)) return;

  const maxAttendees: number | null = (ev as any).max_attendees;
  if (!maxAttendees) { await openWithoutLimit(sc, eventId, String((ev as any).state)); return; } // unlimited

  const going = await getGoingCount(sc, eventId); if (going === null) { logger.warn({ eventId }, "event capacity sync: going count unreadable — state left as it was"); return; }  // census-trust §30.8: was 0, which reopened a full event
  const current = String((ev as any).state ?? ""); if (holdFreedSeat === true && going < maxAttendees && ["full", "waitlist"].includes(current)) { logger.warn({ eventId, state: current, going, maxAttendees }, "event capacity sync: the freed seat is HELD on this pass — the waitlist flag could not be read, or the offer to the queue failed (state left as it was, not reopened to walk-ins)"); return; } // wave 5 follow-up B: holdFreedSeat (see readWaitlistFlagForFreedSeat, freedSeatAfterPromotion)
  if (current === "open" && going < maxAttendees) { const free = await freePlaces(sc, eventId, maxAttendees, going); if (free !== null && free <= 0) await closeForQueue(sc, eventId, (ev as any).waitlist_enabled); return; } if (holdFreedSeat !== "offered" && going < maxAttendees && ["full", "waitlist"].includes(current) && (await offerFreedSeatToQueue(sc, eventId)) !== "reopen") return; // wave 5 follow-up B2: a free seat is offered to the QUEUE before the reopen below may give it to walk-ins (offerFreedSeatToQueue, end of file)
  // The capacity cycle. Reopening only happens when there is no active waitlist
  // offer — that slot is RESERVED for the offer holder, and hasActiveWaitlistOffer
  // answers `true` when it cannot read, so an outage keeps the reservation.
  //
  // The write goes through the transition authority like every other writer, and
  // is conditional on `current`: a `full` event that was cancelled between the
  // read above and this write must not be resurrected as `open`.
  //
  // REGISTRY NOTE: this ONE call site performs three EVENTS_STATE transitions —
  // -> full, -> waitlist and -> open — because `newState` is computed. The
  // state-machine registry pins all three to the contiguous block below and says
  // so in each entry; there is no separate site to point at.
  let newState: EventState = current as EventState;
  if (going >= maxAttendees) {
    newState = (ev as any).waitlist_enabled ? "waitlist" : "full";
  } else if (["full", "waitlist"].includes(current) && !(await hasActiveWaitlistOffer(sc, eventId))) {
    newState = "open";
  }
  if (newState !== current) {
    const w = await writeEventState(sc, eventId, current, newState);
    if (!w.ok) logger.warn({ eventId, from: current, to: newState, code: w.code }, "event capacity sync did not write");
  }
}

/**
 * Outcome of trying to hand the freed seat to the next person in the queue.
 *
 * `stranded` (the queue is readable and empty) and `unreadable` (the queue
 * could not be read) are DELIBERATELY different. They were the same value: the
 * queue read discarded `error`, and supabase-js RESOLVES on a database error,
 * so an unreadable event_waitlist answered "nobody is waiting" and the seat was
 * written off in silence.
 */
type PromoteOutcome =
  | { outcome: "promoted"; userId: string }
  | { outcome: "stranded" }
  | { outcome: "unreadable"; message: string }
  | { outcome: "contended" }
  | { outcome: "write_failed"; message: string };

/**
 * Promote next waitlisted user — give 24h to accept.
 *
 * The UPDATE re-asserts `offer_expires_at IS NULL` and `.select()`s, so:
 *   • two concurrent cancellations that both read the SAME next-in-queue user
 *     cannot both claim to have promoted them — the loser matches zero rows and
 *     is reported `contended`, instead of one seat quietly disappearing;
 *   • a write the database refuses is `write_failed`, not a silent success.
 * The push is sent only when a row really moved: telling someone "you have 24
 * hours to accept" when they hold no offer is worse than saying nothing.
 */
async function promoteNextWaitlisted(sc: any, eventId: string, req?: any): Promise<PromoteOutcome> {
  const { data: next, error: readErr } = await sc
    .from("event_waitlist")
    .select("user_id")
    .eq("event_id", eventId)
    .is("offer_expires_at", null)
    .order("position", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (readErr) {
    req?.log?.warn?.({ err: readErr, eventId }, "waitlist queue unreadable — seat not offered, not written off");
    return { outcome: "unreadable", message: String(readErr.message ?? readErr) };
  }
  const pick = await pickEligibleWaitlisted(sc, eventId, (next as any) ?? null, req); if (pick.outcome !== "eligible") return pick;  // census-trust §30.6: the offer goes to the first ELIGIBLE user in queue order

  const userId = pick.userId;
  const offerExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); const lockedClaim = await claimWaitlistSeatLocked(sc, eventId, userId, offerExpiresAt, req); if (lockedClaim.kind === "outcome") return lockedClaim.outcome; // wave 5 follow-up B4: under 3906 the claim is made under the event lock, only while a seat is free (claimWaitlistSeatLocked, end of file); absent, the UPDATE below runs as before
  const { data: claimed, error: updErr } = lockedClaim.kind === "claimed" ? { data: [{ user_id: userId }], error: null as any } : await sc
    .from("event_waitlist")
    .update({ offer_expires_at: offerExpiresAt })
    .eq("event_id", eventId)
    .eq("user_id", userId)
    .is("offer_expires_at", null)
    .select("user_id");
  if (updErr) {
    req?.log?.warn?.({ err: updErr, eventId, userId }, "waitlist promotion write failed — seat not offered");
    return { outcome: "write_failed", message: String(updErr.message ?? updErr) };
  }
  if (!Array.isArray(claimed) || claimed.length === 0) {
    // Someone else offered this seat between the read and the write.
    req?.log?.info?.({ eventId, userId }, "waitlist promotion lost a race — no second offer issued");
    return { outcome: "contended" };
  }

  // Notify them — only now, because only now do they actually hold the offer.
  await notifyWaitlistOffer(sc, eventId, userId, offerExpiresAt, req);
  // The push. It lives in lib/eventOfferPush.ts, so that the sweeper's two paths send the same one
  // (47-item check, D33-4; they used to send none). It goes to every phone that is still registered
  // to this person and to nobody else (D33-2, D33-6), and it honours their "plans" mute, push switch
  // and quiet hours (D33-5). It never throws: the claim above is the record.
  //
  // (This comment keeps the lines below where they were: this file is cited by line.)
  //
  //
  //
  //
  await pushWaitlistOffer(sc, eventId, userId, req?.log ?? logger, offerExpiresAt);
  return { outcome: "promoted", userId };
}

// ── Shared eligibility check ──────────────────────────────────────────────────
// Used by RSVP, waitlist-join, and join-request-approval paths to prevent
// any user from joining through a back-door that bypasses server-side gates.

type EligibilityOk   = { ok: true };
type EligibilityFail = { ok: false; errorCode: string; message: string; unavailable?: true };  // census-trust §30.6: `unavailable` = a gate input could not be read — a statement about the read, not the user

export async function checkEventEligibility(
  sc: any,
  ev: any,            // full events row (must include host_id, age_min, age_max, trust_score_min, verified_only)
  userId: string,
): Promise<EligibilityOk | EligibilityFail> {
  // Event host always has full access — bypass all viewer gates
  if (userId === ev.host_id) return { ok: true };

  // Check if user is a co_host or moderator — they also bypass viewer gates
  const { data: staffRole, error: staffErr } = await sc
    .from("event_roles")
    .select("role")
    .eq("event_id", ev.id)
    .eq("user_id", userId)
    .in("role", ["co_host", "moderator"])
    .maybeSingle();
  if (staffErr) return { ok: false, errorCode: "degraded_unavailable", message: "Event access check is temporarily unavailable", unavailable: true }; if (staffRole) return { ok: true }; // wave 5 (event reads): an unread staff role ran the viewer gates on a co-host and refused them with a verdict about the user

  // Block check
  const blockPair = ev.host_id ? await readPairExclusion(sc, userId, ev.host_id) : null; if (blockPair && !blockPair.ok) return { ok: false, errorCode: "degraded_unavailable", message: "Event access check is temporarily unavailable", unavailable: true }; if (blockPair?.ok && blockPair.ids.size > 0) { // wave 5 (event reads): an unreadable blocks table was "Cannot join this event"
    return { ok: false, errorCode: "forbidden", message: "Cannot join this event" };
  }
  // Ban check. FAIL CLOSED, for the same reason as the trust_profiles read
  // below: supabase-js RESOLVES on a database error, so discarding `error` here
  // made an unreadable event_roles indistinguishable from "this user is not
  // banned" — and a banned caller was admitted to the event during any blip.
  // A ban is the single most deliberate exclusion an organiser can express;
  // it must not evaporate because a table could not be read.
  const { data: bannedRole, error: bannedErr } = await sc
    .from("event_roles")
    .select("role")
    .eq("event_id", ev.id)
    .eq("user_id", userId)
    .eq("role", "banned")
    .maybeSingle();
  if (bannedErr) {
    return { ok: false, errorCode: "degraded_unavailable", message: "Event access check is temporarily unavailable", unavailable: true };
  }
  if (bannedRole) return { ok: false, errorCode: "forbidden", message: "You are banned from this event" }; if (ev.host_id === null) { const part = await whoIsPartOf(sc, ev.id, [userId]).catch(() => null); if (!part?.has(userId)) return part ? { ok: false, errorCode: "not_found", message: "Event not found" } : { ok: false, errorCode: "degraded_unavailable", message: "Event access check is temporarily unavailable", unavailable: true }; } // its host deleted the account: it takes nobody new, and stays for whoever has a role on it or answered it

  // Trust / age / verified gates
  const trustGatesEnabled = await eventTrustGatesRun(sc);  // census-trust §30: an UNREAD flag keeps the gates on (was two-state: unread = "gates off")
  if (trustGatesEnabled) {
    if (ev.verified_only) {
      const { data: profile, error: profileErr } = await sc.from("profiles").select("verified").eq("id", userId).maybeSingle(); if (profileErr) return { ok: false, errorCode: "degraded_unavailable", message: "Verification check is temporarily unavailable for this event", unavailable: true };  // census-trust §30.6: a failed read is not "unverified"
      if (!(profile as any)?.verified) {
        return { ok: false, errorCode: "forbidden", message: "This event is for verified users only" };
      }
    }
    if (ev.trust_score_min != null) {
      // FAIL CLOSED on an unreadable trust_profiles. supabase-js RESOLVES on a
      // database error, so the previous `const { data: tp }` discarded `error`
      // and an outage read as "no profile" -> substituted 50 -> admitted on
      // every threshold <= 50. An authorization gate must not silently open
      // because a table it depends on could not be read.
      // Through the canonical seam (census-trust A17). The fail-closed posture
      // is unchanged and is the reason the seam has to be three-state: an
      // authorization gate must be able to tell "no profile" (score defaults,
      // gate evaluates) from "could not read" (gate refuses).
      const tpRead = await getTrustProfileResult(sc, userId);
      if (tpRead.state === "unavailable") {
        return { ok: false, errorCode: "degraded_unavailable", message: "Trust check is temporarily unavailable for this event", unavailable: true };
      }
      const score = (tpRead.state === "ok" ? tpRead.profile.overall_score : null) ?? TRUST_SCORE_WHEN_NO_PROFILE;
      if (score < ev.trust_score_min) {
        return { ok: false, errorCode: "forbidden", message: `This event requires a trust score of at least ${ev.trust_score_min}` };
      }
    }
    if (ev.age_min != null || ev.age_max != null) {
      // THROUGH THE SEAM (lib/gateAge.ts). This block used to read
      // `date_of_birth` and do the arithmetic itself, which meant it could not
      // see a provider result contradicting the typed birthday — and it also
      // discarded the read's `error`, so an unreadable `profiles` produced the
      // missing-date-of-birth refusal, a statement about the user made from a
      // read that failed. The seam answers all three cases distinctly.
      const gateAge = await resolveGateAge(sc, userId);
      if (gateAge.state === "unreadable") {
        return { ok: false, errorCode: "degraded_unavailable", message: AGE_CHECK_UNAVAILABLE_MESSAGE, unavailable: true };
      }
      if (gateAge.state === "verified_minor") {
        return { ok: false, errorCode: "forbidden", message: AGE_NOT_VERIFIED_ADULT_MESSAGE };
      }
      if (gateAge.age === null) {
        return { ok: false, errorCode: "forbidden", message: "Your profile must have a date of birth to join this age-restricted event" };
      }
      const ageYears = gateAge.age;
      if (ev.age_min != null && ageYears < ev.age_min) {
        return { ok: false, errorCode: "forbidden", message: `This event requires attendees to be at least ${ev.age_min}` };
      }
      if (ev.age_max != null && ageYears > ev.age_max) {
        return { ok: false, errorCode: "forbidden", message: `This event is for attendees up to age ${ev.age_max}` };
      }
    }
  }
  return { ok: true };
}

/** Push recipients ({ userId, tokens }) for the Going/Maybe RSVPs on an event: EVERY RSVP, paged past the row cap, and a read that fails THROWS into the caller's logged catch (wave 5) — it was cut at the cap and answered "nobody" on a failed read, silently. Only those who may still hear of the event */
async function getAttendeeRecipients(
  sc: any,
  eventId: string, besides: readonly string[] = [],
): Promise<{ userId: string; tokens: (string | null | undefined)[] }[]> {
  const rsvps = await readEveryRow((from, to, count) => sc
    .from("event_rsvps")
    .select("user_id", { count })
    .eq("event_id", eventId)
    .in("status", [...HEARS_OF_CHANGES]).order("user_id", { ascending: true }).range(from, to));
  if (rsvps.error || !rsvps.data) throw new Error(`the attendees could not be read (event_rsvps): ${rsvps.error?.message ?? "no rows answered"}; nobody was told`);
  const ids = [...await whoMayHearOfEvent(sc, eventId, [...new Set([...rsvps.data.map((r: any) => String(r.user_id)), ...besides])])];
  const out: { userId: string; tokens: (string | null | undefined)[] }[] = [];
  for (let i = 0; i < ids.length; i += ATTENDEE_ID_CHUNK) { // a bounded `.in()` per read keeps the request URI short; each chunk is itself paged
    const got = await readEveryRow((from, to, count) => sc
      .from("profiles")
      .select("id, expo_push_token", { count })
      .in("id", ids.slice(i, i + ATTENDEE_ID_CHUNK))
      .not("expo_push_token", "is", null).order("id", { ascending: true }).range(from, to));
    if (got.error || !got.data) throw new Error(`the attendees' push tokens could not be read (profiles): ${got.error?.message ?? "no rows answered"}; nobody was told`);
    for (const p of got.data) if (p?.expo_push_token) out.push({ userId: String(p.id), tokens: [String(p.expo_push_token)] });
  }
  return out;
}

// ── Schemas ───────────────────────────────────────────────────────────────────

export const CreateEventSchema = z.object({
  title:           z.string().min(1).max(200),
  description:     z.string().max(2000).optional(),
  locationName:    z.string().max(300).optional(),
  locationLat:     z.number().optional(),
  locationLng:     z.number().optional(),
  startsAt:        z.string().optional(),
  endsAt:          z.string().optional(),
  coverUrl:        storedMediaRef.optional().nullable(), // the bare post-media/<path> POST /media/upload returns: z.url() refused it, so a picked photo 400'd the whole save
  coverMediaType:  z.enum(["image", "video"]).optional().nullable(),
  coverImageWidth:  z.number().int().positive().optional().nullable(),
  coverImageHeight: z.number().int().positive().optional().nullable(),
  maxAttendees:    z.number().int().positive().optional().nullable(),
  ageMin:          z.number().int().min(18).max(100).optional().nullable(),
  ageMax:          z.number().int().min(18).max(100).optional().nullable(),
  trustScoreMin:   z.number().min(0).max(100).optional().nullable(),
  verifiedOnly:    z.boolean().optional(),
  visibility:      z.enum(["public", "friends_only", "invite_only", "circle", "trip"]).default("public"),
  circleId:        z.string().uuid().optional().nullable(),
  tripId:          z.string().uuid().optional().nullable(),
  chatEnabled:     z.boolean().optional(),
  waitlistEnabled: z.boolean().optional(),
  priceType:       z.enum(["free", "external"]).optional(),
  priceUrl:        z.string().url().refine(isHttpsUrl, "Ticket URL must be an https link").optional().nullable(),
  rsvpOptions:     z.array(z.enum(["going", "maybe", "interested", "cant_go"])).optional(),
  category:           z.string().max(60).optional(),
  city:               z.string().max(100).optional(),
  country:            z.string().max(100).optional(),
  publishNow:         z.boolean().optional(),
  showHeaderPublicly: z.boolean().optional(), safetyNotes: z.string().max(1000).optional().nullable(), // the create sheet's "Safety notes": zod stripped the key, so a host's notes never reached events.safety_notes (joinMode stays stripped: no join-mode semantics exist server-side)
});

export const UpdateEventSchema = z.object({
  title:           z.string().min(1).max(200).optional(),
  description:     z.string().max(2000).nullable().optional(),
  locationName:    z.string().max(300).nullable().optional(),
  locationLat:     z.number().nullable().optional(),
  locationLng:     z.number().nullable().optional(),
  startsAt:        z.string().nullable().optional(),
  endsAt:          z.string().nullable().optional(),
  coverUrl:        storedMediaRef.nullable().optional(), // the bare post-media/<path> POST /media/upload returns: z.url() refused it, so a picked photo 400'd the whole save
  coverMediaType:  z.enum(["image", "video"]).nullable().optional(),
  coverImageWidth:  z.number().int().positive().nullable().optional(),
  coverImageHeight: z.number().int().positive().nullable().optional(),
  maxAttendees:    z.number().int().positive().nullable().optional(),
  ageMin:          z.number().int().min(18).max(100).nullable().optional(),
  ageMax:          z.number().int().min(18).max(100).nullable().optional(),
  trustScoreMin:   z.number().min(0).max(100).nullable().optional(),
  verifiedOnly:    z.boolean().optional(),
  visibility:      z.enum(["public", "friends_only", "invite_only", "circle", "trip"]).optional(),
  circleId:        z.string().uuid().nullable().optional(),
  tripId:          z.string().uuid().nullable().optional(),
  state:           z.enum(["draft", "open", "started", "completed", "cancelled", "archived"]).optional(),
  chatEnabled:     z.boolean().optional(),
  waitlistEnabled: z.boolean().optional(),
  attendeeCommentsEnabled: z.boolean().optional(),
  priceType:       z.enum(["free", "external"]).nullable().optional(),
  priceUrl:        z.string().url().nullable().optional(),
  category:           z.string().max(60).nullable().optional(),
  city:               z.string().max(100).nullable().optional(),
  country:            z.string().max(100).nullable().optional(),
  showHeaderPublicly: z.boolean().optional(), safetyNotes: z.string().max(1000).nullable().optional(), // edit: null clears the notes
});

const RsvpSchema = z.object({
  status: z.enum(["going", "maybe", "interested", "cant_go"]),
});

const RoleSchema = z.object({
  userId: z.string().uuid(),
  role:   z.enum(["co_host", "moderator", "banned"]),
});

// ── POST /api/events ──────────────────────────────────────────────────────────

router.post("/events", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const flagEnabled = await isFlagEnabled(sc, "events_enabled");
  if (!flagEnabled) { sendError(res, "feature_disabled", "Events are not enabled"); return; }

  const parsed = CreateEventSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const b = parsed.data; if (namesAnotherPersonsFile(b.coverUrl, user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } // the share image shows the cover to anyone; a new event has no generated image yet

  if (b.ageMin != null && b.ageMax != null && b.ageMax < b.ageMin) {
    sendError(res, "invalid_payload", "ageMax must be >= ageMin"); return;
  }

  // Spam / content validation (only enforced when publishing immediately)
  let there = false; if (b.publishNow && b.title) {
    const prohibitedErr = checkProhibitedContent(b.title, b.description);
    if (prohibitedErr) { sendError(res, "invalid_payload", prohibitedErr); return; }

    if (!b.startsAt) {
      sendError(res, "invalid_payload", "startsAt is required to publish an event"); return;
    }

    if (b.endsAt && b.startsAt && new Date(b.endsAt) <= new Date(b.startsAt)) {
      sendError(res, "invalid_payload", "endsAt must be after startsAt"); return;
    }

    const ticketErr = checkTicketUrl((b as any).ticketUrl ?? (b as any).priceUrl);
    if (ticketErr) { sendError(res, "invalid_payload", ticketErr); return; }

    const dup = await checkDuplicateEvent(sc, user.id, b.locationName, b.startsAt ?? null);
    if (dup === "unavailable") {
      sendError(res, "degraded_unavailable", "Could not check for a duplicate event. Please try again.");
      return;
    }
    there = dup === "duplicate"; // answered below, once it is known whether it is this very event
  }

  const initialState = b.publishNow ? "open" : "draft"; const refused = await audienceRefusal(sc, b.visibility); if (refused) { sendError(res, "invalid_payload", refused); return; } if (b.tripId && !(await isLiveTripMember(sc, b.tripId, user.id))) { sendError(res, "forbidden", NOT_ON_THE_TRIP); return; }const circle = await circleForEvent(sc, user.id, b.circleId); if (!circle.ok) { sendError(res, "forbidden", NOT_THE_HOSTS_CIRCLE); return; }

  // Everything the host chose, as it is stored: a repeat has to match all of it (sameEvent).
  const madeBefore = async () => { const made = await sameEventMade(sc, user.id, row); if (made) res.status(201).json(formatEvent(made, user.id, { goingRsvp: true })); else sendError(res, "duplicate_event", "An event with the same host, location, and time already exists"); };
  const row = {
      host_id:          user.id,
      title:            b.title,
      description:      b.description ?? null,
      location_name:    b.locationName ?? null,
      location_lat:     b.locationLat ?? null,
      location_lng:     b.locationLng ?? null,
      starts_at:        b.startsAt ?? null,
      ends_at:          b.endsAt ?? null,
      cover_url:         b.coverUrl ?? null, ...(b.coverUrl ? chosenCoverFields(b.coverUrl) : {}),
      cover_media_type:  b.coverMediaType ?? null,
      cover_image_width:  b.coverImageWidth ?? null,
      cover_image_height: b.coverImageHeight ?? null,
      max_attendees:    b.maxAttendees ?? null,
      age_min:          b.ageMin ?? null,
      age_max:          b.ageMax ?? null,
      trust_score_min:  b.trustScoreMin ?? null,
      verified_only:    b.verifiedOnly ?? false,
      visibility:       b.visibility,
      circle_id:        circle.circleId,
      trip_id:          b.tripId ?? null,
      state:            initialState,
      chat_enabled:     b.chatEnabled ?? true,
      waitlist_enabled: b.waitlistEnabled ?? true,
      price_type:       b.priceType ?? null,
      price_url:        b.priceUrl ?? null,
      rsvp_options:     b.rsvpOptions ?? ["going", "maybe", "interested", "cant_go"],
      category:             b.category ?? null,
      city:                 b.city ?? null,
      country:              b.country ?? null,
      // Public events always show header publicly; respect client preference for non-public.
      show_header_publicly: b.showHeaderPublicly ?? (b.visibility === "public"), safety_notes: b.safetyNotes?.trim() || null,
    }; if (there) { await madeBefore(); return; }
  const onceAs = b.publishNow ? await idForEvent(sc, user.id, row) : null;
  const { data: ev, error } = await sc.from("events").insert({ ...(onceAs ? { id: onceAs } : {}), ...row }).select("*").single();

  if (onceAs && error?.code === "23505") { await madeBefore(); return; } /* sent twice at the same moment */ if (error) { req.log.error({ err: error }, "create event"); sendError(res, "db_error", error.message); return; }

  // Insert cover media record into event_media (best-effort; non-fatal)
  if (b.coverUrl && b.coverMediaType) {
    await sc.from("event_media").insert({
      event_id:    (ev as any).id,
      uploader_id: user.id,
      media_url:   b.coverUrl,
      media_type:  b.coverMediaType,
      caption:     "cover",
    }).then(undefined, (e: any) => { req.log.warn({ err: e }, "insert cover event_media failed (non-fatal)"); });
  }

  // Insert host role record
  await sc.from("event_roles").insert({ event_id: (ev as any).id, user_id: user.id, role: "host" }).then(undefined, () => {});

  // Create Telegraph group chat if enabled
  if (b.chatEnabled !== false && b.publishNow) {
    await createEventChatThread(sc, (ev as any).id, b.title, user.id);
  }

  // Language detection — fire-and-forget; sets events.original_language for translation.
  if (b.title?.trim()) {
    const _sc = getServiceClient();
    if (_sc) {
      const textToDetect = b.description ? `${b.title} ${b.description}` : b.title;
      detectAndStoreLanguage(_sc, 'event', (ev as any).id, textToDetect, req.log).catch(() => {});
    }
  }

  // Creator is always the host → participant view
  res.status(201).json(formatEvent(ev as any, user.id, { goingRsvp: true }));
});

// Saved cards and browse cards share the host, ban and eligibility checks.
// A saved card can also have a private invitation or a scoped membership.
async function filterEventCards(
  req: import("express").Request, res: import("express").Response | null,
  sc: NonNullable<ReturnType<typeof getServiceClient>>, user: { id: string },
  rows: any[], saved?: Map<string, string>, knownBlocks?: ExclusionSet, perEvent = false, // perEvent: a gate input that cannot be read is a 503 only for an event it decides, and is one then, as on the event page
) {
  // ── Batched visibility filtering ────────────────────────────────────────────
  // Same rules as the old per-row loop (block → friends_only → eligibility with
  // staff bypass, ban, and trust/age/verified gates) but with a fixed number of
  // queries regardless of page size — important now that city is optional and
  // the default feed can return a full unfiltered page.
  const otherHostIds = [...new Set(rows.map((e: any) => e.host_id as string))].filter((h) => h && h !== user.id); // host_id is null once the host deleted the account. One null among the ids and the database refuses the read: the whole list would fail

  // Blocks in either direction. Both queries discarded `error`, so an
  // unreadable `blocks` table produced an EMPTY blockedHosts set — identical to
  // "nobody is blocked" — and the feed served events hosted by people the
  // caller has blocked, or who have blocked them.
  //
  // Every row in this response is attributable to a host and every host is
  // block-scoped, so there is no narrower honest answer available here: showing
  // the page unfiltered leaks, and showing an empty page is a false statement
  // ("there are no events") that the client renders and caches as fact. This is
  // shape 3 in lib/exclusionSet — refuse, retryably.
  const blockExclusions = knownBlocks ?? await readBlockExclusions(sc, user.id, { among: otherHostIds });
  if (!blockExclusions.ok) {
    if (res) sendExclusionsUnavailable(req, res, blockExclusions, saved ? "GET /events/saved host filter" : "GET /events feed host filter");
    return;
  }
  const blockedHosts = blockExclusions.ids;

  // Friendships, only for hosts of friends_only events
  const friendsOnlyHosts = [...new Set(
    rows.filter((e: any) => e.visibility === "friends_only" && e.host_id && e.host_id !== user.id)
        .map((e: any) => e.host_id as string),
  )];
  const friendHosts = new Set<string>();
  if (friendsOnlyHosts.length > 0) {
    const [f1, f2] = await Promise.all([
      sc.from("user_friendships").select("user_b").eq("user_a", user.id).in("user_b", friendsOnlyHosts),
      sc.from("user_friendships").select("user_a").eq("user_b", user.id).in("user_a", friendsOnlyHosts),
    ]); if ((f1 as any).error || (f2 as any).error) throw new EventAccessUnavailableError("user_friendships", (f1 as any).error ?? (f2 as any).error); // wave 5 (event reads): an unread friendship hid every friends-only event in silence
    for (const f of (((f1 as any).data as any[]) ?? [])) friendHosts.add(f.user_b as string);
    for (const f of (((f2 as any).data as any[]) ?? [])) friendHosts.add(f.user_a as string);
  }

  // Viewer's roles across the listed events (staff bypass / banned)
  const allEventIds = rows.map((e: any) => e.id as string);

  // BUG AY fix: `events.going_count` is a cached counter maintained by the
  // RSVP write paths, but it can drift from the real event_rsvps rows (e.g.
  // seeded/demo data, or a write path that updates one but not the other).
  // The detail endpoint (GET /api/events/:id) always computes its `going`
  // count live from event_rsvps, so the list/card endpoint must do the same
  // — otherwise the Pulse card and the detail screen can show two different
  // numbers for the same event. Overwrite the cached column with a live
  // per-event count before ranking/formatting.
  if (!saved && allEventIds.length > 0) {
    const { data: liveGoingRows, error: liveGoingErr } = await sc
      .from("event_rsvps")
      .select("event_id")
      .in("event_id", allEventIds)
      .eq("status", "going"); if (liveGoingErr) req.log?.warn({ err: liveGoingErr }, "list events: live going counts unreadable — serving the stored going_count, never 0");
    const liveGoingCounts = new Map<string, number>();
    for (const r of ((liveGoingRows as any[]) ?? [])) {
      const eid = r.event_id as string;
      liveGoingCounts.set(eid, (liveGoingCounts.get(eid) ?? 0) + 1);
    }
    if (!liveGoingErr) for (const ev of rows) {
      (ev as any).going_count = liveGoingCounts.get(ev.id as string) ?? 0;
    }
  }

  const eventRoles = new Map<string,string>();
  if (allEventIds.length > 0) {
    const { data: roles, error: rolesErr } = await sc.from("event_roles")
      .select("event_id, role").eq("user_id", user.id).in("event_id", allEventIds);
    if (rolesErr || !Array.isArray(roles)) {
      req.log?.error({ err: rolesErr }, "list events: event_roles unreadable — refusing");
      if (res) sendError(res, "degraded_unavailable", "Event visibility could not be checked. Please try again.");
      return;
    }
    for (const r of roles) {
      if (!r.event_id || typeof r.role !== "string" || !r.role || eventRoles.has(r.event_id))
        throw new EventAccessUnavailableError("event_roles", "ambiguous role");
      eventRoles.set(r.event_id, r.role);
    }
  }
  const visible = saved ? await savedEventIds(sc, rows, user.id, eventRoles, friendHosts, saved) : undefined;

  // Viewer gate inputs — fetched once, only when some event actually has gates
  const needsGates = rows.some((e: any) =>
    e.host_id !== user.id && (e.verified_only || e.trust_score_min != null || e.age_min != null || e.age_max != null));
  let trustGatesEnabled = false;
  let viewerVerified = false;
  let viewerAge: number | null = null;
  let viewerTrust = 50; let unread = { profiles: null as unknown, trust: false, age: false };
  if (needsGates) {
    trustGatesEnabled = await eventTrustGatesRun(sc);  // census-trust §30: an UNREAD flag keeps the gates on
    if (trustGatesEnabled) {
      // THE EIGHTH GATE, and it was already here. The brief for this change
      // named seven; this file carries a third age gate — the one that decides
      // which age-restricted events a viewer SEES — and it read
      // `date_of_birth` the same way the other two did. It is routed through
      // the seam with them, because a fix that leaves a known sibling behind is
      // the shape of defect being fixed.
      const [profileRes, tpRes, ageSignal] = await Promise.all([
        sc.from("profiles").select("verified, date_of_birth").eq("id", user.id).maybeSingle(),
        getTrustProfileResult(sc, user.id),
        // Only the SIGNAL is read here, not a second copy of the profile:
        // `resolveGateAge` would have read `profiles` again alongside the read
        // on the line above. This is the seam's "caller already holds the row"
        // path — the same one routes/requests.ts and routes/profile.ts use —
        // and it keeps this gate at two reads rather than three.
        readVerifiedAgeSignal(sc, user.id),
      ]);
      if ((profileRes as any).error && !perEvent) throw new EventAccessUnavailableError("profiles", (profileRes as any).error); const profile = (profileRes as any).data; // wave 5 (event reads): an unread profile hid every verified-only / age-gated event in silence
      viewerVerified = !!profile?.verified;
      // WAS: "Ranking/visibility input rather than an authorization gate, so
      // this one is left substituting rather than failing closed." It is not a
      // ranking input. Sixteen lines down, `viewerTrust < ev.trust_score_min`
      // DECIDES WHETHER AN EVENT IS SHOWN — the same predicate the join gate at
      // :726 and the waitlist gate at :3187 both fail CLOSED on, in this file.
      // Substituting the neutral 50 for an unreadable table admits the viewer to
      // every event with a threshold at or below 50, which is most of them.
      //
      // The three now agree: unreadable is refused, absent is 50.
      if (tpRes.state === "unavailable" && !perEvent) {
        if (res) sendError(res, "degraded_unavailable", "Event visibility could not be checked. Please try again.");
        return;
      }
      viewerTrust = (tpRes.state === "ok" ? tpRes.profile.overall_score : null) ?? TRUST_SCORE_WHEN_NO_PROFILE;
      // `null` here already means "hide every age-restricted event" (the filter
      // below returns false on it), so collapsing a contradiction or an outage
      // to null is the fail-closed answer and tells the viewer nothing untrue —
      // the events simply are not listed. `perEvent` says 503 for the outage.
      const gateAge = gateAgeFrom(profile?.date_of_birth, ageSignal); viewerAge = ageForFailClosedFilter(gateAge); if (perEvent) unread = { profiles: (profileRes as any).error, trust: tpRes.state === "unavailable", age: gateAge.state === "unreadable" };
    }
  }

  return rows.filter((ev: any) => {
    if (ev.host_id === user.id) return true; if (!visible && !ev.host_id) return false; // nobody hosts it any more: the feed offers it to nobody. In a list of what somebody already has, `visible` decides
    if (blockedHosts.has(ev.host_id as string)) return false;
    if (visible ? !visible.has(ev.id) : ev.visibility === "friends_only" && !friendHosts.has(ev.host_id)) return false;
    const role = eventRoles.get(ev.id);
    if (role === "co_host" || role === "moderator") return true;
    if (role === "banned") return false;
    if (trustGatesEnabled) {
      if (ev.verified_only && unread.profiles) throw new EventAccessUnavailableError("profiles", unread.profiles); if (ev.verified_only && !viewerVerified) return false;
      if (ev.trust_score_min != null && unread.trust) throw new EventAccessUnavailableError("trust_profiles", "unreadable"); if (ev.trust_score_min != null && viewerTrust < ev.trust_score_min) return false;
      if (ev.age_min != null || ev.age_max != null) {
        if (unread.profiles || unread.age) throw new EventAccessUnavailableError(unread.profiles ? "profiles" : "identity_verifications", unread.profiles ?? "unreadable"); if (viewerAge == null) return false;
        if (ev.age_min != null && viewerAge < ev.age_min) return false;
        if (ev.age_max != null && viewerAge > ev.age_max) return false;
      }
    }
    return true;
  });
}

// ── GET /api/events ───────────────────────────────────────────────────────────

router.get("/events", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const sessionId = randomUUID();

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  // Browse states only. `state` is caller-supplied and is spliced straight into
  // the PostgREST .in() filter below, so without an allowlist `?state=draft`
  // (or cancelled, or archived) turned this feed into a reader for other hosts'
  // unpublished events — precisely the states every sibling browse route
  // hard-excludes, and which canViewEvent refuses on the detail endpoint.
  // An unrecognised value falls back to the default rather than 400ing, so no
  // existing client breaks on a typo.
  const stateParam = (req.query.state as string) ?? "open";
  const state    = (stateParam === "all" || BROWSE_STATES.includes(stateParam)) ? stateParam : "open";
  const city     = (req.query.city as string | undefined) ?? null;
  const countryScope = readCountryScope(req.query.countryCode); // opt-in destination scope; refused when malformed, never ignored (that would widen it)
  if (!countryScope.ok) { sendError(res, "invalid_payload", "countryCode must be an ISO 3166-1 alpha-2 code"); return; }
  const category = (req.query.category as string) ?? null;

  const dateFrom = (req.query.dateFrom as string) ?? null;
  const dateTo   = (req.query.dateTo as string) ?? null;

  // Fetch a larger candidate pool so the ranker has meaningful diversity to
  // work with — the final page slice happens after rankCandidates().
  // starts_at is kept as a secondary sort so the DB returns chronologically
  // sensible rows before ranking applies the actionability kernel.
  const RANK_POOL_SIZE = 200;
  let query = sc
    // perf-trim: explicit column list replaces SELECT * — only columns consumed by formatEvent
    // and the ranking pipeline are fetched; unused DB columns stay server-side
    .from("events")
    .select(
      "id, host_id, title, description, location_name, location_lat, location_lng, " +
      "starts_at, ends_at, cover_url, cover_media_type, max_attendees, age_min, age_max, " +
      "trust_score_min, verified_only, visibility, state, chat_enabled, chat_thread_id, " +
      "waitlist_enabled, price_type, price_url, safety_notes, rsvp_options, going_count, " +
      "waitlist_count, category, city, country, show_exact_location, rsvp_closed, " +
      "tags, created_at, updated_at",
    )
    .in("state", state === "all" ? BROWSE_STATES : [state])
    .in("visibility", ["public", "friends_only"])
    .limit(RANK_POOL_SIZE); if (!dateFrom && state !== "completed" && !(Date.parse(dateTo ?? "") < Date.now())) query = query.or(pagedEventWindow(page)).order(SORT_WHAT_IS_FOUND); // no date asked for: what is over is left out, or it fills the pool. Whoever wants it asks for state=completed, or for a date

  query = query.order("starts_at", { ascending: state !== "completed", nullsFirst: false }).order("id");
  if (city)     query = query.ilike("city", `%${city}%`);
  if (countryScope.code) query = query.or(`country.ilike.${countryPatterns(countryScope.code).join(",country.ilike.")}`);
  if (category) query = query.eq("category", category);
  if (dateFrom) query = query.gte("starts_at", dateFrom);
  if (dateTo)   query = query.lte("starts_at", dateTo);

  const { data: events, error } = await query;

  if (error) { req.log.error({ err: error }, "list events"); sendError(res, "db_error", error.message); return; }

  const filtered = await filterEventCards(req, res, sc, user, events ?? []);
  if (!filtered) return;

  // Fetch user RSVPs and waitlist positions for these events
  const eventIds = filtered.map((e: any) => e.id as string);
  let rsvpMap: Record<string, string> = {};
  let waitlistPositionMap: Record<string, number> = {};
  if (eventIds.length > 0) {
    const [rsvpResult, waitlistResult] = await Promise.all([
      sc.from("event_rsvps").select("event_id, status").eq("user_id", user.id).in("event_id", eventIds),
      sc.from("event_waitlist").select("event_id, position").eq("user_id", user.id).in("event_id", eventIds),
    ]); if ((rsvpResult as any).error || (waitlistResult as any).error) throw new EventAccessUnavailableError((rsvpResult as any).error ? "event_rsvps" : "event_waitlist", (rsvpResult as any).error ?? (waitlistResult as any).error); // wave 5 (event reads): an unread RSVP / queue place was served as none
    for (const r of ((rsvpResult as any).data as any[]) ?? []) {
      rsvpMap[(r as any).event_id as string] = (r as any).status as string;
    }
    for (const w of ((waitlistResult as any).data as any[]) ?? []) {
      waitlistPositionMap[(w as any).event_id as string] = (w as any).position as number;
    }
  }

  await leaveOutUnchosen(sc, user.id, filtered, rsvpMap); // Batch-fetch saved state for this user across these events
  let savedEventIds = new Set<string>(); let savedUnread = false; // wave 5 (event reads): a bookmark is side data (class c) — an unread saved state is `isSaved: null`, never false, and the feed is kept
  if (eventIds.length > 0) {
    try {
      const { data: userCols, error: colsErr } = await sc
        .from("collections")
        .select("id")
        .eq("owner_id", user.id); if (colsErr) throw colsErr;
      const colIds = ((userCols ?? []) as any[]).map((c) => c.id as string);
      if (colIds.length > 0) {
        const { data: savedItems, error: savedErr } = await sc
          .from("collection_items")
          .select("entity_id")
          .eq("entity_type", "event")
          .in("collection_id", colIds)
          .in("entity_id", eventIds); if (savedErr) throw savedErr;
        for (const s of (savedItems ?? []) as any[]) savedEventIds.add(s.entity_id as string);
      }
    } catch (err) { savedUnread = true; req.log?.warn({ err }, "list events: saved state unreadable — isSaved served as null (unknown), the feed kept");
      // wave 5 (event reads): was "non-fatal — isSaved defaults to false"; an unread saved state is unknown (null), not "not saved"
    }
  }

  // Batch-fetch host profiles for display on cards
  const hostIds = [...new Set(filtered.map((e: any) => e.host_id as string))];
  const hostProfileMap: Record<string, { name?: string | null; handle?: string | null; avatar_url?: string | null }> = {};

  // Batch-fetch host trust scores for rankCandidates' authorTrustScore signal.
  // Missing scores contribute 0 to rank — never a crash (portavaRank spec §42).
  const hostTrustMap = new Map<string, number>();

  if (hostIds.length > 0) {
    const [hpsResult, trustRead] = await Promise.all([
      sc.from("profiles").select("id, name, handle, avatar_url").in("id", hostIds),
      // Through the canonical seam (census-trust A17). The read this replaces
      // was wrapped in a try/catch that returned `{ data: null }` — DEAD CODE on
      // a client that RESOLVES rather than throws, so a database failure never
      // reached the catch and arrived as an empty list instead. Every host then
      // ranked with no trust signal, which for a RANKING input is a tolerable
      // outcome and an intolerable way to arrive at it: nothing said so.
      getDisplayTrustScores(sc, hostIds),
    ]);
    const allowedNames = await nameVisibilitySet(sc, hostIds);
    if ((hpsResult as any).error) req.log?.warn({ err: (hpsResult as any).error }, "list events: host profiles unreadable — cards served without host names"); for (const p of ((hpsResult as any).data as any[]) ?? []) hostProfileMap[p.id as string] = sanitizeIdentity(p, allowedNames, user.id);
    if (trustRead.state === "ok") {
      for (const [id, score] of trustRead.scores) hostTrustMap.set(id, score);
    } else {
      // Ranking signal only (portavaRank §42: "missing scores contribute 0 to
      // rank"), so the list still serves — without the term, and audibly.
      req.log?.warn?.(
        { reason: trustRead.reason, hosts: hostIds.length },
        "event ranking: host trust scores unavailable — ranking without the trust signal rather than treating every host as untrusted",
      );
    }
  }

  // ── Portava ranking (spec §42) ────────────────────────────────────────────
  // Load viewer signals (follows + interest tags) then route the filtered
  // candidate pool through rankCandidates(). starts_at chronological order
  // is preserved as a tiebreaker via the actionability kernel — events
  // starting soon from trusted hosts rank above stale or low-trust events.

  let followedIds = new Set<string>();
  try {
    const { data: followRows, error: followErr } = await sc
      .from("user_follows")
      .select("following_id")
      .eq("follower_id", user.id); if (followErr) req.log?.warn({ err: followErr }, "event ranking: follows unreadable — ranking without the follow signal");
    for (const row of (followRows as any[]) ?? []) followedIds.add(row.following_id as string);
  } catch { /* non-fatal */ }

  let interestTags = new Set<string>();
  try {
    const { data: prefRow, error: prefErr } = await sc
      .from("compass_user_preferences")
      .select("interests")
      .eq("user_id", user.id)
      .maybeSingle(); if (prefErr) req.log?.warn({ err: prefErr }, "event ranking: interests unreadable — ranking without the interest signal");
    const interests: string[] = (prefRow as any)?.interests ?? [];
    interestTags = new Set(interests.map((t: string) => t.toLowerCase()));
  } catch { /* non-fatal */ }

  const viewerContext: ViewerContext = {
    userId: user.id,
    city: city ? city.toLowerCase() : undefined,
    followedIds,
    interestTags,
  };

  type EventCandidate = RankCandidate & { __ev: any };
  const eventCandidates: EventCandidate[] = filtered.map((ev: any) => ({
    id: ev.id as string,
    kind: "event" as const,
    startsAt: (ev.starts_at as string | null) ?? null,
    createdAt: (ev.created_at as string | null) ?? null,
    city: ev.city ? (ev.city as string).toLowerCase() : null,
    category: (ev.category as string | null) ?? null,
    authorId: (ev.host_id as string | null) ?? null,
    authorTrustScore: hostTrustMap.get(ev.host_id as string) ?? null,
    hasCapacity: ev.max_attendees == null || ((ev.going_count ?? 0) as number) < (ev.max_attendees as number),
    tags: Array.isArray(ev.tags) ? (ev.tags as string[]).map((t) => t.toLowerCase()) : [],
    __ev: ev,
  }));

  const rankedScored = rankCandidates(eventCandidates, viewerContext);
  const rankedEvents = rankedScored.map((s) => (s.candidate as EventCandidate).__ev);

  // Paginate the ranked result — log only what is actually served
  const pagedEvents = rankedEvents.slice(offset, offset + limit);
  const delivered = req.query.surface === 'pulse'
    ? await legacyPage(req,res,user.id,'pulse',null,city,pagedEvents)
    : {events:pagedEvents};
  if (!delivered) return;
  const deliveredIds = new Set(delivered.events.map(e=>e.id));
  void logImpression(rankedScored.slice(offset, offset + limit).filter(s=>deliveredIds.has(s.candidate.id)), user.id, "events", sessionId);

  sendEventMenu(res, {
    ...delivered,
    events: delivered.events.map((ev: any) => ({
      ...formatEvent(ev, user.id, { hostProfile: hostProfileMap[ev.host_id as string] }),
      myRsvp:              rsvpMap[ev.id] ?? null,
      myWaitlistPosition:  waitlistPositionMap[ev.id] ?? null,
      isSaved:             savedUnread ? null : savedEventIds.has(ev.id as string), // null: the saved state could not be read (wave 5, event reads)
    })),
    page,
    limit,
    sessionId,
  }, req.query.surface === "pulse" ? req.app.locals.masterRankingShadow : undefined, () => ({
    viewerId: user.id, surface: "pulse", city, tripId: null, eventIds: eventCandidates.map(row => row.id),
    deviceSession: sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim()),
    eventVersions: Object.fromEntries(filtered.map(e => [e.id, e.updated_at])),
  }));
});

// ── GET /api/events/city/:city ───────────────────────────────────────────────
// Convenience alias for the main list endpoint filtered to a specific city.

router.get("/events/city/:city", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const city     = req.params.city;
  const page     = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit    = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset   = (page - 1) * limit;
  const category = (req.query.category as string) ?? null; const inWindow = pagedEventWindow(page);

  // perf-trim: explicit column list replaces SELECT * — only formatEvent fields fetched
  const browse = () => { let query = sc
    .from("events")
    .select(
      "id, host_id, title, description, location_name, location_lat, location_lng, " +
      "starts_at, ends_at, cover_url, cover_media_type, max_attendees, age_min, age_max, " +
      "trust_score_min, verified_only, visibility, state, chat_enabled, chat_thread_id, " +
      "waitlist_enabled, price_type, price_url, safety_notes, rsvp_options, going_count, " +
      "waitlist_count, category, city, country, show_exact_location, rsvp_closed, " +
      "tags, created_at, updated_at",
    )
    .not("state", "in", '("draft","cancelled","archived")')
    .in("visibility", ["public","friends_only"])
    .ilike("city", `%${city}%`).or(inWindow) // what is over is left out: it came first and pushed tonight's out of the pages the app reads
    .order(SORT_WHAT_IS_FOUND).order("starts_at", { ascending: true, nullsFirst: false }).order("id", { ascending: true });

  if (category) query = query.eq("category", category);
  return query; };
  const own = await viewableEventPage(req, res, sc, user, browse, offset, limit); if (own === "answered") return;
  const { data: events, error } = own;
  if (error) { req.log.error({ err: error }, "city events"); sendError(res, "db_error", error.message); return; }

  const filtered: any[] = [];
  for (const ev of (events as any[]) ?? []) {
    if (!(ev as any).host_id || await isBlocked(sc, user.id, (ev as any).host_id)) continue; // without a host it is offered to nobody new
    if ((ev as any).visibility === "friends_only" && (ev as any).host_id !== user.id) {
      const { data: friendship, error: friendErr } = await sc
        .from("user_friendships")
        .select("user_a")
        .or(`and(user_a.eq.${user.id},user_b.eq.${(ev as any).host_id}),and(user_b.eq.${user.id},user_a.eq.${(ev as any).host_id})`)
        .maybeSingle(); if (friendErr) throw new EventAccessUnavailableError("user_friendships", friendErr);
      if (!friendship) continue;
    }
    const elig = await checkEventEligibility(sc, ev as any, user.id);
    if (!elig.ok) { if (elig.unavailable) throw new EventAccessUnavailableError("eligibility", elig.message); continue; } // wave 5 (event reads): an unread gate input dropped the event in silence
    filtered.push(ev);
  }

  const cityEventIds = filtered.map((e: any) => e.id as string);
  let cityRsvpMap: Record<string, string> = {};
  let cityWaitlistPositionMap: Record<string, number> = {};
  if (cityEventIds.length > 0) {
    const [cityRsvpResult, cityWaitlistResult] = await Promise.all([
      sc.from("event_rsvps").select("event_id, status").eq("user_id", user.id).in("event_id", cityEventIds),
      sc.from("event_waitlist").select("event_id, position").eq("user_id", user.id).in("event_id", cityEventIds),
    ]); if ((cityRsvpResult as any).error || (cityWaitlistResult as any).error) throw new EventAccessUnavailableError((cityRsvpResult as any).error ? "event_rsvps" : "event_waitlist", (cityRsvpResult as any).error ?? (cityWaitlistResult as any).error);
    for (const r of ((cityRsvpResult as any).data as any[]) ?? []) {
      cityRsvpMap[(r as any).event_id as string] = (r as any).status as string;
    }
    for (const w of ((cityWaitlistResult as any).data as any[]) ?? []) {
      cityWaitlistPositionMap[(w as any).event_id as string] = (w as any).position as number;
    }
  }

  // BUG AY fix: same cached-vs-live going_count drift as the main list
  // endpoint — recompute from event_rsvps so this alias never disagrees
  // with the detail screen either.
  if (cityEventIds.length > 0) {
    const { data: liveGoingRows, error: liveGoingErr } = await sc
      .from("event_rsvps")
      .select("event_id")
      .in("event_id", cityEventIds)
      .eq("status", "going"); if (liveGoingErr) req.log?.warn({ err: liveGoingErr }, "city events: live going counts unreadable — serving the stored going_count, never 0");
    const liveGoingCounts = new Map<string, number>();
    for (const r of ((liveGoingRows as any[]) ?? [])) {
      const eid = (r as any).event_id as string;
      liveGoingCounts.set(eid, (liveGoingCounts.get(eid) ?? 0) + 1);
    }
    if (!liveGoingErr) for (const ev of filtered) {
      (ev as any).going_count = liveGoingCounts.get(ev.id as string) ?? 0;
    }
  }

  res.json({
    events: filtered.map((e: any) => ({
      ...formatEvent(e, user.id),
      myRsvp:             cityRsvpMap[e.id] ?? null,
      myWaitlistPosition: cityWaitlistPositionMap[e.id] ?? null,
    })),
    page,
    limit,
  });
});

// ── GET /api/events/nearby ────────────────────────────────────────────────────
// Returns events within an approximate bounding box (degrees ≈ km at equator).

router.get("/events/nearby", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const lat = parseFloat((req.query.lat as string) ?? "");
  const lng = parseFloat((req.query.lng as string) ?? "");
  const radiusKm = Math.min(200, Math.max(1, parseFloat((req.query.radiusKm as string) ?? "50")));

  if (isNaN(lat) || isNaN(lng)) {
    sendError(res, "invalid_payload", "lat and lng query params are required"); return;
  }

  // ~1 degree latitude ≈ 111 km; longitude offset varies by lat
  const latDelta = radiusKm / 111;
  const lngDelta = radiusKm / (111 * Math.cos((lat * Math.PI) / 180));

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit; const inWindow = pagedEventWindow(page);

  const browse = () => sc
    .from("events")
    .select("*")
    .not("state", "in", '("draft","cancelled","archived")')
    .in("visibility", ["public","friends_only"])
    .gte("location_lat", lat - latDelta)
    .lte("location_lat", lat + latDelta)
    .or(eastOf(lng - lngDelta))
    .lte("location_lng", lng + lngDelta).or(inWindow) // as in the city list
    .order(SORT_WHAT_IS_FOUND).order("starts_at", { ascending: true, nullsFirst: false }).order("id", { ascending: true });
  const own = await viewableEventPage(req, res, sc, user, browse, offset, limit); if (own === "answered") return;
  const { data: events, error } = own;
  if (error) { req.log.error({ err: error }, "nearby events"); sendError(res, "db_error", error.message); return; }

  const filtered: any[] = [];
  for (const ev of (events as any[]) ?? []) {
    if (!(ev as any).host_id || await isBlocked(sc, user.id, (ev as any).host_id)) continue; // without a host it is offered to nobody new
    if ((ev as any).visibility === "friends_only" && (ev as any).host_id !== user.id) {
      const { data: friendship, error: friendErr } = await sc
        .from("user_friendships")
        .select("user_a")
        .or(`and(user_a.eq.${user.id},user_b.eq.${(ev as any).host_id}),and(user_b.eq.${user.id},user_a.eq.${(ev as any).host_id})`)
        .maybeSingle(); if (friendErr) throw new EventAccessUnavailableError("user_friendships", friendErr);
      if (!friendship) continue;
    }
    const elig = await checkEventEligibility(sc, ev as any, user.id);
    if (!elig.ok) { if (elig.unavailable) throw new EventAccessUnavailableError("eligibility", elig.message); continue; } // wave 5 (event reads): an unread gate input dropped the event in silence
    filtered.push(ev);
  }

  const nearbyEventIds = filtered.map((e: any) => e.id as string);
  let nearbyRsvpMap: Record<string, string> = {};
  let nearbyWaitlistPositionMap: Record<string, number> = {};
  if (nearbyEventIds.length > 0) {
    const [nearbyRsvpResult, nearbyWaitlistResult] = await Promise.all([
      sc.from("event_rsvps").select("event_id, status").eq("user_id", user.id).in("event_id", nearbyEventIds),
      sc.from("event_waitlist").select("event_id, position").eq("user_id", user.id).in("event_id", nearbyEventIds),
    ]); if ((nearbyRsvpResult as any).error || (nearbyWaitlistResult as any).error) throw new EventAccessUnavailableError((nearbyRsvpResult as any).error ? "event_rsvps" : "event_waitlist", (nearbyRsvpResult as any).error ?? (nearbyWaitlistResult as any).error);
    for (const r of ((nearbyRsvpResult as any).data as any[]) ?? []) {
      nearbyRsvpMap[(r as any).event_id as string] = (r as any).status as string;
    }
    for (const w of ((nearbyWaitlistResult as any).data as any[]) ?? []) {
      nearbyWaitlistPositionMap[(w as any).event_id as string] = (w as any).position as number;
    }
  }

  res.json({
    events: filtered.map((e: any) => ({
      ...formatEvent(e, user.id),
      myRsvp:             nearbyRsvpMap[e.id] ?? null,
      myWaitlistPosition: nearbyWaitlistPositionMap[e.id] ?? null,
    })),
    page,
    limit,
  });
});

// ── GET /api/events/search ────────────────────────────────────────────────────

router.get("/events/search", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const q = ((req.query.q as string) ?? "").trim();
  if (q.length < 2) { sendError(res, "invalid_payload", "q must be at least 2 characters"); return; }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const inWindow = pagedEventWindow(page); // Fetch without DB-level pagination so friendship/block filtering produces a
  // consistent result set before we slice — DB range + post-filter double-slices.
  const { data: byTitle, error: titleErr } = await sc
    .from("events")
    .select("*")
    .not("state", "in", '("draft","cancelled","archived")')
    .in("visibility", ["public","friends_only"]).or(inWindow)
    .ilike("title", `%${q}%`)
    .order("starts_at", { ascending: true, nullsFirst: false }); if (titleErr) { req.log.error({ err: titleErr }, "search events"); sendError(res, "db_error", titleErr.message); return; } // wave 5 (event reads): was "no events match"

  const { data: byCity, error: cityErr } = await sc
    .from("events")
    .select("*")
    .not("state", "in", '("draft","cancelled","archived")')
    .in("visibility", ["public","friends_only"]).or(inWindow)
    .ilike("city", `%${q}%`)
    .order("starts_at", { ascending: true, nullsFirst: false }); if (cityErr) { req.log.error({ err: cityErr }, "search events"); sendError(res, "db_error", cityErr.message); return; }

  // Merge, dedupe, enforce friendship + block + eligibility — then paginate
  const seen = new Set<string>();
  const merged: any[] = [];
  for (const ev of [...((byTitle as any[]) ?? []), ...((byCity as any[]) ?? [])]) {
    if (seen.has((ev as any).id)) continue;
    seen.add((ev as any).id);
    if (!(ev as any).host_id || await isBlocked(sc, user.id, (ev as any).host_id)) continue; // without a host it is offered to nobody new
    if ((ev as any).visibility === "friends_only" && (ev as any).host_id !== user.id) {
      const { data: friendship, error: friendErr } = await sc
        .from("user_friendships")
        .select("user_a")
        .or(`and(user_a.eq.${user.id},user_b.eq.${(ev as any).host_id}),and(user_b.eq.${user.id},user_a.eq.${(ev as any).host_id})`)
        .maybeSingle(); if (friendErr) throw new EventAccessUnavailableError("user_friendships", friendErr);
      if (!friendship) continue;
    }
    const elig = await checkEventEligibility(sc, ev as any, user.id);
    if (!elig.ok) { if (elig.unavailable) throw new EventAccessUnavailableError("eligibility", elig.message); continue; } // wave 5 (event reads): an unread gate input dropped the event in silence
    merged.push(ev);
  }

  // Single pagination step after full merge+filter
  res.json({ events: merged.slice(offset, offset + limit).map((e: any) => formatEvent(e, user.id)), page, limit, q });
});

// ── GET /api/events/me ────────────────────────────────────────────────────────

router.get("/events/me", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const limit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));

  const past = asksForPast(req); // the coming ones; the ones that are over are asked for with ?past=true
  const [hostedResult, rsvpResult, oldDrafts] = await Promise.all([
    sc.from("events").select("*")
      .eq("host_id", user.id)
      .not("state", "in", '("cancelled","archived")').or(eventWindow(past, true))
      .order("starts_at", { ascending: !past, nullsFirst: false }).order("id").limit(limit),
    sc.from("event_rsvps").select("event_id")
      .eq("user_id", user.id)
      .eq("status", "going"), past ? { data: [], error: null } : sc.from("events").select("*").eq("host_id", user.id).eq("state", "draft").or(eventWindow(true)).order("starts_at", { ascending: false }).order("id").limit(limit),
  ]); { const meErr = (hostedResult as any).error ?? (rsvpResult as any).error ?? oldDrafts.error; if (meErr) { req.log.error({ err: meErr }, "my events"); sendError(res, "db_error", meErr.message); return; } } // wave 5 (event reads): an unread list was "no events"

  const hosted = ((hostedResult as any).data ?? []) as any[];
  const rsvpIds = (((rsvpResult as any).data ?? []) as any[]).map((r: any) => r.event_id as string);

  // An answer that is stored does not open an event for good: the host may have blocked this
  // person since, or a circle or a trip may be left. So the event page's gate decides.
  const open = await openGoingEvents(req, res, sc, user, rsvpIds, past);
  if (!open) return; // the refusal is sent
  const attending = open.slice(0, limit);

  const hostedIds = new Set(hosted.map((e: any) => e.id as string));
  const combined = [...hosted, ...attending.filter((e: any) => !hostedIds.has(e.id as string)), ...((oldDrafts.data ?? []) as any[])]; // own drafts and postponed events under an old date come last and take no place of a coming one

  // All events here are ones the viewer hosts or attends → always participant view.
  // Include myRsvp so the response matches the EventListItem contract used by list cards.
  const goingSet = new Set(rsvpIds);
  res.json({
    events: combined.map((e: any) => ({
      ...formatEvent(e, user.id, { goingRsvp: true }),
      myRsvp: goingSet.has(e.id as string) ? "going" : null,
    })),
  });
});

// ── GET /api/events/hosting ───────────────────────────────────────────────────

router.get("/events/hosting", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;
  const state  = (req.query.state as string) ?? null;

  let query = sc.from("events").select("*").eq("host_id", user.id)
    .order("starts_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (state) query = query.eq("state", state);

  const { data: events, error } = await query;
  if (error) { req.log.error({ err: error }, "hosting events"); sendError(res, "db_error", error.message); return; }

  res.json({ events: ((events as any[]) ?? []).map((e: any) => formatEvent(e, user.id, { goingRsvp: true })), page, limit });
});

// ── GET /api/events/joined ────────────────────────────────────────────────────

router.get("/events/joined", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: rsvps, error: rsvpsErr } = await sc.from("event_rsvps").select("event_id")
    .eq("user_id", user.id).eq("status", "going"); if (rsvpsErr) { req.log.error({ err: rsvpsErr }, "joined events"); sendError(res, "db_error", rsvpsErr.message); return; } // wave 5 (event reads): was "no events"

  const ids = ((rsvps as any[]) ?? []).map((r: any) => r.event_id as string);
  if (ids.length === 0) { res.json({ events: [], page, limit }); return; }

  // Past ones as well, as before: this is the whole list. Gated like the event page, and
  // cut into pages after that, so that a page that is not full is still the last one.
  const events = await openGoingEvents(req, res, sc, user, ids, null);
  if (!events) return; // the refusal is sent
  const opened = new Set(events.map((e: any) => e.id as string)), rows = [...events.map((e: any) => formatEvent(e, user.id, { goingRsvp: true })), ...await closedButSharing(sc, user.id, ids.filter((id) => !opened.has(id)))];
  res.json({ events: rows.slice(offset, offset + limit), page, limit });
});

// ── GET /api/events/circles ───────────────────────────────────────────────────
// Events from circles the viewer belongs to (visibility = 'circle').

router.get("/events/circles", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const limit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));

  // Step 1 — Fetch all circle IDs the viewer belongs to (member or owner).
  // Live table is circle_memberships(user_id = circle owner, other_id = member,
  // status, created_at); a circle's id is its owner's user id.
  const { data: memberRows, error: memberErr } = await withoutBlockedMembers<any>(sc, { memberId: user.id }, sc
    .from("circle_memberships")
    .select("user_id")
    .eq("other_id", user.id)); if (memberErr) throw new EventAccessUnavailableError("circle_memberships", memberErr); // wave 5 (event reads): an unread membership listed the viewer's own circle only

  // The viewer always belongs to their own circle (owner has no self-membership row).
  const circleIds = [...new Set([
    user.id,
    ...(((memberRows as any[]) ?? []).map((r: any) => r.user_id as string)),
  ])];

  // Step 2 — Fetch the events linked to these circles that have not ended (with
  // ?past=true: those that have). Events that are closed to the reader do not end
  // the list: it reads on, for three rounds at the most (openEventsOf).

  // Step 3 — Apply the same access gates as the event page (GET /events/:id),
  // for a round's candidates together, in a number of reads that does not grow with them:
  //   • block check (viewer blocked by or has blocked host)
  //   • visibility, as lib/eventViewAccess.ts decides it. An event can be in a
  //     circle and be for others (friends_only, invite_only, trip): being in
  //     the circle does not open it, so it is listed only to those it is for
  //   • a ban, and age / trust / verified-profile eligibility
  // An input that cannot be read is a 503 when it decides an event, never an event left out in silence.
  // A host who is out of the circle and changes who can see the event takes it out of the
  // circle (circleForEvent); this also covers rows stored before that.
  const page = await openEventsOf(req, res, sc, user, "circle_id", circleIds, limit, "circle events");
  if (!page) return; // the refusal is sent
  const { events: filtered, rsvps } = page;

  // Step 4 — Batch-fetch host profiles for card display
  const hostIdSet = [...new Set(filtered.map((e: any) => e.host_id as string))].filter(Boolean);
  const hpMap: Record<string, { name?: string | null; avatar_url?: string | null }> = {};
  if (hostIdSet.length > 0) {
    const { data: hps, error: hpsErr } = await sc.from("profiles").select("id, name, handle, avatar_url").in("id", hostIdSet); if (hpsErr) req.log?.warn({ err: hpsErr }, "circle events: host profiles unreadable — cards served without host names");
    const allowedNames = await nameVisibilitySet(sc, hostIdSet);
    for (const p of (hps as any[]) ?? []) hpMap[p.id as string] = sanitizeIdentity(p, allowedNames, user.id);
  }

  // Step 5 — The viewer's own answer to each event, so card CTAs are accurate.
  // It was read in step 3: an answer opens an event to the person who gave it.
  const cardOf = (e: any) => ({
    ...formatEvent(e, user.id, { hostProfile: hpMap[e.host_id as string] }),
    myRsvp: rsvps.get(e.id as string) ?? null,
  });

  res.json({
    events: filtered.map(cardOf),
    cursor: page.cursor,
  });
});

// ── GET /api/events/saved ─────────────────────────────────────────────────────

router.get("/events/saved", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: saves, error: savesErr } = await sc.from("event_saves").select("event_id")
    .eq("user_id", user.id)
    .order("saved_at", { ascending: false }).order("event_id", { ascending: true })
    .range(offset, offset + limit - 1); if (savesErr) { req.log.error({ err: savesErr }, "saved events"); sendError(res, "db_error", savesErr.message); return; } // wave 5 (event reads): was "nothing saved"

  if (!Array.isArray(saves)) throw new EventAccessUnavailableError("event_saves", "missing saved page");
  const ids = saves.map(row => row.event_id as string);
  if (ids.length === 0) { res.json({ events: [], page, limit, complete: page === 1 }); return; }

  const cards = await readBookmarkCards(req, res, sc, user, ids, false);
  if (!cards) return;
  const { filtered, rsvps } = cards;
  res.json({
    events: filtered.map(e => formatEvent(e, user.id, { goingRsvp: ["going", "maybe"].includes(rsvps.get(e.id) ?? "") })),
    page,
    limit,
    // A full page or even one withheld card cannot establish absence.
    complete: page === 1 && ids.length < limit && filtered.length === ids.length,
  });
});

// Check only visible IDs beyond the known saved page. Keep private candidate
// IDs out of query strings. This read does not mutate saves or emit outcomes.
const bookmarkBatch = z.object({
  ids: z.array(z.string().uuid().toLowerCase()).min(1).max(50).refine(ids => new Set(ids).size === ids.length),
}).strict();
router.post("/events/saved/status", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const parsed = bookmarkBatch.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "Expected 1 to 50 distinct event IDs."); return; }
  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }
  const { ids } = parsed.data;
  const cards = await readBookmarkCards(req, res, sc, ctx.user, ids, true);
  if (!cards) return;
  const allowed = cards.filtered.map(event => event.id as string);
  if (!allowed.length) { res.json({ bookmarks: [] }); return; }
  const { data, error } = await sc.from("event_saves").select("event_id")
    .eq("user_id", ctx.user.id).in("event_id", allowed);
  if (error || !Array.isArray(data)) throw new EventAccessUnavailableError("event_saves", error);
  const saved = new Set(data.map(row => row.event_id));
  if (saved.size !== data.length || data.some(row => !allowed.includes(row.event_id)))
    throw new EventAccessUnavailableError("event_saves", "ambiguous saved events");
  res.json({ bookmarks: allowed.map(id => ({ id, saved: saved.has(id) })) });
});

export async function visibleMentionEvents(
  req: import("express").Request, sc: NonNullable<ReturnType<typeof getServiceClient>>,
  user: { id: string }, rows: Array<{ id: string }>, blocks: ExclusionSet) {
  if (!rows.length || !blocks.ok) return [];
  const rsvps = await readViewerEventRsvps(sc, user, rows.map(row => row.id));
  return await filterEventCards(req, null, sc, user, rows, rsvps, blocks) ?? [];
}

async function readBookmarkCards(
  req: import("express").Request, res: import("express").Response,
  sc: NonNullable<ReturnType<typeof getServiceClient>>, user: { id: string },
  ids: string[], statusOnly: boolean,
) {
  let events;
  if (statusOnly) {
    const { data, error } = await sc.from("events")
      .select("id,host_id,state,visibility,circle_id,trip_id,verified_only,trust_score_min,age_min,age_max").in("id", ids);
    if (error) throw new EventAccessUnavailableError("events", error);
    events = data;
  } else {
    const { data, error } = await sc.from("events").select("*").in("id", ids);
    if (error) { req.log.error({ err: error }, "saved events"); sendError(res, "db_error", error.message); return; }
    events = data;
  }
  if (!Array.isArray(events)) throw new EventAccessUnavailableError("events", "missing event page");

  // For saved events, determine per-event whether viewer is a participant (going/maybe or host)
  const rsvps = await readViewerEventRsvps(sc, user, ids);
  // IN does not preserve bookmark order. A withdrawn item leaves a gap in
  // this page, never an extra unbounded scan or a shift into the next page.
  const byId = new Map((events ?? []).map(event => [event.id, event]));
  const filtered = await filterEventCards(req, res, sc, user, ids.map(id => byId.get(id)).filter(Boolean), rsvps);
  return filtered ? { filtered, rsvps } : undefined;
}

// ── GET /api/events/invites ───────────────────────────────────────────────────

router.get("/events/invites", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: invites, error } = await sc.from("event_invites").select("*")
    .eq("invitee_id", user.id).eq("status", "pending")
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "list invites"); sendError(res, "db_error", error.message); return; }

  const inviteRows = (invites as any[]) ?? [];
  const eventIds = [...new Set(inviteRows.map((i: any) => i.event_id as string))];
  const inviterIds = [...new Set(inviteRows.map((i: any) => i.inviter_id as string))];

  let eventMap: Record<string, any> = {};
  let inviterMap: Record<string, any> = {};

  if (eventIds.length > 0) {
    const { data: evs, error: evsErr } = await sc.from("events").select("*").in("id", eventIds); if (evsErr) { req.log.error({ err: evsErr }, "list invites (events)"); sendError(res, "db_error", evsErr.message); return; } // wave 5 (event reads): was `event: null` on every invite
    for (const e of (evs as any[]) ?? []) eventMap[e.id as string] = e;
  }
  if (inviterIds.length > 0) {
    const { data: profiles, error: profilesErr } = await sc.from("profiles").select("id, handle, name, avatar_url").in("id", inviterIds); if (profilesErr) req.log?.warn({ err: profilesErr }, "list invites: inviter profiles unreadable — served without inviter names");
    const allowedNames = await nameVisibilitySet(sc, inviterIds); const across = await identityWithheldAcrossBlocks(sc, user.id, inviterIds);
    for (const p of (profiles as any[]) ?? []) if (!across.withhold(p.id)) inviterMap[p.id as string] = sanitizeIdentity(p, allowedNames, user.id);
  }

  // An invitation is no answer yet, so it counts as one here: it stands while the person could accept it, and
  // not across a block with the host, after a ban or when the event is off. Without a host it is offered to nobody new.
  const open = await openEventIds(req, res, sc, user, Object.values(eventMap).filter((e: any) => e.host_id), new Map(eventIds.map((id) => [id, "invited"])));
  if (!open) return; // the refusal is sent
  res.json({
    invites: (await authorizedInvites(sc, inviteRows.filter((inv: any) => open.has(inv.event_id)))).map((inv: any) => ({
      id:        inv.id,
      eventId:   inv.event_id,
      status:    inv.status,
      createdAt: inv.created_at,
      inviter: inviterMap[inv.inviter_id]
        ? { id: inv.inviter_id, handle: inviterMap[inv.inviter_id].handle, displayName: inviterMap[inv.inviter_id].name, avatarUrl: inviterMap[inv.inviter_id].avatar_url }
        : null,
      event: eventMap[inv.event_id] ? formatEvent(eventMap[inv.event_id], user.id) : null,
    })),
    page,
    limit,
  });
});

// ── GET /api/events/requests ──────────────────────────────────────────────────
// My outgoing join requests.

router.get("/events/requests", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: requests, error } = await sc.from("event_join_requests").select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "my requests"); sendError(res, "db_error", error.message); return; }

  const reqRows = (requests as any[]) ?? [];
  const eventIds = [...new Set(reqRows.map((r: any) => r.event_id as string))];

  let eventMap: Record<string, any> = {};
  if (eventIds.length > 0) {
    const { data: evs, error: evsErr } = await sc.from("events").select("*").in("id", eventIds); if (evsErr) { req.log.error({ err: evsErr }, "my requests (events)"); sendError(res, "db_error", evsErr.message); return; } // wave 5 (event reads): was `event: null` on every request
    for (const e of (evs as any[]) ?? []) eventMap[e.id as string] = e;
  }

  // A request that was granted counts as an answer. One that waits opens nothing: it stays in the list, with `event` null while the page of the event is locked.
  const answers = eventIds.length > 0 ? await readViewerEventRsvps(sc, user, eventIds) : new Map<string, string>();
  for (const r of reqRows) if (r.status === "approved" && !answers.has(r.event_id) && eventMap[r.event_id]?.host_id) answers.set(r.event_id, "asked");
  const asked = Object.values(eventMap), blocks = await readBlockExclusions(sc, user.id, { among: [...new Set(asked.map((e: any) => e.host_id as string))].filter((h) => h && h !== user.id) }), openEvents = await filterEventCards(req, res, sc, user, asked, answers, blocks, true);
  if (!openEvents) return; const open = new Set(openEvents.map((e: any) => e.id as string)), waits = (r: any) => r.status === "pending" && !!eventMap[r.event_id] && eventMap[r.event_id].visibility !== "public" && !isExcluded(blocks, eventMap[r.event_id].host_id); // without a list the refusal is sent
  res.json({
    requests: reqRows.filter((r: any) => open.has(r.event_id) || waits(r)).map((r: any) => ({
      id:       r.id,
      eventId:  r.event_id,
      status:   r.status,
      message:  r.message ?? null,
      createdAt: r.created_at,
      event:    open.has(r.event_id) ? formatEvent(eventMap[r.event_id], user.id) : null,
    })),
    page,
    limit,
  });
});

// Draft rows are stored as { id, host_id, data: {...fields}, last_saved_at,
// created_at }. The client's EventDraft shape expects the fields flattened to
// the top level plus `updatedAt` — without this mapping the title/date fields
// are always undefined, showing "Untitled draft" / "Saved Invalid Date".
function toClientDraft(row: Record<string, any>): Record<string, any> {
  const { data, last_saved_at, host_id, ...rest } = row;
  return {
    ...(data && typeof data === "object" ? data : {}),
    ...rest,
    updatedAt: last_saved_at,
  };
}

// ── GET /api/events/drafts ────────────────────────────────────────────────────

router.get("/events/drafts", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: drafts, error } = await sc.from("event_drafts").select("*")
    .eq("host_id", user.id)
    .order("last_saved_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "list drafts"); sendError(res, "db_error", error.message); return; }

  res.json({ drafts: (drafts ?? []).map(toClientDraft), page, limit });
});

// ── POST /api/events/drafts ───────────────────────────────────────────────────

router.post("/events/drafts", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const data = req.body ?? {}; if (draftCoverRefused(data.coverUrl, user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; }

  const { data: draft, error } = await sc.from("event_drafts").insert({
    host_id:       user.id,
    data,
    last_saved_at: new Date().toISOString(),
  }).select("*").single();

  if (error) { req.log.error({ err: error }, "create draft"); sendError(res, "db_error", error.message); return; }

  res.status(201).json(toClientDraft(draft));
});

// ── GET /api/events/drafts/:draftId ──────────────────────────────────────────

router.get("/events/drafts/:draftId", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { draftId } = req.params;
  if (!isUuid(draftId)) { sendError(res, "invalid_payload", "Invalid draft id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: draft, error } = await sc
    .from("event_drafts")
    .select("*")
    .eq("id", draftId)
    .eq("host_id", user.id)
    .maybeSingle();

  if (error) { req.log.error({ err: error }, "get draft"); sendError(res, "db_error", error.message); return; }
  if (!draft) { sendError(res, "not_found", "Draft not found"); return; }

  res.json(toClientDraft(draft));
});

// ── PATCH /api/events/drafts/:draftId ─────────────────────────────────────────

router.patch("/events/drafts/:draftId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { draftId } = req.params;
  if (!isUuid(draftId)) { sendError(res, "invalid_payload", "Invalid draft id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing, error: draftErr } = await sc.from("event_drafts").select("host_id, data").eq("id", draftId).maybeSingle(); if (draftErr) throw new EventAccessUnavailableError("event_drafts", draftErr); // wave 5 (event reads): was 404
  if (!existing) { sendError(res, "not_found", "Draft not found"); return; }
  if ((existing as any).host_id !== user.id) { sendError(res, "forbidden", "Not your draft"); return; } if (draftCoverRefused(req.body?.coverUrl, user.id, (existing as any).data?.coverUrl)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; }

  const { data: updated, error } = await sc.from("event_drafts")
    .update({ data: req.body ?? {}, last_saved_at: new Date().toISOString() })
    .eq("id", draftId)
    .select("*")
    .single();

  if (error) { req.log.error({ err: error }, "update draft"); sendError(res, "db_error", error.message); return; }

  res.json(toClientDraft(updated));
});

// ── DELETE /api/events/drafts/:draftId ────────────────────────────────────────

router.delete("/events/drafts/:draftId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { draftId } = req.params;
  if (!isUuid(draftId)) { sendError(res, "invalid_payload", "Invalid draft id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing, error: draftErr } = await sc.from("event_drafts").select("host_id, last_saved_at").eq("id", draftId).maybeSingle(); if (draftErr) throw new EventAccessUnavailableError("event_drafts", draftErr); // wave 5 (event reads): was 404
  if (!existing) { sendError(res, "not_found", "Draft not found"); return; }
  if ((existing as any).host_id !== user.id) { sendError(res, "forbidden", "Not your draft"); return; }

  // Bind the destructive write to the reviewed draft. Older clients still
  // protect the version read above against edits during this request.
  const revision = req.get("x-event-draft-revision") ?? existing.last_saved_at;
  if (!z.string().datetime({ offset: true }).safeParse(revision).success) {
    sendError(res, "invalid_payload", "Invalid draft revision"); return;
  }
  const { data: removed, error } = await sc.from("event_drafts").delete()
    .eq("id", draftId).eq("host_id", user.id).eq("last_saved_at", revision).select("id");
  if (error) { sendError(res, "db_error", "Could not confirm draft removal"); return; }
  if (removed?.length !== 1 || removed[0]?.id !== draftId) {
    sendError(res, "conflict", "The draft changed. Refresh before discarding it."); return;
  }
  res.json({ ok: true });
});

// ── POST /api/events/drafts/:draftId/publish ──────────────────────────────────

const PublishDraftSchema = CreateEventSchema.extend({
  title:     z.string().min(1).max(200),
  startsAt:  z.string(),
  // ends_at is nullable in the events model — a valid start-only event may be published.
  endsAt:    z.string().optional().nullable(),
  locationName: z.string().min(1).max(300),
});

router.post("/events/drafts/:draftId/publish", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { draftId } = req.params;
  if (!isUuid(draftId)) { sendError(res, "invalid_payload", "Invalid draft id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const flagEnabled = await isFlagEnabled(sc, "events_enabled");
  if (!flagEnabled) { sendError(res, "feature_disabled", "Events are not enabled"); return; }

  const { data: draft, error: draftErr } = await sc.from("event_drafts").select("*").eq("id", draftId).maybeSingle(); if (draftErr) throw new EventAccessUnavailableError("event_drafts", draftErr); // wave 5 (event reads): was 404
  const before = await publishedFrom(sc, draftId, user.id); if (!draft && !before.live) { sendError(res, "not_found", "Draft not found"); return; } // without a draft, but with its event: published before, and that reply was lost
  if (draft && (draft as any).host_id !== user.id) { sendError(res, "forbidden", "Not your draft"); return; }

  // Merge draft data with any body overrides
  const body = { ...(draft ? (draft as any).data : PublishDraftSchema.safeParse(req.body).success ? {} : askedOf(before.live)), ...req.body };
  const parsed = PublishDraftSchema.safeParse(body);
  // QA round 2, bug 5: the zod issue's `path` was being thrown away, so the
  // client received a bare "Required" with no indication of WHICH field. Prefix
  // the field path so any future validation gap is self-describing.
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path?.join(".");
    sendError(
      res,
      "invalid_payload",
      issue ? `${field ? `${field}: ` : ""}${issue.message}` : "Invalid event data",
    );
    return;
  }

  const b = parsed.data; if (namesAnotherPersonsFile(b.coverUrl, user.id)) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } // the share image shows the cover to anyone; a new event has no generated image yet
  if (b.endsAt && b.startsAt && new Date(b.endsAt) <= new Date(b.startsAt)) {
    sendError(res, "invalid_payload", "endsAt must be after startsAt"); return;
  }

  // Publish-time spam / content / duplicate checks (same rules as /events/:id/publish).
  // Note: rejection logging happens AFTER event insert (below) so we have a valid events.id FK.
  // The rejectedReason is stored temporarily and logged once we know whether the event was created.
  const refused = await audienceRefusal(sc, b.visibility); if (refused) { sendError(res, "invalid_payload", refused); return; } if (b.tripId && !(await isLiveTripMember(sc, b.tripId, user.id))) { sendError(res, "forbidden", NOT_ON_THE_TRIP); return; } const circle = await circleForEvent(sc, user.id, b.circleId); if (!circle.ok) { sendError(res, "forbidden", NOT_THE_HOSTS_CIRCLE); return; } let publishRejectedReason: { type: "content" | "ticket_url" | "duplicate"; detail: string } | null = null;
  const prohibitedErr = checkProhibitedContent(b.title, b.description);
  if (prohibitedErr) { publishRejectedReason = { type: "content", detail: prohibitedErr }; }
  if (!publishRejectedReason) {
    const ticketErr = checkTicketUrl((b as any).priceUrl ?? null);
    if (ticketErr) { publishRejectedReason = { type: "ticket_url", detail: ticketErr }; }
  }
  if (!publishRejectedReason) {
    const dup = await checkDuplicateEvent(sc, user.id, b.locationName, b.startsAt ?? null, before.live?.id ?? draftId);
    if (dup === "unavailable") {
      // Not recorded as a publish rejection: nothing was rejected, the check
      // could not run. Reporting it as "duplicate" would write a false reason
      // into event_activity_log and tell the host their event already exists.
      sendError(res, "degraded_unavailable", "Could not check for a duplicate event. Please try again.");
      return;
    }
    if (dup === "duplicate") { publishRejectedReason = { type: "duplicate", detail: "duplicate" }; }
  }

  // We must have a valid events.id FK to write to event_activity_log.
  // For pre-insert rejections, log against a temporary stub or skip — the draft itself records the attempt.
  if (publishRejectedReason) {
    // Log into a separate draft-rejection audit path (no FK constraint on event_drafts table).
    // This keeps audit data without violating the events FK.
    await sc.from("event_activity_log")
      .insert({
        event_id:   draftId,         // will fail FK if events.id != draftId; swallowed non-fatally
        actor_id:   user.id,
        action:     `draft_publish_rejected_${publishRejectedReason.type}`,
        metadata:   { draftId, reason: publishRejectedReason.detail },
        created_at: new Date().toISOString(),
      })
      .then(undefined, () => {}); // non-fatal: log failure must not block the error response
    switch (publishRejectedReason.type) {
      case "content":     sendError(res, "invalid_payload", publishRejectedReason.detail); return;
      case "ticket_url":  sendError(res, "invalid_payload", publishRejectedReason.detail); return;
      case "duplicate":   sendError(res, "duplicate_event", "A similar event already exists"); return;
    }
  }

  const row = {
    id: before.id, host_id: user.id, // one draft becomes one event: a second tap meets the primary key
    title:            b.title,
    description:      b.description ?? null,
    location_name:    b.locationName,
    location_lat:     b.locationLat ?? null,
    location_lng:     b.locationLng ?? null,
    starts_at:        b.startsAt,
    ends_at:          b.endsAt ?? null,
    cover_url:         b.coverUrl ?? null, ...(b.coverUrl ? chosenCoverFields(b.coverUrl) : {}),
    cover_media_type:  b.coverMediaType ?? null,
    cover_image_width:  b.coverImageWidth ?? null,
    cover_image_height: b.coverImageHeight ?? null,
    max_attendees:    b.maxAttendees ?? null,
    age_min:          b.ageMin ?? null,
    age_max:          b.ageMax ?? null,
    trust_score_min:  b.trustScoreMin ?? null,
    verified_only:    b.verifiedOnly ?? false,
    visibility:       b.visibility,
    circle_id:        circle.circleId,
    trip_id:          b.tripId ?? null,
    state:            "open",
    chat_enabled:     b.chatEnabled ?? true,
    waitlist_enabled: b.waitlistEnabled ?? true,
    price_type:       b.priceType ?? null,
    price_url:        b.priceUrl ?? null,
    rsvp_options:     b.rsvpOptions ?? ["going","maybe","interested","cant_go"],
    category:         b.category ?? null,
    city:             b.city ?? null,
    country:          b.country ?? null, safety_notes: b.safetyNotes?.trim() || null, // the draft carries the host's safety notes; they used to be stripped at publish
    show_header_publicly: b.showHeaderPublicly ?? (b.visibility === "public") }; if (before.live) { await answerPublished(res, sc, draftId, before.live, row); return; } const { data: ev, error } = await sc.from("events").insert(row).select("*").single();

  if (error?.code === "23505") { const { live } = await publishedFrom(sc, draftId, user.id); if (live) { await answerPublished(res, sc, draftId, live, row); return; } } if (error) { req.log.error({ err: error }, "publish draft"); sendError(res, "db_error", error.message); return; }

  // Insert cover media record into event_media (best-effort; non-fatal)
  if (b.coverUrl && b.coverMediaType) {
    await sc.from("event_media").insert({
      event_id:    (ev as any).id,
      uploader_id: user.id,
      media_url:   b.coverUrl,
      media_type:  b.coverMediaType,
      caption:     "cover",
    }).then(undefined, (e: any) => { req.log.warn({ err: e }, "insert cover event_media (publish draft) failed (non-fatal)"); });
  }

  // Delete the draft now that it's published
  { const { error: refused } = await sc.from("event_drafts").delete().eq("id", draftId); if (refused) req.log?.error({ err: refused }, "published draft could not be removed"); }

  // Language detection — fire-and-forget; sets events.original_language for translation.
  if (b.title?.trim()) {
    const textToDetect = b.description ? `${b.title} ${b.description}` : b.title;
    detectAndStoreLanguage(sc, 'event', (ev as any).id, textToDetect, req.log).catch(() => {});
  }

  // Publisher is always the host → participant view
  res.status(201).json(formatEvent(ev as any, user.id, { goingRsvp: true }));
});

// ── GET /api/events/share-link/:token/preview ─────────────────────────────────

router.get("/events/share-link/:token/preview", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;

  const { token } = req.params;
  if (!token || token.length < 8) { sendError(res, "invalid_payload", "Invalid share token"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: link, error: linkErr } = await sc.from("event_share_links").select("*").eq("token", token).maybeSingle(); if (linkErr) throw new EventAccessUnavailableError("event_share_links", linkErr); // wave 5 (event reads): was 404
  if (!link || !await isHostOrCoHost(sc, (link as any).event_id, (link as any).creator_id)) { sendError(res, "not_found", "Share link not found or expired"); return; } // a link is worth what its creator may do now

  if ((link as any).expires_at && new Date((link as any).expires_at) < new Date()) {
    sendError(res, "not_found", "Share link has expired"); return;
  }
  if ((link as any).max_uses != null && (link as any).use_count >= (link as any).max_uses) {
    sendError(res, "not_found", "Share link usage limit reached"); return;
  }

  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", (link as any).event_id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || ["cancelled","archived"].includes((ev as any).state) || await isBlocked(sc, (ctx as any).user.id, (ev as any).host_id) || !(ev as any).host_id && !await viewableOrThrow(sc, ev, (ctx as any).user.id)) {
    sendError(res, "not_found", "Event not found"); return; // blocked with the host = not found, exactly as GET /events/:id answers. Without a host it is offered to nobody new, not by a link either
  }

  // Each use is counted. One that cannot be counted is let through only by a link without a limit.
  const counted = await countShareLinkUse(sc, link as any);
  if (counted === "used_up") { sendError(res, "not_found", "Share link usage limit reached"); return; }
  if (counted === "unread" && (link as any).max_uses != null) { sendError(res, "degraded_unavailable", "This link could not be checked just now. Please try again."); return; }


  // Share-link preview: check if the viewer is a participant (going/maybe RSVP or host)
  const previewUser = (ctx as any).user;
  const { data: previewRsvp, error: previewRsvpErr } = await sc.from("event_rsvps").select("status")
    .eq("event_id", (ev as any).id).eq("user_id", previewUser.id).maybeSingle(); if (previewRsvpErr) throw new EventAccessUnavailableError("event_rsvps", previewRsvpErr);
  const previewIsParticipant =
    (ev as any).host_id === previewUser.id ||
    (["going","maybe"].includes((previewRsvp as any)?.status ?? ""));
  res.json({ event: formatEvent(ev as any, previewUser.id, { goingRsvp: previewIsParticipant }), shareToken: token });
});

// ── GET /api/events/near-trip/:tripId ────────────────────────────────────────
// Returns public events in the trip's destination city, optionally filtered by
// the trip's date range.  Useful for "Events near this destination" on Trip detail.

router.get("/events/near-trip/:tripId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { tripId } = req.params;
  if (!isUuid(tripId)) { sendError(res, "invalid_payload", "Invalid tripId"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Caller must be an accepted trip member
  const { data: mem, error: memErr } = await sc.from("trip_members").select("role, permissions")
    .eq("trip_id", tripId).eq("status", "accepted").eq("user_id", user.id).maybeSingle(); if (memErr) throw new EventAccessUnavailableError("trip_members", memErr); // wave 5 (event reads): was 403
  if (!mem || (await tripIdsThatStand(sc, [{ trip_id: tripId, permissions: (mem as any).permissions }])).length === 0 || !["owner", "co_host", "member", "viewer"].includes((mem as any).role)) {
    sendError(res, "forbidden", "Must be a trip member to see nearby events"); return;
  }

  const { data: trip, error: tripErr } = await sc.from("trips")
    .select("destination_city, start_date, end_date")
    .eq("id", tripId).maybeSingle(); if (tripErr) throw new EventAccessUnavailableError("trips", tripErr); // wave 5 (event reads): was `events: []`
  if (!trip || !(trip as any).destination_city) {
    res.json({ events: [] }); return;
  }

  const city      = (trip as any).destination_city as string;
  const startDate = (trip as any).start_date as string | null;
  const endDate   = (trip as any).end_date as string | null;
  const limit     = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));

  let query = sc.from("events").select("*")
    .not("state", "in", '("draft","cancelled","archived")')
    .in("visibility", ["public", "friends_only"])
    .ilike("city", `%${city}%`)
    .limit(limit);

  if (startDate) query = query.gte("starts_at", startDate);
  if (endDate)   query = query.lte("starts_at", endDate + "T23:59:59Z"); if (!(Date.parse(endDate + "T23:59:59Z") < Date.now())) query = query.or(eventWindow(false)).order(SORT_WHAT_IS_FOUND); // on a trip that is not over, not what is over
  query = query.order("starts_at", { ascending: true, nullsFirst: false }).order("id");

  const { data: events, error } = await query;
  if (error) { req.log.error({ err: error }, "near-trip events"); sendError(res, "db_error", error.message); return; }

  const filtered: any[] = []; const answers = await comingAnswers(sc, user.id, (events as any[]) ?? []); // what they go to is no suggestion
  for (const ev of await onlySuggestable(sc, user.id, (events as any[]) ?? [], (e) => ({ type: answers[e.id] ? "own" : "event", personId: e.host_id }))) {
    if (!(ev as any).host_id || await isBlocked(sc, user.id, (ev as any).host_id)) continue; // without a host it is offered to nobody new
    // Enforce friends_only: viewer must be friends with the host
    if ((ev as any).visibility === "friends_only" && (ev as any).host_id !== user.id) {
      const { data: friendship, error: friendErr } = await sc
        .from("user_friendships")
        .select("user_a")
        .or(`and(user_a.eq.${user.id},user_b.eq.${(ev as any).host_id}),and(user_b.eq.${user.id},user_a.eq.${(ev as any).host_id})`)
        .maybeSingle(); if (friendErr) throw new EventAccessUnavailableError("user_friendships", friendErr);
      if (!friendship) continue;
    }
    // Same eligibility gate the sibling browse routes apply (ban / trust /
    // age / verified-only). GET /api/events/:id enforces it, so without this a
    // banned or gate-failing trip member sees a card here that 404s the moment
    // they tap it — the list and the detail view disagreed about who may see
    // the event.
    const elig = await checkEventEligibility(sc, ev as any, user.id);
    if (!elig.ok) { if (elig.unavailable) throw new EventAccessUnavailableError("eligibility", elig.message); continue; } // wave 5 (event reads): an unread gate input dropped the event in silence
    filtered.push(ev);
  }

  await leaveOutUnchosen(sc, user.id, filtered, answers); const delivered = ['co_host', 'viewer'].includes((mem as any).role) ? await pageWithoutReceipt(req,res,user.id,filtered) : await legacyPage(req,res,user.id,'trip_planning',tripId,city,filtered);
  if (!delivered) return;
  sendEventMenu(res, { ...delivered, events: delivered.events.map((e) => formatEvent(e, user.id)), tripId, city },
    req.app.locals.masterRankingShadow, () => ({
      viewerId: user.id, surface: "trip_planning", city, tripId, eventIds: filtered.map(row => row.id),
      deviceSession: sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim()),
      eventVersions: Object.fromEntries(filtered.map(e => [e.id, e.updated_at])),
    }));
});

// ── GET /api/events/:id ───────────────────────────────────────────────────────

// ── GET /api/events/following ─────────────────────────────────────────────────
// Upcoming events hosted by users the viewer follows. Declared BEFORE
// `/events/:id` so it isn't shadowed by the param route (audit API-03: the client
// calls /api/events/following, which previously fell through to /events/:id and
// failed the UUID check). Same access gates as the detail/browse endpoints.
router.get("/events/following", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const limit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));

  const { data: followRows, error: followErr } = await sc
    .from("user_follows").select("following_id").eq("follower_id", user.id); if (followErr) { req.log.error({ err: followErr }, "following events"); sendError(res, "db_error", followErr.message); return; } // wave 5 (event reads): was "no events"
  const hostIds = [...new Set(((followRows as any[]) ?? []).map((r: any) => r.following_id as string))];
  if (hostIds.length === 0) { res.json({ events: [], cursor: null }); return; }

  // Those that have not ended (with ?past=true: those that have), gated like the event page, in a
  // number of reads that does not grow with them. An input that cannot be read is a 503 when it
  // decides an event, never an event left out in silence.
  const page = await openEventsOf(req, res, sc, user, "host_id", hostIds, limit, "following events");
  if (!page) return; // the refusal is sent
  const { events: filtered, rsvps } = page;

  const hostIdSet = [...new Set(filtered.map((e: any) => e.host_id as string))];
  const hpMap: Record<string, { name?: string | null; handle?: string | null; avatar_url?: string | null }> = {};
  if (hostIdSet.length > 0) {
    const { data: hps, error: hpsErr } = await sc.from("profiles").select("id, name, handle, avatar_url").in("id", hostIdSet); if (hpsErr) req.log?.warn({ err: hpsErr }, "following events: host profiles unreadable — cards served without host names");
    const allowedNames = await nameVisibilitySet(sc, hostIdSet);
    for (const p of (hps as any[]) ?? []) hpMap[p.id as string] = sanitizeIdentity(p, allowedNames, user.id);
  }

  res.json({
    events: filtered.map((e: any) => ({
      ...formatEvent(e, user.id, { hostProfile: hpMap[e.host_id as string] }),
      myRsvp: rsvps.get(e.id as string) ?? null,
    })),
    cursor: page.cursor,
  });
});

/** `?past=true`: the events that are over, newest first. Without it, a list shows what has not ended. */
function asksForPast(req: import("express").Request): boolean {
  return req.query.past === "true";
}

/** Which of these events the event page opens, with `answers` as the person's own. Undefined when the refusal is sent. */
async function openEventIds(
  req: import("express").Request, res: import("express").Response, sc: NonNullable<ReturnType<typeof getServiceClient>>,
  user: { id: string }, rows: any[], answers: Map<string, string>,
): Promise<Set<string> | undefined> {
  if (rows.length === 0) return new Set();
  const viewable = await filterEventCards(req, res, sc, user, rows, answers, undefined, true);
  return viewable && new Set(viewable.map((e: any) => e.id as string));
}

/**
 * One page of the events of some circles or hosts that the reader can open: those that have not ended, or with
 * `?past=true` those that have. A round's candidates are judged together. The list reads on past closed events for three
 * rounds at the most; if there may be more then, the cursor is the last event READ, sealed. Undefined when the refusal is sent.
 */
async function openEventsOf(
  req: import("express").Request, res: import("express").Response, sc: NonNullable<ReturnType<typeof getServiceClient>>,
  user: { id: string }, column: "circle_id" | "host_id", ids: string[], limit: number, what: string,
): Promise<{ events: any[]; rsvps: Map<string, string>; cursor: string | null } | undefined> {
  const past = asksForPast(req), inWindow = eventWindow(past);
  const after = typeof req.query.cursor === "string" && req.query.cursor !== "" ? openPlace(req.query.cursor, past) : undefined;
  if (after === null) { sendError(res, "invalid_payload", "This list cannot be continued from here. Load it again from the start."); return; }
  const rsvps = new Map<string, string>(), kept = new Map<string, any>();
  let more = true, readTo: any = null;
  for (let round = 0, at = 0; more && kept.size < limit && round < 3; round += 1) {
    const size = round === 0 ? limit * 3 : 150; // over-fetch to allow for post-filter attrition
    const { data, error } = await readFirstByIds(ids, (part) => {
      let query = sc.from("events").select("*").not("state", "in", '("cancelled","archived","draft")').or(inWindow);
      if (after) query = "place" in after ? query.or(afterPlace(after.place, past)) : past ? query.lt("starts_at", after.from) : query.gt("starts_at", after.from);
      return column === "circle_id" ? query.in("circle_id", part) : query.in("host_id", part);
    }, { order: [{ column: "starts_at", ascending: !past, nullsFirst: false }, { column: "id" }], limit: size, from: at });
    if (error) { req.log.error({ err: error }, what); sendError(res, "db_error", error.message); return; }
    const candidates = (data as any[]) ?? [];
    at += size; more = candidates.length >= size;
    if (candidates.length === 0) break;
    readTo = candidates[candidates.length - 1];
    for (const [id, answer] of await readViewerEventRsvps(sc, user, candidates.map((e: any) => e.id as string))) rsvps.set(id, answer);
    const viewable = await filterEventCards(req, res, sc, user, candidates, rsvps, undefined, true);
    if (!viewable) return; for (const e of viewable) kept.set(e.id as string, e);
  }
  const events = [...kept.values()].slice(0, limit), last = events.length === limit ? events[limit - 1] : more ? readTo : null;
  return { events, rsvps, cursor: last && sealPlace({ startsAt: last.starts_at ?? null, id: last.id }, past) };
}

router.get("/events/:id", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  // Block check FIRST — blocking overrides all other relationships.
  // A blocked user must never access even the minimal preview.
  if (await isBlocked(sc, user.id, (ev as any).host_id)) {
    sendError(res, "not_found", "Event not found or access denied"); return;
  }

  // Visibility check — non-discoverable events (invite_only, friends_only,
  // circle, trip) are not visible to unauthorized viewers.
  // Rather than returning 404 (which leaks no info but breaks deep links),
  // return a LockedEventPreview sentinel so the mobile client can render a
  // private-wall screen instead of a generic "not found" error.
  // Public events that the viewer still cannot access (e.g. eligibility gate)
  // remain a 404 to avoid probing event existence.
  if (!await viewableOrThrow(sc, ev as any, user.id)) {
    const evVis = (ev as any).visibility as string | null ?? "public";
    if (evVis !== "public") {
      // Non-public event: return locked sentinel — no title/venue/dates exposed.
      res.status(200).json({ locked: true, eventId: id });
    } else {
      sendError(res, "not_found", "Event not found or access denied");
    }
    return;
  }

  // Viewer eligibility gates (age / trust / verified) — same rules as RSVP.
  const readElig = await checkEventEligibility(sc, ev as any, user.id);
  if (!readElig.ok) {
    if (readElig.unavailable) throw new EventAccessUnavailableError("eligibility", readElig.message); sendError(res, "not_found", "Event not found or access denied"); return;
  }

  const [rsvpResult, waitlistResult, roleResult, attendeeResult, goingResult, hostResult, joinReqResult, bookmark] = await Promise.all([
    sc.from("event_rsvps").select("status").eq("event_id", id).eq("user_id", user.id).maybeSingle(),
    sc.from("event_waitlist").select("position, offer_expires_at").eq("event_id", id).eq("user_id", user.id).maybeSingle(),
    sc.from("event_roles").select("role").eq("event_id", id).eq("user_id", user.id).maybeSingle(),
    sc.from("event_attendee_states").select("*").eq("event_id", id).eq("user_id", user.id).maybeSingle(),
    sc.from("event_rsvps").select("user_id, status").eq("event_id", id).in("status", ["going", "maybe"]),
    (ev as any).host_id ? sc.from("profiles").select("id, handle, name, avatar_url").eq("id", (ev as any).host_id).maybeSingle() : { data: null, error: null },
    sc.from("event_join_requests").select("status").eq("event_id", id).eq("user_id", user.id).maybeSingle(),
    sc.from("event_saves").select("event_id").eq("event_id", id).eq("user_id", user.id).maybeSingle(),
  ]); { const unread = ([["event_rsvps", rsvpResult], ["event_waitlist", waitlistResult], ["event_roles", roleResult], ["event_attendee_states", attendeeResult], ["event_rsvps", goingResult], ["event_join_requests", joinReqResult]] as Array<[string, any]>).find(([, r]) => r?.error); if (unread) throw new EventAccessUnavailableError(unread[0], unread[1].error); if ((hostResult as any).error) req.log?.warn({ err: (hostResult as any).error, eventId: id }, "event detail: host profile unreadable — served without the host card"); } // wave 5 (event reads): each was served as "none" / 0

  const goingData = (goingResult as any).data ?? [];
  const counts = {
    going:      goingData.filter((r: any) => r.status === "going").length,
    maybe:      goingData.filter((r: any) => r.status === "maybe").length,
    interested: 0,
    cant_go:    0,
  };

  // Full RSVP counts
  const { data: allRsvps, error: allRsvpsErr } = await sc.from("event_rsvps").select("status").eq("event_id", id); if (allRsvpsErr) throw new EventAccessUnavailableError("event_rsvps", allRsvpsErr);
  for (const r of (allRsvps as any[]) ?? []) {
    if (r.status === "interested") counts.interested++;
    if (r.status === "cant_go") counts.cant_go++;
  }

  const goingAvatars = goingData
    .filter((r: any) => r.status === "going")
    .slice(0, 4)
    .map((r: any) => r.user_id as string);

  // goingAttendees is participant-scoped: only expose to host/cohost or going/maybe attendees.
  const viewerRole = (ev as any).host_id === user.id ? "host" : ((roleResult as any).data?.role ?? null);
  const viewerRsvpStatus: string | null = (rsvpResult as any).data?.status ?? null;
  const isParticipant = viewerRole === "host" || viewerRole === "co_host" ||
    viewerRsvpStatus === "going" || viewerRsvpStatus === "maybe";

  let goingProfiles: any[] = []; let roleHolders: Array<{ user_id: string; role: string }> | null = null; // for the host alone, who gives these roles and can take them back: everybody who holds one, going or not; unread stays unsaid
  if (viewerRole === "host") { const { data: held, error: heldErr } = await sc.from("event_roles").select("user_id, role").eq("event_id", id).in("role", ["co_host", "moderator"]); if (heldErr) req.log?.warn({ err: heldErr, eventId: id }, "event detail: role holders unreadable — served without them"); else roleHolders = await withCohostIdentity(sc, (held as any[]) ?? [], user.id); } if (isParticipant && goingAvatars.length > 0) {
    const { data: gp, error: gpErr } = await sc.from("profiles").select("id, handle, name, avatar_url").in("id", goingAvatars); if (gpErr) req.log?.warn({ err: gpErr, eventId: id }, "event detail: going avatars unreadable — served without them");
    const allowedGoing = await nameVisibilitySet(sc, goingAvatars); const across = await identityWithheldAcrossBlocks(sc, user.id, goingAvatars);
    goingProfiles = ((gp as any[]) ?? []).map((p) => across.withhold(p.id) ? { id: p.id } : sanitizeIdentity(p, allowedGoing, user.id));
  }

  const { data: waitlistData, error: waitlistDataErr } = await sc
    .from("event_waitlist")
    .select("user_id")
    .eq("event_id", id); if (waitlistDataErr) throw new EventAccessUnavailableError("event_waitlist", waitlistDataErr);
  const waitlistCount = ((waitlistData as any[]) ?? []).length;

  const hpRaw = (hostResult as any).data;
  const hostAllowed = await nameVisibilitySet(sc, [(ev as any).host_id]);
  const hp = sanitizeIdentity(hpRaw, hostAllowed, user.id);
  const host = hp ? {
    id: hp.id,
    handle: hp.handle ?? null,
    displayName: hp.name ?? null,
    avatarUrl: hp.avatar_url ?? null,
  } : null;

  const myRole = (ev as any).host_id === user.id ? "host" : ((roleResult as any).data?.role ?? null);

  if (bookmark.error) req.log?.warn("event detail: bookmark unreadable");
  const responseId = evidenceResponse(req);
  const device = sessionIdFromAccessToken(req.headers.authorization?.slice(7).trim());
  const shadow = req.app.locals.masterRankingShadow as import("../lib/masterRanking/shadow.js").MasterRankingShadow | undefined;
  if (shadow?.reviewSelection && responseId && device) {
    void shadow.reviewSelection({ viewer: user.id, device, response: responseId, item: id })
      .then(result => req.log?.info({ mode: "SHADOW", served: false,
        outcome: "status" in result ? result.status : result.error }, "Trips proposal review"))
      .catch(() => req.log?.warn("Trips shadow review unavailable"));
  }
  // Use the explicit AuthorizedEventView serializer — field gates for coords,
  // priceUrl, and safetyNotes are applied server-side, not client-side.
  res.json({
    ...toAuthorizedEventView(ev as any, user.id, { goingRsvp: isParticipant }),
    host,
    counts,
    waitlistCount,
    isSaved: bookmark.error ? null : !!bookmark.data,
    myRsvp: (rsvpResult as any).data?.status ?? null,
    myJoinRequestStatus: (joinReqResult as any).data?.status ?? null,
    myWaitlistPosition: (waitlistResult as any).data?.position ?? null,
    myWaitlistOfferExpiresAt: (waitlistResult as any).data?.offer_expires_at ?? null,
    myRole,
    myAttendanceState: (attendeeResult as any).data ?? null,
    // goingAttendees: participant-scoped (empty for non-participants, already
    // controlled by the isParticipant gate above).
    goingAttendees: goingProfiles.map((p: any) => ({
      id: p.id, handle: p.handle ?? null, displayName: p.name ?? null, avatarUrl: p.avatar_url ?? null, ...(roleHolders ? { role: roleHolders.find((h) => h.user_id === p.id)?.role ?? null } : {}),
    })), ...(roleHolders ? { roleHolders: roleHolders.map(({ user_id, ...held }) => ({ id: user_id, ...held })) } : {}),
  });
});

// ── PATCH /api/events/:id ─────────────────────────────────────────────────────

router.patch("/events/:id", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host" && role !== "co_host") { sendError(res, "forbidden", "Only host or co-host can edit this event"); return; }

  const parsed = UpdateEventSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const b = parsed.data;

  // SEC-04: event lifecycle `state` and `visibility` are HOST-ONLY. Co-hosts may
  // edit details but must not cancel/archive/reopen or change who can see the
  // event — otherwise PATCH bypasses the host-only cancel/postpone/archive/publish
  // routes.
  if ((b.state !== undefined || b.visibility !== undefined) && role !== "host") {
    sendError(res, "forbidden", "Only the host can change event state or visibility");
    return;
  }

  // Fetch current event to detect key-detail changes for notifications
  const { data: current, error: currentErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (currentErr) { sendError(res, "degraded_unavailable", "The event could not be read right now, so nothing was changed. Please try again."); return; } // a failed read answered 404 (wave 5)
  if (!current) { sendError(res, "not_found", "Event not found"); return; } if (b.tripId && b.tripId !== (current as any).trip_id && !(await isLiveTripMember(sc, b.tripId, user.id))) { sendError(res, "forbidden", NOT_ON_THE_TRIP); return; }
  if (namesAnotherPersonsFile(b.coverUrl, user.id, (current as any).cover_url, { type: "event", id })) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } if (refuseTicketUrlOnUpdate(res, b, current)) return; const visTo = b.visibility !== undefined && b.visibility !== (current as any).visibility ? b.visibility : null, visFrom = (current as any).visibility, opened = (current as any).state === "draft" && b.state === "open"; const refused = await audienceRefusal(sc, visTo); if (refused) { sendError(res, "invalid_payload", refused); return; } const stateChanges = b.state !== undefined && b.state !== (current as any).state; const held = await refuseHostWriteUnderModeration(sc, id, { visibility: visTo !== null, stateFrom: stateChanges ? (current as any).state : null }); if (!held.ok) { sendError(res, held.code, held.message); return; } // REV-020: before the state write, so a refusal changes nothing (helper at the end of this file); so is the moderation hold (wave 5: a host un-hid a moderator-hidden event here)
  const storedCircle: string | null = (current as any).circle_id ?? null; const nowMs = Date.now(), movedAhead = b.startsAt != null && Date.parse(b.startsAt) > nowMs && Date.parse(b.startsAt) !== Date.parse((current as any).starts_at ?? ""); if (movedAhead && (b.state ?? (current as any).state) === "started") { sendError(res, "invalid_state_transition", STARTED_NOT_MOVED); return; } const circle = await circleForEvent(sc, (current as any).host_id, b.circleId, { id, stored: storedCircle, asks: visTo !== null || opened, visibility: b.visibility ?? visFrom }); if (!circle.ok) { sendError(res, "forbidden", circle.message); return; } if (visTo === "circle" && circle.circleId === null) { sendError(res, "invalid_payload", EVENT_NEEDS_A_CIRCLE); return; } // ── the state transition, through the one authority ───────────────────────
  // `started` is refused here by NAME rather than by the table: the table says
  // open|full|waitlist -> started is a structurally legal pair, but WHO may
  // perform it is the open EVENT_START_TRANSITION owner decision, and a raw
  // PATCH is not a sanctioned starter. Letting it through made the
  // event_start_transition_enabled flag (seeded FALSE) decorative — any host
  // could write `started` and unlock the complete / attendance / no-show
  // routes and the trust awards behind them.
  if (b.state !== undefined && b.state !== (current as any).state) {
    if (isEventStartTransition((current as any).state, b.state)) {
      sendError(res, "invalid_state_transition",
        `An event is not started by editing it. Starting is gated by ${EVENT_START_TRANSITION_FLAG}.`);
      return;
    }
    const seenAt = visTo === null ? {} : { updatedAt: (current as any).updated_at }, unmoved = opened ? await moveDraft(sc, id, storedCircle, circle.circleId, { from: visFrom, ...seenAt }, visTo) : null; if (unmoved) { sendError(res, unmoved.code, unmoved.message); return; } const stateWrite = await writeEventState(sc, id, (current as any).state, b.state as EventState);
    if (!stateWrite.ok) { if (opened) await moveDraft(sc, id, circle.circleId, storedCircle, visTo === null ? null : { from: visTo, ...seenAt }, visTo === null ? null : visFrom); sendError(res, stateWrite.code, stateWrite.message); return; }
  }

  const KEY_FIELDS = ["starts_at", "ends_at", "location_name", "age_min", "trust_score_min", "verified_only"] as const;
  const patch: Record<string, any> = { updated_at: new Date(nowMs).toISOString() };

  if (b.title           !== undefined) patch.title            = b.title;
  if (b.description     !== undefined) patch.description      = b.description;
  if (b.locationName    !== undefined) patch.location_name    = b.locationName;
  if (b.locationLat     !== undefined) patch.location_lat     = b.locationLat;
  if (b.locationLng     !== undefined) patch.location_lng     = b.locationLng;
  if (b.startsAt        !== undefined) patch.starts_at        = b.startsAt;
  if (b.endsAt          !== undefined) patch.ends_at          = b.endsAt;
  if (b.coverUrl        !== undefined) patch.cover_url         = b.coverUrl; if (b.coverUrl !== undefined && b.coverUrl !== ((current as any).cover_url ?? null)) Object.assign(patch, chosenCoverFields(b.coverUrl)); // a form that sends back the cover that is there chooses nothing
  if (b.coverMediaType  !== undefined) patch.cover_media_type  = b.coverMediaType;
  if (b.coverImageWidth  !== undefined) patch.cover_image_width  = b.coverImageWidth;
  if (b.coverImageHeight !== undefined) patch.cover_image_height = b.coverImageHeight;
  if (b.maxAttendees    !== undefined) patch.max_attendees    = b.maxAttendees;
  if (b.ageMin          !== undefined) patch.age_min          = b.ageMin;
  if (b.ageMax          !== undefined) patch.age_max          = b.ageMax;
  if (b.trustScoreMin   !== undefined) patch.trust_score_min  = b.trustScoreMin;
  if (b.verifiedOnly    !== undefined) patch.verified_only    = b.verifiedOnly;
  if (b.visibility      !== undefined) patch.visibility       = b.visibility;
  if (b.circleId        !== undefined || circle.circleId !== storedCircle) patch.circle_id = circle.circleId;
  if (b.tripId          !== undefined) patch.trip_id          = b.tripId;
  // `state` is DELIBERATELY absent from this raw assembly. It used to be
  // `patch.state = b.state` — an unguarded free transition (see
  // lib/eventLifecycle.ts). It is now decided by the transition authority
  // below and written by the same conditional UPDATE as every other writer.
  if (b.chatEnabled     !== undefined) patch.chat_enabled     = b.chatEnabled;
  if (b.waitlistEnabled !== undefined) patch.waitlist_enabled = b.waitlistEnabled;
  if (b.attendeeCommentsEnabled !== undefined) patch.attendee_comments_enabled = b.attendeeCommentsEnabled;
  if (b.priceType       !== undefined) patch.price_type       = b.priceType;
  if (b.priceUrl        !== undefined) patch.price_url        = b.priceUrl; else if (b.priceType === "free") patch.price_url = null; // REV-020: free carries no link
  if (b.category        !== undefined) patch.category         = b.category;
  if (b.city               !== undefined) patch.city                = b.city;
  if (b.country            !== undefined) patch.country             = b.country;
  if (b.showHeaderPublicly !== undefined) patch.show_header_publicly = b.showHeaderPublicly; if (b.safetyNotes !== undefined) patch.safety_notes = b.safetyNotes?.trim() || null; if (isCapacityOnlyEdit(b, patch)) delete patch.updated_at; // D12-1: capacity alone does not make an open card stale

  const visGuard: HostVisibilityGuard | null = visTo !== null ? { from: opened ? visTo : visFrom, ...(stateChanges ? {} : { updatedAt: (current as any).updated_at }), ...(movedAhead ? { notState: "started" } : {}) } : movedAhead ? { notState: "started" } : null; const { data: updated, error } = await guardHostVisibilityWrite(sc // a visibility change is conditional on what was read: a moderator's hide (it stamps updated_at) landing since the hold read wins
    .from("events").update(patch).eq("id", id), visGuard).select("*").single(); if (movedAhead && (error as any)?.code === "PGRST116" && await stateIsNow(sc, id, ["started"])) { sendError(res, "invalid_state_transition", STARTED_NOT_MOVED); return; } // it has begun since it was read
  if (error && visGuard && (error as any).code === "PGRST116") { sendError(res, "conflict", "The event changed while this request was in flight (it may have been moderated) — reload and try again"); return; } // the guarded write matched no row: nothing written by it
  if (error) { req.log.error({ err: error }, "update event"); sendError(res, "db_error", error.message); return; } if (role === "co_host" && isOwnStoredRef(b.coverUrl, user.id)) await logEventActivity(sc, id, user.id, COHOST_COVER_ACTION); /* the share image shows a co-host's upload only with this record (lib/sharedCover.ts) */ if (b.maxAttendees !== undefined) { await syncEventState(sc, id); const { data: now, error: unread } = await sc.from("events").select("state").eq("id", id).maybeSingle(); if (unread) req.log?.warn({ err: unread, eventId: id }, "update event: the state after the new limit could not be read"); else if ((now as any)?.state) (updated as any).state = (now as any).state; void pushOfferWithdrawals(sc, id); if (b.maxAttendees && (now as any)?.state === "open") offerPlacesToQueue(sc, id); } // wave 5 follow-up B2: a capacity edit runs the capacity cycle — a raised capacity is offered to the queue first (offerFreedSeatToQueue), never straight to walk-ins
  if (visGuard) { const rec = await recordHostVisibilityChange(sc, { eventId: id, actorId: user.id, from: visFrom, to: visTo, via: "edit" }); if (rec.error) req.log.error({ err: rec.error, eventId: id }, "host visibility change: its record (visibility_changed) could not be written — the change stands unrecorded"); } // from / to: what a later restore reads as the host's own value (wave 5)
  if ("starts_at" in patch && instant(patch.starts_at) !== instant((current as any).starts_at)) await logEventActivity(sc, id, user.id, EVENT_TIME_CHANGED, { from: (current as any).starts_at ?? null }); /* by it a plan tells the hour the event had from one that somebody chose */ // Notify attendees if key details changed (fire-and-forget)
  const changed = KEY_FIELDS.some((f) => {
    const snakeToCamel = f.replace(/_([a-z])/g, (_, c) => c.toUpperCase()) as string;
    return (b as any)[snakeToCamel] !== undefined;
  });
  const isPublished = !["draft", "cancelled", "archived"].includes((current as any).state);

  if (changed && isPublished) {
    void (async () => {
      try {
        const recipients = await getAttendeeRecipients(sc, id);
        if (recipients.length > 0) {
          await sendPushWithRetry(sc, recipients, {
            title: "Event updated",
            body: `"${(updated as any).title}" has been updated — check the details.`,
            data: { eventId: id, type: "event_updated" },
          });
        }
      } catch (err) { req.log?.warn({ err, eventId: id }, "event-updated push notify failed"); } // resolves-not-throws-ok: fire-and-forget push, logged — the recipients read now throws on failure (wave 5); a bare catch made it silent
    })();
  }

  // If event just opened and chat is enabled, create chat thread
  if (b.state === "open" && !(current as any).chat_thread_id && (updated as any).chat_enabled) {
    await createEventChatThread(sc, id, (updated as any).title, user.id);
  }

  // Post-attendance review notification — fire-and-forget
  if (b.state === "completed" && (current as any).state !== "completed") {
    void (async () => {
      try {
        const { data: all, error: confErr } = await sc
          .from("event_attendee_states")
          .select("user_id, profiles!user_id(expo_push_token)")
          .eq("event_id", id)
          .not("confirmed_at", "is", null); if (confErr) { req.log?.warn({ err: confErr, eventId: id }, "review prompt: confirmed attendees unreadable — nobody was prompted"); return; }
        const mayHear = await whoMayHearOfEvent(sc, id, ((all as any[]) ?? []).map((r: any) => String(r.user_id))), confirmed = ((all as any[]) ?? []).filter((r: any) => mayHear.has(String(r.user_id)));
        if (confirmed.length > 0) {
          const recipients = (confirmed as any[])
            .map((r: any) => ({ userId: r.user_id as string, tokens: [r.profiles?.expo_push_token] }))
            .filter((r: any) => r.tokens[0]);

          const eventTitle = (updated as any).title ?? "your event";

          if (recipients.length > 0) {
            await sendPushWithRetry(sc, recipients, {
              title: "How was the event?",
              body: `Leave a review for "${eventTitle}" — your feedback helps the community.`,
              data: {
                type:       "review_prompt",
                entityType: "event",
                entityId:   id,
                entityName: eventTitle,
              },
            });
          }

          // Insert in-app notifications (fire and forget each)
          await Promise.allSettled(
            (confirmed as any[]).map((r: any) =>
              insertInAppNotice(sc, {
                user_id:    r.user_id,
                actor_id:   user.id,
                event_type: "event.review_prompt",
                category:   "plans",
                title:      "How was the event?",
                body:       `Leave a review for "${eventTitle}" — your feedback helps the community.`,
                metadata: {
                  entityType: "event",
                  entityId:   id,
                  entityName: eventTitle,
                },
              }).then(({ error }) => { if (error) req.log?.warn({ err: error, eventId: id }, "review prompt: in-app notice not stored"); }),
            ),
          );
        }
      } catch (err) { req.log?.warn({ err, eventId: id }, "review prompt: nobody was prompted, or not everybody"); }
    })();
  }

  // Translation: invalidate + re-detect when title/description change.
  if (b.title !== undefined || b.description !== undefined) {
    const scTx = getServiceClient();
    if (scTx) {
      invalidateContentTranslations(scTx, 'event', id).catch(() => {});
      const textForDetect = [b.title ?? (current as any).title, b.description ?? (current as any).description]
        .filter(Boolean).join(' ');
      if (textForDetect.trim()) {
        detectAndStoreLanguage(scTx, 'event', id, textForDetect, req.log).catch(() => {});
      }
    }
  }

  // Caller is host/cohost (only they can PATCH) → participant view
  res.json(formatEvent(updated as any, user.id, { goingRsvp: true }));
});

// ── DELETE /api/events/:id ────────────────────────────────────────────────────

router.delete("/events/:id", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") { sendError(res, "forbidden", "Only the host can cancel an event"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("title, state, starts_at").eq("id", id).maybeSingle(); if (evErr) { sendError(res, "degraded_unavailable", "The event could not be read right now, so nothing was changed. Please try again."); return; } // a failed read answered 404 (wave 5)
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }
  // Captured BEFORE the transition: the trust rule is about the state the host
  // walked away from, not the one the update leaves behind.
  const priorState = String((ev as any).state ?? "");

  // supabase-js resolves rather than throws — unchecked, a failed cancel
  // returned {ok:true} while the event stayed open.
  if (priorState === "cancelled") { res.json({ ok: true }); return; }
  const delWrite = await writeEventState(sc, id, priorState, "cancelled");
  if (!delWrite.ok) { sendError(res, delWrite.code, delWrite.message); return; }

  // Trust: the host broke a published commitment (rule + provenance in
  // TrustEventService; keyed on the event id, so this and POST /cancel cannot
  // charge twice for one event).
  emitHostCancelledTrustEvent(sc, req, {
    id, hostId: user.id, priorState, startsAt: (ev as any).starts_at ?? null, reason: null,
  });

  // Notify all Going/Maybe attendees, and whoever has it in the plan of a trip (fire-and-forget)
  void (async () => {
    try {
      const recipients = await getAttendeeRecipients(sc, id, await plannersWhoMayOpen(sc, id, user.id));
      if (recipients.length > 0) {
        await sendPushWithRetry(sc, recipients, {
          title: "Event cancelled",
          body: `"${(ev as any).title}" has been cancelled by the host.`,
          data: { eventId: id, type: "event_cancelled" },
        });
      }
    } catch (err) {
      // resolves-not-throws-ok: fire-and-forget push — best-effort, logged.
      req.log?.warn({ err, eventId: id }, "event-cancelled push notify failed");
    }
  })();

  res.json({ ok: true });
});

// ── POST /api/events/:id/rsvp ─────────────────────────────────────────────────

router.post("/events/:id/rsvp", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const parsed = RsvpSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  if (!["open", "full", "waitlist"].includes((ev as any).state) && !await mayStillCancel(res, sc, ev, user.id, parsed.data.status)) {
    if (!res.headersSent) sendError(res, "forbidden", (ev as any).state === "started" ? ALREADY_STARTED : "Event is not accepting RSVPs"); return;
  }

  if ((ev as any).rsvp_closed) {
    sendError(res, "forbidden", "RSVPs are closed for this event"); return;
  }

  // Central eligibility check (block / ban / trust / age / verified)
  const elig = await checkEventEligibility(sc, ev as any, user.id);
  if (!elig.ok) { sendError(res, elig.errorCode as any, elig.message); return; } if ((ev as any).host_id === null) (ev as any).visibility = "public"; // without a host only whoever is part of it came this far: they may change their answer, whatever its audience was

  // Invite-only: require an approved join request or an accepted invitation
  if ((ev as any).visibility === "invite_only") {
    if (!await hasInviteOnlyAdmission(sc, id, user.id)) {
      sendError(res, "forbidden", "This event requires host approval to join"); return;
    }
  }
  // Circle/trip visibility: must be a member to RSVP
  if ((ev as any).visibility === "circle") {
    if (!(ev as any).circle_id || !await isCircleMember(sc, (ev as any).circle_id, user.id)) {
      sendError(res, "forbidden", "This event is only open to circle members"); return;
    }
  }
  if ((ev as any).visibility === "trip") {
    if (!(ev as any).trip_id || !await isTripEventMember(sc, (ev as any).trip_id, user.id)) {
      sendError(res, "forbidden", "This event is only open to trip members"); return;
    }
  }

  const status = parsed.data.status;

  // If status is 'going' and event is full/waitlist, redirect to waitlist
  if (status === "going" && ["full", "waitlist"].includes((ev as any).state)) {
    // A retry can arrive after our own last seat changed the event to full.
    if (await isGoingAttendee(sc, id, user.id)) { await finishComing(sc, id, user.id); res.json({ status, eventId: id }); return; }
    // Waitlist disabled → hard reject
    if (!(ev as any).waitlist_enabled) {
      sendError(res, "forbidden", "This event is full and waitlist is not available"); return;
    }
    // Auto-add to waitlist
    const seated = await addToEventWaitlist(sc, id, user.id);
    if (!seated.ok) { sendWaitlistFailure(req, res, id, "rsvp", seated); return; }
    if (!seated.alreadyPresent) {
      await sc.from("events").update({ waitlist_count: seated.position }).eq("id", id);
      await offerSeatFreedBeforeQueueing(sc, id, req);
    }

    res.status(202).json({ status: "waitlisted", message: "Event is full — you have been added to the waitlist" }); return;
  }

  const { error } = await sc.from("event_rsvps").upsert(
    { event_id: id, user_id: user.id, status, updated_at: new Date().toISOString() },
    { onConflict: "event_id,user_id" },
  );

  if (error) { req.log.error({ err: error }, "rsvp event"); sendAdmissionFailure(res, error); return; }

  // Update going_count + sync state + attendees table
  await syncEventState(sc, id);
  const going = await getGoingCount(sc, id);
  if (going !== null) await sc.from("events").update({ going_count: going }).eq("id", id);  // census-trust §30.8: an unread count is not stamped as 0
  await syncAttendee(sc, id, user.id, status);

  // Add to event chat thread if going and chat enabled. Lazily create the
  // thread here if it doesn't exist yet — most events never have their chat
  // thread created by the host explicitly, so gating this on an existing
  // chat_thread_id left every attendee's "Event Chat" button permanently
  // dead for those events (silent 404 downstream in /chat/join).
  if (status === "going" && (ev as any).chat_enabled) {
    let threadId: string | null = (ev as any).chat_thread_id ?? null;
    if (!threadId) {
      threadId = await createEventChatThread(sc, id, (ev as any).title, user.id);
    }
    if (threadId && await addUserToChatThread(sc, threadId, user.id)) await leaveEventChat(sc, id, user.id); // only when they left on another phone meanwhile
  }

  // Fire-and-forget: award first_event_joined stamp on a user's very first Going RSVP
  if (status === "going") {
    void (async () => {
      try {
        // "Have they ever gone to another event?" decides whether the
        // first_event_joined trust credit (+10, deduped for ~11 years) is
        // written. An unreadable event_rsvps resolves as `{ data: null }`,
        // which reads as "no prior event" and awards a FIRST-event bonus to a
        // veteran — and the 99999h dedup window means that wrong award is the
        // only one they will ever get. No read, no award.
        const { data: prior, error: priorErr } = await sc
          .from("event_rsvps")
          .select("event_id")
          .eq("user_id", user.id)
          .eq("status", "going")
          .neq("event_id", id)
          .limit(1)
          .maybeSingle();
        if (priorErr) {
          req.log.warn({ err: priorErr, userId: user.id, eventId: id }, "first_event_joined: prior-RSVP check unavailable; skipping award");
          return;
        }
        if (!prior) {
          await recordTrustEvent(sc, {
            userId: user.id,
            eventType: "first_event_joined",
            category: "plan_attendance",
            delta: 10,
            severity: "minor",
            sourceType: "event",
            sourceId: user.id,
            dedupWindowHours: 99999,
            metadata: { event_id: id },
          }).catch(() => {});
        }
      } catch {}
    })();
  }

  // Phase 14 — link RSVP back to the originating Compass recommendation.
  if (status === "going") {
    void linkOutcomeSignal(sc, user.id, id, "went", "route:event_rsvp");
  }

  // Stamp Wave 2 (closes Task #1041 for RSVPs): first_event_joined on a
  // "going" RSVP. Fire-and-forget; awardStamp is fully idempotent via
  // (user:def:events:eventId) so repeat RSVPs never double-award.
  //
  // Wave 3 follow-up: also run the criteria engine for the event-category
  // stamps (foodie/music/outdoor/regular), passing this event's derived
  // category context. evaluateAndAwardCriteria is a no-op unless
  // stamp_criteria_engine_enabled is on AND those definitions are active, so
  // this stays inert until you deliberately turn the engine on.
  if (status === "going") {
    void (async () => {
      try {
        const { awardStamp } = await import("../services/passport/StampAwardEngine.js");
        const { NotificationService } = await import("../services/notifications/NotificationService.js");
        const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
        const notifSvc = new NotificationService(sc);
        const notifRouter = new NotificationRouter(sc);

        const notifyEarned = async (userStampId: string, location: string) => {
          const row = await notifSvc.create({
            userId: user.id,
            eventType: "passport.stamp_earned",
            sourceType: "events",
            sourceId: id,
            params: { location, stampId: userStampId },
          });
          if (row) await notifRouter.route(row);
        };

        const r = await awardStamp(sc, {
          userId: user.id,
          definitionSlug: "first_event_joined",
          sourceType: "events",
          sourceId: id,
        });
        if (r.awarded && r.userStampId) await notifyEarned(r.userStampId, "joining your first event");

        // Event-category criteria stamps (data-driven; engine-flag + active gated).
        const { evaluateAndAwardCriteria } = await import("../lib/stamps/criteria/index.js");
        const { eventCategoryContext, EVENT_CATEGORY_STAMP_SLUGS } =
          await import("../lib/stamps/criteria/eventContext.js");
        const catCtx = eventCategoryContext(ev as any) as unknown as Record<string, boolean>;
        const outcomes = await evaluateAndAwardCriteria(sc, user.id, {
          ctx: { context: catCtx },
          sourceType: "events",
          sourceId: id,
          onlySlugs: [...EVENT_CATEGORY_STAMP_SLUGS],
        });
        for (const o of outcomes) {
          if (o.awarded && o.userStampId) {
            const label =
              o.slug === "event_regular" ? "being an event regular" :
              o.slug === "foodie_explorer" ? "exploring food events" :
              o.slug === "music_lover" ? "loving live music" :
              o.slug === "outdoor_adventurer" ? "your outdoor adventures" : "joining an event";
            await notifyEarned(o.userStampId, label);
          }
        }
      } catch {}
    })();
  }

  res.json({ status, eventId: id });
});

// ── DELETE /api/events/:id/rsvp ───────────────────────────────────────────────

router.delete("/events/:id/rsvp", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing, error: existingErr } = await sc
    .from("event_rsvps")
    .select("status")
    .eq("event_id", id)
    .eq("user_id", user.id)
    .maybeSingle(); if (existingErr) throw new EventAccessUnavailableError("event_rsvps", existingErr); // wave 5 (event reads): was 404 "No RSVP found"

  if (!existing) { await finishLeaving(sc, id, user.id); if (await leftBefore(sc, id, user.id)) { res.json({ ok: true }); return; } sendError(res, "not_found", "No RSVP found"); return; }

  const { error: removalError, had } = await leaveEvent(req, sc, id, user.id, "place");
  if (removalError) { sendAdmissionFailure(res, removalError); return; }

  const going = await getGoingCount(sc, id);
  if (going !== null) await sc.from("events").update({ going_count: going }).eq("id", id);  // census-trust §30.8: an unread count is not stamped as 0
  await endAttendance(sc, id, user.id);

  // Promote the next waitlisted user BEFORE syncing state: promotion sets an
  // active offer_expires_at, which reserves the freed seat. If we synced state
  // first, hasActiveWaitlistOffer would still be false (no offer yet) and the
  // event would flip to 'open' — letting a walk-in RSVP steal the promoted
  // user's seat before they can accept. Sync AFTER, so the reservation holds.
  let seatHeld: boolean | "offered" = false; if ((had ?? (existing as any).status) === "going") {
    const waitlistFlag = await readWaitlistFlagForFreedSeat(sc, id, req); seatHeld = waitlistFlag === "unknown";
    if (waitlistFlag === "on") {
      seatHeld = await offerLeftPlace(sc, id, req);
    }
  }
  await syncEventState(sc, id, seatHeld);

  res.json({ ok: true });
});

// ── POST /api/events/:id/join ─────────────────────────────────────────────────
// Convenience shortcut: RSVP going with full gate checks (capacity, age/trust,
// visibility, block status, RSVP-closed, duplicate prevention).

router.post("/events/:id/join", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  // Check event state
  const evData = ev as any;
  if (["draft","cancelled","archived"].includes(evData.state)) {
    sendError(res, "not_found", "Event not available"); return;
  }
  if (evData.state === "started") { if (await isGoingAttendee(sc, id, user.id)) { await finishComing(sc, id, user.id); res.json({ ok: true }); } else sendError(res, "forbidden", ALREADY_STARTED); return; } if (evData.rsvp_closed) { sendError(res, "forbidden", "RSVPs are closed for this event"); return; } if (evData.host_id === null) evData.visibility = "public"; // as in /rsvp: checkEventEligibility asks below who is part of it
  if (evData.visibility === "invite_only") {
    sendError(res, "forbidden", "This event requires an invitation to join"); return;
  }
  if (evData.visibility === "circle") {
    if (!evData.circle_id || !await isCircleMember(sc, evData.circle_id, user.id)) {
      sendError(res, "forbidden", "This event is only open to circle members"); return;
    }
  }
  if (evData.visibility === "trip") {
    if (!evData.trip_id || !await isTripEventMember(sc, evData.trip_id, user.id)) {
      sendError(res, "forbidden", "This event is only open to trip members"); return;
    }
  }

  const result = await checkEventEligibility(sc, evData, user.id);
  if (!result.ok) { sendError(res, result.errorCode as any, result.message ?? "Cannot join"); return; }

  // Capacity enforcement: if full/waitlist, redirect to waitlist (same logic as RSVP POST)
  if (["full", "waitlist"].includes(evData.state)) {
    if (await isGoingAttendee(sc, id, user.id)) { await finishComing(sc, id, user.id); res.json({ ok: true }); return; }
    if (!evData.waitlist_enabled) {
      sendError(res, "forbidden", "This event is full and the waitlist is not available"); return;
    }
    const seated = await addToEventWaitlist(sc, id, user.id);
    if (!seated.ok) { sendWaitlistFailure(req, res, id, "join:state_full", seated); return; }
    if (!seated.alreadyPresent) {
      await sc.from("events").update({ waitlist_count: seated.position }).eq("id", id);
      await offerSeatFreedBeforeQueueing(sc, id, req);
    }
    res.status(202).json({ status: "waitlisted", message: "Event is full — you have been added to the waitlist" }); return;
  }

  // Check that adding this user won't exceed capacity (race-condition guard)
  if (evData.max_attendees != null) {
    const currentGoing = await getGoingCount(sc, id); if (currentGoing === null) { sendCapacityUnavailable(req, res, id, "join"); return; }  // census-trust §30.8
    if (currentGoing >= evData.max_attendees) {
      if (await isGoingAttendee(sc, id, user.id)) { await finishComing(sc, id, user.id); res.json({ ok: true }); return; } // a retry after a lost reply: the seat is committed, the count and state it skipped are not
      if (!evData.waitlist_enabled) {
        sendError(res, "forbidden", "This event is full and the waitlist is not available"); return;
      }
      const seated2 = await addToEventWaitlist(sc, id, user.id);
      if (!seated2.ok) { sendWaitlistFailure(req, res, id, "join:capacity", seated2); return; }
      if (!seated2.alreadyPresent) {
        await recountEventWaitlist(sc, id, req);
        await offerSeatFreedBeforeQueueing(sc, id, req);
      }
      res.status(202).json({ status: "waitlisted", message: "Event is full — you have been added to the waitlist" }); return;
    }
  }

  const { error: seatError } = await sc.from("event_rsvps").upsert(
    { event_id: id, user_id: user.id, status: "going", updated_at: new Date().toISOString() },
    { onConflict: "event_id,user_id" },
  );
  if (seatError) { sendAdmissionFailure(res, seatError); return; }

  const going = await getGoingCount(sc, id);
  if (going !== null) await sc.from("events").update({ going_count: going }).eq("id", id);  // census-trust §30.8: an unread count is not stamped as 0
  await syncEventState(sc, id);
  await sc.from("event_attendees")
    .upsert({ event_id: id, user_id: user.id }, { onConflict: "event_id,user_id" })
    .then(undefined, () => {});
  await logEventActivity(sc, id, user.id, "joined", {});

  // Phase 14 — link join back to the originating Compass recommendation.
  void linkOutcomeSignal(sc, user.id, id, "went", "route:event_join");

  res.json({ ok: true });
});

// ── POST /api/events/:id/leave ────────────────────────────────────────────────
// Convenience shortcut: cancel going RSVP and remove from attendees list.

router.post("/events/:id/leave", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing, error: existingErr } = await sc
    .from("event_rsvps")
    .select("status")
    .eq("event_id", id).eq("user_id", user.id)
    .maybeSingle(); if (existingErr) throw new EventAccessUnavailableError("event_rsvps", existingErr); // wave 5 (event reads): was 404 "No active RSVP found"

  if (!existing) {
    // A retry whose first delivery removed the RSVP and then lost its reply (a
    // worker that died) skipped the release: the count, the offer to the queue,
    // the state, and the person's place in the list, the call and the chat.
    await finishLeaving(sc, id, user.id); if (await leftBefore(sc, id, user.id)) { res.json({ ok: true }); return; }
    sendError(res, "not_found", "No active RSVP found"); return;
  }

  const { error: removalError, had } = await leaveEvent(req, sc, id, user.id, "place");
  if (removalError) { sendAdmissionFailure(res, removalError); return; }
  if (had === null) {
    // A duplicate delivery: another request removed this RSVP after our read.
    // That request owns the "left" entry, but it may have stopped after that.
    await finishLeaving(sc, id, user.id);
    res.json({ ok: true }); return;
  }

  await endAttendance(sc, id, user.id);

  const going = await getGoingCount(sc, id);
  if (going !== null) await sc.from("events").update({ going_count: going }).eq("id", id);  // census-trust §30.8: an unread count is not stamped as 0

  // Promote BEFORE syncing state so the freed seat is reserved by an active
  // offer (see DELETE /rsvp) — otherwise syncEventState reopens to a walk-in.
  let seatHeld: boolean | "offered" = false; if (had === "going") {
    const waitlistFlag = await readWaitlistFlagForFreedSeat(sc, id, req); seatHeld = waitlistFlag === "unknown";
    if (waitlistFlag === "on") seatHeld = await offerLeftPlace(sc, id, req);
  }
  await syncEventState(sc, id, seatHeld);

  res.json({ ok: true });
});

// ── POST /api/events/:id/waitlist ─────────────────────────────────────────────

/**
 * Private-event join gate, mirroring POST /rsvp: a private event may only be
 * joined by an invited/member user. The waitlist join AND accept paths skipped
 * this entirely, so an uninvited user who knew a private event's id could be
 * waitlisted and then seated as a going attendee (and added to its group chat)
 * of an invite_only / circle / trip event (audit EVENTS WL-1). The event row
 * must carry visibility, circle_id and trip_id.
 */
async function checkEventJoinVisibility(
  sc: any, ev: any, eventId: string, userId: string,
): Promise<{ ok: true } | { ok: false; message: string }> { if (ev.host_id === null) return { ok: true }; // as in /rsvp: both callers ask who is part of it
  if ((ev as any).visibility === "invite_only") {
    if (!await hasInviteOnlyAdmission(sc, eventId, userId)) {
      return { ok: false, message: "This event requires host approval to join" };
    }
  }
  if ((ev as any).visibility === "circle") {
    if (!(ev as any).circle_id || !await isCircleMember(sc, (ev as any).circle_id, userId)) {
      return { ok: false, message: "This event is only open to circle members" };
    }
  }
  if ((ev as any).visibility === "trip") {
    if (!(ev as any).trip_id || !await isTripEventMember(sc, (ev as any).trip_id, userId)) {
      return { ok: false, message: "This event is only open to trip members" };
    }
  }
  return { ok: true };
}

/**
 * Admission to an invite_only event: an approved join request or an accepted
 * invitation. The invitation route records acceptance before it seats or
 * queues; when the event was full it answers "waitlisted" or "Seat availability
 * changed", so the queue, the offer and a later RSVP must honour it too.
 * Unreadable is refused upstream (EventAccessUnavailableError), never "no".
 */
async function hasInviteOnlyAdmission(sc: any, eventId: string, userId: string): Promise<boolean> {
  const { data: req_, error: reqErr } = await sc
    .from("event_join_requests")
    .select("status").eq("event_id", eventId).eq("user_id", userId).maybeSingle(); if (reqErr) throw new EventAccessUnavailableError("event_join_requests", reqErr); // wave 5 (event reads): was "requires host approval" — and at accept that refusal DELETED the queue place
  if ((req_ as any)?.status === "approved") return true;
  const { data: inv, error: invErr } = await sc
    .from("event_invites")
    .select("status, event_id, inviter_id, invitee_id").eq("event_id", eventId).eq("invitee_id", userId).maybeSingle(); if (invErr) throw new EventAccessUnavailableError("event_invites", invErr);
  return (inv as any)?.status === "accepted" && await inviterHadAuthority(sc, inv);
}

router.post("/events/:id/waitlist", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }
  const nowMsWl = Date.now();

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc
    .from("events")
    .select("state, waitlist_enabled, host_id, visibility, circle_id, trip_id, age_min, age_max, trust_score_min, verified_only")
    .eq("id", id)
    .maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  // Private-event join gate (same as /rsvp) — closes the waitlist bypass.
  const wlVis = await checkEventJoinVisibility(sc, ev, id, user.id);
  if (!wlVis.ok) { sendError(res, "forbidden", wlVis.message); return; }

  if (!["full", "waitlist"].includes((ev as any).state)) {
    sendError(res, "forbidden", "Waitlist is not available for this event"); return;
  }
  if (!(ev as any).waitlist_enabled) {
    sendError(res, "forbidden", "Waitlist is disabled for this event"); return;
  }

  // Block / ban gate
  if (await isBlocked(sc, user.id, (ev as any).host_id) || (ev as any).host_id === null && !(await whoIsPartOf(sc, id, [user.id])).has(user.id)) { // without a host it takes nobody new
    sendError(res, "forbidden", "Cannot join waitlist for this event"); return;
  }
  const { data: bannedRoleWl, error: bannedErrWl } = await sc
    .from("event_roles")
    .select("role")
    .eq("event_id", id)
    .eq("user_id", user.id)
    .eq("role", "banned")
    .maybeSingle(); if (bannedErrWl) { req.log?.error({ err: bannedErrWl, eventId: id }, "waitlist join: banned-role read failed — refusing"); sendError(res, "degraded_unavailable", "Event access could not be checked. Please try again shortly."); return; }  // census-trust §30: a failed read is not "not banned"
  if (bannedRoleWl) { sendError(res, "forbidden", "You are banned from this event"); return; }

  // Trust / age / verified gates (same rules as RSVP)
  const trustGatesEnabledWl = await eventTrustGatesRun(sc);  // census-trust §30: an UNREAD flag keeps the gates on
  if (trustGatesEnabledWl) {
    if ((ev as any).verified_only) {
      const { data: profileWl, error: profileWlErr } = await sc.from("profiles").select("verified").eq("id", user.id).maybeSingle(); if (profileWlErr) throw new EventAccessUnavailableError("profiles", profileWlErr); // wave 5 (event reads): was "for verified users only"
      if (!(profileWl as any)?.verified) {
        sendError(res, "forbidden", "This event is for verified users only"); return;
      }
    }
    if ((ev as any).trust_score_min != null) {
      // Fail closed on an unreadable trust_profiles — same reasoning as the
      // join gate above; this path had the identical discarded-error defect.
      const tpWlRead = await getTrustProfileResult(sc, user.id);
      if (tpWlRead.state === "unavailable") {
        sendError(res, "degraded_unavailable", "Trust check is temporarily unavailable for this event"); return;
      }
      const scoreWl = (tpWlRead.state === "ok" ? tpWlRead.profile.overall_score : null) ?? TRUST_SCORE_WHEN_NO_PROFILE;
      if (scoreWl < (ev as any).trust_score_min) {
        sendError(res, "forbidden", `This event requires a trust score of at least ${(ev as any).trust_score_min}`); return;
      }
    }
    if ((ev as any).age_min != null || (ev as any).age_max != null) {
      // Through the seam, same three answers as the join gate above. This is a
      // SEPARATE gate on a separate route: a user refused the event still
      // reaches the waitlist, and being seated on a waitlist is how you get
      // into the event.
      const gateAgeWl = await resolveGateAge(sc, user.id);
      if (gateAgeWl.state === "unreadable") { sendError(res, "degraded_unavailable", AGE_CHECK_UNAVAILABLE_MESSAGE); return; }
      if (gateAgeWl.state === "verified_minor") { sendError(res, "forbidden", AGE_NOT_VERIFIED_ADULT_MESSAGE); return; }
      if (gateAgeWl.age === null) {
        sendError(res, "forbidden", "Your profile must have a date of birth to join this age-restricted event"); return;
      }
      const ageYearsWl = gateAgeWl.age;
      if ((ev as any).age_min != null && ageYearsWl < (ev as any).age_min) {
        sendError(res, "forbidden", `This event requires attendees to be at least ${(ev as any).age_min}`); return;
      }
      if ((ev as any).age_max != null && ageYearsWl > (ev as any).age_max) {
        sendError(res, "forbidden", `This event is for attendees up to age ${(ev as any).age_max}`); return;
      }
    }
  }

  if (await isGoingAttendee(sc, id, user.id)) { sendError(res, "conflict", "You already have a place at this event."); return; }
  const seated = await addToEventWaitlist(sc, id, user.id);
  if (!seated.ok) { sendWaitlistFailure(req, res, id, "waitlist", seated); return; }
  if (seated.alreadyPresent) { res.json({ position: seated.position, message: "Already on waitlist" }); return; }

  await sc.from("events").update({ waitlist_count: seated.position }).eq("id", id); await offerSeatFreedBeforeQueueing(sc, id, req);

  res.status(201).json({ position: seated.position });
});

// ── POST /api/events/:id/waitlist/accept ──────────────────────────────────────
// Accept a spot offer (user was promoted via promoteNextWaitlisted)

router.post("/events/:id/waitlist/accept", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: wlEntry, error: wlEntryErr } = await sc
    .from("event_waitlist")
    .select("position, offer_expires_at")
    .eq("event_id", id)
    .eq("user_id", user.id)
    .maybeSingle(); if (wlEntryErr) throw new EventAccessUnavailableError("event_waitlist", wlEntryErr); // wave 5 (event reads): was 404 "Not on waitlist"

  if (!wlEntry) {
    // Retrying the last seat returns the existing Going status: the accept that
    // seated them removed the queue row, and its reply may have been lost.
    if (await isGoingAttendee(sc, id, user.id)) { await finishComing(sc, id, user.id); res.json({ status: "going", eventId: id }); return; }
    sendError(res, "not_found", "Not on waitlist for this event"); return;
  }

  const offerExpiresAt = (wlEntry as any).offer_expires_at;
  if (!offerExpiresAt) {
    sendError(res, "forbidden", "No spot offer is pending for you"); return;
  }
  if (!Number.isFinite(Date.parse(offerExpiresAt)) || Date.parse(offerExpiresAt) <= Date.now()) {
    // Expired — remove user from queue entirely, then the capacity cycle releases the seat their offer reserved.
    // Nulling offer_expires_at would cause promoteNextWaitlisted to re-offer
    // this same user (it queries IS NULL), so we delete instead.
    const { error: lapsedDelErr } = await sc.from("event_waitlist").delete().eq("event_id", id).eq("user_id", user.id); if (lapsedDelErr) req.log?.warn?.({ err: lapsedDelErr, eventId: id }, "waitlist accept: the lapsed offer could not be removed — nobody is offered its seat here; the sweeper removes the row and releases the seat once");
    if (!lapsedDelErr) await syncEventState(sc, id); // wave 5 follow-up B3: was promoteNextWaitlisted, which read no flag and offered whether or not a seat was free — the sync offers the queue only with the flag ON and a seat really free; OFF reopens, UNREADABLE holds (offerFreedSeatToQueue)
    sendError(res, "forbidden", "Your spot offer has expired"); return;
  }

  // Verify capacity hasn't been filled since the offer was issued (overbooking guard)
  const { data: evCapCheck, error: evCapErr } = await sc.from("events").select("id, host_id, max_attendees, state, starts_at, visibility, circle_id, trip_id, verified_only, trust_score_min, age_min, age_max").eq("id", id).maybeSingle(); if (evCapErr) { req.log?.error({ err: evCapErr, eventId: id }, "waitlist accept: event read failed — refusing"); sendError(res, "degraded_unavailable", "We could not check this event right now. Please try again shortly."); return; }  // census-trust §30.6
  if (!evCapCheck) { sendError(res, "not_found", "Event not found"); return; }
  // State guard: never seat a 'going' RSVP on an event that is no longer live.
  // Without this, accepting an offer on a cancelled/archived/draft event would
  // add the user as attending (and the sweeper would keep promoting onto it).
  if (!offerEventStands(evCapCheck, Date.now())) {
    sendError(res, "forbidden", "This event is no longer accepting attendees"); return;
  }
  // Re-check the private-event join gate at accept time too — an invite could
  // have been revoked, or the offer reached an uninvited user (audit EVENTS WL-1).
  const acceptVis = await checkEventJoinVisibility(sc, evCapCheck, id, user.id);
  if (!acceptVis.ok) {
    // Remove them from the queue so the seat can go to an eligible member.
    { const { error: refused } = await sc.from("event_waitlist").delete().eq("event_id", id).eq("user_id", user.id); if (refused) req.log?.error({ err: refused }, "waitlist row left behind (no longer allowed in)"); }
    await syncEventState(sc, id); // wave 5 follow-up B3: the seat their offer reserved goes through the capacity cycle, flag-aware (was promoteNextWaitlisted, which read no flag)
    sendError(res, "forbidden", acceptVis.message); return;
  }
  const accElig = await checkEventEligibility(sc, evCapCheck as any, user.id); if (!accElig.ok) { sendEligibilityRefusal(req, res, id, accElig); return; } const maxAtt = (evCapCheck as any)?.max_attendees ?? null;  // census-trust §30.6: the join gate re-runs at accept; a refusal writes nothing
  const lockedAccept = await acceptWaitlistSeatLocked(sc, id, user.id, req, res); if (lockedAccept === "answered") return; if (lockedAccept === "no_seat" || (maxAtt != null && lockedAccept === "legacy")) { // wave 5 follow-up B4: under 3906 the seat is checked and taken under the event lock (acceptWaitlistSeatLocked, end of file); absent, today's count below
    const currentGoing = lockedAccept === "no_seat" ? null : await getGoingCount(sc, id); if (currentGoing === null && lockedAccept !== "no_seat") { sendCapacityUnavailable(req, res, id, "waitlist:accept"); return; }  // census-trust §30.8: the row and its offer are left as they are
    if (lockedAccept === "no_seat" || (currentGoing !== null && currentGoing >= maxAtt)) {
      // Slot was taken — withdraw this offer (they keep their place in the queue); no seat is free, so nobody is offered one
      const { error: unofferErr } = await sc.from("event_waitlist").update({ offer_expires_at: null }).eq("event_id", id).eq("user_id", user.id); if (unofferErr) { sendSpotFilledOfferStands(req, res, id, unofferErr); return; }
      await syncEventState(sc, id); // wave 5 follow-up B3: was promoteNextWaitlisted — the accepter keeps their place, so the head it found was usually the accepter: a fresh offer and notice each time, a loop. The sync offers only a seat that is really free
      sendError(res, "forbidden", "This spot was filled before you accepted. You have been returned to the waitlist queue."); return;
    }
  }
  const acceptedAt = Date.now(); // Recheck only the fallback. The locked RPC already decided.
  if (lockedAccept !== "seated" && Date.parse(offerExpiresAt) <= acceptedAt) return sendError(res, "forbidden", "Your spot offer has expired");
  const { error: rsvpErr } = lockedAccept === "seated" ? { error: null as any } : await sc.from("event_rsvps").upsert(
    { event_id: id, user_id: user.id, status: "going", updated_at: new Date(acceptedAt).toISOString() },
    { onConflict: "event_id,user_id" },
  );
  if (rsvpErr) { req.log.error({ err: rsvpErr }, "waitlist accept rsvp"); sendAdmissionFailure(res, rsvpErr); return; }

  if (lockedAccept !== "seated") { const { error: refused } = await sc.from("event_waitlist").delete().eq("event_id", id).eq("user_id", user.id); if (refused) req.log?.error({ err: refused }, "waitlist row left behind after accepting"); } // wave 5 follow-up B4: the locked accept deleted the queue row together with the RSVP
  await syncEventState(sc, id);
  const goingNow = await getGoingCount(sc, id);
  const { data: wlAfterAccept, error: wlAfterAcceptErr } = await sc.from("event_waitlist").select("user_id").eq("event_id", id); if (wlAfterAcceptErr) req.log?.warn({ err: wlAfterAcceptErr, eventId: id }, "waitlist accept: queue recount unreadable — waitlist_count left as it was");
  await sc.from("events").update({
    going_count: goingNow ?? undefined,  // census-trust §30.8: unread → the column is left alone (JSON drops undefined), never 0
    waitlist_count: wlAfterAcceptErr ? undefined : ((wlAfterAccept as any[]) ?? []).length, // wave 5 (event reads): unread → left alone (JSON drops undefined), never 0
  }).eq("id", id);
  await syncAttendee(sc, id, user.id, "going");

  res.json({ status: "going", eventId: id });
});

// ── GET /api/events/:id/waitlist ─────────────────────────────────────────────
// Host / moderator view of the ordered waitlist queue.

router.get("/events/:id/waitlist", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can view the waitlist"); return;
  }

  const { data: wlRows, error } = await sc
    .from("event_waitlist")
    .select("user_id, position, offer_expires_at")
    .eq("event_id", id)
    .order("position", { ascending: true });

  if (error) { req.log.error({ err: error }, "get event waitlist"); sendError(res, "db_error", error.message); return; }

  const rows = (wlRows as any[]) ?? [];
  if (rows.length === 0) { res.json({ waitlist: [] }); return; }

  // Fetch display profiles
  const userIds = rows.map((r: any) => r.user_id as string);
  const { data: profiles, error: profilesErr } = await sc
    .from("profiles")
    .select("id, handle, name, avatar_url")
    .in("id", userIds); if (profilesErr) req.log?.warn({ err: profilesErr, eventId: id }, "event waitlist: profiles unreadable — served without names");

  const profileMap: Record<string, any> = {};
  {
    const allowedNames = await nameVisibilitySet(sc, userIds); const across = await identityWithheldAcrossBlocks(sc, user.id, userIds);
    for (const p of (profiles as any[]) ?? []) if (!across.withhold(p.id)) profileMap[p.id as string] = sanitizeIdentity(p, allowedNames, user.id);
  }

  res.json({
    waitlist: rows.map((r: any) => ({
      userId:         r.user_id,
      position:       r.position,
      offerExpiresAt: r.offer_expires_at ?? null,
      user: profileMap[r.user_id]
        ? {
            handle:      profileMap[r.user_id].handle,
            displayName: profileMap[r.user_id].name,
            avatarUrl:   profileMap[r.user_id].avatar_url ?? null,
          }
        : null,
    })),
  });
});

// ── DELETE /api/events/:id/waitlist ───────────────────────────────────────────

router.delete("/events/:id/waitlist", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { error: removalError } = await leaveEvent(req, sc, id, user.id, "queue");
  if (removalError) {
    req.log?.warn({ code: removalError.code, eventId: id }, "waitlist leave: deletion unconfirmed");
    sendError(res, "degraded_unavailable", "We could not confirm that you left the waitlist. Check the event again.");
    return;
  }
  // Recompute waitlist_count so UI stays accurate
  const { data: wlRemaining, error: wlRemainingErr } = await sc.from("event_waitlist").select("user_id").eq("event_id", id); if (wlRemainingErr) req.log?.warn({ err: wlRemainingErr, eventId: id }, "waitlist leave: recount unreadable — waitlist_count left as it was");
  if (!wlRemainingErr) await sc
    .from("events")
    .update({ waitlist_count: ((wlRemaining as any[]) ?? []).length })
    .eq("id", id);
  await syncEventState(sc, id); res.json({ ok: true }); // wave 5 follow-up B2: an offer holder who leaves frees the seat their offer reserved — the sync offers it to the next in the queue (offerFreedSeatToQueue)
});

// ── POST /api/events/:id/requests ─────────────────────────────────────────────

router.post("/events/:id/requests", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("visibility, state, host_id, title").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || (ev as any).host_id === null || await isBlocked(sc, user.id, (ev as any).host_id)) { sendError(res, "not_found", "Event not found"); return; } // without a host it takes nobody new

  if ((ev as any).visibility !== "invite_only") {
    sendError(res, "forbidden", "This event does not require a join request"); return;
  }

  if (!["open", "full", "waitlist"].includes((ev as any).state)) {
    sendError(res, "forbidden", "Event is not accepting requests"); return;
  }

  const message = z.string().max(500).optional().parse(req.body.message);

  const { data: filed, error } = await sc.from("event_join_requests").upsert(
    { event_id: id, user_id: user.id, status: "pending", message: message ?? null },
    { onConflict: "event_id,user_id", ignoreDuplicates: true },
  ).select("id");
  if (error) { sendError(res, "db_error", error.message); return; } if (affectedRows(filed) === 0) { await answerAskedBefore(res, sc, id, user.id); return; } // one request for each person: the host heard of it, and may have answered it

  // Notify host (fire-and-forget)
  void (async () => {
    try {
      const { data: hp, error: hpErr } = await sc.from("profiles").select("expo_push_token").eq("id", (ev as any).host_id).maybeSingle(); if (hpErr) req.log?.warn({ err: hpErr, eventId: id }, "join-request push: host token unreadable — not sent");
      if ((hp as any)?.expo_push_token) {
        await sendPushWithRetry(sc, { userId: (ev as any).host_id, tokens: [(hp as any).expo_push_token] }, {
          title: "New join request",
          body: `Someone wants to join "${(ev as any).title}"`,
          data: { eventId: id, type: "event_join_request" },
        });
      }
    } catch (err) {
      // resolves-not-throws-ok: fire-and-forget push — best-effort, logged.
      req.log?.warn({ err, eventId: id }, "join-request push notify failed");
    }
  })();

  res.status(201).json({ ok: true, status: "pending" });
});

// ── GET /api/events/:id/requests ──────────────────────────────────────────────

router.get("/events/:id/requests", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can view join requests"); return;
  }

  const { data: requests, error: requestsErr } = await sc
    .from("event_join_requests")
    .select("id, user_id, status, message, created_at")
    .eq("event_id", id)
    .eq("status", "pending")
    .order("created_at", { ascending: true }); if (requestsErr) { req.log.error({ err: requestsErr }, "get join requests"); sendError(res, "db_error", requestsErr.message); return; } // wave 5 (event reads): was "no requests"

  // Enrich with profiles
  const userIds = ((requests as any[]) ?? []).map((r: any) => r.user_id as string);
  let profileMap: Record<string, any> = {};
  if (userIds.length > 0) {
    const { data: profiles, error: profilesErr } = await sc
      .from("profiles")
      .select("id, handle, name, avatar_url")
      .in("id", userIds); if (profilesErr) req.log?.warn({ err: profilesErr, eventId: id }, "join requests: profiles unreadable — served without names");
    const allowedNames = await nameVisibilitySet(sc, userIds); const across = await identityWithheldAcrossBlocks(sc, user.id, userIds);
    for (const p of (profiles as any[]) ?? []) {
      if (!across.withhold(p.id)) profileMap[p.id as string] = sanitizeIdentity(p, allowedNames, user.id);
    }
  }

  res.json({
    requests: ((requests as any[]) ?? []).map((r: any) => ({
      id: r.id,
      userId: r.user_id,
      status: r.status,
      message: r.message,
      createdAt: r.created_at,
      user: profileMap[r.user_id] ? {
        id: profileMap[r.user_id].id,
        handle: profileMap[r.user_id].handle ?? null,
        displayName: profileMap[r.user_id].name ?? null,
        avatarUrl: profileMap[r.user_id].avatar_url ?? null,
      } : null,
    })),
  });
});

// ── PATCH /api/events/:id/requests/:userId ────────────────────────────────────

router.patch("/events/:id/requests/:userId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can manage join requests"); return;
  }

  const action = z.enum(["approve", "deny"]).parse(req.body.action);

  if (action === "approve") {
    await approveRequest(req, res, sc, id, userId, user.id, {
      where: "requests:approve",
      say: (status) => {
        res.json({ ok: true, eventId: id, userId, action, ...(status !== "approved" && { status }) });
      } });
    return;
  }

  // Deny: just update the request status — and the rule of approveRequest applies. A deny
  // that matched nothing used to answer {ok:true, action:"deny"} and send the
  // "Join request declined" push to a user who had not requested anything.
  const { data: deniedReq, error: denyErr } = await sc.from("event_join_requests").update({
    status: "denied",
    reviewed_by: user.id,
    reviewed_at: new Date().toISOString(),
  }).eq("event_id", id).eq("user_id", userId).eq("status", "pending").select("user_id");
  if (denyErr) { sendAdmissionFailure(res, denyErr); return; }
  if (affectedRows(deniedReq) === 0) {
    req.log?.warn?.({ eventId: id, targetUserId: userId }, "events: deny matched no open join request");
    await answerLateDenial(res, sc, id, userId); return; // an approval stands, with its seat
  }
  void tellRequester(req, sc, id, userId, action);

  res.json({ ok: true, eventId: id, userId, action });
});

/** Tells the person who asked to join what became of it. Nobody waits for this. */
async function tellRequester(req: any, sc: any, id: string, userId: string, action: "approve" | "deny"): Promise<void> {
  try {
    const { data: evData, error: evDataErr } = await sc.from("events").select("title").eq("id", id).maybeSingle(); if (evDataErr) req.log?.warn({ err: evDataErr, eventId: id }, "request-decision push: event title unreadable");
    const { data: hp, error: hpErr } = await sc.from("profiles").select("expo_push_token").eq("id", userId).maybeSingle(); if (hpErr) req.log?.warn({ err: hpErr, eventId: id }, "request-decision push: requester token unreadable — not sent");
    if ((hp as any)?.expo_push_token && await mayStillHear(sc, id, userId) === true) { // not across a block with the host, nor out of the circle or trip the event is for by now
      await sendPushWithRetry(sc, { userId, tokens: [(hp as any).expo_push_token] }, {
        title: action === "approve" ? "You're in! 🎉" : "Join request declined",
        body: action === "approve"
          ? `Your request to join "${(evData as any)?.title}" was approved.`
          : `Your request to join "${(evData as any)?.title}" was declined.`,
        data: { eventId: id, type: "event_request_decision", decision: action },
      });
    }
  } catch (err) {
    // resolves-not-throws-ok: fire-and-forget push — best-effort, logged.
    req.log?.warn({ err, eventId: id }, "request-decision push notify failed");
  }
}

/**
 * Ends somebody's place at an event, or their place in its queue, and records it. `had` is what they gave up: their
 * answer, "waiting", or null when there was nothing. One step in the database (leave_event, 4470), under the lock that
 * an approval takes. Without that function the record follows the leaving, and an approval in between does not see it.
 */
async function leaveEvent(req: any, sc: any, eventId: string, userId: string, from: "place" | "queue"): Promise<{ error: any; had: string | null }> {
  const { data, error: refused } = await settledLockedSeatRpc(() => sc.rpc("leave_event", { p_event_id: eventId, p_user_id: userId, p_queue: from === "queue" }));
  if (!refused) return typeof data === "string" ? { error: null, had: data === "nothing" ? null : data } : { error: { message: "leave_event gave no answer" }, had: null };
  if (typeof sc.rpc === "function" && !isLockedSeatFunctionAbsent(refused)) return { error: refused, had: null };
  const { data: ended, error } = from === "queue"
    ? await sc.from("event_waitlist").delete().eq("event_id", eventId).eq("user_id", userId).select("user_id")
    : await sc.from("event_rsvps").delete().eq("event_id", eventId).eq("user_id", userId).select("status");
  if (error || affectedRows(ended) === 0) return { error, had: null };
  await recordPlaceChange(req, sc, eventId, userId, from === "queue" ? "left_waitlist" : "left");
  return { error: null, had: from === "queue" ? "waiting" : endedAnswer(ended) ?? "" };
}

/** One of the two ways to approve a request: how it answers, and the request it names, where it names one. */
interface ApprovalDoor { where: string; requestId?: string; say: (status: "approved" | "waitlisted" | "approved_pending_capacity") => void }

/**
 * Gives an approved guest their seat and records it: `seated`; `present` when they have it already, and whoever seated them
 * tells them; or `ended` when they left, answered otherwise or were removed after `approvedAt`, and nothing was changed.
 * One step in the database (seat_approved_guest, 4470). Without that function an answer that is stored is respected, but
 * somebody who left between the check before (earlierApproval) and this write is seated again.
 */
async function seatApproved(req: any, sc: any, eventId: string, userId: string, approvedAt: string, actorId: string): Promise<{ error: any; outcome: "seated" | "present" | "ended" | null }> {
  const { data: outcome, error: refused } = await sc.rpc("seat_approved_guest", { p_event_id: eventId, p_user_id: userId, p_approved_at: approvedAt, p_actor_id: actorId });
  if (!refused) return ["seated", "present", "ended"].includes(outcome) ? { error: null, outcome } : { error: { message: "seat_approved_guest gave no answer" }, outcome: null };
  if (refused.code !== "PGRST202" && refused.code !== "42883") return { error: refused, outcome: null };
  const going = { status: "going", updated_at: new Date().toISOString() };
  let seat = await sc.from("event_rsvps").upsert({ event_id: eventId, user_id: userId, ...going }, { onConflict: "event_id,user_id", ignoreDuplicates: true }).select("user_id");
  if (!seat.error && affectedRows(seat.data) === 0) { // an earlier "maybe" becomes a seat, a newer answer stays
    seat = await sc.from("event_rsvps").update(going).eq("event_id", eventId).eq("user_id", userId).neq("status", "going").lt("updated_at", approvedAt).select("user_id");
  }
  if (seat.error) return { error: seat.error, outcome: null };
  const seated = affectedRows(seat.data) > 0;
  if (!seated && !await isGoingAttendee(sc, eventId, userId)) return { error: null, outcome: "ended" };
  await recordApproval(req, sc, eventId, actorId, userId, "going", approvedAt);
  return { error: null, outcome: seated ? "seated" : "present" };
}

/**
 * Puts an approved guest into the queue of a full event and records it: `queued`, `waiting` when they are in it already,
 * `present` when they have a seat, or `ended` as in seatApproved. One step in the database (queue_approved_guest, 4470).
 * Without that function somebody who left the queue between the check before and this write is put into it again.
 */
async function queueApproved(req: any, sc: any, eventId: string, userId: string, approvedAt: string, actorId: string): Promise<{ error: any; outcome: "queued" | "waiting" | "present" | "ended" | null }> {
  const { data: outcome, error: refused } = await sc.rpc("queue_approved_guest", { p_event_id: eventId, p_user_id: userId, p_approved_at: approvedAt, p_actor_id: actorId });
  if (!refused) return ["queued", "waiting", "present", "ended"].includes(outcome) ? { error: null, outcome } : { error: { message: "queue_approved_guest gave no answer" }, outcome: null };
  if (!isLockedSeatFunctionAbsent(refused)) return { error: refused, outcome: null };
  const added = await addToEventWaitlist(sc, eventId, userId);
  if (!added.ok) return { error: added.error ?? { message: "the queue could not be read" }, outcome: null };
  await recordApproval(req, sc, eventId, actorId, userId, "waitlisted", approvedAt);
  return { error: null, outcome: added.alreadyPresent ? "waiting" : "queued" };
}

// ── POST /api/events/:id/roles ─────────────────────────────────────────────────

router.post("/events/:id/roles", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const myRole = await getEventRole(sc, id, user.id);
  if (myRole !== "host") { sendError(res, "forbidden", "Only the host can assign roles"); return; }

  const parsed = RoleSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }
  const { userId: targetId, role } = parsed.data;

  if (targetId === user.id) { sendError(res, "invalid_payload", "Cannot change your own role"); return; }

  // The role first. A ban recorded after its cleanup let an admission that
  // committed in between keep its seat (seat cleared, then a /join, then the
  // role). Recorded first, the standing guard refuses any later admission of
  // the banned person under the event lock, and the cleanup below removes one
  // that committed before it.
  const { error } = await sc.from("event_roles").upsert(
    { event_id: id, user_id: targetId, role },
    { onConflict: "event_id,user_id" },
  );
  if (error) { sendError(res, "db_error", error.message); return; } if (role !== "banned") await leaveEventChat(sc, id, targetId); // a co-host who becomes a moderator is in the chat only with a place

  // If banning: remove RSVP and waitlist entry, remove from chat, recompute counts
  let banSeatError: unknown = null; let banWlDelErr: unknown = null; let banChatErr: unknown = null; if (role === "banned") {  // census-trust §30.7: the waitlist delete's error is bound and answered below
    const seat = await sc.from("event_rsvps").delete().eq("event_id", id).eq("user_id", targetId).select("status"); banSeatError = seat.error; await recordPlaceChange(req, sc, id, user.id, "user_blocked", { targetUserId: targetId.toLowerCase(), previousStatus: endedAnswer(seat.data) });
    ({ error: banWlDelErr } = await sc.from("event_waitlist").delete().eq("event_id", id).eq("user_id", targetId)); if (banWlDelErr) req.log?.error({ err: banWlDelErr, eventId: id, targetId }, "ban: waitlist row could not be removed");
    await syncEventState(sc, id, Boolean(banWlDelErr)); // wave 5 follow-up B2: their queue row survived — the sync must not offer them the seat, so it is HELD on this pass
    const going = await getGoingCount(sc, id);
    const { data: wlAfterBan, error: wlAfterBanErr } = await sc.from("event_waitlist").select("user_id").eq("event_id", id); if (wlAfterBanErr) req.log?.warn({ err: wlAfterBanErr, eventId: id }, "ban: queue recount unreadable — waitlist_count left as it was");
    await sc.from("events").update({
      going_count: going ?? undefined,  // census-trust §30.8: unread → the column is left alone, never 0
      waitlist_count: wlAfterBanErr ? undefined : ((wlAfterBan as any[]) ?? []).length, // wave 5 (event reads): never 0 from an unread queue
    }).eq("id", id);
    await syncAttendee(sc, id, targetId, null);

    const { data: ev, error: banChatReadErr } = await sc.from("events").select("chat_thread_id").eq("id", id).maybeSingle(); if (banChatReadErr) { banChatErr = banChatReadErr; req.log?.error({ err: banChatReadErr, eventId: id, targetId }, "ban: the event chat could not be read — the banned user was not removed from it"); }
    if ((ev as any)?.chat_thread_id) {
      await removeUserFromChatThread(sc, (ev as any).chat_thread_id, targetId);
    }
  }

  if (banSeatError) { sendBanSeatUnremoved(res); return; }
  if (banWlDelErr) { sendBanWaitlistUnremoved(res); return; } if (banChatErr) { sendError(res, "degraded_unavailable", "The ban was recorded, but they could not be removed from the event chat. Please try again."); return; } res.json({ ok: true, userId: targetId, role });  // census-trust §30.7: not "ok" over a failed delete
});

// ── DELETE /api/events/:id/roles/:userId ──────────────────────────────────────

router.delete("/events/:id/roles/:userId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const myRole = await getEventRole(sc, id, user.id);
  if (myRole !== "host") { sendError(res, "forbidden", "Only the host can remove roles"); return; }
  if (userId === user.id) { sendError(res, "forbidden", "Cannot remove your own host role"); return; }

  const role = await sc.from("event_roles").delete().eq("event_id", id).eq("user_id", userId); if (role.error) { sendError(res, "db_error", role.error.message); return; } const cohost = await sc.from("event_cohosts").delete().eq("event_id", id).eq("user_id", userId); if (cohost.error) { sendError(res, "db_error", cohost.error.message); return; } await leaveEventChat(sc, id, userId); // the rights of a former co-host go too, and last: a co-host without that row has every right
  res.json({ ok: true, eventId: id, userId });
});

// ── POST /api/events/:id/checkin ──────────────────────────────────────────────

router.post("/events/:id/checkin", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: rsvp, error: rsvpErr } = await sc
    .from("event_rsvps")
    .select("status")
    .eq("event_id", id)
    .eq("user_id", user.id)
    .maybeSingle(); if (rsvpErr) throw new EventAccessUnavailableError("event_rsvps", rsvpErr); // wave 5 (event reads): was 403 "must have a Going RSVP"

  if (!(rsvp as any) || (rsvp as any).status !== "going") {
    sendError(res, "forbidden", "You must have a Going RSVP to check in"); return;
  }
  const gate = await checkInGateFor(sc, id, user.id);
  if (gate) { sendError(res, gate.code, gate.message); return; }

  // The first arrival wins, including when a successful reply was lost.
  // A host may already have created this row without a self-reported time.
  const now = new Date().toISOString();
  const { data: inserted, error: insertError } = await sc.from("event_attendee_states").upsert(
    { event_id: id, user_id: user.id, checked_in_at: now, updated_at: now },
    { onConflict: "event_id,user_id", ignoreDuplicates: true },
  ).select("checked_in_at");
  if (insertError) { sendAdmissionFailure(res, insertError); return; }
  let checkedInAt = inserted?.[0]?.checked_in_at;
  if (Array.isArray(inserted) && inserted.length === 0) {
    const { data: filled, error: fillError } = await sc.from("event_attendee_states")
      .update({ checked_in_at: now, updated_at: now })
      .eq("event_id", id).eq("user_id", user.id).is("checked_in_at", null).select("checked_in_at");
    if (fillError) { sendAdmissionFailure(res, fillError); return; }
    checkedInAt = filled?.[0]?.checked_in_at;
    if (!checkedInAt) {
      const { data: prior, error } = await sc.from("event_attendee_states").select("checked_in_at")
        .eq("event_id", id).eq("user_id", user.id).maybeSingle();
      if (error) throw new EventAccessUnavailableError("event_attendee_states", error);
      checkedInAt = prior?.checked_in_at;
    }
  }
  if (typeof checkedInAt !== "string" || !Number.isFinite(Date.parse(checkedInAt))) {
    sendError(res, "degraded_unavailable", "Could not confirm check-in. Please retry."); return;
  }
  res.set("Cache-Control", "private, no-store");
  res.json({ ok: true, checkedInAt });
});

// ── POST /api/events/:id/attendance/:userId ───────────────────────────────────

router.post("/events/:id/attendance/:userId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can confirm attendance"); return;
  }

  // Event must be in progress or completed
  const { data: evState, error: evStateErr } = await sc.from("events").select("state").eq("id", id).maybeSingle(); if (evStateErr) throw new EventAccessUnavailableError("events", evStateErr); // wave 5 (event reads): was 403 "during or after the event"
  if (!evState || !["started", "completed"].includes((evState as any).state)) {
    sendError(res, "forbidden", "Attendance can only be confirmed during or after the event"); return;
  }

  // Target user must have a Going RSVP
  const { data: targetRsvp, error: targetRsvpErr } = await sc
    .from("event_rsvps").select("status").eq("event_id", id).eq("user_id", userId).maybeSingle(); if (targetRsvpErr) throw new EventAccessUnavailableError("event_rsvps", targetRsvpErr); // wave 5 (event reads): was 403
  if (!(targetRsvp as any) || (targetRsvp as any).status !== "going") {
    sendError(res, "forbidden", "User does not have a Going RSVP for this event"); return;
  }

  const now = new Date().toISOString();
  // The first confirmation is the receipt: a second confirmation (another
  // staff member, a retry, a duplicate delivery) returns it unchanged, as the
  // self check-in keeps its first arrival. supabase-js resolves rather than
  // throws, so each write's error is checked.
  const kept = await keepFirstAttendanceReceipt(sc, id, userId, now, user.id, "confirmed_at");
  if ("error" in kept) { sendAdmissionFailure(res, kept.error); return; }
  if (!kept.created) { res.json({ ok: true, eventId: id, userId, confirmedAt: kept.at }); return; }

  // Trust Score event (fire-and-forget)
  void (async () => {
    try {
      await recordTrustEvent(sc, {
        userId,
        eventType: "event_attendance_confirmed",
        category: "plan_attendance",
        delta: 4,
        severity: "minor",
        sourceType: "event",
        sourceId: id,
      });
    } catch (err) {
      // recordTrustEvent THROWS on a DB error — a swallowed throw here means the
      // attendee's trust credit was silently lost, so log it (still non-fatal).
      req.log?.warn({ err, eventId: id, userId }, "attendance-confirmed trust event failed");
    }
  })();

  res.json({ ok: true, eventId: id, userId, confirmedAt: kept.at });
});

// ── POST /api/events/:id/noshow/:userId ───────────────────────────────────────

router.post("/events/:id/noshow/:userId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can mark no-shows"); return;
  }

  // Event must be in progress or completed
  const { data: evStateNs, error: evStateNsErr } = await sc.from("events").select("state").eq("id", id).maybeSingle(); if (evStateNsErr) throw new EventAccessUnavailableError("events", evStateNsErr); // wave 5 (event reads): was 403 "during or after the event"
  if (!evStateNs || !["started", "completed"].includes((evStateNs as any).state)) {
    sendError(res, "forbidden", "No-shows can only be marked during or after the event"); return;
  }

  // Target must have committed to going
  const { data: nsRsvp, error: nsRsvpErr } = await sc
    .from("event_rsvps").select("status").eq("event_id", id).eq("user_id", userId).maybeSingle(); if (nsRsvpErr) throw new EventAccessUnavailableError("event_rsvps", nsRsvpErr); // wave 5 (event reads): was 403
  if (!(nsRsvp as any) || (nsRsvp as any).status !== "going") {
    sendError(res, "forbidden", "User does not have a Going RSVP for this event"); return;
  }

  const now = new Date().toISOString();
  // The first mark is the receipt (see the confirmation above); supabase-js
  // resolves rather than throws, so each write's error is checked.
  const kept = await keepFirstAttendanceReceipt(sc, id, userId, now, user.id, "no_show_at");
  if ("error" in kept) { sendAdmissionFailure(res, kept.error); return; }
  if (!kept.created) { res.json({ ok: true, eventId: id, userId, noShowAt: kept.at }); return; }

  // Trust Score penalty (fire-and-forget)
  void (async () => {
    try {
      await recordTrustEvent(sc, {
        userId,
        eventType: "event_no_show",
        category: "plan_attendance",
        delta: -5,
        severity: "moderate",
        sourceType: "event",
        sourceId: id,
        dedupWindowHours: 48,
      });
    } catch (err) {
      // recordTrustEvent THROWS on a DB error — a swallowed throw here means the
      // no-show penalty was silently lost, so log it (still non-fatal).
      req.log?.warn({ err, eventId: id, userId }, "no-show trust penalty failed");
    }
  })();

  res.json({ ok: true, eventId: id, userId, noShowAt: kept.at });
});

/**
 * Record a staff attendance decision only where none is recorded yet, and
 * answer the receipt that stands. The row may not exist (insert, duplicates
 * ignored), may exist without this decision (a check-in: fill it where still
 * null) or may already carry it (read it back). `created` is true only when
 * this call wrote the receipt; the trust event follows only then.
 */
async function keepFirstAttendanceReceipt(
  sc: any, eventId: string, userId: string,
  now: string, staffId: string, column: "confirmed_at" | "no_show_at",
): Promise<{ created: boolean; at: string } | { error: { code?: string } }> {
  const decision = column === "confirmed_at" ? { confirmed_at: now, confirmed_by: staffId } : { no_show_at: now, no_show_by: staffId };
  const { data: inserted, error: insertError } = await sc.from("event_attendee_states").upsert(
    { event_id: eventId, user_id: userId, ...decision, updated_at: now },
    { onConflict: "event_id,user_id", ignoreDuplicates: true },
  ).select("confirmed_at, no_show_at");
  if (insertError) return { error: insertError };
  // Answered in the ISO form these routes always sent (the value is the same instant).
  if (Array.isArray(inserted) && inserted.length === 1) return { created: true, at: new Date(inserted[0][column]).toISOString() };
  const { data: filled, error: fillError } = await sc.from("event_attendee_states")
    .update({ ...decision, updated_at: now })
    .eq("event_id", eventId).eq("user_id", userId).is(column, null).select("confirmed_at, no_show_at");
  if (fillError) return { error: fillError };
  if (Array.isArray(filled) && filled.length === 1) return { created: true, at: new Date(filled[0][column]).toISOString() };
  const { data: prior, error: priorError } = await sc.from("event_attendee_states").select("confirmed_at, no_show_at")
    .eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (priorError) throw new EventAccessUnavailableError("event_attendee_states", priorError);
  if (typeof (prior as any)?.[column] !== "string") throw new EventAccessUnavailableError("event_attendee_states", { message: `${column} unconfirmed` });
  return { created: false, at: new Date((prior as any)[column]).toISOString() };
}

// ── GET /api/events/:id/attendees ─────────────────────────────────────────────
// Host/moderator endpoint — returns full attendee list with attendance state

router.get("/events/:id/attendees", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host or moderators can view the full attendee list"); return;
  }

  const { data: rsvps, error } = await sc
    .from("event_rsvps")
    .select("user_id, status, updated_at")
    .eq("event_id", id)
    .eq("status", "going");

  if (error) { req.log.error({ err: error }, "get attendees"); sendError(res, "db_error", error.message); return; }

  const userIds = ((rsvps as any[]) ?? []).map((r: any) => r.user_id as string);

  let profiles: any[] = [];
  let states: any[] = [];

  if (userIds.length > 0) {
    const [profilesResult, statesResult] = await Promise.all([
      sc.from("profiles").select("id, handle, name, avatar_url").in("id", userIds),
      sc.from("event_attendee_states").select("user_id, checked_in_at, confirmed_at, no_show_at").eq("event_id", id).in("user_id", userIds),
    ]);
    if ((statesResult as any).error) throw new EventAccessUnavailableError("event_attendee_states", (statesResult as any).error); if ((profilesResult as any).error) req.log?.warn({ err: (profilesResult as any).error, eventId: id }, "attendees: profiles unreadable — served without names"); profiles = (profilesResult as any).data ?? []; // wave 5 (event reads): unread states were "not checked in"
    states = (statesResult as any).data ?? [];
  }

  const profileMap: Record<string, any> = {};
  {
    const allowedNames = await nameVisibilitySet(sc, userIds); const across = await identityWithheldAcrossBlocks(sc, user.id, userIds);
    for (const p of profiles) if (!across.withhold(p.id)) profileMap[p.id] = sanitizeIdentity(p, allowedNames, user.id);
  }

  const stateMap: Record<string, any> = {};
  for (const s of states) stateMap[s.user_id] = s; const badges = await readVerifiedBadges(sc, userIds); // census-trust TV-2c (flag seeded OFF → none)

  res.json({
    attendees: ((rsvps as any[]) ?? []).map((r: any) => {
      const p = profileMap[r.user_id];
      const s = stateMap[r.user_id];
      return {
        userId:      r.user_id,
        handle:      p?.handle ?? null,
        displayName: p?.name ?? null,
        avatarUrl:   p?.avatar_url ?? null,
        rsvpStatus:  r.status,
        checkedInAt: s?.checked_in_at ?? null,
        confirmedAt: s?.confirmed_at ?? null,
        noShowAt:    s?.no_show_at ?? null, ...identityBadgeField(badges, r.user_id),
      };
    }),
  });
});

// ── POST /api/events/:id/memory ───────────────────────────────────────────────

router.post("/events/:id/memory", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const ok = await isHostOrCoHost(sc, id, user.id) || await isGoingAttendee(sc, id, user.id);
  if (!ok) { sendError(res, "forbidden", "Only the host, co-hosts and Going attendees can save this event as a memory"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; }
  if ((ev as any).state !== "completed") {
    sendError(res, "forbidden", "Only completed events can be converted to a memory"); return;
  }

  const priorMemory = await existingEventMemory(sc, id, user.id); if (priorMemory.unreadable) { sendError(res, "degraded_unavailable", "We could not check your saved memories. Please try again."); return; } if (priorMemory.id) { res.status(200).json({ memoryId: priorMemory.id, alreadySaved: true }); return; } // Stub memory record — full Memory System handled separately
  const { data: memory, error } = await sc
    .from("passport_memories")
    .insert({
      user_id:    user.id,
      source_type: "event",
      source_id:  id,
      title:      (ev as any).title,
      description: (ev as any).description ?? null,
      city:       (ev as any).city ?? null,
      country:    (ev as any).country ?? null,
      status:     "active",
    })
    .select("id")
    .single();

  if (error) { req.log.error({ err: error }, "convert event to memory"); sendError(res, "db_error", error.message); return; }

  res.status(201).json({ memoryId: (memory as any).id });
});

// ── POST /api/events/:id/chat ─────────────────────────────────────────────────
// Idempotent: creates the event's group chat thread, or returns the existing one.
// Host and co-hosts only — attendees enter the existing thread via /chat/join.
// Returns { threadId: string; created: boolean }.
// If the event already has a chat_thread_id this returns 200 + created:false.
// If a new thread is created this returns 201 + created:true.

router.post("/events/:id/chat", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc
    .from("events")
    .select("chat_thread_id, chat_enabled, title, host_id, state")
    .eq("id", id)
    .maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404

  if (!ev) { sendError(res, "not_found", "Event not found"); return; }
  if (!(ev as any).chat_enabled) { sendError(res, "forbidden", "Chat is disabled for this event"); return; }

  const isStaff = await isHostOrCoHost(sc, id, user.id);
  if (!isStaff) { sendError(res, "forbidden", "Only the host or co-host can create the event chat"); return; }

  // Idempotent: return the existing thread rather than creating a duplicate
  if ((ev as any).chat_thread_id) {
    res.status(200).json({ threadId: (ev as any).chat_thread_id, created: false });
    return;
  }

  const threadId = await createEventChatThread(sc, id, (ev as any).title, user.id);
  if (!threadId) { sendError(res, "db_error", "Failed to create chat thread", { exposeDetail: true }); return; }

  res.status(201).json({ threadId, created: true });
});

// ── POST /api/events/:id/chat/join ────────────────────────────────────────────

router.post("/events/:id/chat/join", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc
    .from("events")
    .select("chat_thread_id, chat_enabled, state, title, id, host_id, visibility, circle_id, trip_id")
    .eq("id", id)
    .maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404

  if (!ev || !await opensForReader(sc, ev, user.id)) {
    sendError(res, "not_found", "Event not found"); return;
  }
  if (!(ev as any).chat_enabled) {
    sendError(res, "forbidden", "Chat is disabled for this event"); return;
  }

  // Must have a Going RSVP or be host/co_host
  const [rsvpResult, roleResult] = await Promise.all([
    sc.from("event_rsvps").select("status").eq("event_id", id).eq("user_id", user.id).maybeSingle(),
    getEventRole(sc, id, user.id),
  ]); if ((rsvpResult as any).error) throw new EventAccessUnavailableError("event_rsvps", (rsvpResult as any).error); // wave 5 (event reads): was 403

  const hasGoingRsvp = (rsvpResult as any).data?.status === "going";
  const isStaff = roleResult === "host" || roleResult === "co_host";

  if (!hasGoingRsvp && !isStaff) {
    sendError(res, "forbidden", "You must have a Going RSVP to join the chat"); return;
  }

  // Lazily create the thread on first join rather than 404'ing — most
  // events never have chat_thread_id set by the host explicitly, which
  // previously left every eligible attendee's "Event Chat" button dead.
  let threadId: string | null = (ev as any).chat_thread_id ?? null; let chatUnread: unknown = null;
  if (!threadId) {
    threadId = await createEventChatThread(sc, id, (ev as any).title, user.id, (e) => { chatUnread = e; });
  }
  if (!threadId) {
    if (chatUnread) throw new EventAccessUnavailableError("events", chatUnread); sendError(res, "not_found", "Event chat not found"); return; // wave 5 (event reads): an unread winning thread was "not found"
  }

  if (!await addUserToChatThread(sc, threadId, user.id)) { sendError(res, "degraded_unavailable", "We could not let you into the chat just now. Please try again."); return; } const { error: returnErr } = await sc.from("message_thread_members").update({ left_at: null, joined_at: new Date().toISOString() }).eq("thread_id", threadId).eq("user_id", user.id).not("left_at", "is", null); if (returnErr) throw new EventAccessUnavailableError("message_thread_members", returnErr); // who left the chat and opens it again is let back in: their closed row made the insert above do nothing
  if (!await leaveEventChat(sc, id, user.id)) { sendError(res, "forbidden", "You must have a Going RSVP to join the chat"); return; } res.json({ threadId });
});

// ── POST /api/events/:id/updates ──────────────────────────────────────────────

router.post("/events/:id/updates", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id, "post_updates")) {
    sendError(res, "forbidden", "Only host/moderator can post updates"); return;
  }

  const body = z.string().min(1).max(1000).parse(req.body.body);
  const pinned = z.boolean().optional().parse(req.body.pinned) ?? false;

  const { data: update, error } = await sc
    .from("event_updates")
    .insert({ event_id: id, author_id: user.id, body, pinned })
    .select("id, body, pinned, created_at")
    .single();

  if (error) { sendError(res, "db_error", error.message); return; }

  // Notify attendees (fire-and-forget)
  if (pinned) {
    void (async () => {
      try {
        const recipients = await getAttendeeRecipients(sc, id);
        if (recipients.length > 0) {
          const { data: ev, error: evErr } = await sc.from("events").select("title").eq("id", id).maybeSingle(); if (evErr) req.log?.warn({ err: evErr, eventId: id }, "event-update push: title unreadable — sent as \"Event\"");
          await sendPushWithRetry(sc, recipients, {
            title: `Update: ${(ev as any)?.title ?? "Event"}`,
            body,
            data: { eventId: id, type: "event_update" },
          });
        }
      } catch (err) {
        // resolves-not-throws-ok: fire-and-forget push — best-effort, logged.
        req.log?.warn({ err, eventId: id }, "event-update push notify failed");
      }
    })();
  }

  res.status(201).json({ ...update, ok: true, eventId: id });
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatEvent(ev: any, viewerId: string, opts?: { goingRsvp?: boolean; hostProfile?: { name?: string | null; handle?: string | null; avatar_url?: string | null } }) {
  const isHost = ev.host_id === viewerId;
  const isParticipant = isHost || (opts?.goingRsvp ?? false);
  // Exact coordinates are only visible to: the host, or any viewer who has a
  // going RSVP (opts.goingRsvp). When show_exact_location is false and the
  // viewer is neither host nor confirmed attendee, redact lat/lng.
  const showCoords = isParticipant || (ev.show_exact_location !== false);
  return {
    id:                  ev.id,
    hostId:              ev.host_id,
    hostName:            opts?.hostProfile?.name ?? null,
    hostHandle:          opts?.hostProfile?.handle ?? null,
    hostAvatarUrl:       opts?.hostProfile?.avatar_url ?? null,
    title:               ev.title,
    description:         ev.description ?? null,
    locationName:        ev.location_name ?? null,
    locationLat:         showCoords ? (ev.location_lat ?? null) : null,
    locationLng:         showCoords ? (ev.location_lng ?? null) : null,
    startsAt:            ev.starts_at ?? null,
    endsAt:              ev.ends_at ?? null,
    // An event happens on the clock of its place. Only the zone: it tells no more than the city does, also where the point itself is withheld.
    timezone:            timezoneForCoords(ev.location_lat, ev.location_lng),
    coverUrl:            ev.cover_url ?? null,
    coverMediaType:      ev.cover_media_type ?? null,
    coverSource:         ev.cover_source ?? null,
    maxAttendees:        ev.max_attendees ?? null,
    ageMin:              ev.age_min ?? null,
    ageMax:              ev.age_max ?? null,
    trustScoreMin:       ev.trust_score_min ?? null,
    verifiedOnly:        ev.verified_only ?? false,
    visibility:          ev.visibility,
    state:               ev.state,
    chatEnabled:         ev.chat_enabled ?? true,
    chatThreadId:        ev.chat_thread_id ?? null,
    waitlistEnabled:     ev.waitlist_enabled ?? true,
    // priceType is always public (informs intent to attend).
    // priceUrl and safetyNotes are private — only host/participants see them.
    priceType:           ev.price_type ?? null,
    priceUrl:            isParticipant ? (ev.price_url ?? null) : null,
    safetyNotes:         isHost ? (ev.safety_notes ?? null) : null,
    rsvpOptions:         ev.rsvp_options ?? ["going","maybe","interested","cant_go"],
    goingCount:          ev.going_count ?? 0,
    waitlistCount:       ev.waitlist_count ?? 0,
    category:            ev.category ?? null,
    city:                ev.city ?? null,
    country:             ev.country ?? null,
    showExactLocation:   ev.show_exact_location ?? false,
    rsvpClosed:          ev.rsvp_closed ?? false,
    // perf-trim: isRecurring omitted — field not present in client EventSummary/EventDetail types
    tags:                ev.tags ?? [],
    isHost,
    createdAt:           ev.created_at,
    updatedAt:           ev.updated_at,
  };
}

// ── Spam / prohibited-content validation ──────────────────────────────────────
// Applied on both POST /events (publishNow=true) and POST /events/:id/publish.

const PROHIBITED_PATTERNS: Array<{ test(text: string): boolean }> = [
  /\b(free\s*money|get\s*rich\s*quick|pyramid\s*scheme|ponzi)\b/i,
  /\b(xxx|pornography|escort)\b/i,
  /\b(drugs?\s+for\s+sale|buy\s+drugs?|sell\s+drugs?)\b/i, ...EVENT_WORDS, // the same in Vietnamese and Arabic
];

const ALLOWED_TICKET_HOSTS = [
  "eventbrite.com", "ticketmaster.com", "dice.fm", "ra.co",
  "stubhub.com", "axs.com", "ticketweb.com", "universe.com",
];

function checkProhibitedContent(title: string, description?: string | null): string | null {
  const text = `${title} ${description ?? ""}`;
  for (const pat of PROHIBITED_PATTERNS) {
    if (pat.test(text)) return "Content contains prohibited keywords";
  }
  return null;
}

function checkTicketUrl(url?: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url); if (parsed.protocol !== "https:") return "Ticket URL must be an https link";
    const host = parsed.hostname.replace(/^www\./, "");
    if (!ALLOWED_TICKET_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      return `Ticket URL host is not on the allowlist (${ALLOWED_TICKET_HOSTS.join(", ")})`;
    }
  } catch {
    return "Ticket URL is not a valid URL";
  }
  return null;
}

/**
 * Has this host already got an event at the same place within +/-3h?
 *
 * Returns a THREE-state answer, not a boolean, and that is the fix. The read
 * discarded `error`, so an unreadable `events` table answered "no duplicate"
 * and the duplicate was created.
 *
 * The tempting repair — answer "duplicate" on error — is worse than the defect:
 * it tells a host "an event with the same host, location, and time already
 * exists", which is a fabricated verdict about their data, and it blocks a
 * legitimate creation. A guard that could not be EVALUATED has not found
 * anything; it has failed to look. So the third state is reported honestly and
 * the callers refuse the write retryably instead of inventing either answer.
 */
type DuplicateCheck = "ok" | "duplicate" | "unavailable";

async function checkDuplicateEvent(
  sc: any,
  hostId: string,
  locationName: string | null | undefined,
  startsAt: string | null | undefined,
  excludeId?: string,
): Promise<DuplicateCheck> {
  if (!locationName || !startsAt) return "ok";
  const windowStart = new Date(new Date(startsAt).getTime() - 3 * 60 * 60 * 1000).toISOString();
  const windowEnd   = new Date(new Date(startsAt).getTime() + 3 * 60 * 60 * 1000).toISOString();
  let q = sc.from("events")
    .select("id")
    .eq("host_id", hostId)
    .ilike("location_name", locationName.trim())
    .gte("starts_at", windowStart)
    .lte("starts_at", windowEnd)
    .not("state", "in", '("cancelled","archived")');
  if (excludeId) q = q.neq("id", excludeId);
  const { data, error } = await q;
  if (error) return "unavailable";
  return Array.isArray(data) && data.length > 0 ? "duplicate" : "ok";
}

/** Check if userId is in circle circleId: its owner, or a member with no block between them and the owner.
 *  Live table is circle_memberships(user_id = circle owner, other_id = member);
 *  a circle's id is its owner's user id, so the owner is always a member. */
async function isCircleMember(sc: any, circleId: string, userId: string): Promise<boolean> {
  if (circleId === userId) return true;
  const { data, error } = await withoutBlockedMembers<any>(sc, { ownerId: circleId, memberId: userId }, sc
    .from("circle_memberships")
    .select("other_id")
    .eq("user_id", circleId)
    .eq("other_id", userId)
    .maybeSingle()); if (error) throw new EventAccessUnavailableError("circle_memberships", error); // wave 5 (event reads): was "not a member" (403)
  return !!data;
}

/** Check if userId has a current place on the trip linked to the event. The restored record of an ended trip is none (lib/http.ts isLiveTripMember). */
async function isTripEventMember(sc: any, tripId: string, userId: string): Promise<boolean> {
  const { data, error } = await sc
    .from("trip_members")
    .select("role, status, permissions")
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new EventAccessUnavailableError("trip_members", error); if (!data) return false; // wave 5 (event reads): an unread membership was "not a member" (403)
  const row = data as { role: string; status?: string | null; permissions?: unknown };
  const acceptedRoles = ["owner", "co_host", "member", "viewer"];
  if (!acceptedRoles.includes(row.role)) return false;
  if (row.status !== "accepted") return false;
  return retainedAccessOf(row) !== "retained_record_only";
}

export async function canViewEvent(sc: any, ev: any, userId: string): Promise<boolean> {
  return await readEventViewAccess(sc, ev, userId) === "allowed";
}

async function createEventChatThread(sc: any, eventId: string, title: string, hostId: string, onUnreadable?: (err: unknown) => void): Promise<string | null> {
  try {
    const chatEnabled = await isFlagEnabled(sc, "events_chat_enabled");
    if (!chatEnabled) return null;

    // Quick read: if a thread already exists, return it without touching anything.
    const { data: ev0, error: ev0Err } = await sc.from("events").select("chat_thread_id").eq("id", eventId).maybeSingle(); if (ev0Err) logger.warn({ err: ev0Err, eventId }, "event chat: existing-thread read failed — going to the conditional claim, which cannot overwrite a thread");
    if ((ev0 as any)?.chat_thread_id) return (ev0 as any).chat_thread_id as string;

    // The thread first, and then the claim: whoever reads events.chat_thread_id finds a thread that exists and can be
    // joined. A thread whose claim is lost is taken away again; nobody has been in it.
    //
    // It used to be the other way round: the claim first, and then the thread. Somebody who joined in between was told
    // that they are in the chat, while the database refused their place in a thread that was not there yet. And when the
    // thread could not be made, the event pointed at nothing unless that was undone as well.
    //
    // (This comment keeps the lines below where they were: this file is cited by line.)
    //
    //
    //
    //
    //
    const candidateId = randomUUID();
    const { data: thread, error: threadErr } = await sc
      .from("message_threads")
      .insert({
        id: candidateId,
        thread_type: "direct",
        title,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (threadErr || !(thread as any)?.id) {
      logger.error({ err: threadErr, eventId }, "event chat: the thread could not be created");
      return null;
    }

    // Atomic claim: write candidateId into events.chat_thread_id only if it is still NULL.
    // Two concurrent callers both see null → both attempt this UPDATE → exactly one row is
    // returned (the winner); the loser gets an empty array.
    const { data: claimed } = await sc
      .from("events")
      .update({ chat_thread_id: candidateId }) // never updated_at: the first person to join creates the chat, and open cards are bound to it (D12-1)
      .eq("id", eventId)
      .is("chat_thread_id", null)
      .select("chat_thread_id");

    if (((claimed as any[]) ?? []).length === 0) {
      // Lost, or the answer to our own claim was. The event says which thread it is.
      const { data: ev1, error: ev1Err } = await sc.from("events").select("chat_thread_id").eq("id", eventId).maybeSingle();
      if (ev1Err) {
        logger.error({ err: ev1Err, eventId }, "event chat: lost the claim and the winning thread could not be read");
        onUnreadable?.(ev1Err);
        return null;
      }
      const winner: string | null = (ev1 as any)?.chat_thread_id ?? null;
      if (winner !== candidateId) {
        const { error: leftOver } = await sc.from("message_threads").delete().eq("id", candidateId);
        if (leftOver) {
          logger.warn({ err: leftOver, eventId, candidateId },
            "event chat: a thread that lost its claim is left behind, without members");
        }
        if (winner) await addUserToChatThread(sc, winner, hostId);
        return winner;
      }
    }

    // The host must be a member of the thread they just created; unchecked, this
    // produced a live thread its own creator could not see.
    const { error: memberErr } = await sc
      .from("message_thread_members")
      .insert({ thread_id: candidateId, user_id: hostId });
    if (memberErr) {
      logger.warn({ err: memberErr, eventId, threadId: candidateId, hostId },
        "event chat: host could not be added to the thread they created");
    }
    return candidateId;
  } catch { return null; }
}

// ── POST /api/events/:id/reviews ─────────────────────────────────────────────
// Attendee submits a review after the event completes

const ReviewSchema = z.object({
  rating:    z.number().int().min(1).max(5),
  body:      z.string().max(1000).optional(),
  anonymous: z.boolean().default(false),
});

router.post("/events/:id/reviews", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const parsed = ReviewSchema.safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid input"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, state, host_id, visibility, circle_id, trip_id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; } // as reading them
  if ((ev as any).state !== "completed") {
    sendError(res, "forbidden", "Reviews are only allowed after the event has completed"); return;
  }

  // Must have confirmed attendance — hosts cannot review their own event
  if ((ev as any).host_id === user.id) {
    sendError(res, "forbidden", "Hosts cannot review their own event"); return;
  }
  const { data: attendeeState, error: attendeeStateErr } = await sc
    .from("event_attendee_states")
    .select("confirmed_at")
    .eq("event_id", id)
    .eq("user_id", user.id)
    .not("confirmed_at", "is", null)
    .maybeSingle(); if (attendeeStateErr) throw new EventAccessUnavailableError("event_attendee_states", attendeeStateErr); // wave 5 (event reads): was 403 "Only confirmed attendees"
  if (!attendeeState) {
    sendError(res, "forbidden", "Only confirmed attendees can review this event"); return;
  }

  // The upsert below keeps the row id on (event_id, reviewer_id) conflict, so
  // an edit and a first submission are indistinguishable from its result.
  // Trust must know which: one review is one piece of evidence, and an edit
  // must not stack a second event on the same review id. A failed read is
  // treated as "unknown" and no trust event is written.
  const { data: priorReview, error: priorReviewErr } = await sc
    .from("event_reviews")
    .select("id")
    .eq("event_id", id)
    .eq("reviewer_id", user.id)
    .maybeSingle();
  const isFirstSubmission: boolean | null = priorReviewErr ? null : !priorReview;

  const { data: review, error } = await sc
    .from("event_reviews")
    .upsert(
      {
        event_id:   id,
        reviewer_id: user.id,
        rating:     parsed.data.rating,
        body:       parsed.data.body ?? null,
        anonymous:  parsed.data.anonymous,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "event_id,reviewer_id" },
    )
    .select("id, rating, body, anonymous, created_at")
    .single();

  if (error) { req.log.error({ err: error }, "submit event review"); sendError(res, "db_error", error.message); return; }

  // Trust: the HOST is rated; the reviewer is the counterparty. Bands, key and
  // the anonymous-reviewer rule live in TrustEventService. Fire-and-forget.
  if (isFirstSubmission === null) {
    req.log?.warn({ eventId: id, reviewerId: user.id }, "event review trust event: prior-review read failed — not recorded");
  } else {
    void recordEventReviewTrustEvent(sc, {
      hostId: (ev as any).host_id,
      reviewerId: user.id,
      eventId: id,
      reviewId: (review as any).id,
      rating: parsed.data.rating,
      anonymous: parsed.data.anonymous,
      isFirstSubmission,
    }).catch((err) => req.log?.warn({ err, eventId: id }, "event review trust event failed (non-fatal)"));
  }

  // Recompute average rating
  const { data: allRatings, error: ratingsErr } = await sc
    .from("event_reviews")
    .select("rating")
    .eq("event_id", id); if (ratingsErr) req.log?.warn({ err: ratingsErr, eventId: id }, "review: ratings unreadable — avg_rating / review_count left as they were");
  const avg = allRatings && (allRatings as any[]).length > 0
    ? Math.round(((allRatings as any[]).reduce((s: number, r: any) => s + r.rating, 0) / (allRatings as any[]).length) * 10) / 10
    : parsed.data.rating;
  if (!ratingsErr) await sc.from("events").update({ avg_rating: avg, review_count: ((allRatings as any[]) ?? []).length }).eq("id", id);

  res.status(201).json({
    id:        (review as any).id,
    rating:    (review as any).rating,
    body:      (review as any).body,
    anonymous: (review as any).anonymous,
    createdAt: (review as any).created_at,
  });
});

// ── GET /api/events/:id/reviews ───────────────────────────────────────────────

router.get("/events/:id/reviews", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // SEC-05: reviews inherit the event's visibility — gate exactly like the detail
  // route so a private/invite-only event's reviews aren't readable by anyone
  // holding the UUID.
  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }
  if (!await viewableOrThrow(sc, ev as any, user.id)) { sendError(res, "not_found", "Event not found or access denied"); return; }
  if (await isBlocked(sc, user.id, (ev as any).host_id)) { sendError(res, "not_found", "Event not found or access denied"); return; }
  const readElig = await checkEventEligibility(sc, ev as any, user.id); if (!readElig.ok) { if (readElig.unavailable) throw new EventAccessUnavailableError("eligibility", readElig.message); sendError(res, "not_found", "Event not found or access denied"); return; } // as the event's page asks: a ban, age, trust, verified
  const page  = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: reviews, error } = await sc
    .from("event_reviews")
    .select("id, rating, body, anonymous, created_at, reviewer_id") // census-trust wave 5: the reviewer is read in step two, under the standing rule routes/reviews.ts applies (readEventReviewerProfiles)
    .eq("event_id", id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "get event reviews"); sendError(res, "db_error", error.message); return; }
  const eventReviewers = await readEventReviewerProfiles(sc, (reviews as any[]) ?? []); if (!eventReviewers) { req.log.error("get event reviews: reviewer profiles unreadable"); sendError(res, "degraded_unavailable", "Reviewer profiles could not be read"); return; } const shownReviews = ((reviews as any[]) ?? []).filter((r: any) => eventReviewers.has(r.reviewer_id)).map((r: any) => ({ ...r, profiles: eventReviewers.get(r.reviewer_id) })); // census-trust wave 5: one batch; a reviewer not in good standing is withheld, as on reviews.ts
  // Universal display-name rule: reviewer names show only when opted in.
  const reviewerIds = shownReviews
    .filter((r: any) => !r.anonymous)
    .map((r: any) => r.reviewer_id as string);
  const allowedReviewerNames = await nameVisibilitySet(sc, reviewerIds); const across = await identityWithheldAcrossBlocks(sc, user.id, reviewerIds);

  res.json({
    reviews: shownReviews.map((r: any) => ({
      id:        r.id,
      rating:    r.rating,
      body:      r.body ?? null,
      anonymous: r.anonymous,
      createdAt: r.created_at,
      reviewer:  r.anonymous ? null : across.withhold(r.reviewer_id) ? { id: r.reviewer_id, handle: null, displayName: null, avatarUrl: null } : {
        id:          r.reviewer_id,
        handle:      r.profiles?.handle ?? null,
        displayName: (r.reviewer_id === ctx.user.id || allowedReviewerNames.has(r.reviewer_id as string))
          ? (r.profiles?.display_name ?? null)
          : null,
        avatarUrl:   r.profiles?.avatar_url ?? null,
      },
    })),
    page,
    limit,
  });
});

// ── DELETE /api/events/:id/reviews ────────────────────────────────────────────
// Reviewer can delete their own review

router.delete("/events/:id/reviews", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  { const { error: refused } = await sc.from("event_reviews").delete().eq("event_id", id).eq("reviewer_id", user.id); if (refused) { sendError(res, "db_error", refused.message); return; } }
  res.json({ ok: true });
});

// ── Activity log helper ───────────────────────────────────────────────────────

async function logEventActivity(
  sc: any,
  eventId: string,
  actorId: string | null,
  action: string,
  metadata: Record<string, unknown> = {},
): Promise<boolean> {
  // non-fatal unless the caller needs the record: only an invitation asks whether it was written
  try {
    const { error } = await sc.from("event_activity_log").insert({
      event_id: eventId,
      actor_id: actorId,
      action,
      metadata,
    });
    if (error) console.warn("logEventActivity insert failed (non-fatal):", errorText(error)); return !error;
  } catch (err) {
    // partial/fake clients may throw on missing methods
    console.warn("logEventActivity threw (non-fatal):", errorText(err)); return false;
  }
}

// ── POST /api/events/:id/publish ──────────────────────────────────────────────

router.post("/events/:id/publish", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") { sendError(res, "forbidden", "Only the host can publish this event"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  if ((ev as any).state !== "draft") { if (PUBLISHED_STATES.includes((ev as any).state)) { res.json(formatEvent(ev as any, user.id, { goingRsvp: true })); return; } // the same tap again
    sendError(res, "invalid_payload", "Only draft events can be published"); return;
  }

  // Validate required fields for publication
  const e = ev as any;
  if (!e.title?.trim()) { sendError(res, "invalid_payload", "title is required to publish"); return; }
  if (!e.starts_at)      { sendError(res, "invalid_payload", "startsAt is required to publish"); return; }
  if (!e.location_name?.trim()) { sendError(res, "invalid_payload", "locationName is required to publish"); return; }
  if (e.ends_at && new Date(e.ends_at) <= new Date(e.starts_at)) {
    sendError(res, "invalid_payload", "endsAt must be after startsAt"); return;
  }

  // Spam / prohibited-content validation on publish
  const prohibitedErr = checkProhibitedContent(e.title, e.description);
  if (prohibitedErr) {
    await logEventActivity(sc, id, user.id, "publish_rejected_content", { reason: prohibitedErr });
    sendError(res, "invalid_payload", prohibitedErr); return;
  }

  const ticketErr = checkTicketUrl(e.ticket_url ?? e.price_url);
  if (ticketErr) {
    await logEventActivity(sc, id, user.id, "publish_rejected_ticket_url", { reason: ticketErr });
    sendError(res, "invalid_payload", ticketErr); return;
  }

  const dup = await checkDuplicateEvent(sc, user.id, e.location_name, e.starts_at, id);
  if (dup === "unavailable") {
    sendError(res, "degraded_unavailable", "Could not check for a duplicate event. Please try again.");
    return;
  }
  if (dup === "duplicate") {
    await logEventActivity(sc, id, user.id, "publish_rejected_duplicate", {});
    sendError(res, "duplicate_event", "An event with the same host, location, and time already exists"); return;
  }
  const circle = await circleForEvent(sc, e.host_id, undefined, { id, stored: e.circle_id ?? null, asks: true, visibility: e.visibility }); if (!circle.ok) { sendError(res, "forbidden", circle.message); return; } // the host may have left that circle, or been put out of it, since the draft was made or the event was postponed
  const unmoved = await moveDraft(sc, id, e.circle_id ?? null, circle.circleId, { from: e.visibility }); if (unmoved) { sendError(res, unmoved.code, unmoved.message); return; } const publishWrite = await writeEventState(sc, id, (ev as any).state, "open");
  if (!publishWrite.ok && publishWrite.code === "conflict" && await stateIsNow(sc, id, PUBLISHED_STATES)) { const { data: there, error: unread } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (unread) throw new EventAccessUnavailableError("events", unread); if (there) { res.json(formatEvent(there as any, user.id, { goingRsvp: true })); return; } } if (!publishWrite.ok) { await moveDraft(sc, id, circle.circleId, e.circle_id ?? null);
    if (publishWrite.code === "db_error") req.log.error({ eventId: id, message: publishWrite.message }, "publish event");
    sendError(res, publishWrite.code, publishWrite.message); return;
  }
  const { data: updated, error } = await sc.from("events").select("*").eq("id", id).single();
  if (error) { req.log.error({ err: error }, "publish event reread"); sendError(res, "db_error", error.message); return; }

  if (e.chat_enabled) {
    await createEventChatThread(sc, id, e.title, user.id);
  }

  await logEventActivity(sc, id, user.id, "published", {});

  // Fire-and-forget: award first_event_hosted stamp on a user's very first published event
  void (async () => {
    try {
      const { data: prior, error: priorErr } = await sc
        .from("events")
        .select("id")
        .eq("host_id", user.id)
        .eq("state", "open")
        .neq("id", id)
        .limit(1)
        .maybeSingle(); if (priorErr) { req.log?.warn({ err: priorErr, userId: user.id, eventId: id }, "first_event_hosted: prior-event check unavailable; skipping award"); return; } // wave 5 (event reads): an unread "prior event" awarded a FIRST-event bonus
      if (!prior) {
        await recordTrustEvent(sc, {
          userId: user.id,
          eventType: "first_event_hosted",
          category: "host_quality",
          delta: 10,
          severity: "minor",
          sourceType: "event",
          sourceId: user.id,
          dedupWindowHours: 99999,
          metadata: { event_id: id },
        }).catch(() => {});
      }
    } catch {}
  })();

  // Stamp Wave 2 (closes Task #1041 for hosting): first_event_hosted on
  // publish. Fire-and-forget; idempotent via (user:def:events:eventId).
  // (first_event_joined is wired at the RSVP-going site. Event-category
  // variants — food/music/outdoor — wait for the criteria engine wave.)
  void (async () => {
    try {
      const { awardStamp } = await import("../services/passport/StampAwardEngine.js");
      const r = await awardStamp(sc, {
        userId: user.id,
        definitionSlug: "first_event_hosted",
        sourceType: "events",
        sourceId: id,
      });
      if (r.awarded && r.userStampId) {
        const { NotificationService } = await import("../services/notifications/NotificationService.js");
        const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
        const notifSvc = new NotificationService(sc);
        const notifRouter = new NotificationRouter(sc);
        const row = await notifSvc.create({
          userId: user.id,
          eventType: "passport.stamp_earned",
          sourceType: "events",
          sourceId: id,
          params: { location: "hosting your first event", stampId: r.userStampId },
        });
        if (row) await notifRouter.route(row);
      }
    } catch {}
  })();

  // Viewer is the host → always participant view
  res.json(formatEvent(updated as any, user.id, { goingRsvp: true }));
});

// ── POST /api/events/:id/cancel ───────────────────────────────────────────────

router.post("/events/:id/cancel", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") { sendError(res, "forbidden", "Only the host can cancel this event"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("title, state, starts_at").eq("id", id).maybeSingle(); if (evErr) { sendError(res, "degraded_unavailable", "The event could not be read right now, so nothing was changed. Please try again."); return; } // a failed read answered 404 (wave 5)
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  if ((ev as any).state === "cancelled") { res.json({ ok: true, eventId: id, state: "cancelled" }); return; }
  const priorState = String((ev as any).state ?? "");

  const reason = z.string().max(500).optional().parse(req.body.reason);

  // supabase-js resolves rather than throws — unchecked, a failed cancel
  // returned {ok:true} while the event stayed open.
  const cancelWrite = await writeEventState(sc, id, priorState, "cancelled");
  if (!cancelWrite.ok) { sendError(res, cancelWrite.code, cancelWrite.message); return; }

  await logEventActivity(sc, id, user.id, "cancelled", { reason: reason ?? null });

  // Trust: same action as DELETE /events/:id, same key (the event id).
  emitHostCancelledTrustEvent(sc, req, {
    id, hostId: user.id, priorState, startsAt: (ev as any).starts_at ?? null, reason: reason ?? null,
  });

  void (async () => {
    try {
      const recipients = await getAttendeeRecipients(sc, id, await plannersWhoMayOpen(sc, id, user.id));
      if (recipients.length > 0) {
        await sendPushWithRetry(sc, recipients, {
          title: "Event cancelled",
          body: `"${(ev as any).title}" has been cancelled.`,
          data: { eventId: id, type: "event_cancelled" },
        });
      }
    } catch (err) {
      // resolves-not-throws-ok: fire-and-forget push — best-effort, logged.
      req.log?.warn({ err, eventId: id }, "event-cancelled push notify failed"); // the HOST's POST /events/:id/cancel; it was mislabelled "admin-cancel"
    }
  })();

  res.json({ ok: true, eventId: id, state: "cancelled" });
});

// ── POST /api/events/:id/postpone ─────────────────────────────────────────────

router.post("/events/:id/postpone", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") { sendError(res, "forbidden", "Only the host can postpone this event"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("title, state").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }
  if (["cancelled","archived","completed"].includes((ev as any).state)) {
    sendError(res, "invalid_payload", "Cannot postpone an event in this state"); return;
  }

  const reason = z.string().max(500).optional().parse(req.body.reason); const postponed = () => res.json({ ok: true, eventId: id, state: "draft" }); if ((ev as any).state === "draft" && await isRecorded(sc, id, "postponed")) { postponed(); return; } // the same tap again

  // supabase-js resolves rather than throws — unchecked, a failed postpone
  // returned {ok:true} while the event stayed live.
  const postponeWrite = await writeEventState(sc, id, (ev as any).state, "draft");
  if (!postponeWrite.ok && postponeWrite.code === "conflict" && await stateIsNow(sc, id, ["draft"])) { postponed(); return; } if (!postponeWrite.ok) { sendError(res, postponeWrite.code, postponeWrite.message); return; }
  await logEventActivity(sc, id, user.id, "postponed", { reason: reason ?? null });

  void (async () => {
    try {
      const recipients = await getAttendeeRecipients(sc, id);
      if (recipients.length > 0) {
        await sendPushWithRetry(sc, recipients, {
          title: "Event postponed",
          body: `"${(ev as any).title}" has been postponed. Stay tuned for updates.`,
          data: { eventId: id, type: "event_postponed" },
        });
      }
    } catch (err) {
      // resolves-not-throws-ok: fire-and-forget push — best-effort, logged.
      req.log?.warn({ err, eventId: id }, "event-postponed push notify failed");
    }
  })();

  res.json({ ok: true, eventId: id, state: "draft" });
});

// ── POST /api/events/:id/complete ─────────────────────────────────────────────

router.post("/events/:id/complete", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await isHostOrCoHost(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host or co-host can mark event as complete"); return;
  }

  const { data: ev, error: evErr } = await sc.from("events").select("state, title, host_id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  const completed = () => res.json({ ok: true, eventId: id, state: "completed" }); if ((ev as any).state === "completed") { completed(); return; } // Only active ("started") events can be marked completed; the same tap again rewards and asks nobody twice
  if ((ev as any).state !== "started") {
    sendError(res, "invalid_payload", `Event cannot be completed from state '${(ev as any).state}' — it must be active (started) first`); return;
  }

  // supabase-js resolves rather than throws — unchecked, a failed write returned
  // {ok:true} and fired trust events, stamps and review pushes for a completion
  // that never happened. (Reachable at all only once lib/eventLifecycle.ts, or
  // a future host-initiated route, has written `started`.)
  const completeWrite = await writeEventState(sc, id, (ev as any).state, "completed");
  if (!completeWrite.ok && completeWrite.code === "conflict" && await stateIsNow(sc, id, ["completed"])) { completed(); return; } if (!completeWrite.ok) { sendError(res, completeWrite.code, completeWrite.message); return; }
  await logEventActivity(sc, id, user.id, "completed", {});

  // Fire-and-forget: award trust signals + send review-prompt push notifications + stamps
  void (async () => {
    try {
      const evData = ev as any;
      // Award host plan_attendance signal for completing an event
      await recordTrustEvent(sc, {
        userId: evData.host_id,
        eventType: "event_hosted",
        category: "host_quality",
        delta: 5,
        severity: "minor",
        sourceType: "event",
        sourceId: id,
        metadata: { title: evData.title },
      }).catch(() => {});

      // Find all checked-in attendees via event_attendee_states (the canonical check-in table)
      const { data: checkins, error: checkinsErr } = await sc
        .from("event_attendee_states")
        .select("user_id")
        .eq("event_id", id)
        .not("checked_in_at", "is", null); if (checkinsErr) req.log?.warn({ err: checkinsErr, eventId: id }, "complete: check-ins unreadable — attendee trust, stamps and review prompts not given");
      const checkinUserIds = ((checkins as any[]) ?? []).map((c: any) => c.user_id as string);

      if (checkinUserIds.length > 0) {
        // Award trust signal to each checked-in attendee
        await Promise.all(checkinUserIds.map((uid) =>
          recordTrustEvent(sc, {
            userId: uid,
            eventType: "event_attended",
            category: "plan_attendance",
            delta: 5,
            severity: "minor",
            sourceType: "event",
            sourceId: id,
            metadata: { title: evData.title },
          }).catch(() => {}),
        ));

        // Send review-prompt push notifications to checked-in attendees (excluding host)
        const mayHear = await whoMayHearOfEvent(sc, id, checkinUserIds).catch((err) => { req.log?.warn({ err, eventId: id }, "complete: who may still hear of the event is unreadable — review prompts not sent"); return new Set<string>(); }), attendeeIds = checkinUserIds.filter((uid) => uid !== evData.host_id && mayHear.has(uid));
        if (attendeeIds.length > 0) {
          const { data: profiles, error: profilesErr } = await sc.from("profiles").select("id, expo_push_token")
            .in("id", attendeeIds).not("expo_push_token", "is", null); if (profilesErr) req.log?.warn({ err: profilesErr, eventId: id }, "complete: review-prompt tokens unreadable — not sent");
          const recipients = ((profiles as any[]) ?? [])
            .map((p: any) => ({ userId: p.id as string, tokens: [p.expo_push_token as string] }))
            .filter((r: any) => r.tokens[0]);
          if (recipients.length > 0) {
            await sendPushWithRetry(sc, recipients, {
              title: "How was the event?",
              body: `Leave a review for "${evData.title ?? "the event"}"`,
              data: { eventId: id, type: "event_review_prompt" },
            });
          }
        }
      }

      // ── Stamp awards ────────────────────────────────────────────────────────
      // event_host: awarded to the host for completing the event.
      // event_participant: awarded to every checked-in attendee (excluding host).
      const { awardStamp: _awardStamp } = await import("../services/passport/StampAwardEngine.js");
      const { NotificationService } = await import("../services/notifications/NotificationService.js");
      const { NotificationRouter }  = await import("../services/notifications/NotificationRouter.js");

      const stampAwards: Array<{ userId: string; slug: string }> = [
        { userId: evData.host_id, slug: "event_host" },
        ...checkinUserIds
          .filter((uid) => uid !== evData.host_id)
          .map((uid) => ({ userId: uid, slug: "event_participant" })),
      ];

      const stampSettled = await Promise.allSettled(
        stampAwards.map(({ userId, slug }) =>
          _awardStamp(sc, {
            userId,
            definitionSlug: slug,
            sourceType: "events",
            sourceId: id,
          }).then((r) => ({ userId, slug, ...r })),
        ),
      );

      // Batch one notification per user for any stamps awarded
      const stampsByUser = new Map<string, string[]>();
      for (const r of stampSettled) {
        if (r.status === "fulfilled" && (r as any).value.awarded) {
          const { userId, slug } = (r as any).value;
          if (!stampsByUser.has(userId)) stampsByUser.set(userId, []);
          stampsByUser.get(userId)!.push(slug);
        }
      }
      await Promise.allSettled(
        [...stampsByUser.entries()].map(async ([uid, slugs]) => {
          const notifSvc    = new NotificationService(sc);
          const notifRouter = new NotificationRouter(sc);
          const row = await notifSvc.create({
            userId:     uid,
            eventType:  "passport.stamp_earned",
            sourceType: "events",
            sourceId:   id,
            params: { stamps: slugs.join(","), count: String(slugs.length) },
          });
          if (row) await notifRouter.route(row);
        }),
      );
    } catch { /* non-fatal */ }
  })();

  res.json({ ok: true, eventId: id, state: "completed" });
});

// ── POST /api/events/:id/archive ──────────────────────────────────────────────

router.post("/events/:id/archive", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") { sendError(res, "forbidden", "Only the host can archive this event"); return; }

  // This route read no state at all and discarded the UPDATE's `.error`, so a
  // refused write answered {ok:true} and an already-archived / cancelled /
  // completed event was re-archived silently.
  const { data: archEv, error: archErr } = await sc.from("events").select("state").eq("id", id).maybeSingle(); if (archErr) { sendError(res, "degraded_unavailable", "The event could not be read right now, so nothing was changed. Please try again."); return; } // a failed read answered 404 (wave 5)
  if (!archEv) { sendError(res, "not_found", "Event not found"); return; }
  if ((archEv as any).state === "archived") { res.json({ ok: true, eventId: id, state: "archived" }); return; } const archHold = await refuseHostWriteUnderModeration(sc, id, { visibility: false, stateFrom: (archEv as any).state }); if (!archHold.ok) { sendError(res, archHold.code, archHold.message); return; } // a moderator's cancel holds until restored: archiving it made the cancel irreversible (wave 5)
  const archiveWrite = await writeEventState(sc, id, (archEv as any).state, "archived");
  if (!archiveWrite.ok) { sendError(res, archiveWrite.code, archiveWrite.message); return; }
  await logEventActivity(sc, id, user.id, "archived", {});

  res.json({ ok: true, eventId: id, state: "archived" });
});

// ── POST /api/events/:id/close-rsvps ─────────────────────────────────────────

router.post("/events/:id/close-rsvps", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await isHostOrCoHost(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host or co-host can close RSVPs"); return;
  }

  const { data: ev, error: evErr } = await sc.from("events").select("id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  if (!await writeRsvpClosed(sc, id, true, res)) return;
  await logEventActivity(sc, id, user.id, "rsvps_closed", {});

  res.json({ ok: true, eventId: id, rsvpClosed: true });
});

// ── POST /api/events/:id/reopen-rsvps ────────────────────────────────────────

router.post("/events/:id/reopen-rsvps", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await isHostOrCoHost(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host or co-host can reopen RSVPs"); return;
  }

  const { data: ev, error: evErr } = await sc.from("events").select("id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  if (!await writeRsvpClosed(sc, id, false, res)) return;
  await logEventActivity(sc, id, user.id, "rsvps_reopened", {});

  res.json({ ok: true, eventId: id, rsvpClosed: false });
});

// ── PATCH /api/events/:id/attendees/:userId/status ────────────────────────────

router.patch("/events/:id/attendees/:userId/status", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can update attendee status"); return;
  }

  const status = z.enum(["going","maybe","interested","cant_go"]).parse(req.body.status);
  const { data: earlier, error: earlierErr } = await sc.from("event_rsvps").select("status").eq("event_id", id).eq("user_id", userId).maybeSingle(); // only for the record below, which says nothing of it when it could not be read
  const { data: receipt, error } = await settledLockedSeatRpc(() => sc.rpc("event_manage_rsvp", {
    p_event_id: id, p_actor_id: user.id, p_user_id: userId, p_action: "status", p_status: status,
  }));
  if (error) { sendAdmissionFailure(res, error); return; }
  if (!z.object({ action: z.literal("status"), status: z.literal(status) }).safeParse(receipt).success) {
    sendError(res, "degraded_unavailable", "The attendee status could not be confirmed. Refresh the event."); return;
  }

  await syncEventState(sc, id);
  const going = await getGoingCount(sc, id);
  if (going !== null) await sc.from("events").update({ going_count: going }).eq("id", id);  // census-trust §30.8: an unread count is not stamped as 0
  await syncAttendee(sc, id, userId, status);

  await recordPlaceChange(req, sc, id, user.id, "attendee_status_updated", { targetUserId: userId.toLowerCase(), newStatus: status, ...(earlierErr ? {} : { previousStatus: (earlier as any)?.status ?? null }) });

  res.json({ ok: true, userId, status });
});

// ── DELETE /api/events/:id/attendees/:userId ──────────────────────────────────

router.delete("/events/:id/attendees/:userId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can remove attendees"); return;
  }
  // DELETE has no actor column. Decide authority and return the status of
  // the actual deleted row in one transaction, including on a repeated call.
  const { data: receipt, error: removalError } = await settledLockedSeatRpc(() => sc.rpc("event_manage_rsvp", {
    p_event_id: id, p_actor_id: user.id, p_user_id: userId, p_action: "remove", p_status: null,
  }));
  if (removalError) { sendAdmissionFailure(res, removalError); return; }
  const result = z.discriminatedUnion("removed", [
    z.object({ action: z.literal("remove"), removed: z.literal(true), prior_status: z.string() }),
    z.object({ action: z.literal("remove"), removed: z.literal(false), prior_status: z.null() }),
  ]).safeParse(receipt);
  if (!result.success) {
    sendError(res, "degraded_unavailable", "Attendee removal could not be confirmed. Refresh the event."); return;
  }
  if (!result.data.removed) { await finishLeaving(sc, id, userId); res.json({ ok: true }); return; }

  const going = await getGoingCount(sc, id);
  if (going !== null) await sc.from("events").update({ going_count: going }).eq("id", id);  // census-trust §30.8: an unread count is not stamped as 0
  await endAttendance(sc, id, userId);

  // Promote BEFORE syncing state so the freed seat is reserved by an active
  // offer (see DELETE /rsvp) — otherwise syncEventState reopens to a walk-in.
  const waitlistFlag = result.data.prior_status === "going" ? await readWaitlistFlagForFreedSeat(sc, id, req) : null; let seatHeld: boolean | "offered" = waitlistFlag === "unknown";
  if (waitlistFlag === "on") seatHeld = await offerLeftPlace(sc, id, req);
  await syncEventState(sc, id, seatHeld);

  const { data: ev, error: attChatErr } = await sc.from("events").select("chat_thread_id").eq("id", id).maybeSingle(); if (attChatErr) req.log?.error({ err: attChatErr, eventId: id, userId }, "attendee removal: the event chat could not be read — they were not removed from it");
  if ((ev as any)?.chat_thread_id) {
    await removeUserFromChatThread(sc, (ev as any).chat_thread_id, userId);
  }

  await recordPlaceChange(req, sc, id, user.id, "attendee_removed", { targetUserId: userId.toLowerCase(), previousStatus: result.data.prior_status });

  res.json(attChatErr ? { ok: true, chatRemoved: false } : { ok: true }); // wave 5 (event reads): not a bare ok over an unread chat
});

// ── POST /api/events/:id/join-request ─────────────────────────────────────────
// New canonical path (mirrors /requests which is kept for backwards compat)

router.post("/events/:id/join-request", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("visibility, state, host_id, title").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || (ev as any).host_id === null || await isBlocked(sc, user.id, (ev as any).host_id)) { sendError(res, "not_found", "Event not found"); return; } // without a host it takes nobody new
  if ((ev as any).visibility !== "invite_only") { sendError(res, "forbidden", "This event does not require a join request"); return; }
  if (!["open","full","waitlist"].includes((ev as any).state)) { sendError(res, "forbidden", "Event is not accepting requests"); return; }

  const message = z.string().max(500).optional().parse(req.body.message);

  const { data: filed, error } = await sc.from("event_join_requests").upsert(
    { event_id: id, user_id: user.id, status: "pending", message: message ?? null },
    { onConflict: "event_id,user_id", ignoreDuplicates: true },
  ).select("id");
  if (error) { sendError(res, "db_error", error.message); return; } if (affectedRows(filed) === 0) { await answerAskedBefore(res, sc, id, user.id); return; } // one request for each person: the host heard of it, and may have answered it

  void (async () => {
    try {
      const { data: hp, error: hpErr } = await sc.from("profiles").select("expo_push_token").eq("id", (ev as any).host_id).maybeSingle(); if (hpErr) req.log?.warn({ err: hpErr, eventId: id }, "join-request push: host token unreadable — not sent");
      if ((hp as any)?.expo_push_token) {
        await sendPushWithRetry(sc, { userId: (ev as any).host_id, tokens: [(hp as any).expo_push_token] }, {
          title: "New join request",
          body: `Someone wants to join "${(ev as any).title}"`,
          data: { eventId: id, type: "event_join_request" },
        });
      }
    } catch (err) {
      // resolves-not-throws-ok: fire-and-forget push — best-effort, logged.
      req.log?.warn({ err, eventId: id }, "join-request push notify failed");
    }
  })();

  res.status(201).json({ ok: true, status: "pending" });
});

// ── POST /api/events/:id/join-requests/:requestId/approve ────────────────────

router.post("/events/:id/join-requests/:requestId/approve", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, requestId } = req.params;
  if (!isUuid(id) || !isUuid(requestId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can approve join requests"); return;
  }

  const { data: jr, error: jrErr } = await sc.from("event_join_requests").select("user_id, status").eq("id", requestId).eq("event_id", id).maybeSingle(); if (jrErr) throw new EventAccessUnavailableError("event_join_requests", jrErr); // wave 5 (event reads): was 404
  if (!jr) { sendError(res, "not_found", "Join request not found"); return; }
  if (!["pending", "approved"].includes((jr as any).status)) { sendError(res, "invalid_payload", "Request is no longer pending"); return; }

  await approveRequest(req, res, sc, id, (jr as any).user_id, user.id, { where: "join-requests:approve", requestId, say: (status) => { res.json({ ok: true, status }); } });
});

/**
 * Approves a request to join, gives the guest their place, and answers. That the person asked is PROVEN by the write that approves:
 * one that matches no row resolves without an error, and used to seat people who never asked. earlierApproval tells what was
 * denied or approved before from an approval that stopped halfway, which goes on here.
 */
async function approveRequest(req: any, res: any, sc: any, id: string, userId: string, actorId: string, door: ApprovalDoor): Promise<void> {
  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }
  // Eligibility: ban / block / trust / age / verified
  const elig = await checkEventEligibility(sc, ev, userId);
  if (!elig.ok) { sendError(res, elig.errorCode as any, approvalRefusal(elig)); return; }

  let approvedAt = new Date().toISOString();
  const open = sc.from("event_join_requests").update({ status: "approved", reviewed_by: actorId, reviewed_at: approvedAt }).eq("event_id", id).eq("user_id", userId).eq("status", "pending");
  const { data: approved, error: approveErr } = await (door.requestId ? open.eq("id", door.requestId) : open).select("user_id");
  if (approveErr) { sendAdmissionFailure(res, approveErr); return; }
  const first = affectedRows(approved) > 0;
  if (!first) {
    req.log?.warn?.({ eventId: id, targetUserId: userId }, "events: approve matched no open join request — no RSVP created");
    const unfinished = await earlierApproval(res, sc, id, userId, door); if (!unfinished) return; approvedAt = unfinished;
  }
  const maxAtt = ev.max_attendees ?? null;
  const currentGoing = maxAtt != null ? await getGoingCount(sc, id) : 0; if (currentGoing === null) { sendCapacityUnavailable(req, res, id, door.where); return; }  // census-trust §30.8
  // Capacity is the OUTER condition; waitlist_enabled only selects WHICH full-event outcome is returned, and every branch
  // returns: a full event with waitlisting DISABLED must not fall through to the seat.
  if (maxAtt != null && (currentGoing >= maxAtt || freeSeatHeldForQueue(ev))) { // wave 5 follow-up B3: a seat a live offer reserves, or one held for the queue, is not free to an approval (freeSeatHeldForQueue)
    if (await isGoingAttendee(sc, id, userId)) { await finishComing(sc, id, userId); door.say("approved"); return; } // the seat may be their own, from another approval at the same time
    if (ev.waitlist_enabled) {
      const { error, outcome } = await queueApproved(req, sc, id, userId, approvedAt, actorId);
      if (error) { sendWaitlistFailure(req, res, id, door.where, { ok: false, error }, "Request approved. "); return; }
      if (outcome === "ended") { sendError(res, "invalid_state_transition", PLACE_ENDED); return; }
      if (outcome === "queued") { await recountEventWaitlist(sc, id, req); await offerSeatFreedBeforeQueueing(sc, id, req); }
      door.say(outcome === "present" ? "approved" : "waitlisted"); return;
    }
    // Full, and the host turned waitlisting OFF. Not an error: the approval stands, and it lets the person seat themselves
    // via POST /events/:id/join once a seat is free. Deliberately NOT a waitlist row: promoteNextWaitlisted is gated on the
    // GLOBAL events_waitlist_enabled flag, not this event's, so such a row would later receive a real offer.
    if (first) await logEventActivity(sc, id, actorId, "join_request_approved", { targetUserId: userId, outcome: "pending_capacity" });
    door.say("approved_pending_capacity"); return;
  }
  const { error: seatError, outcome: seat } = await seatApproved(req, sc, id, userId, approvedAt, actorId);
  if (seatError) { sendAdmissionFailure(res, seatError, "Request approved. "); return; } if (seat === "ended") { sendError(res, "invalid_state_transition", PLACE_ENDED); return; } // they left or answered while this approval was under way
  await syncEventState(sc, id);
  const going = await getGoingCount(sc, id);
  if (going !== null) await sc.from("events").update({ going_count: going }).eq("id", id);  // census-trust §30.8: an unread count is not stamped as 0
  await syncAttendee(sc, id, userId, "going");
  if (ev.chat_thread_id && ev.chat_enabled && await addUserToChatThread(sc, ev.chat_thread_id, userId)) await leaveEventChat(sc, id, userId);
  if (seat === "seated") void tellRequester(req, sc, id, userId, "approve"); // else another approval at the same time seated them, and tells them
  door.say("approved");
}

// ── POST /api/events/:id/join-requests/:requestId/decline ─────────────────────

router.post("/events/:id/join-requests/:requestId/decline", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, requestId } = req.params;
  if (!isUuid(id) || !isUuid(requestId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can decline join requests"); return;
  }

  const { data: jr, error: jrErr } = await sc.from("event_join_requests").select("user_id, status").eq("id", requestId).eq("event_id", id).maybeSingle(); if (jrErr) throw new EventAccessUnavailableError("event_join_requests", jrErr); // wave 5 (event reads): was 404
  if (!jr) { sendError(res, "not_found", "Join request not found"); return; }
  if ((jr as any).status !== "pending") { sendError(res, "invalid_payload", "Request is no longer pending"); return; }

  // Conditional, like the approval: an approval that landed after the read keeps its decision.
  const { data: declined, error: declineError } = await sc.from("event_join_requests").update({ status: "denied", reviewed_by: user.id, reviewed_at: new Date().toISOString() })
    .eq("id", requestId).eq("event_id", id).eq("status", "pending").select("user_id");
  if (declineError) { sendAdmissionFailure(res, declineError); return; }
  if (declined?.length !== 1) { sendError(res, "conflict", "This request changed. Refresh the event."); return; }

  await logEventActivity(sc, id, user.id, "join_request_declined", { targetUserId: (jr as any).user_id });

  res.json({ ok: true });
});

// ── POST /api/events/:id/join-requests/:requestId/cancel ─────────────────────

router.post("/events/:id/join-requests/:requestId/cancel", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, requestId } = req.params;
  if (!isUuid(id) || !isUuid(requestId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: jr, error: jrErr } = await sc.from("event_join_requests")
    .select("user_id, status").eq("id", requestId).eq("event_id", id).maybeSingle(); if (jrErr) throw new EventAccessUnavailableError("event_join_requests", jrErr); // wave 5 (event reads): was 404
  if (!jr) { sendError(res, "not_found", "Join request not found"); return; }
  if ((jr as any).user_id !== user.id) { sendError(res, "forbidden", "Can only cancel your own request"); return; }
  if ((jr as any).status !== "pending") { sendError(res, "invalid_payload", "Only pending requests can be cancelled"); return; }

  // Conditional: an approval or decline that landed after the read is history, not a cancellable request.
  const { data: cancelled, error: cancelError } = await sc.from("event_join_requests").delete()
    .eq("id", requestId).eq("event_id", id).eq("user_id", user.id).eq("status", "pending").select("id");
  if (cancelError) { sendError(res, "db_error"); return; }
  if (cancelled?.length !== 1) { sendError(res, "conflict", "This request changed. Refresh the event."); return; }
  res.json({ ok: true });
});

// ── POST /api/events/:id/invite ───────────────────────────────────────────────

router.post("/events/:id/invite", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await isHostOrCoHost(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host or co-host can invite users"); return;
  }

  const inviteeId = z.string().uuid().toLowerCase().parse(req.body.userId); // as the database writes an id: compared and recorded the same way below

  if (inviteeId === user.id) { sendError(res, "invalid_payload", "Cannot invite yourself"); return; }

  if (await isBlocked(sc, user.id, inviteeId)) {
    sendError(res, "forbidden", "Cannot invite this user"); return;
  }

  const { error, invite, news: made } = await inviteOnce(sc, id, user.id, inviteeId), news = made !== null && invite?.status === "accepted" ? await newsOfAccepted(sc, id, user.id, inviteeId, invite) : made;
  if (error || !invite) { req.log.error({ err: error }, "invite user"); sendError(res, "db_error", error?.message); return; }
  if (news === null) { sendError(res, "degraded_unavailable", "The invitation was not finished. Please invite this person again."); return; } // without its record the invitation does not count (inviterHadAuthority)
  // An invitation that waits already, or that was accepted, is answered as it stands, and the guest hears of it once (newsOfAccepted).
  //
  // (The lines below stay where they were: this file is cited by line.)
  //
  if (news && ["pending", "accepted"].includes(invite.status)) void (async () => {
    try {
      const [mayHear, inviteeProfile, inviterProfile] = await Promise.all([
        mayStillHear(sc, id, inviteeId), // not across a block with the host (a co-host may invite), nor out of the circle or trip of the event
        sc.from("profiles").select("expo_push_token").eq("id", inviteeId).maybeSingle(),
        sc.from("profiles").select("handle").eq("id", user.id).maybeSingle(),
      ]);
      if (mayHear !== true) { if (mayHear) req.log?.warn({ eventId: id }, "invite: whether the invitee may hear of the event is unreadable — not told"); return; } if ((inviteeProfile as any).error) req.log?.warn({ err: (inviteeProfile as any).error, eventId: id }, "invite push: invitee token unreadable — not sent"); if ((inviteeProfile as any).data?.expo_push_token) {
        await sendPushWithRetry(sc, { userId: inviteeId, tokens: [(inviteeProfile as any).data.expo_push_token] }, {
          title: "You're invited!",
          // Privacy: do not expose the event name on the lock screen — the
          // invitee has not yet accepted and the event may be invite-only.
          // Full detail loads after the user opens the app and re-fetches.
          body: "You received an event invitation.",
          data: { eventId: id, type: "event_invite", inviteId: (invite as any).id },
        });
      }
      // In-app notification: store with generic text — no event name in params.
      // notifRouter.route() is intentionally NOT called here; push was already
      // sent above via sendPushWithRetry to avoid double-delivery.
      const { NotificationService } = await import("../services/notifications/NotificationService.js");
      const notifSvc = new NotificationService(sc);
      if ((inviterProfile as any).error) req.log?.warn({ err: (inviterProfile as any).error, eventId: id }, "invite notification: inviter handle unreadable — named \"Someone\""); const inviterHandle = (inviterProfile as any).data?.handle;
      const actorName = inviterHandle ? `@${inviterHandle}` : "Someone";
      await notifSvc.create({
        userId:     inviteeId,
        eventType:  "event.invite_received",
        sourceType: "events",
        sourceId:   id,
        actorId:    user.id,
        // Privacy: params deliberately contain NO event title.
        params: { actor: actorName, eventId: id },
      });
    } catch {}
  })();



  res.status(201).json({ ok: true, eventId: id, userId: inviteeId, inviteId: (invite as any).id, status: (invite as any).status });
});

// ── POST /api/events/:id/invites/:inviteId/accept ─────────────────────────────

router.post("/events/:id/invites/:inviteId/accept", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, inviteId } = req.params;
  if (!isUuid(id) || !isUuid(inviteId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: invite, error: inviteErr } = await sc.from("event_invites").select("*").eq("id", inviteId).eq("event_id", id).maybeSingle(); if (inviteErr) throw new EventAccessUnavailableError("event_invites", inviteErr); // wave 5 (event reads): was 404
  if (!invite) { sendError(res, "not_found", "Invite not found"); return; }
  if ((invite as any).invitee_id !== user.id) { sendError(res, "forbidden", "This invite is not for you"); return; }
  let again: string | null = (invite as any).status === "accepted" ? (invite as any).updated_at : null; const answered = async () => { const has = await placeSince(sc, id, user.id, again!); if (has === "accepted" && await isGoingAttendee(sc, id, user.id)) await finishComing(sc, id, user.id); if (has) res.json({ ok: true, status: has }); return !!has; }; /* again: the same tap again. Whoever has their place, or gave it up since, is told as before; whoever never got it gets it now */ if (!["pending", "accepted"].includes((invite as any).status)) { sendError(res, "invalid_payload", "Invite is no longer pending"); return; }

  // Check eligibility BEFORE marking the invite as accepted — rejected users must
  // not receive an "accepted" outcome even if a previous invite exists.
  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) { req.log?.error({ err: evErr, eventId: id }, "invite accept: event read failed — refusing"); sendError(res, "degraded_unavailable", "We could not check this event right now. Please try again shortly."); return; }  // census-trust §30: a failed read skipped the eligibility gate below and still marked the invite accepted
  if (!await inviterHadAuthority(sc, invite)) { sendError(res, "not_found", "Invite not found"); return; } if (["cancelled", "completed", "archived"].includes((ev as any)?.state)) { sendError(res, "conflict", (ev as any).state === "cancelled" ? "This event was cancelled." : "This event is over."); return; } if (again && await answered()) return; if (ev && ["open","full","waitlist"].includes((ev as any).state)) {
    const elig = await checkEventEligibility(sc, ev as any, user.id);
    if (!elig.ok) {
      sendError(res, elig.errorCode as any, `Cannot accept invite: ${elig.message}`);
      return;
    }
  }

  // Now safe to record acceptance
  const { data: accepted, error: acceptError } = again ? { data: [{ invitee_id: user.id }], error: null } : await sc.from("event_invites").update({ status: "accepted", updated_at: new Date().toISOString() })
    .eq("id", inviteId).eq("event_id", id).eq("invitee_id", user.id).eq("status", "pending").select("invitee_id");
  if (acceptError) { sendAdmissionFailure(res, acceptError); return; }
  if (accepted?.length === 0 && (again = await acceptedAt(sc, inviteId))) { if (await answered()) return; } else if (accepted?.length !== 1 || accepted[0].invitee_id !== user.id) { sendError(res, "conflict", "This invitation changed. Refresh the event."); return; }

  // Auto-RSVP as going — apply the same capacity/waitlist logic as POST /join
  if (ev && ["open","full","waitlist"].includes((ev as any).state)) {
    // Event is full — route to waitlist rather than over-accept
    if (["full","waitlist"].includes((ev as any).state)) {
      if (!(ev as any).waitlist_enabled) {
        // Invite accepted but event is full with no waitlist — just record acceptance, no RSVP
      } else {
        const seated = await addToEventWaitlist(sc, id, user.id);
        if (!seated.ok) { sendWaitlistFailure(req, res, id, "invites:accept", seated, "Invitation accepted. "); return; }
        if (!seated.alreadyPresent) {
          await sc.from("events").update({ waitlist_count: seated.position }).eq("id", id);
          await offerSeatFreedBeforeQueueing(sc, id, req);
        }
        res.json({ ok: true, status: "waitlisted" }); return;
      }
    } else {
      // Event is open — RSVP as going
      const { error: seatError, gone }: { error: any; gone?: boolean } = again ? await seatUnlessAnswered(sc, id, user.id, again) : await sc.from("event_rsvps").upsert(
        { event_id: id, user_id: user.id, status: "going", updated_at: new Date().toISOString() },
        { onConflict: "event_id,user_id" },
      );
      if (seatError) { sendAdmissionFailure(res, seatError, "Invitation accepted. "); return; } if (gone) { await settleReleasedSeat(sc, id); res.json({ ok: true, status: "accepted" }); return; }
      await syncEventState(sc, id);
      const going = await getGoingCount(sc, id);
      if (going !== null) await sc.from("events").update({ going_count: going }).eq("id", id);  // census-trust §30.8: an unread count is not stamped as 0
      await syncAttendee(sc, id, user.id, "going");
    }
  }

  res.json({ ok: true, status: "accepted" });
});

// ── POST /api/events/:id/invites/:inviteId/decline ────────────────────────────

router.post("/events/:id/invites/:inviteId/decline", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, inviteId } = req.params;
  if (!isUuid(id) || !isUuid(inviteId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: invite, error: inviteErr } = await sc.from("event_invites").select("invitee_id, status").eq("id", inviteId).eq("event_id", id).maybeSingle(); if (inviteErr) throw new EventAccessUnavailableError("event_invites", inviteErr); // wave 5 (event reads): was 404
  if (!invite) { sendError(res, "not_found", "Invite not found"); return; }
  if ((invite as any).invitee_id !== user.id) { sendError(res, "forbidden", "This invite is not for you"); return; }
  if ((invite as any).status === "declined") { res.json({ ok: true }); return; } if ((invite as any).status !== "pending") { sendError(res, "invalid_payload", "Invite is no longer pending"); return; } // declined before: the same tap again

  // Conditional, like the acceptance: an acceptance that landed after the read keeps its receipt (and its seat).
  const { data: declined, error: declineError } = await sc.from("event_invites").update({ status: "declined", updated_at: new Date().toISOString() })
    .eq("id", inviteId).eq("event_id", id).eq("invitee_id", user.id).eq("status", "pending").select("invitee_id");
  if (declineError) { sendError(res, "db_error"); return; }
  if (declined?.length === 0 && await inviteStatusIsNow(sc, inviteId, "declined")) { res.json({ ok: true }); return; } if (declined?.length !== 1) { sendError(res, "conflict", "This invitation changed. Refresh the event."); return; }
  res.json({ ok: true });
});

// ── GET /api/events/:id/cohosts ───────────────────────────────────────────────

router.get("/events/:id/cohosts", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("host_id, state").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  // Visible to host, co-hosts, and moderators only
  const role = await getEventRole(sc, id, user.id);
  const isStaff = role === "host" || role === "co_host" || role === "moderator";
  if (!isStaff) { sendError(res, "forbidden", "Only event staff can view co-hosts"); return; }

  const { data: cohosts, error } = await sc
    .from("event_cohosts")
    .select("user_id, permissions, added_by, added_at")
    .eq("event_id", id)
    .order("added_at", { ascending: true });

  if (error) { req.log.error({ err: error }, "get event cohosts"); sendError(res, "db_error", error.message); return; }
  res.json({ cohosts: await withCohostIdentity(sc, (cohosts as any[]) ?? [], user.id) });
});

// ── POST /api/events/:id/cohosts ──────────────────────────────────────────────

router.post("/events/:id/cohosts", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") { sendError(res, "forbidden", "Only the host can add co-hosts"); return; }

  const parsed = z.object({
    userId:      z.string().uuid(),
    permissions: z.object({
      manage_rsvps:  z.boolean().default(true),
      manage_chat:   z.boolean().default(true),
      post_updates:  z.boolean().default(true),
    }).default({}),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const { userId: targetId, permissions } = parsed.data;
  if (targetId === user.id) { sendError(res, "invalid_payload", "Host cannot add themselves as co-host"); return; }

  if (await isBlocked(sc, user.id, targetId)) { sendError(res, "blocked_user", "You can't add this person as a co-host"); return; } // Upsert into event_cohosts and event_roles
  const { error: cohostErr } = await sc.from("event_cohosts").upsert(
    { event_id: id, user_id: targetId, permissions, added_by: user.id, added_at: new Date().toISOString() },
    { onConflict: "event_id,user_id" },
  ); if (cohostErr) { req.log?.error({ err: cohostErr, eventId: id }, "add cohost write failed"); sendError(res, "db_error", cohostErr.message); return; }
  const { error: cohostRoleErr } = await sc.from("event_roles").upsert(
    { event_id: id, user_id: targetId, role: "co_host" },
    { onConflict: "event_id,user_id" },
  ); if (cohostRoleErr) { req.log?.error({ err: cohostRoleErr, eventId: id }, "add cohost role write failed"); sendError(res, "db_error", cohostRoleErr.message); return; }

  await logEventActivity(sc, id, user.id, "cohost_added", { targetUserId: targetId });

  res.status(201).json({ ok: true, eventId: id, userId: targetId, permissions });
});

// ── DELETE /api/events/:id/cohosts/:userId ────────────────────────────────────

router.delete("/events/:id/cohosts/:userId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") { sendError(res, "forbidden", "Only the host can remove co-hosts"); return; }

  // The optional rights and the role must disappear together. A failed
  // removal must neither revoke a valid role nor restore a disabled right.
  const { data: removed, error } = await settledLockedSeatRpc(() => sc.rpc("event_remove_cohost", {
    p_event_id: id, p_actor_id: user.id, p_user_id: userId,
  }));
  if (error) { sendAdmissionFailure(res, error); return; }
  if (typeof removed !== "boolean") {
    sendError(res, "degraded_unavailable", "Co-host removal could not be confirmed. Refresh the event."); return;
  }
  await leaveEventChat(sc, id, userId); if (!removed) { res.json({ ok: true, eventId: id, userId }); return; }

  await logEventActivity(sc, id, user.id, "cohost_removed", { targetUserId: userId });

  res.json({ ok: true, eventId: id, userId });
});

// ── PATCH /api/events/:id/cohosts/:userId/permissions ─────────────────────────

router.patch("/events/:id/cohosts/:userId/permissions", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") { sendError(res, "forbidden", "Only the host can update co-host permissions"); return; }

  const permissions = z.object({
    manage_rsvps:  z.boolean().optional(),
    manage_chat:   z.boolean().optional(),
    post_updates:  z.boolean().optional(),
  }).parse(req.body.permissions ?? req.body);

  const { data: existing, error: existingErr } = await sc.from("event_cohosts").select("permissions").eq("event_id", id).eq("user_id", userId).maybeSingle(); if (existingErr) throw new EventAccessUnavailableError("event_cohosts", existingErr); // wave 5 (event reads): was 404 — and the merge below wrote from it
  if (!existing) { sendError(res, "not_found", "Co-host not found"); return; }

  const merged = { ...((existing as any).permissions ?? {}), ...permissions };

  const { error } = await sc.from("event_cohosts")
    .update({ permissions: merged })
    .eq("event_id", id).eq("user_id", userId);

  if (error) { req.log.error({ err: error }, "update cohost permissions"); sendError(res, "db_error", error.message); return; }

  res.json({ ok: true, userId, permissions: merged });
});

// ── POST /api/events/:id/save ─────────────────────────────────────────────────

router.post("/events/:id/menu-evidence", recordCardAction);

// A bookmark or trip edit grants no extra access to its source. Preserve
// the detail reader's block precedence even for a moderator or co-host.
async function canUseEvent(sc: any, event: any, viewer: string) {
  if (await isBlocked(sc, viewer, event.host_id) || !await viewableOrThrow(sc, event, viewer)) return false;
  const eligibility = await checkEventEligibility(sc, event, viewer);
  if (!eligibility.ok && eligibility.unavailable) throw new EventAccessUnavailableError("eligibility", eligibility.message);
  return eligibility.ok;
}

router.post("/events/:id/save", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const context = menuWriteContext(req, res);
  if (!context) return;
  const { batch, device } = context;
  const { data: ev, error: evErr } = await sc.from("events").select("id, state, host_id, visibility, circle_id, trip_id, age_min, age_max, verified_only, trust_score_min").eq("id", id).maybeSingle();
  if (evErr) throw new EventAccessUnavailableError("events", evErr);
  if (!ev || ["cancelled","archived"].includes(ev.state) || !await canUseEvent(sc, ev, user.id)) {
    sendError(res, "not_found", "Event not found"); return;
  }

  if (batch) {
    const {error}=await sc.rpc('event_menu_owned_save',{v:user.id,d:device,b:batch,i:id});
    if (error?.code==='42501') { sendError(res,'conflict',EVENT_LIST_STALE);return; }
    if (error) { req.log.error({err:error},'save event'); sendError(res,'db_error',error.message); return; }
  } else {
    const {error}=await sc.from("event_saves").upsert({ event_id:id,user_id:user.id,saved_at:new Date().toISOString() },
      {onConflict:"event_id,user_id",ignoreDuplicates:true});
    if (error) { req.log.error({err:error},'save event'); sendError(res,'db_error',error.message); return; }
  }

  res.status(201).json({ ok: true, saved: true });
});

// ── DELETE /api/events/:id/save ───────────────────────────────────────────────

router.delete("/events/:id/save", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { error } = await sc.from("event_saves").delete().eq("event_id", id).eq("user_id", user.id);
  if (error) { sendError(res, "db_error", "Could not remove saved event"); return; }
  res.json({ ok: true, saved: false });
});

// ── POST /api/events/:id/share-link ───────────────────────────────────────────

router.post("/events/:id/share-link", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await isHostOrCoHost(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host or co-host can create share links"); return;
  }

  const parsed = z.object({
    maxUses:   z.number().int().positive().optional().nullable(),
    expiresAt: z.string().datetime().optional().nullable(),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const { data: link, error } = await sc.from("event_share_links").insert({
    event_id:   id,
    creator_id: user.id,
    max_uses:   parsed.data.maxUses ?? null,
    expires_at: parsed.data.expiresAt ?? null,
  }).select("id, token, max_uses, expires_at, use_count, created_at").single();

  if (error) { req.log.error({ err: error }, "create share link"); sendError(res, "db_error", error.message); return; }

  res.status(201).json(link);
});

// ── DELETE /api/events/:id/share-link/:linkId ─────────────────────────────────

router.delete("/events/:id/share-link/:linkId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, linkId } = req.params;
  if (!isUuid(id) || !isUuid(linkId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await isHostOrCoHost(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host or co-host can revoke share links"); return;
  }

  { const { error: refused } = await sc.from("event_share_links").delete().eq("id", linkId).eq("event_id", id); if (refused) { sendError(res, "db_error", refused.message); return; } }
  res.json({ ok: true });
});

// ── GET /api/events/:id/posts ─────────────────────────────────────────────────

router.get("/events/:id/posts", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, host_id, state, visibility, circle_id, trip_id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; } // across a block or no longer open to them: as if there were none

  // Posts are participant-scoped: host/cohost or going/maybe attendees only.
  const role = await getEventRole(sc, id, user.id);
  const isStaff = role === "host" || role === "co_host";
  if (!isStaff) {
    const { data: rsvp, error: rsvpErr } = await sc.from("event_rsvps").select("status")
      .eq("event_id", id).eq("user_id", user.id).maybeSingle(); if (rsvpErr) throw new EventAccessUnavailableError("event_rsvps", rsvpErr); // wave 5 (event reads): was 403
    if (!rsvp || !["going","maybe"].includes((rsvp as any).status)) {
      sendError(res, "forbidden", "Posts are only visible to event participants"); return;
    }
  }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: posts, error } = await sc.from("event_posts").select("*")
    .eq("event_id", id)
    .order("pinned", { ascending: false })
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "get event posts"); sendError(res, "db_error", error.message); return; }

  const authorIds = [...new Set(((posts as any[]) ?? []).map((p: any) => p.author_id as string))];
  let authorMap: Record<string, any> = {};
  if (authorIds.length > 0) {
    const { data: profiles, error: profilesErr } = await sc.from("profiles").select("id, handle, name, avatar_url").in("id", authorIds); if (profilesErr) req.log?.warn({ err: profilesErr, eventId: id }, "event posts: author profiles unreadable — served without authors");
    const allowedAuthors = await nameVisibilitySet(sc, authorIds), across = await identityWithheldAcrossBlocks(sc, user.id, authorIds); for (const p of (profiles as any[]) ?? []) if (!across.withhold(p.id)) authorMap[p.id as string] = sanitizeIdentity(p, allowedAuthors, user.id);
  }

  res.json({
    posts: ((posts as any[]) ?? []).map((p: any) => ({
      id:        p.id,
      body:      p.body,
      mediaUrls: p.media_urls ?? [],
      pinned:    p.pinned,
      createdAt: p.created_at,
      author: authorMap[p.author_id] ? {
        id:          p.author_id,
        handle:      authorMap[p.author_id].handle ?? null,
        displayName: authorMap[p.author_id].name ?? null,
        avatarUrl:   authorMap[p.author_id].avatar_url ?? null,
      } : null,
    })),
    page,
    limit,
  });
});

// ── POST /api/events/:id/posts ────────────────────────────────────────────────

router.post("/events/:id/posts", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, host_id, state, visibility, circle_id, trip_id, attendee_comments_enabled").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; } // across a block or no longer open to them: as if there were none

  const isStaff = await isHostOrCoHost(sc, id, user.id);
  if (!isStaff) {
    // Attendees can only post if attendee_comments_enabled and they have a Going RSVP
    if (!(ev as any).attendee_comments_enabled) { sendError(res, "forbidden", "Posting is restricted to host/co-host"); return; }
    const { data: rsvp, error: rsvpErr } = await sc.from("event_rsvps").select("status").eq("event_id", id).eq("user_id", user.id).maybeSingle(); if (rsvpErr) throw new EventAccessUnavailableError("event_rsvps", rsvpErr); // wave 5 (event reads): was 403
    if ((rsvp as any)?.status !== "going") { sendError(res, "forbidden", "Only Going attendees can post"); return; }
  }

  const parsed = z.object({
    body:      z.string().min(1).max(2000),
    mediaUrls: z.array(z.string().min(1).max(2048).refine((u) => Boolean(appStorageUrlInfo(u)), "mediaUrls must be uploaded app media URLs (use /api/media/upload first)")).max(10).default([]), // same storage-ref check as POST /events/:id/media (TM-create); z.url() ran first and refused the bare post-media/<path> the upload returns, so no photo could ever be attached
    pinned:    z.boolean().default(false),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; } if (parsed.data.mediaUrls.some((url) => namesAnotherPersonsFile(url, user.id, null, { type: "event", id }))) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; } { const refusal = postMediaHoldRefusal(await postMediaModerationHold(sc, parsed.data.mediaUrls)); if (refusal) { sendError(res, refusal.code, refusal.message); return; } } // census-media MD269 (a), lead ruling D-82: an event post is refused, and nothing written, while the moderation stage holds any of its media

  const { data: post, error } = await sc.from("event_posts").insert({
    event_id:   id,
    author_id:  user.id,
    body:       parsed.data.body,
    media_urls: parsed.data.mediaUrls,
    pinned:     parsed.data.pinned && isStaff,
  }).select("*").single();

  if (error) { req.log.error({ err: error }, "create event post"); sendError(res, "db_error", error.message); return; }

  res.status(201).json(post);
});

// ── GET /api/events/:id/media ─────────────────────────────────────────────────

router.get("/events/:id/media", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, host_id, state, visibility, circle_id, trip_id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; } // across a block or no longer open to them: as if there were none

  // Media is participant-scoped: host/cohost or going/maybe attendees only.
  const mediaRole = await getEventRole(sc, id, user.id);
  const isMediaStaff = mediaRole === "host" || mediaRole === "co_host";
  if (!isMediaStaff) {
    const { data: mediaRsvp, error: mediaRsvpErr } = await sc.from("event_rsvps").select("status")
      .eq("event_id", id).eq("user_id", user.id).maybeSingle(); if (mediaRsvpErr) throw new EventAccessUnavailableError("event_rsvps", mediaRsvpErr); // wave 5 (event reads): was 403
    if (!mediaRsvp || !["going","maybe"].includes((mediaRsvp as any).status)) {
      sendError(res, "forbidden", "Media is only visible to event participants"); return;
    }
  }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: media, error } = await sc.from("event_media").select("*")
    .eq("event_id", id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "get event media"); sendError(res, "db_error", error.message); return; }

  res.json({ media: media ?? [], page, limit });
});

// ── POST /api/events/:id/media ────────────────────────────────────────────────

router.post("/events/:id/media", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, host_id, state, visibility, circle_id, trip_id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; } // across a block or no longer open to them: as if there were none

  // Must be going or staff to upload media
  const isStaff = await isHostOrCoHost(sc, id, user.id);
  if (!isStaff) {
    const { data: rsvp, error: rsvpErr } = await sc.from("event_rsvps").select("status").eq("event_id", id).eq("user_id", user.id).maybeSingle(); if (rsvpErr) throw new EventAccessUnavailableError("event_rsvps", rsvpErr); // wave 5 (event reads): was 403
    if ((rsvp as any)?.status !== "going") { sendError(res, "forbidden", "Only Going attendees can upload media"); return; }
  }

  // Emergency media kill switch (audit: this path previously ignored it).
  // Fail-CLOSED: an unreadable stop engages.
  if (await isKillSwitchEngaged(sc, "disable_media_uploads")) {
    sendError(res, "feature_disabled", "Media uploads are temporarily disabled");
    return;
  }

  const parsed = z.object({
    mediaUrl:  z.string().min(1).max(2048), // the ref POST /api/media/upload returns (post-media/<path>) or our own public URL — z.url() refused the former, so no upload could ever land; appStorageUrlInfo below is the gate
    mediaType: z.enum(["image","video"]).default("image"),
    caption:   z.string().max(500).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  // Audit security fix: previously ANY external URL was accepted here (hotlink/
  // tracker/other-user-object injection). Media must live in our own storage.
  if (!appStorageUrlInfo(parsed.data.mediaUrl)) {
    sendError(res, "invalid_payload", "mediaUrl must be an uploaded app media URL (use /api/media/upload first)");
    return;
  } if (namesAnotherPersonsFile(parsed.data.mediaUrl, user.id, null, { type: "event", id })) { sendError(res, "invalid_payload", OTHER_PERSONS_FILE_REFUSAL); return; }

  const { data: item, error } = await sc.from("event_media").insert({
    event_id:    id,
    uploader_id: user.id,
    media_url:   parsed.data.mediaUrl,
    media_type:  parsed.data.mediaType,
    caption:     parsed.data.caption ?? null,
  }).select("*").single();

  if (error) { req.log.error({ err: error }, "upload event media"); sendError(res, "db_error", error.message); return; }

  res.status(201).json(item);
});

// ── GET /api/events/:id/comments ──────────────────────────────────────────────
// Alias: returns event_updates (public host/mod updates) for attendees/public

router.get("/events/:id/comments", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, host_id, state, visibility, circle_id, trip_id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; } // across a block or no longer open to them: as if there were none

  // Comments/updates are participant-scoped: host/cohost or going/maybe attendees only.
  const commRole = await getEventRole(sc, id, user.id);
  const isCommStaff = commRole === "host" || commRole === "co_host";
  if (!isCommStaff) {
    const { data: commRsvp, error: commRsvpErr } = await sc.from("event_rsvps").select("status")
      .eq("event_id", id).eq("user_id", user.id).maybeSingle(); if (commRsvpErr) throw new EventAccessUnavailableError("event_rsvps", commRsvpErr); // wave 5 (event reads): was 403
    if (!commRsvp || !["going","maybe"].includes((commRsvp as any).status)) {
      sendError(res, "forbidden", "Comments are only visible to event participants"); return;
    }
  }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(50, Math.max(1, parseInt((req.query.limit as string) ?? "20")));
  const offset = (page - 1) * limit;

  const { data: updates, error } = await sc.from("event_updates").select("*")
    .eq("event_id", id)
    .order("pinned", { ascending: false })
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "get event comments"); sendError(res, "db_error", error.message); return; }

  res.json({ updates: await withAuthorIdentity(sc, (updates as any[]) ?? [], user.id), page, limit });
});

// ── POST /api/events/:id/comments ─────────────────────────────────────────────
// Host, co-hosts, and going attendees can post comments (stored as event_updates).

router.post("/events/:id/comments", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc
    .from("events")
    .select("id, host_id, state, visibility, circle_id, trip_id, attendee_comments_enabled")
    .eq("id", id)
    .maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; } // across a block or no longer open to them: as if there were none

  // Only host/cohosts or going attendees may post
  const role = await getEventRole(sc, id, user.id);
  const isHostOrCohost = role === "host" || role === "co_host";
  if (!isHostOrCohost) {
    if (!(ev as any).attendee_comments_enabled) {
      sendError(res, "forbidden", "Comments are disabled for this event"); return;
    }
    const { data: rsvp, error: rsvpErr } = await sc
      .from("event_rsvps").select("status")
      .eq("event_id", id).eq("user_id", user.id).maybeSingle(); if (rsvpErr) throw new EventAccessUnavailableError("event_rsvps", rsvpErr); // wave 5 (event reads): was 403
    if (!rsvp || (rsvp as any).status !== "going") {
      sendError(res, "forbidden", "Only going attendees can post comments"); return;
    }
  }

  const parsed = z.object({
    body:   z.string().min(1).max(1000),
    pinned: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const { data: comment, error } = await sc.from("event_updates").insert({
    event_id:  id,
    author_id: user.id,
    body:      parsed.data.body,
    pinned:    isHostOrCohost ? (parsed.data.pinned ?? false) : false,
  }).select("*").single();

  if (error) { req.log.error({ err: error }, "post event comment"); sendError(res, "db_error", error.message); return; }

  await logEventActivity(sc, id, user.id, "comment_posted", {});

  res.status(201).json(comment);
});

// ── POST /api/events/:id/report ───────────────────────────────────────────────

router.post("/events/:id/report", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  const parsed = z.object({
    reason: z.string().min(5).max(500),
    notes:  z.string().max(1000).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const { error } = await sc.from("event_reports").insert({
    event_id:    id,
    reporter_id: user.id,
    report_type: "event",
    reason:      parsed.data.reason,
    notes:       parsed.data.notes ?? null,
  });

  if (error) {
    if (error.message.includes("unique") || error.code === "23505") {
      sendError(res, "duplicate_report", "You have already reported this event"); return;
    }
    req.log.error({ err: error }, "report event"); sendError(res, "db_error", error.message); return;
  }

  res.status(201).json({ ok: true, message: "Report submitted" });
});

// ── POST /api/events/:id/report-user/:userId ──────────────────────────────────

router.post("/events/:id/report-user/:userId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (userId.toLowerCase() === user.id) { sendError(res, "invalid_payload", "Cannot report yourself"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  const parsed = z.object({
    reason: z.string().min(5).max(500),
    notes:  z.string().max(1000).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const { error } = await sc.from("event_reports").insert({
    event_id:       id,
    reporter_id:    user.id,
    report_type:    "user",
    target_user_id: userId,
    reason:         parsed.data.reason,
    notes:          parsed.data.notes ?? null,
  });

  if (error) {
    if (error.message.includes("unique") || error.code === "23505") {
      sendError(res, "duplicate_report", "You have already reported this user in this event"); return;
    }
    req.log.error({ err: error }, "report user in event"); sendError(res, "db_error", error.message); return;
  }

  res.status(201).json({ ok: true, message: "Report submitted" });
});

// ── POST /api/events/:id/block-user/:userId ───────────────────────────────────

router.post("/events/:id/block-user/:userId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, userId } = req.params;
  if (!isUuid(id) || !isUuid(userId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host/moderator can block users from events"); return;
  }

  // Ban from event (set role to banned)
  const { error: banErrBu } = await sc.from("event_roles").upsert(
    { event_id: id, user_id: userId, role: "banned" },
    { onConflict: "event_id,user_id" },
  ); if (banErrBu) { req.log?.error({ err: banErrBu, eventId: id }, "block-user: ban write failed"); sendError(res, "db_error", banErrBu.message); return; }  // census-trust §30.7: was unchecked — answered ok over a ban that was not written
  // Remove RSVP and waitlist
  const { data: banSeat, error: banSeatError } = await sc.from("event_rsvps").delete().eq("event_id", id).eq("user_id", userId).select("status");
  const { error: wlDelErrBu } = await sc.from("event_waitlist").delete().eq("event_id", id).eq("user_id", userId); if (wlDelErrBu) req.log?.error({ err: wlDelErrBu, eventId: id, userId }, "block-user: waitlist row could not be removed");  // census-trust §30.7

  await syncEventState(sc, id);
  const going = await getGoingCount(sc, id);
  const { data: wlAfter, error: wlAfterErr } = await sc.from("event_waitlist").select("user_id").eq("event_id", id); if (wlAfterErr) req.log?.warn({ err: wlAfterErr, eventId: id }, "block-user: queue recount unreadable — waitlist_count left as it was");
  await sc.from("events").update({ going_count: going ?? undefined, waitlist_count: wlAfterErr ? undefined : ((wlAfter as any[]) ?? []).length }).eq("id", id);
  await syncAttendee(sc, id, userId, null);

  await recordPlaceChange(req, sc, id, user.id, "user_blocked", { targetUserId: userId.toLowerCase(), previousStatus: endedAnswer(banSeat) });

  if (banSeatError) { sendBanSeatUnremoved(res); return; }
  if (wlDelErrBu) { sendBanWaitlistUnremoved(res); return; } res.json({ ok: true });  // census-trust §30.7: not "ok" over a failed delete
});

// ── GET /api/events/:id/activity ──────────────────────────────────────────────

router.get("/events/:id/activity", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await canManageAttendance(sc, id, user.id, null)) {
    sendError(res, "forbidden", "Only host/moderator can view activity log"); return;
  }

  const page   = Math.max(1, parseInt((req.query.page as string) ?? "1"));
  const limit  = Math.min(100, Math.max(1, parseInt((req.query.limit as string) ?? "50")));
  const offset = (page - 1) * limit;

  const { data: activity, error } = await sc.from("event_activity_log").select("*")
    .eq("event_id", id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { req.log.error({ err: error }, "get event activity"); sendError(res, "db_error", error.message); return; }

  res.json({ activity: activity ?? [], page, limit });
});

// ── GET /api/events/:id/safety-summary ────────────────────────────────────────

router.get("/events/:id/safety-summary", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") {
    sendError(res, "forbidden", "Only the host can view the safety summary"); return;
  }

  const [reportRes, noShowRes, blockedRes] = await Promise.all([
    sc.from("event_reports").select("id, report_type, reason, status, created_at").eq("event_id", id),
    sc.from("event_attendee_states").select("user_id, no_show_at").eq("event_id", id).not("no_show_at", "is", null),
    sc.from("event_roles").select("user_id").eq("event_id", id).eq("role", "banned"),
  ]);

  res.json({
    eventId:      id,
    reports:      (reportRes as any).error ? null : (reportRes as any).data ?? [],  // census-trust §30.9: an unread list is null + named in failedSources, never []
    noShows:      (noShowRes as any).error ? null : (noShowRes as any).data ?? [],
    blockedUsers: (blockedRes as any).error ? null : ((blockedRes as any).data ?? []).map((r: any) => r.user_id),
    generatedAt:  new Date().toISOString(), ...safetySummaryFailedSources(req, id, { reports: reportRes, noShows: noShowRes, blockedUsers: blockedRes }),
  });
});

// ── GET /api/events/:id/reminders ─────────────────────────────────────────────

router.get("/events/:id/reminders", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: reminders, error } = await sc.from("event_reminders").select("*")
    .eq("event_id", id).eq("user_id", user.id)
    .order("remind_at", { ascending: true });

  if (error) { req.log.error({ err: error }, "get reminders"); sendError(res, "db_error", error.message); return; }

  res.json({ reminders: reminders ?? [] });
});

// ── POST /api/events/:id/reminders ────────────────────────────────────────────

router.post("/events/:id/reminders", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, state, host_id, visibility, circle_id, trip_id, age_min, age_max, verified_only, trust_score_min").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || ["cancelled","archived"].includes((ev as any).state) || !await canUseEvent(sc, ev, user.id)) {
    sendError(res, "not_found", "Event not found"); return;
  }

  const parsed = z.object({
    remindAt: z.string().datetime(),
    note:     z.string().max(200).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  if (new Date(parsed.data.remindAt) <= new Date()) {
    sendError(res, "invalid_payload", "remindAt must be in the future"); return;
  }

  const { data: reminder, error } = await sc.from("event_reminders").insert({
    event_id:  id,
    user_id:   user.id,
    remind_at: parsed.data.remindAt,
    note:      parsed.data.note ?? null,
  }).select("*").single();

  if (error) {
    if (error.message.includes("unique") || error.code === "23505") { const { data: there, error: unread } = await sc.from("event_reminders").select("*").eq("event_id", id).eq("user_id", user.id).eq("remind_at", parsed.data.remindAt).maybeSingle(); if (unread) throw new EventAccessUnavailableError("event_reminders", unread); if (there && ((there as any).note ?? null) === (parsed.data.note ?? null)) { res.status(201).json(there); return; } // the same tap again
      sendError(res, "invalid_payload", "A reminder already exists at this time for this event"); return;
    }
    req.log.error({ err: error }, "create reminder"); sendError(res, "db_error", error.message); return;
  }

  res.status(201).json(reminder);
});

// ── PATCH /api/events/:id/reminders/:reminderId ───────────────────────────────

router.patch("/events/:id/reminders/:reminderId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, reminderId } = req.params;
  if (!isUuid(id) || !isUuid(reminderId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing, error: existingErr } = await sc.from("event_reminders").select("user_id")
    .eq("id", reminderId).eq("event_id", id).maybeSingle(); if (existingErr) throw new EventAccessUnavailableError("event_reminders", existingErr); // wave 5 (event reads): was 404
  if (!existing) { sendError(res, "not_found", "Reminder not found"); return; }
  if ((existing as any).user_id !== user.id) { sendError(res, "forbidden", "Not your reminder"); return; }

  const parsed = z.object({
    remindAt: z.string().datetime().optional(),
    note:     z.string().max(200).nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body"); return; }

  const patch: Record<string, any> = {};
  if (parsed.data.remindAt !== undefined) {
    if (new Date(parsed.data.remindAt) <= new Date()) {
      sendError(res, "invalid_payload", "remindAt must be in the future"); return;
    }
    patch.remind_at = parsed.data.remindAt;
  }
  if (parsed.data.note !== undefined) patch.note = parsed.data.note;

  const { data: updated, error } = await sc.from("event_reminders")
    .update(patch).eq("id", reminderId).select("*").single();

  if (error) { req.log.error({ err: error }, "update reminder"); sendError(res, "db_error", error.message); return; }

  res.json(updated);
});

// ── DELETE /api/events/:id/reminders/:reminderId ──────────────────────────────

router.delete("/events/:id/reminders/:reminderId", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id, reminderId } = req.params;
  if (!isUuid(id) || !isUuid(reminderId)) { sendError(res, "invalid_payload", "Invalid ids"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: existing, error: existingErr } = await sc.from("event_reminders").select("user_id")
    .eq("id", reminderId).eq("event_id", id).maybeSingle(); if (existingErr) throw new EventAccessUnavailableError("event_reminders", existingErr); // wave 5 (event reads): was 404
  if (!existing) { sendError(res, "not_found", "Reminder not found"); return; }
  if ((existing as any).user_id !== user.id) { sendError(res, "forbidden", "Not your reminder"); return; }

  { const { error: refused } = await sc.from("event_reminders").delete().eq("id", reminderId); if (refused) { sendError(res, "db_error", refused.message); return; } }
  res.json({ ok: true });
});

// ── POST /api/events/:id/add-to-trip ─────────────────────────────────────────
// Adds the event to the caller's trip itinerary as a plan item.
// Body: { tripId }

router.post("/events/:id/add-to-trip", async (req, res) => {
  const actionAt=new Date().toISOString();
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const parsed = z.object({ tripId: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "tripId is required"); return; }
  const { tripId } = parsed.data;

  const context = menuWriteContext(req, res);
  if (!context) return;
  const { batch, device } = context;

  // Fetch the full event row so canViewEvent has all visibility/circle/trip fields
  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  // Enforce event visibility — caller must be permitted to see this event
  if (!await canUseEvent(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; }

  if (["cancelled", "archived"].includes((ev as any).state)) {
    sendError(res, "forbidden", "Cannot add a cancelled or archived event to a trip"); return;
  }

  // Verify user is on the trip in a role that writes its plan (tripPolicy.ts CONTRIBUTING_ROLES)
  const membership = await requireTripMember(sc, tripId, user.id);
  if (!membership || !["owner", "co_host", "member"].includes(membership.role)) {
    sendError(res, "forbidden", "You must be an accepted trip member to add events"); return;
  } if (await refuseTripActionIfRestricted(res, sc, tripId, user.id, "change_shared_plan")) return; // census-trips §85 (lead ruling D-24/D-24a): adding to a group trip's plan is hosting it

  // Guard against duplicate: same source already in this trip.
  // This is the ONLY thing standing between a retry and a second itinerary
  // entry on the legacy (kernel-off) path, whose INSERT below is unconditional
  // and carries no idempotency key. An unreadable trip_plan_items resolves as
  // `{ data: null }` — identical to "not in the plan" — so treating the failure
  // as "not present" adds the event to the trip twice. Refuse instead: the add
  // is retryable and the duplicate is not undoable from this route.
  // Lead ruling D-65 (census-trips §87.3): only an item this caller may see is "already added" — another member's
  // PRIVATE item for this event is theirs alone (its id included), so the caller's own item is added instead.
  const { item: existingItem, error: existingItemErr } = await findVisibleSourcedPlanItem(sc, tripId, user.id, "event", id);
  if (existingItemErr) {
    req.log.error({ err: existingItemErr, tripId, eventId: id }, "add-to-trip: duplicate check unavailable");
    sendError(res, "degraded_unavailable", "We could not check whether this event is already in the trip. Please try again shortly.");
    return;
  }
  if (existingItem) {
    res.json({ planItemId: (existingItem as any).id, tripId, alreadyAdded: true }); return;
  }

  const e = ev as any;

  // Adding a plan item IS a change to the trip aggregate, so it goes through the
  // Trip Kernel as ADD_PLAN when the kernel is available. The kernel is what
  // bumps `trips.version`, emits `trip.plan_added` into `trip_events`, publishes
  // to `trip_outbox` (which the Map projection drains) and writes the receipt.
  // A direct INSERT does none of that: the row appears, the aggregate version
  // does not move, and every downstream consumer keeps serving a stale trip
  // while looking perfectly healthy.
  //
  // actorRole is "user" and the actor is the caller — this is the traveller
  // adding an event to their own trip, not an administrative act. The kernel
  // re-checks crew membership itself (TRIP_AUTH_NOT_CREW); the route's own
  // membership check above stays because it produces a better message and
  // short-circuits before the event lookup, but the KERNEL is the authority.
  //
  // expectedTripVersion is null deliberately. The client here is pressing "add
  // this event to my trip" from the event screen; it holds no trip version, so
  // an If-Match would mean "abandon the add if any crew member touched the trip
  // since this screen loaded" — which would fail constantly on an active trip
  // and is not what the gesture means.
  //
  // The idempotency key is random. One derived from (trip, event) replayed the
  // receipt of an item that was taken out of the plan since, and belonged to the
  // first member alone. A double tap that passes the `existingItem` check above
  // meets the unique index of the plan, and gets the item that won (`twin`).
  const kernel = await tripKernelClient(sc);
  let it: any; const twin = async (code?: string) => { const item = await addedMeanwhile(sc, code, tripId, user.id, "event", id); if (item) res.json({ planItemId: item.id, tripId, alreadyAdded: true }); return !!item; };
  const evidence=batch && device ? {response:batch,device,actionAt} : undefined;
  if (kernel) {
    const r = await executeTripCommand(kernel, {
      commandId: randomUUID(),
      tripId,
      actorUserId: user.id,
      actorRole: "user",
      expectedTripVersion: null,
      idempotencyKey: randomUUID(),
      type: "ADD_PLAN",
      payload: {
        title:         e.title ?? "Event",
        category:      "activity",
        status:        "tentative",
        source_type:   "event",
        source_id:     id,
        starts_at:     e.starts_at ?? null,
        ends_at:       e.ends_at ?? null,
        location_name: e.location_name ?? null,
        lat:           e.location_lat ?? null,
        lng:           e.location_lng ?? null,
        sort_order:    0,
      },
    }, evidence);
    if (!r.ok) { if (await twin(r.code)) return;
      // A refusal is LOUDER than the legacy insert, not weaker: the legacy path
      // would have written the row and left the aggregate behind.
      if (r.reason === "TRIP_AUTH_NOT_CREW") {
        sendError(res, "forbidden", "You must be an accepted trip member to add events");
        return;
      }
      if (r.reason === "TRIP_EVENT_LIST_STALE") { sendError(res, "conflict", EVENT_LIST_STALE); return; } req.log.warn({ reason: r.reason, detail: r.detail, tripId, eventId: id }, "ADD_PLAN refused");
      if (r.reason === "TRIP_TEMPORAL_CONFLICT") { sendError(res, "conflict", "Something in this trip is already fixed at that time."); return; } sendError(res, "db_error", `Could not add this event to the trip (${r.reason})`); // 2795: a confirmed plan is in the way; whose it is is not said
      return;
    }
    res.setHeader(TRIP_VERSION_RESPONSE_HEADER, String(r.version));
    it = r.result;
  } else {
    // The flag-off twin of ADD_PLAN above. Byte-for-byte
    // the previous behaviour, so turning the flag off restores it exactly.
    const row = {
      creator_id:    user.id,
      trip_id:       tripId,
      title:         e.title ?? "Event",
      category:      "activity",
      status:        "tentative",
      source_type:   "event",
      source_id:     id,
      starts_at:     e.starts_at ?? null,
      ends_at:       e.ends_at ?? null,
      location_name: e.location_name ?? null,
      lat:           e.location_lat ?? null,
      lng:           e.location_lng ?? null,
      sort_order:    0,
    };
    if (evidence) {
      const {data,error}=await sc.rpc('event_menu_legacy_add',{v:user.id,d:device,b:batch,action_at:actionAt,p_item:row});
      if (error?.code==='42501') {sendError(res,'conflict',EVENT_LIST_STALE);return;}
      if (error) {if (await twin(error.code)) return; sendError(res,'db_error',error.message);return;}
      it=data;
    } else {
      // trip-kernel:legacy-path — entered only when tripKernelClient returned null.
      const {data,error}=await sc.from("trip_plan_items").insert(row).select("id, title, category, status, source_type, source_id, starts_at, ends_at, location_name, lat, lng").single();
      if (error) {if (await twin(error.code)) return; sendError(res,'db_error',error.message);return;}
      it=data;
    }
  }
  res.status(201).json({
    planItemId: it.id,
    tripId,
    itineraryItem: {
      id:           it.id,
      title:        it.title,
      category:     it.category,
      status:       it.status,
      sourceType:   it.source_type,
      sourceId:     it.source_id,
      startsAt:     it.starts_at,
      endsAt:       it.ends_at,
      locationName: it.location_name,
      lat:          it.lat,
      lng:          it.lng,
    },
  });
});

// ── POST /api/events/:id/link-circle ──────────────────────────────────────────
// Links the event to a travel circle.
// Body: { circleId, setCircleVisibility?: boolean }

router.post("/events/:id/link-circle", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const parsed = z.object({
    circleId:            z.string().uuid(),
    setCircleVisibility: z.boolean().optional().default(false),
  }).safeParse(req.body);
  if (!parsed.success) { sendError(res, "invalid_payload", "circleId is required"); return; }
  const { circleId: sentCircleId, setCircleVisibility } = parsed.data;

  // Only the event host can link to a circle
  const role = await getEventRole(sc, id, user.id);
  if (role !== "host") {
    sendError(res, "forbidden", "Only the event host can link to a circle"); return;
  }

  // Caller must be a circle member
  const refused = await audienceRefusal(sc, setCircleVisibility ? "circle" : null); if (refused) { sendError(res, "invalid_payload", refused); return; } const circle = await circleForEvent(sc, user.id, sentCircleId);
  if (!circle.ok) {
    sendError(res, "forbidden", "You must be a circle member to link this event"); return;
  }
  const { circleId } = circle; // the owner's id
  const patch: Record<string, any> = { circle_id: circleId, updated_at: new Date().toISOString() };
  if (setCircleVisibility) patch.visibility = "circle";
  let lcGuard: HostVisibilityGuard | null = null; if (setCircleVisibility) { const { data: lcEv, error: lcErr } = await sc.from("events").select("visibility, updated_at").eq("id", id).maybeSingle(); if (lcErr) { sendError(res, "degraded_unavailable", "The event could not be read right now, so nothing was changed. Please try again."); return; } if (!lcEv) { sendError(res, "not_found", "Event not found"); return; } if ((lcEv as any).visibility !== "circle") { const held = await refuseHostWriteUnderModeration(sc, id, { visibility: true, stateFrom: null }); if (!held.ok) { sendError(res, held.code, held.message); return; } lcGuard = { from: (lcEv as any).visibility, updatedAt: (lcEv as any).updated_at }; } } // the moderation hold, as PATCH (wave 5)
  const { data: linked, error: patchErr } = await guardHostVisibilityWrite(sc.from("events").update(patch).eq("id", id), lcGuard).select("id");
  if (patchErr) { sendError(res, "db_error", patchErr.message); return; } if (lcGuard && (!Array.isArray(linked) || linked.length === 0)) { sendError(res, "conflict", "The event changed while this request was in flight (it may have been moderated) — reload and try again"); return; }
  if (lcGuard) { const rec = await recordHostVisibilityChange(sc, { eventId: id, actorId: user.id, from: lcGuard.from, to: "circle", via: "link-circle" }); if (rec.error) req.log.error({ err: rec.error, eventId: id }, "host visibility change: its record (visibility_changed) could not be written — the change stands unrecorded"); }
  await logEventActivity(sc, id, user.id, "circle_linked", { circleId });

  res.json({ ok: true, circleId });
});

// ── POST /api/events/:id/telegraph-thread ─────────────────────────────────────
// Ensures an event group-chat thread exists, syncs Going attendees into it, and
// posts a pinned context card (title, date, city, visibility badge).
// Idempotent — safe to call multiple times.

router.post("/events/:id/telegraph-thread", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  if (!await isHostOrCoHost(sc, id, user.id)) {
    sendError(res, "forbidden", "Only host or co-host can manage the event chat"); return;
  }

  const { data: ev, error: evErr } = await sc.from("events")
    .select("title, state, host_id, chat_enabled, chat_thread_id, starts_at, city, visibility")
    .eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev) { sendError(res, "not_found", "Event not found"); return; }

  if (!(ev as any).chat_enabled) {
    sendError(res, "forbidden", "Chat is not enabled for this event"); return;
  }

  // Ensure thread exists (idempotent)
  const threadId = await createEventChatThread(sc, id, (ev as any).title ?? "Event Chat", user.id);
  if (!threadId) { sendError(res, "db_error", "Failed to create event chat thread", { exposeDetail: true }); return; }

  // Sync all current Going attendees into the thread, skipping blocked users (fire-and-forget)
  void (async () => {
    try {
      const { data: goingRsvps, error: goingErr } = await sc.from("event_rsvps").select("user_id")
        .eq("event_id", id).eq("status", "going"); if (goingErr) { req.log?.warn({ err: goingErr, eventId: id, threadId }, "event chat attendee sync: going RSVPs unreadable — nobody synced"); return; }
      for (const r of (goingRsvps as any[]) ?? []) {
        const uid = (r as any).user_id as string;
        // Skip attendees who are blocking or blocked by the host
        if (await isBlocked(sc, (ev as any).host_id ?? user.id, uid)) continue;
        if (await addUserToChatThread(sc, threadId, uid)) await leaveEventChat(sc, id, uid);
      }
    } catch (err) {
      // Best-effort sync, but a silent failure leaves Going attendees out of the
      // event chat — log it (re-synced on the next open).
      req.log?.warn({ err, eventId: id, threadId }, "event chat attendee sync failed");
    }
  })();

  // Post a pinned context card if this thread was freshly created
  void (async () => {
    try {
      // "Has the pinned card already been posted?" is what makes this route
      // idempotent. An unreadable `messages` resolves as `{ data: null }`, the
      // same shape as "no card yet", so every re-open of the thread while the
      // table is unhealthy pins ANOTHER copy of the card into the event chat.
      // Skip on an unreadable check; the next open re-posts it if it is genuinely missing.
      const { data: existing, error: existingErr } = await sc.from("messages").select("id")
        .eq("thread_id", threadId).eq("msg_type", "system").eq("subtype", "event_context_card").limit(1).maybeSingle();
      if (existingErr) {
        req.log?.warn({ err: existingErr, eventId: id, threadId }, "event context card: existing-card check unavailable; not posting");
        return;
      }
      if (!existing) {
        const e = ev as any;
        const lines = [
          `📍 **${e.title ?? "Event"}**`,
          e.starts_at ? `🗓 ${new Date(e.starts_at).toUTCString()}` : null,
          e.city ? `🏙 ${e.city}` : null,
          `🔒 ${e.visibility ?? "public"}`,
        ].filter(Boolean).join("\n");
        // Card payload lives inside body as JSON (same pattern as other system cards);
        // messages has no metadata column and sender_id is NOT NULL.
        const cardBody = JSON.stringify({
          type: "event_context_card",
          eventId: id,
          title: e.title ?? "Event",
          startsAt: e.starts_at ?? null,
          city: e.city ?? null,
          visibility: e.visibility ?? "public",
          text: lines,
        });
        const { error: cardErr } = await sc.from("messages").insert({
          thread_id: threadId,
          sender_id: e.host_id ?? user.id,
          body: cardBody,
          msg_type: "system",
          subtype: "event_context_card",
        });
        if (cardErr) {
          req.log?.warn({ err: cardErr, eventId: id, threadId }, "event context card insert failed");
        }
      }
    } catch (err) {
      // resolves-not-throws-ok: cosmetic system card — best-effort, logged.
      req.log?.warn({ err, eventId: id, threadId }, "event context card post failed");
    }
  })();

  await logEventActivity(sc, id, user.id, "telegraph_thread_ensured", { threadId });

  res.json({ threadId });
});

// ── GET /api/events/:id/agenda-items ─────────────────────────────────────────

router.get("/events/:id/agenda-items", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, host_id, state, visibility, circle_id, trip_id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; }

  // Allow host/co-host and going/maybe RSVP'd attendees; 403 for outsiders
  const isStaff = await isHostOrCoHost(sc, id, user.id);
  if (!isStaff) {
    const { data: rsvp, error: rsvpErr } = await sc
      .from("event_rsvps")
      .select("status")
      .eq("event_id", id)
      .eq("user_id", user.id)
      .in("status", ["going", "maybe"])
      .maybeSingle(); if (rsvpErr) throw new EventAccessUnavailableError("event_rsvps", rsvpErr); // wave 5 (event reads): was 403
    if (!rsvp) {
      sendError(res, "forbidden", "Must be a host or going/maybe attendee to view agenda items");
      return;
    }
  }

  const { data: items, error } = await sc
    .from("event_agenda_items")
    .select("*")
    .eq("event_id", id)
    .order("created_at", { ascending: true });

  if (error) {
    req.log.error({ err: error }, "list event agenda items");
    sendError(res, "db_error", error.message);
    return;
  }

  res.json({ items: items ?? [] });
});

// ── POST /api/events/:id/agenda-items ────────────────────────────────────────

router.post("/events/:id/agenda-items", async (req, res) => {
  const ctx = await requireUser(req, res);
  if (!ctx) return;
  const { user } = ctx;

  const { id } = req.params;
  if (!isUuid(id)) { sendError(res, "invalid_payload", "Invalid event id"); return; }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  const { data: ev, error: evErr } = await sc.from("events").select("id, host_id, state, visibility, circle_id, trip_id").eq("id", id).maybeSingle(); if (evErr) throw new EventAccessUnavailableError("events", evErr); // wave 5 (event reads): was 404
  if (!ev || !await opensForReader(sc, ev, user.id)) { sendError(res, "not_found", "Event not found"); return; }

  // Allow hosts/co-hosts and going/maybe attendees to add agenda items
  const isStaff = await isHostOrCoHost(sc, id, user.id);
  if (!isStaff) {
    const { data: rsvp, error: rsvpErr } = await sc
      .from("event_rsvps")
      .select("status")
      .eq("event_id", id)
      .eq("user_id", user.id)
      .in("status", ["going", "maybe"])
      .maybeSingle(); if (rsvpErr) throw new EventAccessUnavailableError("event_rsvps", rsvpErr); // wave 5 (event reads): was 403
    if (!rsvp) {
      sendError(res, "forbidden", "Must be a host or going/maybe attendee to add agenda items");
      return;
    }
  }

  const parsed = z.object({
    title:        z.string().min(1).max(200),
    locationName: z.string().max(300).optional(),
    locationLat:  z.number().optional(),
    locationLng:  z.number().optional(),
    placeId:      z.string().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
    return;
  }

  const onceAs = secretOnceId("agenda", id.toLowerCase(), user.id, JSON.stringify(parsed.data)); const { data: item, error } = await sc.from("event_agenda_items").insert({ // the same thing again from the same person is the row that is there
    ...(onceAs ? { id: onceAs } : {}), event_id: id,
    added_by:      user.id,
    title:         parsed.data.title,
    location_name: parsed.data.locationName ?? null,
    location_lat:  parsed.data.locationLat ?? null,
    location_lng:  parsed.data.locationLng ?? null,
    place_id:      parsed.data.placeId ?? null,
  }).select("*").single();

  if (onceAs && error?.code === "23505") { const { data: there, error: unread } = await sc.from("event_agenda_items").select("*").eq("id", onceAs).maybeSingle(); if (unread) throw new EventAccessUnavailableError("event_agenda_items", unread); if (there) { res.status(201).json(there); return; } } if (error) {
    req.log.error({ err: error }, "create event agenda item");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(201).json(item);
});

// ── private helpers ───────────────────────────────────────────────────────────

/**
 * sendEventNotification — centralized push-notification helper for all 19 event
 * notification types. Fetches expo_push_tokens for the given recipient user IDs
 * and delivers the notification using the existing push infrastructure.
 *
 * Notification types: event_invite_received, event_join_request_received,
 * event_join_request_approved, event_join_request_declined, event_rsvp_accepted,
 * event_waitlist_change, event_updated, event_cancelled, event_postponed,
 * event_announcement, event_friend_joined, event_starting_soon, event_reminder,
 * event_attendee_removed, event_review_prompt, event_host_no_show,
 * event_attendee_no_show, event_completed, event_featured.
 */
async function sendEventNotification(
  sc: any,
  eventId: string,
  recipientUserIds: string[],
  notificationType: string,
  payload: { title: string; body: string; data?: Record<string, unknown> },
): Promise<void> {
  if (!recipientUserIds.length) return;
  try {
    const { data: profiles, error: profilesErr } = await sc
      .from("profiles")
      .select("id, expo_push_token")
      .in("id", recipientUserIds)
      .not("expo_push_token", "is", null); if (profilesErr) { logger.warn({ err: profilesErr, eventId, notificationType }, "event notification: push tokens unreadable — not sent"); return; }
    const recipients = ((profiles as any[]) ?? [])
      .map((p: any) => ({ userId: p.id as string, tokens: [p.expo_push_token as string] }))
      .filter((r: any) => r.tokens[0]);
    if (!recipients.length) return;
    await sendPushWithRetry(sc, recipients, {
      ...payload,
      data: { eventId, type: notificationType, ...payload.data },
    });
  } catch { /* non-fatal */ }
}

async function addUserToChatThread(sc: any, threadId: string, userId: string): Promise<boolean> {
  try {
    const { error } = await sc.from("message_thread_members").upsert(
      { thread_id: threadId, user_id: userId },
      { onConflict: "thread_id,user_id", ignoreDuplicates: true },
    );
    if (error) console.warn("addUserToChatThread upsert failed (non-fatal):", errorText(error)); return !error;
  } catch (err) {
    console.warn("addUserToChatThread threw (non-fatal):", errorText(err)); return false;
  }
}

async function removeUserFromChatThread(sc: any, threadId: string, userId: string): Promise<void> {
  try {
    const { error } = await sc.from("message_thread_members").delete().eq("thread_id", threadId).eq("user_id", userId);
    if (error) console.warn("removeUserFromChatThread delete failed (non-fatal):", errorText(error));
  } catch (err) {
    console.warn("removeUserFromChatThread threw (non-fatal):", errorText(err));
  }
}

export default router;

// ── Testing-mode wiring helpers (WP-05, lane tm-events) ───────────────────────
// Appended at the foot so every census-cited line above keeps its number.

/** Check-in opens this long before `starts_at`. */
export const EVENT_CHECKIN_OPENS_BEFORE_START_MS = 60 * 60_000;
/** …and stays open this long after `ends_at`. */
export const EVENT_CHECKIN_GRACE_AFTER_END_MS = 2 * 60 * 60_000;
/** With no `ends_at`, the event is taken to last this long for check-in. */
export const EVENT_CHECKIN_ASSUMED_DURATION_MS = 6 * 60 * 60_000;
const EVENT_CHECKIN_STATES = new Set(["open", "full", "waitlist", "started"]);

/**
 * The self check-in rule, pure. Returns null when a Going attendee may check
 * in at `nowMs`, otherwise the reason they may not.
 *
 * Check-in is a self-report — no GPS proof is asked for (decision TM-EV-01 in
 * docs/ops/testing-mode-flows.md): the trust-bearing signal is the host's
 * confirmation (POST /attendance/:userId), which the host makes in person.
 * What this rule does stop is a check-in days before the event, or into one
 * that was cancelled, archived, left in draft or already completed — each of
 * which the route used to accept and then feed to POST /complete as
 * "attended".
 */
export function eventCheckInRefusal(
  ev: { state?: string | null; starts_at?: string | null; ends_at?: string | null },
  nowMs: number,
): string | null {
  if (!EVENT_CHECKIN_STATES.has(String(ev.state ?? ""))) return "Check-in is closed for this event";
  const startMs = ev.starts_at ? Date.parse(ev.starts_at) : NaN;
  if (Number.isNaN(startMs)) return "This event has no start time yet";
  if (nowMs < startMs - EVENT_CHECKIN_OPENS_BEFORE_START_MS) return "Check-in opens 1 hour before the event starts";
  const endParsed = ev.ends_at ? Date.parse(ev.ends_at) : NaN;
  const endMs = Number.isNaN(endParsed) ? startMs + EVENT_CHECKIN_ASSUMED_DURATION_MS : endParsed;
  if (nowMs > endMs + EVENT_CHECKIN_GRACE_AFTER_END_MS) return "Check-in has closed for this event";
  return null;
}

async function checkInGateFor(
  sc: NonNullable<ReturnType<typeof getServiceClient>>,
  eventId: string,
  viewer: string,
): Promise<{ code: ApiErrorCode; message: string } | null> {
  const { data: ev, error } = await sc.from("events")
    .select("id,host_id,state,starts_at,ends_at,visibility,circle_id,trip_id,age_min,age_max,verified_only,trust_score_min")
    .eq("id", eventId).maybeSingle();
  if (error) return { code: "degraded_unavailable", message: "We could not check this event's time. Please try again." };
  if (!ev) return { code: "not_found", message: "Event not found" };
  const refusal = eventCheckInRefusal(ev, Date.now());
  if (refusal) return { code: "conflict", message: refusal };
  if (!await canUseEvent(sc, ev, viewer)) // also without a host: it stays for those who go to it
    return { code: "not_found", message: "Event not found or access denied" };
  return null;
}

/** True only on a readable Going RSVP — an unreadable one is not a grant. */
async function isGoingAttendee(sc: any, eventId: string, userId: string): Promise<boolean> {
  const { data, error } = await sc.from("event_rsvps").select("status").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("event_rsvps", error); return (data as any)?.status === "going"; // wave 5 (event reads): an unread RSVP was "not going" (403)
}

/** The caller's existing memory of this event, so a second save does not duplicate it. */
async function existingEventMemory(
  sc: any,
  eventId: string,
  userId: string,
): Promise<{ id: string | null; unreadable: boolean }> {
  const { data, error } = await sc.from("passport_memories").select("id")
    .eq("user_id", userId).eq("source_type", "event").eq("source_id", eventId).limit(1);
  if (error) return { id: null, unreadable: true };
  const row = Array.isArray(data) ? data[0] : data;
  return { id: (row as any)?.id ?? null, unreadable: false };
}

async function publicIdentityMap(sc: any, userIds: string[], viewerId: string): Promise<Record<string, any>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return {};
  const { data: profiles, error: profilesErr } = await sc.from("profiles").select("id, handle, name, avatar_url").in("id", ids); if (profilesErr) logger.warn({ err: profilesErr, users: ids.length }, "event identities: profiles unreadable — names and avatars left blank");
  const allowed = await nameVisibilitySet(sc, ids), across = await identityWithheldAcrossBlocks(sc, viewerId, ids);
  const out: Record<string, any> = {};
  for (const p of (profiles as any[]) ?? []) { if (across.withhold(p.id)) continue;
    const safe = sanitizeIdentity(p, allowed, viewerId);
    out[p.id as string] = { id: p.id, handle: safe.handle ?? null, displayName: safe.name ?? null, avatarUrl: safe.avatar_url ?? null };
  }
  return out;
}

/** GET /events/:id/cohosts rows, each with the co-host's public identity. */
async function withCohostIdentity(sc: any, rows: any[], viewerId: string): Promise<any[]> {
  const map = await publicIdentityMap(sc, rows.map((r) => r.user_id as string), viewerId);
  return rows.map((r) => ({
    ...r,
    handle: map[r.user_id]?.handle ?? null,
    displayName: map[r.user_id]?.displayName ?? null,
    avatarUrl: map[r.user_id]?.avatarUrl ?? null,
  }));
}

/** GET /events/:id/comments rows, each with `author` (public identity or null). */
async function withAuthorIdentity(sc: any, rows: any[], viewerId: string): Promise<any[]> {
  const map = await publicIdentityMap(sc, rows.map((r) => r.author_id as string), viewerId);
  return rows.map((r) => ({ ...r, author: map[r.author_id] ?? null }));
}

/**
 * census-trust §30 — do the viewer gates (verified / trust / age) run?
 *
 * `events_trust_gates_enabled` was read through `isFlagEnabled`, which answers
 * `false` for an off flag, an absent row AND a read that failed. For a
 * capability flag that is the closed answer; for THIS flag it is the open one:
 * `false` means "skip the gates", so a failed flag read listed 18+ events to
 * verified minors, seated them on waitlists and let them RSVP.
 *
 * Read three-state instead. `on` runs the gates, `off` and `absent` skip them
 * exactly as before (healthy answers unchanged), and `unreadable` RUNS them:
 * the gates themselves fail closed on their own unread inputs, so running them
 * over an unknown flag can only refuse more, never admit more.
 */
async function eventTrustGatesRun(sc: any): Promise<boolean> {
  const state = await readFlagState(sc, "events_trust_gates_enabled");
  return state === "on" || state === "unreadable";
}

// ── census-trust §30.6–§30.9 — waitlist seating, ban deletes, capacity ─────────

/** How many queued users a promoter looks at past an ineligible head before it gives up. */
export const WAITLIST_PROMOTE_SCAN = 25;

/**
 * census-trust §30.6 — which of `queued` (in queue order) may be offered a seat.
 *
 * A waitlisted user was offered, and could accept, a seat without passing the
 * gate every other way in runs (`checkEventEligibility`: block, ban, verified,
 * trust, age). A user who was eligible when they queued may not be now — banned
 * since, blocked by the host, an age signal since verified — so the gate runs
 * at the moment of the offer as well as at accept.
 *
 * An INELIGIBLE user is skipped, and their row is left alone: a refusal can come
 * from a fail-closed block read, and deleting a row over an outage would drop an
 * innocent user from the queue for good. An UNREADABLE verdict stops the scan
 * (`unavailable: true`) — nobody behind them is offered their place, since that
 * would jump the queue over a user the gate could not judge.
 */
export async function eligibleWaitlisted(
  sc: any, ev: any, queued: string[], want: number,
): Promise<{ ids: string[]; unavailable: boolean; message: string | null }> {
  // Both the sweeper and route promotions pass here before claiming a seat.
  if (!offerEventStands(ev, Date.now())) return { ids: [], unavailable: false, message: null };
  const ids: string[] = [];
  for (const userId of queued) {
    if (ids.length >= want) break;
    const verdict = await checkEventEligibility(sc, ev, userId), inside = verdict.ok ? await mayStillHear(sc, ev.id, userId) : null; if (inside === "unreadable") return { ids, unavailable: true, message: "whether the event may still tell this person could not be read" };
    if (verdict.ok) { if (inside) ids.push(userId); continue; } // whoever left the circle or the trip of the event is passed over
    if (verdict.unavailable) return { ids, unavailable: true, message: verdict.message };
  }
  return { ids, unavailable: false, message: null };
}

type WaitlistPick =
  | { outcome: "eligible"; userId: string }
  | { outcome: "stranded" }
  | { outcome: "unreadable"; message: string };

/** promoteNextWaitlisted's gate: the head of the queue if eligible, else the next eligible user. */
async function pickEligibleWaitlisted(sc: any, eventId: string, head: { user_id: string } | null, req?: any): Promise<WaitlistPick> {
  if (!head) return { outcome: "stranded" };
  const { data: ev, error: evErr } = await sc.from("events").select("*").eq("id", eventId).maybeSingle();
  if (evErr) {
    req?.log?.warn?.({ err: evErr, eventId }, "waitlist promotion: event unreadable — seat not offered");
    return { outcome: "unreadable", message: String(evErr.message ?? evErr) };
  }
  if (!ev) return { outcome: "stranded" };
  const first = await eligibleWaitlisted(sc, ev, [head.user_id], 1);
  if (first.ids.length === 1) return { outcome: "eligible", userId: head.user_id };
  if (first.unavailable) return { outcome: "unreadable", message: first.message ?? "eligibility unavailable" };
  const { data: rest, error: restErr } = await sc
    .from("event_waitlist")
    .select("user_id")
    .eq("event_id", eventId)
    .is("offer_expires_at", null)
    .order("position", { ascending: true })
    .limit(WAITLIST_PROMOTE_SCAN);
  if (restErr) return { outcome: "unreadable", message: String(restErr.message ?? restErr) };
  const queued = ((rest as any[]) ?? []).map((r: any) => r.user_id as string).filter((u: string) => u !== head.user_id);
  const next = await eligibleWaitlisted(sc, ev, queued, 1);
  if (next.ids.length === 1) return { outcome: "eligible", userId: next.ids[0] };
  if (next.unavailable) return { outcome: "unreadable", message: next.message ?? "eligibility unavailable" };
  req?.log?.info?.({ eventId }, "waitlist promotion: no eligible user in the queue window — seat not offered");
  return { outcome: "stranded" };
}

/** An eligibility refusal at waitlist accept: 503 when the gate could not read its inputs, else the gate's own refusal. */
function sendEligibilityRefusal(req: any, res: any, eventId: string, elig: EligibilityFail): void {
  if (elig.unavailable) {
    req.log?.warn?.({ eventId }, "waitlist accept: eligibility unreadable — not seated, offer left in place");
    sendError(res, "degraded_unavailable", "We could not check your place at this event right now. Please try again shortly.");
    return;
  }
  sendError(res, elig.errorCode as any, elig.message);
}

/** census-trust §30.7 — the ban was written but the banned user's waitlist row could not be removed. */
function sendBanWaitlistUnremoved(res: any): void {
  sendError(res, "degraded_unavailable", "The ban was recorded, but their waitlist place could not be removed. Please try again.");
}

/** census-trust §30.8 — the going-count could not be read, so nobody is seated. */
function sendCapacityUnavailable(req: any, res: any, eventId: string, where: string): void {
  req.log?.error?.({ eventId, where }, "event capacity unreadable — nobody seated");
  sendError(res, "degraded_unavailable", "Event capacity could not be checked right now, so no seat was given. Please try again shortly.");
}

/** census-trust §30.9 — `{ failedSources }` naming each safety-summary list that could not be read; `{}` when all were. */
function safetySummaryFailedSources(req: any, eventId: string, reads: Record<string, any>): { failedSources?: string[] } {
  const failed = Object.keys(reads).filter((k) => Boolean(reads[k]?.error));
  if (failed.length === 0) return {};
  req.log?.error?.({ eventId, failed }, "safety summary: lists unreadable — reported as null, not empty");
  return { failedSources: failed };
}

/**
 * REV-020 (docs/architecture/08_Portava_Revenue_Model.md §3.5): the ticket-host
 * allowlist binds an UPDATE as it binds create and publish.
 *
 * `PATCH /events/:id` wrote `price_url` raw, so the ticket link of an event
 * that had passed the check at publish could afterwards be repointed at any
 * host. The caller invokes this BEFORE its state write, so that a refused
 * request changes nothing. Two things are refused:
 *
 *   1. A CHANGE of the link to a value checkTicketUrl refuses (a host off the
 *      allowlist, or any scheme but https), whatever the event's state.
 *      A value equal to the stored one is not a change: the composer sends the
 *      stored link back with every edit, and an event whose link was stored
 *      before this rule existed must still be editable. That link is not
 *      rewritten, and the rule below keeps it from being published.
 *   2. PUBLISHING a draft (draft -> open) whose link, as it will stand once
 *      this request is applied, is refused by checkTicketUrl — the rule
 *      POST /events/:id/publish applies (`ticket_url ?? price_url`). Publish
 *      must not expose a link the allowlist would not have admitted, so the
 *      host is told what to do: remove the link or replace it.
 *
 * What the link WILL be: `priceUrl: null` clears it; `priceType: "free"` with
 * no `priceUrl` clears it too (a free event carries no link — the PATCH writes
 * `price_url = null` for that case); otherwise the body's value, or the stored
 * one. Clearing is always allowed.
 *
 * Same envelope as create: 400 `invalid_payload`, and every message begins
 * "Ticket URL" — the composer recognises a link refusal by that and shows it at
 * the link field (travel-buddy-standalone/src/lib/ticketLink.ts).
 * Returns true when it has answered the request. Appended here, and called
 * from one line, so that no line this file is cited at moves.
 */
function refuseTicketUrlOnUpdate(
  res: Parameters<typeof sendError>[0],
  body: { priceUrl?: string | null | undefined; priceType?: string | null | undefined; state?: string | undefined },
  current: unknown,
): boolean {
  const stored = current as { state?: string; ticket_url?: string | null; price_url?: string | null };
  const storedUrl = stored.price_url ?? null;
  const clears = body.priceUrl === null || (body.priceUrl === undefined && body.priceType === "free");
  const nextUrl = clears ? null : body.priceUrl ?? storedUrl;

  if (!clears && body.priceUrl !== undefined && body.priceUrl !== storedUrl) {
    const changeErr = checkTicketUrl(body.priceUrl);
    if (changeErr) { sendError(res, "invalid_payload", changeErr); return true; }
  }

  const publishesDraft = stored.state === "draft" && body.state === "open";
  if (publishesDraft) {
    const publishErr = checkTicketUrl(stored.ticket_url ?? nextUrl);
    if (publishErr) {
      sendError(res, "invalid_payload", `${publishErr}. Remove the ticket link or replace it with an allowed one, then publish.`);
      return true;
    }
  }
  return false;
}

/** The only scheme a ticket link may carry. `javascript:`, `intent:`, `http:` and the rest are not links to a ticket seller. */
function isHttpsUrl(url: string): boolean {
  try { return new URL(url).protocol === "https:"; } catch { return false; }
}
import { readVerifiedBadges, identityBadgeField } from "../services/identityVerification/verifiedBadges.js"; import { choicesForRecommendations, keepRecommendations, readUntilEnough, recommendedEvent, removesNothing } from "../lib/recommendationChoices.js"; // census-trust TV-2c

/**
 * census-trust (wave 5, 2026-10-17) — GET /api/events/:id/reviews reads its
 * reviewers in a second step, under the reviewer-standing rule routes/reviews.ts
 * applies to every other review list (readReviewerProfiles there).
 *
 * WHY. The event page embedded `profiles!reviewer_id(...)` from event_reviews.
 * That embed resolves (event_reviews_reviewer_id_fkey → profiles), but it
 * applied no standing rule, while the host's merged list (GET
 * /users/:id/reviews) withholds an event review whose reviewer is not active.
 * A deactivated reviewer's review therefore showed on the event page and not in
 * the host's list. Now both read the same batch the same way.
 *
 * THE FIELDS. The embed's three (handle, display_name, avatar_url);
 * `account_status` is read to decide standing and is never returned.
 *
 * STANDING. A review whose reviewer is not `active` (deactivated,
 * pending_deletion, deleted) is withheld, anonymous ones included (the server
 * knows the author). A reviewer with no profile row is standing-unknown and
 * withheld. A NULL status reads as active (lib/http.ts). Withheld rows shorten
 * the page, as on the trip and place lists.
 *
 * FAILURE. `null` when the read fails; the route answers 503
 * `degraded_unavailable`, as reviews.ts does, never reviews with blank reviewers
 * or unread standing.
 */
const EVENT_REVIEWER_PROFILE_COLUMNS = "id, handle, display_name, avatar_url, account_status";

async function readEventReviewerProfiles(
  sc: any,
  rows: ReadonlyArray<{ reviewer_id?: unknown }>,
): Promise<Map<string, { handle: string | null; display_name: string | null; avatar_url: string | null }> | null> {
  const ids = [...new Set(rows.map((r) => r.reviewer_id).filter((v): v is string => typeof v === "string" && v !== ""))];
  if (ids.length === 0) return new Map();
  try {
    const { data, error } = await sc.from("profiles").select(EVENT_REVIEWER_PROFILE_COLUMNS).in("id", ids);
    if (error || !Array.isArray(data)) return null;
    const out = new Map<string, { handle: string | null; display_name: string | null; avatar_url: string | null }>();
    for (const p of data as Array<Record<string, unknown>>) {
      if (typeof p?.id !== "string") continue;
      if ((p.account_status ?? "active") !== "active") continue;
      out.set(p.id, {
        handle: (p.handle as string | null | undefined) ?? null,
        display_name: (p.display_name as string | null | undefined) ?? null,
        avatar_url: (p.avatar_url as string | null | undefined) ?? null,
      });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * census-trust (wave 5, 2026-10-18) — EVENT READS: a failed read is never not-found, not-allowed or a default.
 *
 * supabase-js RESOLVES on a database error, so `const { data: ev } = await …maybeSingle()` followed by
 * `if (!ev) 404` answered "Event not found" for a read that never answered — and the same shape made an
 * unread RSVP "you have no RSVP" (403), an unread friendship "not your friend" (the event silently left
 * the list), an unread queue "nobody waiting" (waitlist_count stamped 0), an unread prior event "this is
 * your first" (a first-event trust bonus). Every read in this file now falls in one of three classes:
 *
 *   (a) an authorization or existence gate — the route refuses: EventAccessUnavailableError, which the
 *       global handler (lib/errorEnvelope.ts) answers 503 `degraded_unavailable`, retryable, logged at
 *       error. Never 404, never 403, never "allowed", and never a write after it.
 *   (b) data the response states as fact (the viewer's RSVP / queue place / saved state, a count, an
 *       attendance state, each list row's event) — refused the same way; a list route's PRIMARY read
 *       answers as that route's sibling reads already do (500 `db_error`).
 *   (c) best-effort side data (names and avatars, ranking signals, push tokens, fire-and-forget fan-out,
 *       the cached-counter refresh) — degrades, is LOGGED, never widens access, never claims success,
 *       and never writes a value derived from the failed read (a recount that could not read leaves the
 *       stored count alone).
 *
 * canViewEvent stays exported unchanged (contentStamps, collections, contentTranslation, trails,
 * telegraph shareables and the media resolver ask it). These routes ask viewableOrThrow: the same answer
 * when readEventViewAccess could read its inputs, a refusal when it could not; and yes to a guest whose event was called off.
 */
async function viewableOrThrow(sc: any, ev: any, userId: string): Promise<boolean> {
  const access = await readEventViewAccess(sc, ev, userId);
  if (access === "unavailable") throw new EventAccessUnavailableError("event view access", "readEventViewAccess could not read its inputs");
  return access === "allowed" || await calledOffForGuest(sc, ev, userId);
}

// ── Wave 5 follow-up B: the waitlist — a failed read never gives a queued seat away; a promoted person is told ──

/**
 * The waitlist flag, read where a seat has just been freed (DELETE /rsvp, POST
 * /leave, DELETE /attendees/:userId) — THREE answers, not two.
 *
 * Those doors read `events_waitlist_enabled` through `isFlagEnabled`, which
 * answers `false` on a database error. `false` skipped the promotion (right)
 * and then let syncEventState reopen the full/waitlist event, because no offer
 * held the freed seat — so an unreadable flag handed the seat to the first
 * walk-in, ahead of everyone in the queue. A failed read became a write.
 *
 *   "on"      → promote, as before.
 *   "off"     → the flag row reads false OR is ABSENT: the waitlist is disabled,
 *               nobody is promoted and the event may reopen — exactly as before.
 *               A missing row is "disabled", not "unknown": the same reasoning
 *               as isKillSwitchEngaged (lib/featureFlags.ts) — only a genuine
 *               error leaves the state unestablished.
 *   "unknown" → the read failed. Nobody is promoted, and the caller passes
 *               `holdFreedSeat` to syncEventState so the event is NOT moved
 *               toward open on this pass. The person leaving is not refused.
 *
 * Read through readFlagState (lib/capability/schemaCapability.ts), the tree's
 * four-valued reader that events.ts already imports; it never answers "on" on
 * a failure path. What later releases a seat held this way: the next
 * syncEventState on the event that is not itself holding: a maybe / interested / can't-go RSVP, a leave or removal, a ban or block-user, a status change, a
 * queue leave, a waitlist accept, an approval with room or a capacity edit (a GOING RSVP, join or invite on a full or waitlist event is waitlisted before any sync).
 * With the flag readable ON that sync offers the seat to the QUEUE first (offerFreedSeatToQueue, below), never to walk-ins; no sweep looks for a held seat.
 */
async function readWaitlistFlagForFreedSeat(sc: any, eventId: string, req?: any): Promise<"on" | "off" | "unknown"> {
  const state = await readFlagState(sc, "events_waitlist_enabled");
  if (state === "unreadable") {
    (req?.log ?? logger).warn({ eventId, flag: "events_waitlist_enabled" }, "freed seat: events_waitlist_enabled could not be read — nobody promoted, and the seat is HELD (the event is not reopened on this pass); the leave itself stands");
    return "unknown";
  }
  return state === "on" ? "on" : "off";
}

/**
 * Tell a person they hold a waitlist offer, through the durable in-app row.
 *
 * The offer used to reach its holder through ONE path: a read of
 * profiles.expo_push_token and a push. An unreadable token, no token, or a
 * failed push left them untold, and the offer lapsed to the next person 24 h
 * later. The notifications row is the Activity Center entry and the unread
 * badge, and its action opens the event, where the app shows the offer with
 * Accept (waitlistState.ts `offer_pending`). It depends on no read.
 *
 * Mirrors the event-invite producer: NotificationService.createDetailed writes
 * the row, NotificationRouter.route is NOT called, because the push is still
 * sent by the caller and routing would deliver it a second time. No sourceType
 * / sourceId: the general dedup (rule 4) would read the ledger first, and an
 * unreadable ledger is treated as "already sent" — the row must not depend on a
 * read. Two rows for one person can only come from two real claims, each a
 * separate offer worth telling. Generic text, no event title (the invite rule).
 *
 * Called only AFTER the claim succeeded. It never throws and never touches
 * event_waitlist: the claim is the record, and a notice that cannot be written
 * neither undoes nor repeats the offer — it is logged at warn.
 */
export async function notifyWaitlistOffer(sc: any, eventId: string, userId: string, offerExpiresAt: string, req?: any): Promise<boolean> {
  const log = req?.log ?? logger;
  try {
    const { NotificationService } = await import("../services/notifications/NotificationService.js");
    const out = await new NotificationService(sc).createDetailed({
      idempotentId: secretOnceId("waitlist_offer", eventId, userId, String(Date.parse(offerExpiresAt))) ?? undefined, userId, // one notice for one offer, whoever writes it
      eventType: "event.waitlist_offer",
      category: "plans",
      priority: "important",
      title: "A spot opened up!",
      body: WAITLIST_OFFER_BODY,
      actionUrl: `/event/${eventId}`,
      metadata: { eventId, offerExpiresAt },
      expiresAt: offerExpiresAt,
    });
    if (out.row) return true;
    log.warn({ eventId, userId, refusal: out.refusal }, "waitlist offer: the in-app notification was not written — the offer STANDS (the claim is the record; the event screen still shows it)");
    return false;
  } catch (err) {
    log.warn({ err, eventId, userId }, "waitlist offer: the in-app notification threw — the offer STANDS (the claim is the record; the event screen still shows it)");
    return false;
  }
}

// ── Wave 5 follow-up B2: a freed seat goes to the queue, never to a walk-in ahead of it, on every path ──

/**
 * syncEventState's catch-up. It runs on a pass that could reopen the event —
 * full or waitlist, with a free seat (going < max_attendees) — and BEFORE that
 * reopen, so it is the ONE place every caller offers a free seat to the queue:
 * a going → maybe RSVP, PATCH attendee status, a ban, block-user, an offer
 * holder leaving the queue (DELETE /waitlist now syncs), a capacity edit
 * (PATCH /events/:id now syncs), a seat HELD on an earlier pass, or a seat an
 * account deletion freed (seen by the next sync). Before this, only the three
 * leave doors offered a freed seat; on every other path the reopen gave it to
 * the first walk-in, ahead of everyone queued.
 *
 *   "reopen"   — run the capacity cycle exactly as before. The flag reads OFF
 *                or its row is ABSENT (the waitlist is disabled: today's
 *                behaviour, unchanged), or it reads ON and nobody can be offered
 *                the seat (`stranded`: an empty queue, or every queued user
 *                refused by the gate — a readable refusal, not a failure).
 *   "reserved" — an offer holds a seat, so the reopen would not run anyway: one
 *                was already live (hasActiveWaitlistOffer, which answers TRUE
 *                when it cannot read), this pass made one, or a concurrent
 *                writer claimed the same person first (`contended`). Nothing is
 *                written.
 *   "held"     — the flag could not be read, or the offer could not be made (a
 *                queue / event / eligibility read or the claim write failed). The
 *                seat stays reserved for the queue: nothing is written, warn.
 *
 * ONE OFFER AT A TIME, and never two for one seat: a live offer stops the
 * catch-up, and the claim is atomic (promoteNextWaitlisted re-asserts
 * `offer_expires_at IS NULL`). A capacity raised by N seats is therefore
 * offered one seat at a time — the next when this offer is accepted (accept
 * syncs) or lapses (the sweeper promotes the next). Only leaving again (settleReleasedSeat), or
 * at the same moment as somebody else (offerLeftPlace), offers every free seat at once. The doors make their own
 * offer and pass `"offered"`, so their sync does not offer the same seat twice.
 * Closed by 3906: two passes at once can both read "no live offer" and each offer one person. claim_waitlist_seat counts going
 * plus live offers under the event row's lock, for the routes, the catch-up and
 * the sweeper alike. Until 3906 is applied the window remains, and an unlocked
 * accept can seat past capacity (census-trust's waitlist-race correction).
 */
async function offerFreedSeatToQueue(sc: any, eventId: string): Promise<"reopen" | "reserved" | "held"> {
  const flag = await readFlagState(sc, "events_waitlist_enabled");
  if (flag === "unreadable") {
    logger.warn({ eventId, flag: "events_waitlist_enabled" }, "event capacity sync: events_waitlist_enabled could not be read — the free seat is HELD for the queue (nobody offered, not reopened to walk-ins)");
    return "held";
  }
  if (flag !== "on") return "reopen";
  if (await hasActiveWaitlistOffer(sc, eventId)) return "reserved";
  const promotion = await promoteNextWaitlisted(sc, eventId, { log: logger });
  if (freedSeatAfterPromotion(promotion, eventId) === true) return "held";
  return promotion.outcome === "stranded" ? "reopen" : "reserved";
}

/**
 * What a freed seat becomes once an offer was attempted for it: `true` (HOLD
 * it) when the attempt FAILED — the queue, the event or a queued user's
 * eligibility could not be read (`unreadable`), or the claim write was refused
 * (`write_failed`) — logged at warn; otherwise `"offered"`, which tells
 * syncEventState the seat has had its offer on this pass. A failed read or
 * write must not become "the seat goes to the public": with the flag ON the
 * doors used to sync after a failed promotion and reopen to walk-ins. A clean
 * `contended` (someone else's offer holds it) or `stranded` (nobody to offer)
 * is not a failure: the capacity cycle then decides as it always did.
 */
function freedSeatAfterPromotion(promotion: PromoteOutcome, eventId: string, req?: any): true | "offered" {
  if (promotion.outcome !== "unreadable" && promotion.outcome !== "write_failed") return "offered";
  (req?.log ?? logger).warn({ eventId, outcome: promotion.outcome, detail: promotion.message }, "freed seat: the offer to the waitlist could not be made (a read or write failed) — the seat is HELD for the queue, not reopened to walk-ins");
  return true;
}

// ── Wave 5 follow-up B3: the accept route's re-offers go through the capacity cycle; an approval respects a held seat ──
//
// POST /events/:id/waitlist/accept has three branches that end an offer without seating its holder: the offer
// LAPSED (the row is deleted), the private-event gate REFUSES the holder (deleted), or the SPOT WAS FILLED (the
// offer is withdrawn and the holder keeps their place in the queue). Each called promoteNextWaitlisted directly,
// which reads no flag and offers whether or not a seat is free. In the spot-filled branch that was a loop: the
// holder kept their position, so the head it found was usually the holder — a fresh offer, a fresh in-app notice
// and push, and a 403 telling them they had been "returned to the waitlist queue". Each branch now calls
// syncEventState, whose catch-up (offerFreedSeatToQueue) is the one flag-aware path the doors and every other
// seat-freeing route already use: flag UNREADABLE holds the seat, OFF/ABSENT promotes nobody (the event may
// reopen), ON offers the queue head only when a seat is really free (going < max_attendees, state full or
// waitlist, no live offer). A lapsed row that could not be deleted releases nothing here: the sweeper deletes
// it and releases the seat, once (offering it here too made two offers for one seat).

/**
 * "Spot filled" at accept, and the offer could not be withdrawn. The holder is
 * NOT told they were returned to the queue — their offer still stands (it lapses
 * at its time and the sweeper releases it); nobody else is offered anything,
 * since no seat is free. A retry withdraws it.
 */
function sendSpotFilledOfferStands(req: any, res: any, eventId: string, err: unknown): void {
  req.log?.warn?.({ err, eventId }, "waitlist accept: the spot was filled, but the offer could not be withdrawn — it stands until it lapses; nobody else was offered");
  sendError(res, "degraded_unavailable", "This spot was filled before you accepted, and we could not update your waitlist place just now. Please try again shortly.");
}

/**
 * Does the event hold its free seats back from newcomers? The two join-request
 * approvals admitted on the going-count alone, and a seat a live waitlist offer
 * RESERVES, or one HELD for the queue (an unreadable waitlist flag, a failed
 * offer), shows as free in that count — so a host's approval seated the
 * requester in it, and the offer holder was then told the spot was filled.
 *
 * The rule is the one every other newcomer door applies (POST /rsvp, POST /join,
 * invite accept): an event whose STATE is full or waitlist is not taking walk-in
 * seats. syncEventState keeps the state there exactly while a seat is reserved
 * or held (it reopens only when no offer is live, and holds on an unread flag or
 * a failed offer). So an approval on such an event waitlists the requester
 * behind the queue (or answers approved_pending_capacity when the event's
 * waitlist is off), as a full event already did. An OPEN event with room still
 * seats them. NOT changed: PATCH /events/:id/attendees/:userId/status {going},
 * which has no capacity check at all — whether a host may seat someone past
 * capacity or ahead of the queue is an owner decision.
 */
function freeSeatHeldForQueue(ev: any): boolean {
  return ["full", "waitlist"].includes(String(ev?.state ?? ""));
}

// ── Wave 5 follow-up B4: the same-instant race — a seat is offered and taken only under the event's row lock (migration 3906) ──
//
// Two passes in the same instant (two syncs, a sync and a leave) both read "no live offer"; the first claims W1, the
// second reads the queue head after that claim and claims W2: two offers for one seat. The claim's own UPDATE can only
// re-assert `offer_expires_at IS NULL` (two claims of the SAME person); "only while going + live offers <
// max_attendees" spans two tables, which no PostgREST filter can say, and nothing serialised the passes. Accepting had
// the same shape: two holders of live offers for the last seat both counted going < max and both upserted going.
// Migration 3906 adds public.claim_waitlist_seat and public.accept_waitlist_seat: each locks the event row, counts under
// the lock, and writes only when a seat is free, so the second of two racing calls waits and then counts the first.
// promoteNextWaitlisted (the eligibility pick stays here) and POST /waitlist/accept call them when they are installed.
//
// INSTALLED OR NOT is established by a side-effect-free probe, never by the call that writes: each function answers
// `no_event` for a nil event id without writing (nothing to lock), memoised PROCESS-WIDE per database URL with
// schemaCapability's TTLs (READY_TTL_MS / ABSENT_TTL_MS; pass 12 C2, lockedSeatMemoFor at the end of the file):
//   ready    — the probe answered no_event: the locked call is made, and a FAILED locked call is a failure — the claim
//              HOLDS the seat (write_failed), the accept answers 503 — never a fall-back to the unlocked statements,
//              which could double what a call whose answer was lost had already done;
//   missing  — PGRST202 / 42883 (3906 unapplied: production today): today's statements run, exactly as before;
//   unknown  — any other answer, a throw, a non-envelope, or no `.rpc`: today's statements run, as before the migration.
//              Only a probe failed here, and a probe writes nothing, so running the unlocked path is the pre-3906
//              behaviour, not a guess about a write.
// A locked call that answers PGRST202 / 42883 ran nothing (the function is gone, or the schema cache is stale): the
// verdict becomes `missing` and today's statements run. Until migration 4337, direct admissions still
// count outside the lock. With 4337 every new seat is checked under that same event lock. The sweeper's claim takes it (claimWaitlistSeatForSweeper, end of file).
import { READY_TTL_MS as LOCKED_SEAT_READY_TTL_MS, ABSENT_TTL_MS as LOCKED_SEAT_ABSENT_TTL_MS } from "../lib/capability/schemaCapability.js"; import { storedMediaRef } from "../lib/storedMediaRef.js"; // the cover-url field CreateEventSchema/UpdateEventSchema share with trips, gems and memories

type LockedSeatFunction = "claim_waitlist_seat" | "accept_waitlist_seat";
type LockedSeatVerdict = "ready" | "missing" | "unknown";
const LOCKED_SEAT_PROBE_ID = "00000000-0000-0000-0000-000000000000";
const lockedSeatVerdicts = new WeakMap<object, Map<LockedSeatFunction, { verdict: LockedSeatVerdict; at: number }>>();

/** PostgREST's schema-cache miss for an RPC (PGRST202), or PostgreSQL's undefined_function (42883): the house's two codes. */
function isLockedSeatFunctionAbsent(err: unknown): boolean {
  const code = String((err as any)?.code ?? "");
  return code === "PGRST202" || code === "42883";
}

function rememberLockedSeatVerdict(sc: any, fn: LockedSeatFunction, verdict: LockedSeatVerdict): LockedSeatVerdict {
  const perClient = lockedSeatMemoFor(sc);
  // pass 12 C2: the verdict is kept for the database the client names, not for this client object (one request long)
  perClient.set(fn, { verdict, at: Date.now() });
  return verdict;
}

/** Is 3906's function installed behind this client? The probe passes a nil event id: the function answers no_event and writes nothing. */
async function lockedSeatFunctionVerdict(sc: any, fn: LockedSeatFunction): Promise<LockedSeatVerdict> {
  if (!sc || typeof sc !== "object" || typeof sc.rpc !== "function") return "unknown";
  const memo = lockedSeatMemoFor(sc).get(fn);
  if (memo && Date.now() - memo.at < (memo.verdict === "ready" ? LOCKED_SEAT_READY_TTL_MS : LOCKED_SEAT_ABSENT_TTL_MS)) return memo.verdict;
  const { data, error } = await settledLockedSeatRpc(() => fn === "claim_waitlist_seat"
    ? sc.rpc("claim_waitlist_seat", { p_event_id: LOCKED_SEAT_PROBE_ID, p_user_id: LOCKED_SEAT_PROBE_ID, p_offer_expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() })
    : sc.rpc("accept_waitlist_seat", { p_event_id: LOCKED_SEAT_PROBE_ID, p_user_id: LOCKED_SEAT_PROBE_ID }));
  if (!error && data === "no_event") return rememberLockedSeatVerdict(sc, fn, "ready");
  if (error && isLockedSeatFunctionAbsent(error)) {
    logger.info({ fn }, "waitlist seat lock: the function is not installed (migration 3906 unapplied) — the unlocked statements run, as before");
    return rememberLockedSeatVerdict(sc, fn, "missing");
  }
  logger.warn({ err: error ?? null, data: data ?? null, fn }, "waitlist seat lock: the probe's answer did not establish the function — the unlocked statements run, as before migration 3906");
  return rememberLockedSeatVerdict(sc, fn, "unknown");
}

/** supabase-js RESOLVES `{ data, error }`; a client that THROWS, or RESOLVES no envelope (a double, a broken fetch shim), gets the same shape here: a failed call, never an escaped exception (pass 12 C3). */
async function settledLockedSeatRpc(call: () => PromiseLike<{ data: unknown; error: unknown }>): Promise<{ data: unknown; error: any }> {
  try { const r: any = await call(); return r !== null && typeof r === "object" && ("data" in r || "error" in r) ? { data: r.data, error: r.error } : { data: null, error: new Error("rpc answered no { data, error } envelope") }; } catch (err) { return { data: null, error: err ?? new Error("rpc threw") }; }
}

type LockedClaim = { kind: "legacy" } | { kind: "claimed" } | { kind: "outcome"; outcome: PromoteOutcome };

/**
 * promoteNextWaitlisted's claim, under the event lock when 3906 is installed. `legacy`: run today's UPDATE (the
 * function is not established). `claimed`: the offer is the person's — notify as before. `outcome`: return it —
 * `contended` when the row was not claimable or no seat is free (another offer, or a seated attendee, holds it: the
 * capacity cycle decides as it does for a lost race), `stranded` when the event is gone, `write_failed` (the seat is
 * HELD) when the locked call failed.
 */
async function claimWaitlistSeatLocked(sc: any, eventId: string, userId: string, offerExpiresAt: string, req?: any): Promise<LockedClaim> {
  if ((await lockedSeatFunctionVerdict(sc, "claim_waitlist_seat")) !== "ready") return { kind: "legacy" };
  const log = req?.log ?? logger;
  const { data, error } = await settledLockedSeatRpc(() => sc.rpc("claim_waitlist_seat", { p_event_id: eventId, p_user_id: userId, p_offer_expires_at: offerExpiresAt }));
  if (error && isLockedSeatFunctionAbsent(error)) { rememberLockedSeatVerdict(sc, "claim_waitlist_seat", "missing"); log.warn?.({ eventId, userId }, "waitlist promotion: claim_waitlist_seat is gone (PGRST202/42883, nothing ran) — the unlocked claim runs"); return { kind: "legacy" }; }
  if (error) { log.warn?.({ err: error, eventId, userId }, "waitlist promotion: the locked claim failed — seat not offered"); return { kind: "outcome", outcome: { outcome: "write_failed", message: String(error?.message ?? error) } }; }
  if (data === "claimed") return { kind: "claimed" };
  if (data === "contended") { log.info?.({ eventId, userId }, "waitlist promotion lost a race — no second offer issued"); return { kind: "outcome", outcome: { outcome: "contended" } }; }
  if (data === "no_seat") { log.info?.({ eventId, userId }, "waitlist promotion: no free seat under the event lock (going + live offers >= max_attendees) — no offer issued"); return { kind: "outcome", outcome: { outcome: "contended" } }; }
  if (data === "no_event") { log.info?.({ eventId, userId }, "waitlist promotion: the event is gone — no offer issued"); return { kind: "outcome", outcome: { outcome: "stranded" } }; }
  log.warn?.({ eventId, userId, data: data ?? null }, "waitlist promotion: the locked claim gave an unknown answer — seat not offered");
  return { kind: "outcome", outcome: { outcome: "write_failed", message: `claim_waitlist_seat answered ${String(data)}` } };
}

/**
 * POST /waitlist/accept's seat, under the event lock when 3906 is installed. `legacy`: run today's count and upsert.
 * `seated`: the going RSVP is written and the queue row deleted (together) — the route's after-steps run as before.
 * `no_seat`: the route's own spot-filled branch runs (withdraw the offer, sync, 403). `answered`: this sent the answer —
 * a refusal the lock found (the offer lapsed or went, the event stopped being live) or a failed call (503).
 */
async function acceptWaitlistSeatLocked(sc: any, eventId: string, userId: string, req: any, res: any): Promise<"legacy" | "seated" | "no_seat" | "answered"> {
  if ((await lockedSeatFunctionVerdict(sc, "accept_waitlist_seat")) !== "ready") return "legacy";
  const { data, error } = await settledLockedSeatRpc(() => sc.rpc("accept_waitlist_seat", { p_event_id: eventId, p_user_id: userId }));
  if (error && isLockedSeatFunctionAbsent(error)) { rememberLockedSeatVerdict(sc, "accept_waitlist_seat", "missing"); req.log?.warn?.({ eventId }, "waitlist accept: accept_waitlist_seat is gone (PGRST202/42883, nothing ran) — the unlocked accept runs"); return "legacy"; }
  if (error && (error.code === "P4339" || error.code === "P4356")) { sendAdmissionFailure(res, error); return "answered"; } // a definite refusal (the transaction rolled back): a ban landed after the route's checks
  if (error) { sendLockedAcceptUnconfirmed(req, res, eventId, error); return "answered"; }
  switch (data) {
    case "seated": return "seated";
    case "no_seat": return "no_seat";
    case "expired": sendError(res, "forbidden", "Your spot offer has expired"); return "answered";
    case "no_offer": sendError(res, "forbidden", "No spot offer is pending for you"); return "answered";
    case "not_queued":
      // A duplicate delivery that read the live offer before the other delivery's accept consumed it: that seat is
      // this person's, so the answer is the committed Going status (the route's tail settles count, state, attendee).
      if (await isGoingAttendee(sc, eventId, userId)) return "seated";
      sendError(res, "not_found", "Not on waitlist for this event"); return "answered";
    case "not_live": sendError(res, "forbidden", "This event is no longer accepting attendees"); return "answered";
    case "no_event": sendError(res, "not_found", "Event not found"); return "answered";
    default: sendLockedAcceptUnconfirmed(req, res, eventId, { message: `accept_waitlist_seat answered ${String(data)}` }); return "answered";
  }
}

/**
 * The locked accept failed. A database error rolled its transaction back, but an answer lost on the way back cannot
 * say whether the seat was taken, so the person is not told "no seat was given": they are asked to look first.
 */
function sendLockedAcceptUnconfirmed(req: any, res: any, eventId: string, err: unknown): void {
  req.log?.error?.({ err, eventId }, "waitlist accept: the locked accept failed — not confirmed either way; nothing else written");
  sendError(res, "degraded_unavailable", "We could not confirm your place just now. Please refresh the event, then try again.");
}

// ── Pass 12 C2 (independent verification, 2026-10-18): the probe's memo is process-wide ──
//
// It was keyed on the client object, and getServiceClient() built a NEW client on every call (lib/supabase.ts:20, no
// cache then; one per process since the hot-path pass, lib/supabase.ts "The one service client") and every door took its own: in production the memo lived one request, so the probe was sent on every
// promotion door and every accept request, not once per TTL. Every supabase-js client carries the URL it was built
// for (`supabaseUrl`), and every client this API builds is the one service client at SUPABASE_URL (lib/supabase.ts's
// single createClient call, pinned by handRolledAuthAccountState.test.ts), so the verdict is kept per URL for the
// process: at most one probe per function per READY_TTL_MS / ABSENT_TTL_MS, however many requests and clients. The
// TTLs still expire, so a press is noticed within ABSENT_TTL_MS without a restart. A client that names no URL (a test
// double) keeps the per-object memo it always had (lockedSeatVerdicts, above).
const lockedSeatVerdictsByUrl = new Map<string, Map<LockedSeatFunction, { verdict: LockedSeatVerdict; at: number }>>();

/** The verdict memo for the database this client talks to: per URL when it names one, otherwise per client object. */
function lockedSeatMemoFor(sc: object): Map<LockedSeatFunction, { verdict: LockedSeatVerdict; at: number }> {
  const url = (sc as { supabaseUrl?: unknown }).supabaseUrl;
  if (typeof url === "string" && url !== "") {
    let byUrl = lockedSeatVerdictsByUrl.get(url);
    if (!byUrl) { byUrl = new Map(); lockedSeatVerdictsByUrl.set(url, byUrl); }
    return byUrl;
  }
  let perObject = lockedSeatVerdicts.get(sc);
  if (!perObject) { perObject = new Map(); lockedSeatVerdicts.set(sc, perObject); }
  return perObject;
}

// ── Sweeper lock lane (2026-10-18): the sweeper's claim takes 3906's event lock, through the routes' own probe and memo ──
//
// lib/eventWaitlistSweeper.ts offered a lapsed offer's seat with its own unlocked UPDATE (`.in("user_id", promoteIds)
// .is("offer_expires_at", null)`). It counts nothing, and a route's catch-up treats a lapsed offer as no offer, so a
// route that had already offered that seat to the queue head was followed by a sweeper pass that offered it again:
// two offers for one seat, in the same instant or minutes apart. The sweeper now claims each pick here, one person
// per call, through claimWaitlistSeatLocked: the SAME probe (lockedSeatFunctionVerdict), the SAME process-wide memo
// (lockedSeatMemoFor: a route's verdict is the sweeper's, and the other way round) and the SAME failure rules.
//   unlocked — the function is not established (missing, unknown, or no `.rpc`), or this call answered PGRST202 / 42883
//              (nothing ran; the verdict is now missing): the sweeper runs today's unlocked UPDATE for this person;
//   claimed  — the offer is theirs, made under the lock: they are told, as the unlocked path tells them;
//   taken    — no free seat under the lock (going + live offers >= max_attendees: another writer's offer or seat holds
//              it), or the row was not claimable (offered already, or gone): nothing was written;
//   no_event — the event is gone: nothing was written;
//   failed   — the locked call failed (an error, a lost answer, a throw, a non-envelope, an unknown answer): the seat
//              is HELD. The sweeper offers nobody further and never runs the unlocked UPDATE after it, which could
//              repeat what a call whose answer was lost had already committed.
export type SweeperSeatClaim = { kind: "unlocked" } | { kind: "claimed" } | { kind: "taken" } | { kind: "no_event" } | { kind: "failed"; message: string };

/** The sweeper's claim of ONE pick, under the event lock when 3906 is established: claimWaitlistSeatLocked's verdicts, named for the sweeper. */
export async function claimWaitlistSeatForSweeper(sc: any, eventId: string, userId: string, offerExpiresAt: string, log?: any): Promise<SweeperSeatClaim> {
  const r = await claimWaitlistSeatLocked(sc, eventId, userId, offerExpiresAt, log ? { log } : undefined);
  if (r.kind === "legacy") return { kind: "unlocked" };
  if (r.kind === "claimed") return { kind: "claimed" };
  const o = r.outcome;
  if (o.outcome === "contended") return { kind: "taken" };
  if (o.outcome === "stranded") return { kind: "no_event" };
  return { kind: "failed", message: o.outcome === "write_failed" || o.outcome === "unreadable" ? o.message : `claim_waitlist_seat outcome ${o.outcome}` };
}

// Keep a separately acknowledged host/invite decision visible when the seat
// could not be confirmed. Never infer a successful seat from that decision.
function sendAdmissionFailure(res: import("express").Response, error: { code?: string }, recorded = ""): void {
  switch (error.code) {
    case "P4358":
      sendError(res, "forbidden", "Your permission to manage attendance changed. Refresh the event.");
      return;
    case "P4356":
      sendError(res, "conflict", recorded + "RSVPs closed before the seat was confirmed.");
      return;
    case "P4337":
      sendError(res, "conflict", recorded + "Seat availability changed. Refresh the event before joining.");
      return;
    case "P4338":
      sendError(res, "conflict", "The event or Going RSVP changed. Refresh before recording attendance.");
      return;
    case "P4339": // the standing guard: a ban committed after this request's own checks
      sendError(res, "conflict", recorded + "Your access to this event changed. Refresh the event.");
      return;
    case "55P03":
      sendError(res, "degraded_unavailable", recorded + "The event is changing. Refresh and try again.");
      return;
    default:
      if (recorded) sendError(res, "db_error", recorded + "Seat unconfirmed. Refresh the event.", { exposeDetail: true });
      else sendError(res, "db_error");
  }
}

function sendBanSeatUnremoved(res: import("express").Response): void {
  sendError(res, "degraded_unavailable", "The ban was recorded, but RSVP removal could not be confirmed. Refresh and try again.");
}

export { pushOfferWithdrawals };

async function readViewerEventRsvps(
  sc: NonNullable<ReturnType<typeof getServiceClient>>, user: { id: string }, ids: string[],
) {
  const { data: savedRsvps, error: savedRsvpsErr } = await sc.from("event_rsvps").select("event_id, status")
    .eq("user_id", user.id).in("event_id", ids); if (savedRsvpsErr) throw new EventAccessUnavailableError("event_rsvps", savedRsvpsErr);
  const rsvps = new Map<string, string>();
  if (!Array.isArray(savedRsvps)) throw new EventAccessUnavailableError("event_rsvps", "missing RSVP page");
  for (const row of savedRsvps) {
    if (!row.event_id || typeof row.status !== "string" || !row.status || rsvps.has(row.event_id))
      throw new EventAccessUnavailableError("event_rsvps", "ambiguous RSVP");
    rsvps.set(row.event_id, row.status);
  }
  return rsvps;
}

/**
 * Was this invitation made by somebody who may invite? Only POST /events/:id/invite asks that, and it
 * records each invitation in event_activity_log, which only the API writes. So that record decides,
 * for a host as well, not the inviter named on the row. The route has written it since it exists
 * (2026-07-02) but used to ignore a failed write, so an honest old invitation can lack one. It then
 * no longer counts until the host invites again; a seat already taken stays.
 * sql/client-access-forged-rows.sql counts the invitations without a record.
 */
async function inviterHadAuthority(sc: any, invite: any): Promise<boolean> {
  const { data, error } = await sc.from("event_activity_log").select("id").eq("event_id", invite.event_id)
    .eq("actor_id", invite.inviter_id).eq("action", "user_invited").ilike("metadata->>inviteeId", invite.invitee_id).limit(1); // ilike: older records hold the id as the caller wrote it
  if (error || !Array.isArray(data)) throw new EventAccessUnavailableError("event_activity_log", error ?? "no answer");
  return data.length > 0;
}

async function authorizedInvites(sc: any, invites: any[]): Promise<any[]> {
  const allowed = await Promise.all(invites.map((invite) => inviterHadAuthority(sc, invite)));
  return invites.filter((_, i) => allowed[i]);
}

/** Write the RSVP switch and require the stored row. Answers the request itself when nothing was stored. */
async function writeRsvpClosed(sc: any, eventId: string, closed: boolean, res: Parameters<typeof sendError>[0]): Promise<boolean> {
  const { data, error } = await sc.from("events")
    .update({ rsvp_closed: closed, updated_at: new Date().toISOString() })
    .eq("id", eventId)
    .select("id");
  if (error) {
    logger.error({ err: error, eventId, closed }, "event RSVP switch: write failed");
    sendError(res, "degraded_unavailable", "We could not confirm the RSVP change. Check the event and try again.");
    return false;
  }
  if (!Array.isArray(data) || data.length !== 1) {
    sendError(res, "conflict", "The event changed while this request was in flight. Reload and try again.");
    return false;
  }
  return true;
}

/** The served event list no longer matches the event (or this session): the action needs a fresh list, not a different person. */
const EVENT_LIST_STALE = "This event changed since you opened it. Refresh the list and try again.";

/** D12-1: the states capacity alone moves an event between. Such a move is not a change to the event itself. */
const CAPACITY_STATES: readonly string[] = ["open", "full", "waitlist"];

/**
 * True when an event only fills up or frees a seat. events.updated_at is the version that open event lists and source
 * reviews are bound to, so such a move leaves it alone. Publishing, starting, postponing, cancelling and archiving still
 * move it. Seats and state are read live wherever they decide something.
 */
function isCapacityMove(move: { from: string; to: string }): boolean {
  return CAPACITY_STATES.includes(move.from) && CAPACITY_STATES.includes(move.to);
}

/** True when a host's edit sends the attendee limit and nothing else. Any other field, or a state, is a content change. */
function isCapacityOnlyEdit(body: { state?: unknown }, patch: Record<string, unknown>): boolean {
  const sent = Object.keys(patch).filter((k) => k !== "updated_at");
  return body.state === undefined && sent.length === 1 && sent[0] === "max_attendees";
}

/** What a host reads who puts an event into a circle that is not theirs, also when they were in it before. */
const NOT_THE_HOSTS_CIRCLE = "You can only put an event in your own circle or in one you are in. Choose another circle, or change who can see the event."; const NOT_ON_THE_TRIP = "You can only put an event on a trip you are on.";
/** The same while a moderator's hide of an event for that circle holds: its host cannot change who can see it then. */
const NOT_THE_HOSTS_CIRCLE_HIDDEN = "You can only put an event in your own circle or in one you are in. A moderator has hidden this event, so who can see it cannot be changed until a moderator restores it or an appeal is approved. You can still choose another circle.";

/** What a host reads who opens an event to a circle and the event would have none: only the host and helpers could open it then. */
const EVENT_NEEDS_A_CIRCLE = "An event that only a circle can see needs a circle, and none is chosen for this event. Choose a circle, or choose somebody else who can see the event. Nothing was changed.";

/** The owner of a row of `circles`, or null when there is no such circle. */
async function circleOwner(sc: any, circleId: string): Promise<string | null> {
  const { data, error } = await sc.from("circles").select("owner_id").eq("id", circleId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("circles", error);
  return data?.owner_id ?? null;
}

/**
 * The circle to store with an event of this host, or a refusal when they are not in it. events.circle_id holds the id of
 * the circle's OWNER, as circle_memberships does. The app sends circles.id, which is another id, so that is looked up.
 * An id that is no circle and a circle of others get the same refusal.
 *
 * `event` is the one an edit changes: `sent` is undefined when the edit names no circle. `asks` says that the edit changes
 * who can see the event, or publishes a draft or a postponed event; `visibility` is the one after the edit. An edit that
 * does neither is not refused when it names no circle or the one the event has, under either id: a host who is out of that
 * circle must still be able to correct the event, close it and call it off. An event that the edit publishes or opens for
 * others than the circle leaves the circle its host is out of. A moderator's hide stores invite_only, and a restore puts back
 * what it found: an event that goes back to the circle then is judged as one for the circle. If the hide did not record what
 * it found, nobody can tell, and the event keeps the circle it has.
 */
async function circleForEvent(
  sc: any, hostId: string, sent: string | null | undefined, event?: { id: string; stored: string | null; asks: boolean; visibility: string | null },
): Promise<{ ok: true; circleId: string | null } | { ok: false; message: string }> {
  const stored = event?.stored ?? null, staysAsItIs = event?.asks === false;
  const asked = (sent === undefined ? stored : sent)?.toLowerCase();
  if (!asked) return { ok: true, circleId: null };
  if (staysAsItIs && asked === stored?.toLowerCase()) return { ok: true, circleId: stored };
  if (await isCircleMember(sc, asked, hostId)) return { ok: true, circleId: asked };
  const ownerId = await circleOwner(sc, asked);
  if (ownerId && await isCircleMember(sc, ownerId, hostId)) return { ok: true, circleId: ownerId };
  if (!event || !stored || (ownerId ?? asked) !== (await circleOwner(sc, stored) ?? stored)) return { ok: false, message: NOT_THE_HOSTS_CIRCLE };
  if (staysAsItIs) return { ok: true, circleId: stored };
  if (event.visibility === "circle") return { ok: false, message: NOT_THE_HOSTS_CIRCLE };
  const restored = await decideRestoredEventVisibility(sc, event);
  if (!restored.ok && restored.code === "db_error") throw new EventAccessUnavailableError("event_activity_log", restored.message);
  if (!restored.ok) return { ok: true, circleId: stored };
  return restored.decision?.to === "circle" ? { ok: false, message: NOT_THE_HOSTS_CIRCLE_HIDDEN } : { ok: true, circleId: null };
}

/**
 * Stores the circle of a draft that is being published, before its state: so it is never open to a circle it leaves. Null
 * when that is done, or when there is nothing to change. If the state cannot be written afterwards, the caller moves it back
 * as well as it can. Only the draft that was read is changed, with the circle it had then, and with the visibility in `seen`:
 * a moderator who hides or restores the event meanwhile wins. `visibility` is the new one when the same edit changes it: both
 * are one write, so a hide in between never records "for the circle" on an event that has no circle any more.
 */
async function moveDraft(sc: any, eventId: string, from: string | null, to: string | null, seen: HostVisibilityGuard | null = null, visibility: string | null = null): Promise<{ code: ApiErrorCode; message: string } | null> {
  if (from === to && visibility === null) return null;
  const write = visibility === null ? sc.from("events").update({ circle_id: to }) : sc.from("events").update({ circle_id: to, visibility });
  const draft = guardHostVisibilityWrite(write.eq("id", eventId).eq("state", "draft"), seen);
  const { data, error } = await (from === null ? draft.is("circle_id", null) : draft.eq("circle_id", from)).select("id");
  if (error) logger.warn({ err: error, eventId }, "event publish: the circle of the draft was not changed");
  if (error) return { code: "db_error", message: String(error.message ?? error) };
  return Array.isArray(data) && data.length > 0 ? null : { code: "conflict", message: "The event changed while this request was in flight — reload and try again" };
}

/**
 * Why an event cannot be for a circle or a trip now, or null. Many installs do not have the labels 'circle' and 'trip' in the
 * type event_visibility yet (the change is written in src/test/db/fixtures/eventAudienceProposal.sql). Storing one
 * there is a database error, in an edit even after its other half was stored. So the database is asked first, by a read that
 * changes nothing: a label it does not know is refused with 22P02. Once it knows them, the two choices work without a release.
 */
async function audienceRefusal(sc: any, visibility: string | null | undefined): Promise<string | null> {
  if (visibility !== "circle" && visibility !== "trip") return null;
  const { error } = await sc.from("events").select("id").eq("visibility", visibility).limit(1);
  if (!error) return null;
  if (error.code !== "22P02") throw new EventAccessUnavailableError("event_visibility", error);
  return `An event only for a ${visibility} is not possible yet. Please choose somebody else who can see the event. Nothing was changed.`;
}

/** Of these events, those the event page opens to somebody, in a number of reads that does not grow with them. Null, or thrown, when that could not be read. */
export async function openEventsTogether<T extends { id: string }>(sc: NonNullable<ReturnType<typeof getServiceClient>>, rows: readonly T[], userId: string, blocks: ExclusionSet): Promise<T[] | null> {
  const user = { id: userId }, answers = await readViewerEventRsvps(sc, user, rows.map((e) => e.id));
  return await filterEventCards({} as import("express").Request, null, sc, user, [...rows], answers, blocks, true) ?? null;
}

/** What the event page asks before it opens, for what hangs on the event: its posts, photos and comments. */
export async function opensForReader(sc: any, ev: any, userId: string): Promise<boolean> {
  return !await isBlocked(sc, userId, ev.host_id) && await viewableOrThrow(sc, ev, userId);
}

/**
 * The events this person said they are going to and may still open, in the order of the lists: all of them (`past` null),
 * the coming ones or the ones that are over. Undefined when the refusal is sent.
 */
async function openGoingEvents(
  req: import("express").Request, res: import("express").Response, sc: NonNullable<ReturnType<typeof getServiceClient>>,
  user: { id: string }, ids: string[], past: boolean | null,
): Promise<any[] | undefined> {
  const open: any[] = [];
  for (let i = 0; i < ids.length; i += ATTENDEE_ID_CHUNK) {
    const some = ids.slice(i, i + ATTENDEE_ID_CHUNK);
    const stored = sc.from("events").select("*").in("id", some); // `past` null: also what was cancelled, which the page still opens to the host and helpers
    const { data, error } = await (past === null ? stored : stored.not("state", "in", '("cancelled","archived")').or(eventWindow(past)));
    if (error) { req.log.error({ err: error }, "events somebody is going to"); sendError(res, "db_error", error.message); return; }
    const viewable = await filterEventCards(req, res, sc, user, (data as any[]) ?? [], new Map(some.map((id) => [id, "going"])), undefined, true);
    if (!viewable) return;
    open.push(...viewable);
  }
  return open.sort(byStart(past === true));
}

/**
 * Of the events this person goes to and may not open: those whose other guests can still see their presence. Their "going"
 * keeps doing that after a block, a postponement or a cancellation, and "Who can see me" asks GET /events/joined which
 * events it has to look at. So each gets a row that says nothing but that. It has the two fields that screen shows, for
 * installed apps too, and it leads nowhere: the event page stays closed. Left out are those that are over, as that screen
 * leaves out all that are over (a postponed one is not, whatever its old date), and those where the person has turned the sharing off.
 * One that was called off without an end is over as long after its start as in the lists. If the page still opens it to them, the row has its name. */
async function closedButSharing(sc: any, userId: string, ids: string[]): Promise<Array<{ id: string; title: string }>> {
  const at = Date.now(), rows: Array<{ id: string; title: string }> = [];
  for (let i = 0; i < ids.length; i += ATTENDEE_ID_CHUNK) {
    const some = ids.slice(i, i + ATTENDEE_ID_CHUNK);
    const [stored, seats, off] = await Promise.all([
      sc.from("events").select("*").in("id", some),
      sc.from("event_attendees").select("event_id").eq("user_id", userId).in("event_id", some),
      sc.from("circle_context_settings").select("context_id").eq("user_id", userId).eq("context_type", "event").eq("enabled", false).in("context_id", some),
    ]);
    for (const [table, read] of [["events", stored], ["event_attendees", seats], ["circle_context_settings", off]] as const) {
      if (read.error || !Array.isArray(read.data)) throw new EventAccessUnavailableError(table, read.error ?? "no rows answered");
    }
    const shared = new Set(seats.data.map((r: any) => r.event_id)), turnedOff = new Set(off.data.map((r: any) => r.context_id));
    const left = stored.data.filter((e: any) => shared.has(e.id) && !turnedOff.has(e.id) && !(e.state !== "draft" && isOver(e, at))), named = await calledOffButOpen(sc, userId, left); for (const e of left) rows.push({ id: e.id, title: named.has(e.id) ? e.title : "An event that is not open to you" });
  }
  return rows.sort((a, b) => (a.id < b.id ? -1 : 1)); // by id: the order says nothing about when the event is
}

/** Whether this one person may still be told about an event now (whoMayHearOfEvent). Unreadable is neither yes nor no: nobody is told. */
async function mayStillHear(sc: any, eventId: string, userId: string): Promise<boolean | "unreadable"> {
  try { return (await whoMayHearOfEvent(sc, eventId, [userId])).has(userId); } catch { return "unreadable"; }
}

/** States in which an event that people answered is off: postponed, which is a draft again, or cancelled. */
const CALLED_OFF: readonly string[] = ["draft", "cancelled"];
/** The answers to which a change, a postponement or a cancellation is sent (getAttendeeRecipients). The page stays open to the same ones. */
const HEARS_OF_CHANGES: readonly string[] = ["going", "maybe"];

/**
 * Whoever said "going" or "maybe" is told that the event was postponed or cancelled, and gets the host's updates about it. So its page,
 * posts, comments and chat stay open to them, as if it were still on: a block with the host and a closed circle or trip
 * close it as before. The lists leave it out. A draft that was never open has nobody who answered.
 */
async function calledOffForGuest(sc: any, ev: any, userId: string): Promise<boolean> {
  if (!CALLED_OFF.includes(ev.state)) return false;
  const { data, error } = await sc.from("event_rsvps").select("status").eq("event_id", ev.id).eq("user_id", userId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("event_rsvps", error);
  return HEARS_OF_CHANGES.includes(data?.status ?? "") && await viewableOrThrow(sc, { ...ev, state: "open" }, userId);
}

/** Of these events that somebody is going to, those that are called off and that the page still opens to them. */
async function calledOffButOpen(sc: any, userId: string, events: any[]): Promise<Set<string>> {
  const off = events.filter((e) => CALLED_OFF.includes(e.state)).map((e) => ({ ...e, state: "open" }));
  if (off.length === 0) return new Set();
  const open = await filterEventCards({} as import("express").Request, null, sc, { id: userId }, off, new Map(off.map((e) => [e.id, "going"])), undefined, true);
  if (!open) throw new EventAccessUnavailableError("events", "which of the events that were called off are open could not be read");
  return new Set(open.map((e: any) => e.id));
}

/** Its end has passed. A cancelled event without an end is over once the lists would count it as over, or if it has no date at all. */
function isOver(e: any, at: number): boolean {
  if (e.ends_at || !["cancelled", "archived"].includes(e.state)) return Date.parse(e.ends_at ?? "") < at;
  return !e.starts_at || Date.parse(e.starts_at) + HOURS_WITHOUT_AN_END * 3_600_000 <= at;
}

/** For the host or a helper. It is the same for a block, an age or a missing check, so that it tells nothing about the person. */
const approvalRefusal = (refused: EligibilityFail) => refused.unavailable
  ? "We could not check whether this person can join. Please try again." : "This request cannot be approved, because this person cannot join the event.";

/** Takes the events out of a browse list that the person's Compass choices leave out. One they answered, wait for or saved is theirs and stays. */
async function leaveOutUnchosen(sc: NonNullable<ReturnType<typeof getServiceClient>>, userId: string, events: any[], answers: Record<string, string> = {}): Promise<void> {
  const choices = await choicesForRecommendations(sc, userId);
  if (removesNothing(choices) || events.length === 0) return;
  const theirs = await eventsOfTheirs(sc, userId, events.map((event) => event.id));
  for (const [id, answer] of Object.entries(answers)) if (answer && answer !== "cant_go") theirs.add(id);
  const kept = await keepRecommendations(sc, userId, events, (event) => ({ ...recommendedEvent(event), theirs: theirs.has(event.id) }), { choices });
  events.splice(0, events.length, ...kept);
}

/** Of these events the ones the person answered, waits for or saved. What cannot be read is not theirs. */
async function eventsOfTheirs(sc: NonNullable<ReturnType<typeof getServiceClient>>, userId: string, ids: string[]): Promise<Set<string>> {
  const [answered, waiting, saved, lists] = await Promise.all([
    sc.from("event_rsvps").select("event_id").eq("user_id", userId).in("status", ["going", "maybe", "interested"]).in("event_id", ids),
    sc.from("event_waitlist").select("event_id").eq("user_id", userId).in("event_id", ids),
    sc.from("event_saves").select("event_id").eq("user_id", userId).in("event_id", ids),
    sc.from("collections").select("id").eq("owner_id", userId),
  ]);
  const mine = lists.error ? [] : (lists.data ?? []).map((list: any) => String(list.id));
  const { data: collected, error } = await sc.from("collection_items").select("entity_id")
    .eq("entity_type", "event").in("collection_id", mine).in("entity_id", mine.length === 0 ? [] : ids);
  return new Set([
    ...[answered, waiting, saved].flatMap((read) => (read.error ? [] : (read.data ?? []).map((row: any) => String(row.event_id)))),
    ...(error ? [] : (collected ?? []).map((row: any) => String(row.entity_id))),
  ]);
}

/**
 * A page of a browse list. The page is cut out of what this person may see and
 * did not leave out in their Compass choices, from the start of the list each
 * time, so that it is full while there is more and the next one goes on exactly
 * where it ended. The app takes a page that is not full as the end of the list.
 */
async function viewableEventPage(
  req: import("express").Request, res: import("express").Response, sc: NonNullable<ReturnType<typeof getServiceClient>>, user: { id: string },
  browse: () => any, offset: number, limit: number,
): Promise<{ data: any[] | null; error: any } | "answered"> {
  const read = await readUntilEnough<any>((from, to) => browse().range(from, to), async (rows) => {
    await leaveOutUnchosen(sc, user.id, rows);
    if (rows.length === 0) return rows;
    const blocks = await readBlockExclusions(sc, user.id, { among: [...new Set(rows.map((e) => e.host_id as string))].filter(Boolean) }); // no missing host among the ids: the database would refuse the whole read
    if (!blocks.ok) throw new EventAccessUnavailableError("blocks", blocks.reason);
    return await filterEventCards(req, res, sc, user, rows, undefined, blocks, true) ?? null;
  }, { enough: offset + limit, window: 200, most: 2_000 });
  if (!read.data && !read.error) return "answered";
  return { data: read.data && read.data.slice(offset, offset + limit), error: read.error };
}

/** Which of these events the person goes to, or may go to, in one read. */
async function comingAnswers(sc: NonNullable<ReturnType<typeof getServiceClient>>, userId: string, events: any[]): Promise<Record<string, string>> {
  if (events.length === 0) return {};
  const { data, error } = await sc.from("event_rsvps").select("event_id, status").eq("user_id", userId)
    .in("event_id", events.map((event) => event.id)).in("status", ["going", "maybe"]);
  if (error) throw new EventAccessUnavailableError("event_rsvps", error);
  return Object.fromEntries((data ?? []).map((row: any) => [row.event_id, row.status]));
}

/** The answer of the RSVP that a delete ended, or null when there was none. */
const endedAnswer = (rows: unknown): string | null => (Array.isArray(rows) ? rows[0]?.status ?? null : null);

/**
 * Record what became of somebody's place at an event. An appeal about the place reads it back (services/appeals/eventPlace.ts):
 * without the record, a person who withdrew still looks removed, and an answer that a host changed looks like their own.
 * The change itself stands already, so a record that fails twice is reported to the staff and refuses nothing.
 */
async function recordPlaceChange(req: import("express").Request, sc: any, eventId: string, actorId: string, action: PlaceAction | "left_waitlist", metadata: Record<string, unknown> = {}): Promise<void> {
  if (await logEventActivity(sc, eventId, actorId, action, metadata) || await logEventActivity(sc, eventId, actorId, action, metadata)) return;
  req.log?.error({ eventId, action }, "the activity log misses a change of a place at an event: an appeal about it will not show who made it");
}
import type { PlaceAction } from "../services/appeals/eventPlace.js";

/** The cover a draft may name: the host's own upload, an outside image, or what the draft holds already. The rest of a draft is kept as it is sent. */
function draftCoverRefused(cover: unknown, host: string, stored?: unknown): boolean {
  if (cover === undefined || cover === null) return false;
  return typeof cover !== "string" || namesAnotherPersonsFile(cover, host, typeof stored === "string" ? stored : null);
}

/**
 * Whether the event's page shows this person its cover, for the file check (lib/mediaAccess.ts), which asks here and has no rule of
 * its own for it. `ev` is the whole row, because the page's rule decides which columns count. Throws when that could not be read.
 *
 * While an event is not public, "Show cover image to non-members" is its host's own switch (app/events/create). With it off the cover
 * is for whoever takes part, as routes/mediaFile.ts isHeaderPrivate has it for a drawn cover: host, co-host, moderator, going or maybe.
 */
export async function eventPageShowsCover(sc: any, ev: any, userId: string): Promise<boolean> {
  if (!await opensForReader(sc, ev, userId)) return false;
  const may = await checkEventEligibility(sc, ev, userId);
  if (!may.ok && may.unavailable) throw new EventAccessUnavailableError("eligibility", may.message);
  if (!may.ok) return false;
  return ev.visibility === "public" || ev.show_header_publicly !== false || await takesPart(sc, ev.id, userId, ["host", "co_host", "moderator"]);
}

/** The same for the event's photos and the pictures in its posts, which the event shows to whoever takes part (GET /events/:id/media, /posts). */
export async function eventShowsPhotos(sc: any, ev: any, userId: string): Promise<boolean> {
  return await opensForReader(sc, ev, userId) && await takesPart(sc, ev.id, userId, ["host", "co_host"]);
}

/** Somebody with one of these roles at the event, or who said "going" or "maybe". */
async function takesPart(sc: any, eventId: string, userId: string, roles: readonly string[]): Promise<boolean> {
  if (roles.includes(await getEventRole(sc, eventId, userId) ?? "")) return true;
  const { data, error } = await sc.from("event_rsvps").select("status").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("event_rsvps", error);
  return ["going", "maybe"].includes(data?.status ?? "");
}

import { readFirstByIds } from "../lib/idParts.js";
import { chosenCoverFields } from "../lib/visuals/priority.js";

/** A denial that found no open request. One that was denied already is confirmed again, and nobody is told twice. */
async function answerLateDenial(res: any, sc: any, eventId: string, userId: string): Promise<void> {
  const { data, error } = await sc.from("event_join_requests").select("status").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("event_join_requests", error);
  if (data?.status === "denied") { res.json({ ok: true, eventId, userId, action: "deny" }); return; }
  if (!data || data.status === "pending") { sendError(res, "not_found", "No pending join request from this user"); return; }
  sendError(res, "invalid_state_transition", `Request is already ${data.status}`);
}

/**
 * An approval that found no open request: null once it is answered here, or, for one that stopped before the guest got a
 * place, when it was given, and the caller finishes it. What the first approval gave is recorded (recordApproval), and so
 * is every end of a place, so somebody who has left is not put back. Nobody is told or seated twice.
 */
async function earlierApproval(res: any, sc: any, eventId: string, userId: string, door: ApprovalDoor): Promise<string | null> {
  const request = await sc.from("event_join_requests").select("status, reviewed_at").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (request.error) throw new EventAccessUnavailableError("event_join_requests", request.error);
  const status = request.data?.status;
  if (door.requestId && status !== "approved") { sendError(res, "conflict", "This request changed. Refresh the event."); return null; } // read as open or approved a moment ago
  if (!status || status === "pending") { sendError(res, "not_found", "No pending join request from this user"); return null; }
  if (status !== "approved") { sendError(res, "invalid_state_transition", `Request is already ${status}`); return null; }

  const approvedAt: string = request.data.reviewed_at ?? new Date(0).toISOString(), since = Date.parse(approvedAt), log = () => sc.from("event_activity_log").select("action, metadata, created_at").eq("event_id", eventId).order("created_at", { ascending: false });
  const [own, about] = await Promise.all([
    log().eq("actor_id", userId).in("action", ["left", "left_waitlist"]).limit(1),
    log().eq("metadata->>targetUserId", userId.toLowerCase()).in("action", ["join_request_approved", "attendee_removed", "user_blocked"]).limit(50),
  ]);
  if (own.error || about.error) throw new EventAccessUnavailableError("event_activity_log", own.error ?? about.error);
  // The place is read after the log: the other way round, a place that another approval gives in between is in the log only, and looks like one that was left.
  const [seat, queue] = await Promise.all([
    sc.from("event_rsvps").select("status, updated_at").eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
    sc.from("event_waitlist").select("user_id").eq("event_id", eventId).eq("user_id", userId).limit(1),
  ]);
  if (seat.error || queue.error) throw new EventAccessUnavailableError("event_rsvps", seat.error ?? queue.error);
  if (seat.data?.status === "going") { await finishComing(sc, eventId, userId); door.say("approved"); return null; }
  if (queue.data?.length) { door.say("waitlisted"); return null; }
  const hadAPlace = Date.parse(seat.data?.updated_at ?? "") >= since // their own answer, given after the approval
    || [...(own.data ?? []), ...(about.data ?? [])].some((row: any) => row.metadata?.outcome !== "pending_capacity" && (Date.parse(row.created_at) >= since || Date.parse(row.metadata?.approvedAt) === since));
  if (!hadAPlace) return approvedAt;
  sendError(res, "invalid_state_transition", PLACE_ENDED);
  return null;
}
const PLACE_ENDED = "This request was approved before. They have left, answered otherwise or lost the place since, so nothing was changed. They can join again themselves.";

/** What an approval gave, so that the same approval again can tell a guest who has left from one who never got a place (earlierApproval). */
async function recordApproval(req: any, sc: any, eventId: string, actorId: string, userId: string, outcome: "going" | "waitlisted", approvedAt: string): Promise<void> {
  const entry = { targetUserId: userId.toLowerCase(), outcome, approvedAt };
  if (await logEventActivity(sc, eventId, actorId, "join_request_approved", entry) || await logEventActivity(sc, eventId, actorId, "join_request_approved", entry)) return;
  req.log?.error({ eventId, outcome }, "the activity log misses an approval: approving again may give a place back that was left since");
}

/** Counts one use of a share link in one statement (count_event_share_link_use, 4470). Without that function only from the number that was read, so uses at the same time are all counted. */
async function countShareLinkUse(sc: any, link: { id: string; use_count: number | null; max_uses: number | null }): Promise<"counted" | "used_up" | "unread"> {
  const { data: outcome, error: refused } = await sc.rpc("count_event_share_link_use", { p_link_id: link.id });
  if (!refused) return outcome === "counted" || outcome === "used_up" ? outcome : "unread";
  if (refused.code !== "PGRST202" && refused.code !== "42883") return "unread";
  let uses = link.use_count ?? 0;
  for (let tries = 0; tries < 200; tries += 1) {
    if (link.max_uses != null && uses >= link.max_uses) return "used_up";
    const { data, error } = await sc.from("event_share_links").update({ use_count: uses + 1 }).eq("id", link.id).eq("use_count", uses).select("id");
    if (error) return "unread";
    if (affectedRows(data) > 0) return "counted";
    await new Promise((done) => setTimeout(done, Math.random() * Math.min(5 * (tries + 1), 100))); // many at once: not all of them again at the same moment
    const { data: now, error: unread } = await sc.from("event_share_links").select("use_count").eq("id", link.id).maybeSingle();
    if (unread || !now) return "unread";
    uses = now.use_count ?? 0;
  }
  return "unread";
}

/** Somebody who has asked before: nothing was stored and the host is not told again. An answer of the host stands, as for a trip; the person who asked cannot open it again alone. */
async function answerAskedBefore(res: any, sc: any, eventId: string, userId: string): Promise<void> {
  const { data, error } = await sc.from("event_join_requests").select("status").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("event_join_requests", error);
  if (data?.status === "pending") { res.status(201).json({ ok: true, status: "pending" }); return; }
  sendError(res, "conflict", data?.status === "approved" ? "The host has approved your request already. Open the event again to join."
    : data ? "The host declined your request for this event, so it can't be sent again." : "Your request changed meanwhile. Please send it again.");
}

// ── The same tap twice, and answers that come late ────────────────────────────

const PUBLISHED_STATES = ["open", "full", "waitlist", "started"];
const STARTED_NOT_MOVED = "This event has already started. To move it to a later time, postpone it first.";
const ALREADY_STARTED = "This event has already started, so it can't take new RSVPs.";

/** After a write that matched nothing: is the event where this request wanted it? Then another request did the same. */
async function stateIsNow(sc: any, eventId: string, states: readonly string[]): Promise<boolean> {
  const { data, error } = await sc.from("events").select("state").eq("id", eventId).maybeSingle();
  return !error && states.includes((data as any)?.state);
}

/** Cancelled or put away: it is no longer what a host gets again who asks for the same event. */
const ENDED_STATES = ["cancelled", "archived"];

/**
 * What became of a draft. Its event has the id of the draft, so a second publish at the same moment meets the primary key.
 * `live`: that event, or null. `id`: the id for the next one; after a cancellation the draft may become an event again.
 */
async function publishedFrom(sc: any, draftId: string, hostId: string): Promise<{ live: any | null; id: string }> {
  const ids = [draftId.toLowerCase(), ...Array.from({ length: 24 }, (_, n) => secretOnceId("draft", draftId.toLowerCase(), String(n)) ?? randomUUID())];
  const { data, error } = await sc.from("events").select("*").in("id", ids).eq("host_id", hostId);
  if (error) throw new EventAccessUnavailableError("events", error);
  const made: any[] = Array.isArray(data) ? data : [];
  return { live: made.find((e) => !ENDED_STATES.includes(e.state)) ?? null, id: ids.find((id) => !made.some((e) => e.id === id)) ?? randomUUID() };
}

/**
 * Publishing a draft that is an event already. Success only when the event is what was asked for now, and then the draft goes.
 * Otherwise nothing is changed, the host hears where to change it, and a draft that is still there keeps what they wrote.
 */
async function answerPublished(res: any, sc: any, draftId: string, live: any, asked: Record<string, unknown>): Promise<void> {
  if (live.state === "draft") { sendError(res, "conflict", "This event was published before and then postponed. You can publish it again in My Events."); return; }
  if (!sameEvent(live, asked)) { sendError(res, "conflict", "This event is already published. To change it, open it in My Events."); return; }
  const { error } = await sc.from("event_drafts").delete().eq("id", draftId).eq("host_id", live.host_id);
  if (error) logger.error({ err: error, draftId }, "published draft could not be removed");
  res.status(201).json(formatEvent(live, live.host_id, { goingRsvp: true }));
}

/** When this invitation was accepted, if it is. */
async function acceptedAt(sc: any, inviteId: string): Promise<string | null> {
  const { data, error } = await sc.from("event_invites").select("status, updated_at").eq("id", inviteId).maybeSingle();
  return !error && data?.status === "accepted" ? data.updated_at : null;
}

/**
 * What came of an accepted invitation: "waitlisted" while the guest is in the queue; "accepted" when they have answered since,
 * or have left, were removed or blocked since, and then nobody gives them the place back. null: they never got their place.
 */
async function placeSince(sc: any, eventId: string, userId: string, accepted: string): Promise<"accepted" | "waitlisted" | null> {
  const ended = await endedSince(sc, eventId, userId, accepted); // before the place: one that is given in between is then found as a place
  const [seat, queue] = await Promise.all([
    sc.from("event_rsvps").select("status, updated_at").eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
    sc.from("event_waitlist").select("user_id").eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
  ]);
  const unread = ended.error ?? seat.error ?? queue.error;
  if (unread) throw new EventAccessUnavailableError("event_rsvps", unread);
  if (queue.data) return "waitlisted";
  if (seat.data && (seat.data.status === "going" || Date.parse(seat.data.updated_at) >= Date.parse(accepted))) return "accepted";
  return ended.yes ? "accepted" : null;
}

/**
 * Seats a guest whose invitation was accepted at `accepted`. An answer that they gave after that stays as it is. `gone`: they
 * left, or were removed, while this was under way, so the place that was given here is taken back, and no other.
 */
async function seatUnlessAnswered(sc: any, eventId: string, userId: string, accepted: string): Promise<{ error: any; gone?: boolean }> {
  const going = { status: "going", updated_at: new Date().toISOString() };
  let seat = await sc.from("event_rsvps").upsert({ event_id: eventId, user_id: userId, ...going }, { onConflict: "event_id,user_id", ignoreDuplicates: true }).select("user_id");
  if (!seat.error && affectedRows(seat.data) === 0) seat = await sc.from("event_rsvps").update(going).eq("event_id", eventId).eq("user_id", userId).neq("status", "going").lt("updated_at", accepted).select("user_id");
  if (seat.error || affectedRows(seat.data) === 0) return { error: seat.error };
  const ended = await endedSince(sc, eventId, userId, accepted);
  if (ended.error) throw new EventAccessUnavailableError("event_activity_log", ended.error);
  if (!ended.yes) return { error: null };
  const { error } = await sc.from("event_rsvps").delete().eq("event_id", eventId).eq("user_id", userId).eq("updated_at", going.updated_at);
  return { error, gone: true };
}

/** Did they give their place up since then, or did a host take it? */
async function endedSince(sc: any, eventId: string, userId: string, since: string): Promise<{ error: any; yes: boolean }> {
  const log = () => sc.from("event_activity_log").select("created_at").eq("event_id", eventId).gte("created_at", since).limit(1);
  const [own, about] = await Promise.all([
    log().eq("actor_id", userId).in("action", ["left", "left_waitlist"]),
    log().eq("metadata->>targetUserId", userId.toLowerCase()).in("action", ["attendee_removed", "user_blocked"]),
  ]);
  return { error: own.error ?? about.error ?? null, yes: !!own.data?.length || !!about.data?.length };
}

/** Did they leave this event before, and are they out of it now? Whoever waits in the queue again is not. */
async function leftBefore(sc: any, eventId: string, userId: string): Promise<boolean> {
  if (!await isRecorded(sc, eventId, "left", userId)) return false;
  const { data, error } = await sc.from("event_waitlist").select("user_id").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("event_waitlist", error);
  return !data;
}

async function inviteStatusIsNow(sc: any, inviteId: string, status: string): Promise<boolean> {
  const { data, error } = await sc.from("event_invites").select("status").eq("id", inviteId).maybeSingle();
  return !error && (data as any)?.status === status;
}

/** Does the activity log hold this action, by this person where one is named? "No" when it cannot be read: a repeat is then answered as one that finds nothing. */
async function isRecorded(sc: any, eventId: string, action: string, actorId?: string): Promise<boolean> {
  let log = sc.from("event_activity_log").select("id").eq("event_id", eventId).eq("action", action);
  if (actorId) log = log.eq("actor_id", actorId);
  const { data, error } = await log.limit(1);
  return !error && Array.isArray(data) && data.length > 0;
}

/**
 * An event without a limit is not full. When the limit is taken away it opens again, and everybody who waited is offered a
 * place: nobody who comes now takes one from them.
 */
async function openWithoutLimit(sc: any, eventId: string, current: string): Promise<void> {
  if (!["full", "waitlist"].includes(current)) return;
  const opened = await writeEventState(sc, eventId, current, "open");
  if (!opened.ok) { logger.warn({ eventId, from: current, code: opened.code }, "event without a limit: it could not be opened again"); return; }
  offerPlacesToQueue(sc, eventId);
}

/**
 * Offers a place to everybody in the queue of an open event, as far as the waitlist is switched on: without a limit to all of
 * them, and when a limit is set, as many as places are free. Each of them is checked, asked and sent a push one after the
 * other, so nobody's request waits for it: the event is open already, and whoever has no offer yet may answer all the same.
 */
function offerPlacesToQueue(sc: any, eventId: string): void {
  void offerEachPlace(sc, eventId).catch((err) => logger.error({ err, eventId }, "open event: the offers to the queue stopped"));
}

export async function offerEachPlace(sc: any, eventId: string, states = ["open"]): Promise<void> { // `states`: the event has to be in one of them. Somebody who leaves again also has the places of a full event offered (settleReleasedSeat)
  const flag = await readFlagState(sc, "events_waitlist_enabled");
  if (flag !== "on") { if (flag === "unreadable") logger.warn({ eventId }, "offers to the queue: events_waitlist_enabled could not be read — nobody was offered a place"); return; }
  for (let offers = 0; offers < 500; offers += 1) {
    const { data: ev, error } = await sc.from("events").select("state, max_attendees, waitlist_enabled").eq("id", eventId).maybeSingle();
    if (error) { logger.warn({ err: error, eventId, offers }, "offers to the queue: the event could not be read again, so not everybody in the queue was offered a place"); return; }
    if (!states.includes(ev?.state)) return; // it is full again, or it is over
    if (ev.max_attendees !== null) { // a limit is back
      const free = await freePlaces(sc, eventId, ev.max_attendees);
      if (free === null) { logger.warn({ eventId, offers }, "offers to the queue: the free places could not be counted, so not everybody in the queue was offered one"); return; }
      if (free <= 0) { if (ev.state === "open") await closeForQueue(sc, eventId, ev.waitlist_enabled); return; }
    }
    const { outcome } = await promoteNextWaitlisted(sc, eventId, { log: logger });
    if (outcome === "stranded") return; // nobody is left who waits
    if (outcome !== "promoted" && outcome !== "contended") { logger.warn({ eventId, outcome, offers }, "offers to the queue: not everybody in the queue was offered a place"); return; }
  }
}

/** The places of an event with a limit that nobody has and nobody was offered, or null when they could not be counted. */
async function freePlaces(sc: any, eventId: string, max: number, counted?: number): Promise<number | null> {
  const [going, offered] = await Promise.all([counted ?? getGoingCount(sc, eventId), sc.from("event_waitlist").select("user_id").eq("event_id", eventId).gt("offer_expires_at", new Date().toISOString())]);
  return going === null || offered.error || !Array.isArray(offered.data) ? null : max - going - offered.data.length;
}

/**
 * Every place of an open event is taken or offered. It is not open then, also when nobody else waits: whoever comes now is
 * put into the queue instead of being refused. A place that is given up goes to the queue, and without a queue the event
 * opens again (syncEventState; after offers that ran out settleAfterLapsedOffers), as after any full event.
 */
async function closeForQueue(sc: any, eventId: string, waitlist: boolean): Promise<void> {
  const closed = waitlist ? await writeEventState(sc, eventId, "open", "waitlist") : await writeEventState(sc, eventId, "open", "full");
  if (!closed.ok) { logger.warn({ eventId, code: closed.code }, "open event: it could not be closed although every place is taken or offered"); return; }
  await syncEventState(sc, eventId); // a place that was given up in between
}

/**
 * The sweeper removed offers that ran out, and nobody was offered their places: the event opens again, if no other offer is
 * out. It never throws: the offers are gone whatever happens here.
 */
export async function settleAfterLapsedOffers(sc: any, eventId: string): Promise<void> {
  try { await syncEventState(sc, eventId); } catch (err) { logger.error({ err, eventId }, "event after its lapsed offers: whether it can open again could not be settled"); }
}

/**
 * After the start nobody gets a new seat, but whoever answered may still say that they can't come. `false` without an
 * answer sent: refuse as before. An answer that is the stored one already is answered here, and what a stopped request left is finished.
 */
async function mayStillCancel(res: any, sc: any, ev: any, userId: string, status: string): Promise<boolean> {
  if (ev.state !== "started") return false;
  const { data, error } = await sc.from("event_rsvps").select("status").eq("event_id", ev.id).eq("user_id", userId).maybeSingle();
  if (error) throw new EventAccessUnavailableError("event_rsvps", error);
  if ((data as any)?.status === status) { await settleReleasedSeat(sc, ev.id); await syncAttendee(sc, ev.id, userId, status); res.json({ status, eventId: ev.id }); return false; }
  return !!data && status === "cant_go";
}

/**
 * Whoever has no place at an event any more is not in its chat either. Read after the change, and after somebody was put
 * into the chat, so whichever of two requests comes last sees both. The host and co-hosts stay, and so does "maybe", as in
 * the event's call. true: they may be in it.
 */
async function leaveEventChat(sc: any, eventId: string, userId: string): Promise<boolean> {
  try {
    const { data: ev, error } = await sc.from("events").select("chat_thread_id, host_id").eq("id", eventId).maybeSingle();
    if (error) { logger.error({ err: error, eventId, userId }, "event chat: could not be read — whoever left the event may still be in it"); return true; }
    if (!(ev as any)?.chat_thread_id || (ev as any).host_id === userId) return true;
    const [seat, role] = await Promise.all([
      sc.from("event_rsvps").select("status").eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
      sc.from("event_roles").select("role").eq("event_id", eventId).eq("user_id", userId).in("role", ["host", "co_host"]).maybeSingle(),
    ]);
    if (seat.error || role.error) { logger.error({ err: seat.error ?? role.error, eventId, userId }, "event chat: whether they have a place could not be read — whoever left the event may still be in its chat"); return true; }
    if (role.data || ["going", "maybe"].includes(seat.data?.status)) return true;
    await removeUserFromChatThread(sc, (ev as any).chat_thread_id, userId);
    return false;
  } catch (err) {
    logger.error({ err, eventId, userId }, "event chat: leaving it failed — whoever left the event may still be in it");
    return true;
  }
}

/**
 * Invites somebody once. An invitation that they accepted stays accepted while they have a place or wait for one; one that
 * was declined or revoked, or whose guest gave the place up again, is made again; one that still waits is left as it is, and so
 * is one that was accepted without getting a place. `news`: this request made or finished it, so the guest is told now. null:
 * its record in the activity log could not be written, and without that it does not count (inviterHadAuthority). The record
 * has one id for each time the invitation is made, whoever makes it: of two requests at once one writes it, the invitation
 * names that person, and only one tells the guest.
 */
async function inviteOnce(sc: any, eventId: string, inviterId: string, inviteeId: string): Promise<{ error?: any; invite: any; news: boolean | null }> {
  const fresh = { inviter_id: inviterId, status: "pending", updated_at: new Date().toISOString() }, columns = "id, status, inviter_id, updated_at";
  const made = await sc.from("event_invites").upsert({ event_id: eventId, invitee_id: inviteeId, ...fresh }, { onConflict: "event_id,invitee_id", ignoreDuplicates: true }).select(columns);
  if (made.error) return { error: made.error, invite: null, news: null };
  let invite = made.data?.[0];
  if (!invite) {
    const before = await sc.from("event_invites").select(columns).eq("event_id", eventId).eq("invitee_id", inviteeId).maybeSingle();
    if (before.error) return { error: before.error, invite: null, news: null };
    const accepted: string | null = before.data?.status === "accepted" ? before.data.updated_at : null;
    const anew = () => sc.from("event_invites").update(fresh).eq("event_id", eventId).eq("invitee_id", inviteeId);
    const again = !accepted ? await anew().in("status", ["declined", "revoked"]).select(columns)
      : await gavePlaceUp(sc, eventId, inviteeId, accepted) ? await anew().eq("status", "accepted").eq("updated_at", accepted).select(columns) : { data: [], error: null };
    if (again.error) return { error: again.error, invite: null, news: null };
    invite = again.data?.[0];
  }
  if (!invite) {
    const there = await sc.from("event_invites").select(columns).eq("event_id", eventId).eq("invitee_id", inviteeId).maybeSingle();
    if (there.error || !there.data) return { error: there.error ?? { message: "the invitation changed meanwhile" }, invite: null, news: null };
    invite = there.data;
    if (await inviterHadAuthority(sc, { event_id: eventId, inviter_id: invite.inviter_id, invitee_id: inviteeId })
      && (invite.status !== "pending" || await invitedSince(sc, eventId, inviteeId, invite.updated_at))) return { invite, news: false }; // the record of an earlier one, which was declined, is not the record of this one
  }
  // Its record is missing: whoever writes it stands for the invitation.
  const record = onceId("user_invited", invite.id, String(Date.parse(invite.updated_at)));
  const { error } = await sc.from("event_activity_log").insert({ id: record, event_id: eventId, actor_id: inviterId, action: "user_invited", metadata: { inviteeId } });
  if (error && error.code !== "23505") { logger.error({ err: error, eventId }, "invite: its record could not be written"); return { invite, news: null }; }
  let by: string = inviterId;
  if (error) {
    const { data: there, error: unread } = await sc.from("event_activity_log").select("actor_id").eq("id", record).maybeSingle();
    if (unread || !there?.actor_id) { logger.error({ err: unread, eventId }, "invite: its record could not be read"); return { invite, news: null }; }
    by = there.actor_id;
  }
  if (invite.inviter_id === by) return { invite, news: !error };
  const named = await sc.from("event_invites").update({ inviter_id: by }).eq("id", invite.id).eq("inviter_id", invite.inviter_id).select("id");
  if (named.error) { logger.error({ err: named.error, eventId }, "invite: it could not be put in the name of its record"); return { invite, news: null }; }
  return { invite, news: affectedRows(named.data) > 0 }; // the other one of two at once has done it already, and tells them
}

/** Is an invitation of this person recorded that was made at `since` or later? */
async function invitedSince(sc: any, eventId: string, inviteeId: string, since: string): Promise<boolean> {
  const { data, error } = await sc.from("event_activity_log").select("id").eq("event_id", eventId).eq("action", "user_invited")
    .ilike("metadata->>inviteeId", inviteeId).gte("created_at", since).limit(1);
  if (error || !Array.isArray(data)) throw new EventAccessUnavailableError("event_activity_log", error ?? "no answer");
  return data.length > 0;
}

/**
 * Somebody is invited again whose invitation stays accepted. If they have no place and wait for none, they are told, once for
 * each time they accepted: they may have left through an older server, which does not record it, or never got the place.
 * Being told while they cannot answer, or can only wait, does not count as being told that they can come: that is a notice of
 * its own. true: tell them now. null: it could not be recorded that they are told, or not be read whether they may hear of
 * the event or can answer.
 */
async function newsOfAccepted(sc: any, eventId: string, inviterId: string, inviteeId: string, invite: any): Promise<boolean | null> {
  if (await hasPlaceOrWaits(sc, eventId, inviteeId)) return false;
  const mayHear = await mayStillHear(sc, eventId, inviteeId);
  if (mayHear !== true) return mayHear ? null : false;
  const { data: ev, error: unread } = await sc.from("events").select("state, waitlist_enabled, rsvp_closed").eq("id", eventId).maybeSingle();
  if (unread || !ev) { logger.error({ err: unread, eventId }, "invite: whether the guest can answer could not be read"); return null; }
  const can = ev.rsvp_closed ? [] : ev.state === "open" ? ["open"] : ["full", "waitlist"].includes(ev.state) && ev.waitlist_enabled ? ["queue"] : [];
  const { error } = await sc.from("event_activity_log").insert({ id: onceId("user_invited_again", invite.id, String(Date.parse(invite.updated_at)), ...can), event_id: eventId, actor_id: inviterId, action: "user_invited", metadata: { inviteeId } });
  if (error && error.code !== "23505") { logger.error({ err: error, eventId }, "invite: that the guest is invited again could not be recorded"); return null; }
  return !error;
}

/** Did they have the place that this invitation gave them, and give it up since? Whoever never got one still has the invitation. */
async function gavePlaceUp(sc: any, eventId: string, userId: string, accepted: string): Promise<boolean> {
  return !await hasPlaceOrWaits(sc, eventId, userId) && await placeSince(sc, eventId, userId, accepted) !== null;
}

/** Has this person answered "going", "maybe" or "interested", or do they wait for a place? */
async function hasPlaceOrWaits(sc: any, eventId: string, userId: string): Promise<boolean> {
  const [seat, waits] = await Promise.all([
    sc.from("event_rsvps").select("status").eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
    sc.from("event_waitlist").select("user_id").eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
  ]);
  if (seat.error) throw new EventAccessUnavailableError("event_rsvps", seat.error);
  if (waits.error) throw new EventAccessUnavailableError("event_waitlist", waits.error);
  return !!waits.data || (!!seat.data && seat.data.status !== "cant_go");
}

const instant = (at: unknown): number | null => (at ? Date.parse(String(at)) : null);
/** What an event row holds that its host did not choose. */
const NOT_CHOSEN = ["id", "host_id", "state", "header_image_source", "header_image_generated_id", "header_image_attribution", "header_image_updated_at"];

/** Is this stored event what `asked` (a row as it would be stored) asks for, in everything? One difference, and it is another event. */
function sameEvent(stored: any, asked: Record<string, unknown>): boolean {
  return Object.entries(asked).every(([column, value]) => {
    const want = value ?? null, has = stored[column] ?? null;
    if (NOT_CHOSEN.includes(column) || want === has) return true;
    if (want === null) return column === "cover_url" && !!stored.header_image_generated_id; // drawn for it since
    if (has === null) return false;
    if (typeof want === "number") return Math.abs(Number(has) - want) < (column === "trust_score_min" ? 0.0051 : 1e-9); // stored with two places
    return column === "starts_at" || column === "ends_at" ? instant(has) === instant(want) : Array.isArray(want) && JSON.stringify(has) === JSON.stringify(want);
  });
}

/** A stored event as the form that asked for it: what a publish that names only some settings is completed with. */
function askedOf(stored: any): Record<string, unknown> {
  const form = Object.entries(stored).filter(([column, value]) => value !== null && !(column === "cover_url" && stored.header_image_generated_id));
  return Object.fromEntries(form.map(([column, value]) => [column.replace(/_([a-z])/g, (_, c) => c.toUpperCase()), column === "trust_score_min" ? Number(value) : value]));
}

/** The host's own live event that is exactly this one, or null: a create that is sent again is answered with it. */
async function sameEventMade(sc: any, hostId: string, asked: Record<string, unknown>): Promise<any | null> {
  const { data, error } = await sc.from("events").select("*").eq("host_id", hostId).eq("title", asked.title).eq("starts_at", asked.starts_at).not("state", "in", '("draft","cancelled","archived")').limit(200);
  if (error || !Array.isArray(data)) return null;
  return data.find((e: any) => sameEvent(e, asked)) ?? null;
}

/**
 * The id of an event that is published as it is made: one for each host, place and hour (without a place: for everything the
 * host chose), so two requests at the same moment meet the primary key, also those of an app that sends no key of its own.
 * Nobody else can work it out: whoever could would find a private event by trying places and hours. An id whose event
 * was cancelled or changed since is spent, and the next one is taken. null when they could not be read or made: then the
 * database chooses, and only the check before counts.
 */
async function idForEvent(sc: any, hostId: string, asked: Record<string, any>): Promise<string | null> {
  const at = instant(asked.starts_at), placeOf = (e: any) => e.location_name?.trim().toLowerCase() ?? "", place = placeOf(asked);
  const all = Object.entries(asked).filter(([column]) => !NOT_CHOSEN.includes(column)).map(([column, value]) => [column, column === "starts_at" || column === "ends_at" ? instant(value) : value ?? null]);
  const ids = Array.from({ length: 25 }, (_, n) => secretOnceId("event", hostId, String(at), ...(place ? [place] : ["", JSON.stringify(all)]), String(n))).filter((id): id is string => id !== null);
  if (!ids.length) return null;
  const { data, error } = await sc.from("events").select("*").in("id", ids);
  if (error || !Array.isArray(data)) return null;
  const spent = new Set(data.filter((e: any) => e.state === "draft" || ENDED_STATES.includes(e.state) || instant(e.starts_at) !== at || placeOf(e) !== place || (!place && !sameEvent(e, asked))).map((e: any) => e.id));
  return ids.find((id) => !spent.has(id)) ?? null;
}

/**
 * onceId for what a stranger could guess the parts of. The parts are sealed with a key made from the server's session secret,
 * which every server has (lib/envValidation.ts), so each of them finds the same id again and nobody else does. With another
 * secret there are other ids: then only a repeat across that change is not recognised. null without a secret.
 */
function secretOnceId(...parts: string[]): string | null {
  const secret = process.env.SESSION_SECRET;
  return secret ? onceId(createHmac("sha256", createHmac("sha256", secret).update("event-once-id:v1").digest()).update(JSON.stringify(parts)).digest("hex")) : null;
}

/** Whoever left is out of the list of attendees, the call and the chat. Read after that: who has answered again meanwhile stays on the list. */
async function endAttendance(sc: any, eventId: string, userId: string): Promise<void> {
  await syncAttendee(sc, eventId, userId, null);
  const { data, error } = await sc.from("event_rsvps").select("status").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) logger.warn({ err: error, eventId, userId }, "after leaving: a new answer could not be read — whoever answered again may miss from the list of attendees");
  else if (data) await syncAttendee(sc, eventId, userId, data.status);
}

/** The answer is gone already. The request that ended it may have stopped after that, so the rest is done here. Safe to repeat. */
async function finishLeaving(sc: any, eventId: string, userId: string): Promise<void> {
  await endAttendance(sc, eventId, userId);
  await settleReleasedSeat(sc, eventId);
}

/**
 * They are coming already. The request that gave them the place may have stopped after that, so the rest is done here: the
 * count, the state, and their place on the list of attendees. Writes only what is missing; who has left meanwhile is off the list again.
 */
async function finishComing(sc: any, eventId: string, userId: string): Promise<void> {
  await settleCommittedSeat(sc, eventId);
  const { data: listed, error } = await sc.from("event_attendees").select("user_id").eq("event_id", eventId).eq("user_id", userId).maybeSingle();
  if (error) logger.warn({ err: error, eventId, userId }, "admission retry: the list of attendees could not be read — it is left as it is");
  if (error || listed) return;
  await syncAttendee(sc, eventId, userId, "going");
  if (!await isGoingAttendee(sc, eventId, userId)) await endAttendance(sc, eventId, userId);
}

/** Offers the place that somebody left to the queue. Another request was faster with the next person ("contended"): then every place that is still free is offered. */
async function offerLeftPlace(sc: any, eventId: string, req: any): Promise<true | "offered"> {
  const promotion = await promoteNextWaitlisted(sc, eventId, req);
  if (promotion.outcome === "contended") await offerEachPlace(sc, eventId, ["full", "waitlist"]);
  return freedSeatAfterPromotion(promotion, eventId, req);
}
