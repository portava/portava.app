/**
 * Telegraph §3 Shared Context Rail + §2.2 conversation header.
 *
 *   GET /api/threads/:threadId/shared-context
 *        §3.4's `TelegraphSharedContextProjection` for the calling member,
 *        plus §11.2's rail mode and collapsed summary.
 *
 *   GET /api/threads/:threadId/conversation-header
 *        §2.2's header contract: "User / Crew name · availability · safe
 *        presence". The name half already existed client-side; the two halves
 *        that did not are what this returns.
 *
 * ── AUTHORIZATION ───────────────────────────────────────────────────────────
 * Active thread membership is verified on every call, from
 * `message_thread_members` with `left_at IS NULL`, and a failed read is a 500
 * — never an empty rail, which would read to the caller as "you share nothing
 * with this person" and is a different (and wrong) statement.
 *
 * ── WHAT IS DELIBERATELY NOT HERE ───────────────────────────────────────────
 * No read of `messages`. §3.2 forbids inferring mutuality from chat, and the
 * projection service refuses any candidate that does not come from one of five
 * canonical tables; this route never gives it the chance, because it never
 * opens the message table at all.
 *
 * Safe presence is read ONLY for the thread's own canonical context (a trip
 * thread's trip, a circle thread's circle) and only through
 * `canViewCirclePresenceBatch`, the existing consent guard. `needs_help` is
 * never selected and never returned — `routes/circle.ts:1-14` states that rule
 * and this route obeys it.
 */
import { circlePresenceExpired, circlePresenceExpiresAt, withoutEndedPlace } from "../lib/circlePresenceExpiry.js"; import { shapePresence } from "../lib/circleResponseShaper.js";
import { Router } from "express";
import type { SupabaseClient } from "@supabase/supabase-js"; import { threadBelongsTo } from "../services/telegraph/threadBelongsTo.js"; import { planTimesById } from "../server/trips/planItemTimes.js"; import { nextShown, storedMs, type ItemTime } from "../domain/trips/services/PlanItemTime.js";
import { isAcceptedTripMember, isLiveTripMember, requireUser, sendError } from "../lib/http.js"; import { confirmedOnTripNow } from "../services/telegraph/onTripNow.js";
import { asyncHandler } from "../lib/asyncHandler.js"; import { availabilityWithheldOwners } from "../services/telegraph/availabilityInvisibility.js"; // §4.3: invisible mode withholds the header's availability
import { logger as rootLogger } from "../lib/logger.js"; import { isExcluded, readBlockExclusions } from "../lib/exclusionSet.js"; import { seatErrorCode, withoutBlockedSeats } from "../lib/circleSeat.js";
import {
  buildSharedContextProjection,
  railModeFor,
  collapsedSummary,
} from "../services/telegraph/sharedContext.js";
import {
  projectPublicWindows, windowRelationshipFromEdges,
  type ViewerRelationship,
} from "../services/passport/OpenToPlansService.js"; import { canMessage } from "../lib/messagingPermissions.js"; // the header's window relationship (§45f)
import { isFlagEnabled } from "../lib/featureFlags.js"; import { getServiceClient } from "../lib/supabase.js"; import { planItemAccessFor } from "../server/trips/privateAnchorShares.js"; import { withholdDecidedPlanItems } from "../domain/trips/policies/privateAnchorAccess.js"; import { isLayoverRow, isSomebodyElsesLayover } from "../domain/trips/policies/layoverInPlan.js"; // census-trips §85 (R1): the trip-context door
import { canViewCirclePresenceBatch } from "../lib/circleAccessGuard.js"; import { nameVisibilitySet, presentedName, resolveHandle } from "../lib/publicIdentity.js"; // census-telegraph T295 §45c: the header identity

const log = rootLogger.child({ route: "telegraphSharedContext" });
const router = Router();

const UUID = /^[0-9a-f-]{36}$/i;
const OPEN_TO_PLANS_FLAG = "open_to_plans_windows_enabled";

/** Cap on how many other members a group rail resolves against. */
export const MAX_RAIL_PARTICIPANTS = 50;

interface ThreadContext {
  threadId: string;
  threadType: string;
  tripId: string | null;
  circleOwnerId: string | null; title: string | null;
  /** Every currently-active member, viewer included. */
  participantIds: string[];
}

type LoadResult =
  | { ok: true; ctx: ThreadContext }
  | {
      ok: false;
      code: "not_found" | "forbidden" | "db_error" | "degraded_unavailable";
      message: string;
    };

/**
 * Active membership + thread shape, in two reads whose errors are both
 * observed. A dropped error here would turn a database blip into "you are not
 * a member", which is the wrong refusal and the wrong status code.
 */
async function loadThreadContext(
  client: SupabaseClient,
  threadId: string,
  viewerId: string,
): Promise<LoadResult> {
  const { data: membership, error: mErr } = await withoutBlockedSeats(client, { threadId, userId: viewerId }, client
    .from("message_thread_members")
    .select("user_id, left_at")
    .eq("thread_id", threadId)
    .eq("user_id", viewerId)
    .maybeSingle());
  if (mErr)
    return {
      ok: false,
      code: seatErrorCode(mErr),
      message: mErr.message ?? "membership read failed",
    };
  if (!membership || (membership as any).left_at !== null) {
    return {
      ok: false,
      code: "forbidden",
      message: "Not an active member of this thread",
    };
  }

  const { data: thread, error: tErr } = await client
    .from("message_threads")
    .select("id, thread_type, trip_id, circle_owner_id, title")
    .eq("id", threadId)
    .maybeSingle();
  if (tErr)
    return {
      ok: false,
      code: "db_error",
      message: tErr.message ?? "thread read failed",
    };
  if (!thread)
    return { ok: false, code: "not_found", message: "Thread not found" };

  const { data: members, error: allErr } = await client
    .from("message_thread_members")
    .select("user_id, left_at")
    .eq("thread_id", threadId)
    .is("left_at", null)
    .limit(MAX_RAIL_PARTICIPANTS + 1);
  if (allErr)
    return {
      ok: false,
      code: "db_error",
      message: allErr.message ?? "members read failed",
    };

  const participantIds = [
    ...new Set(
      ((members ?? []) as any[])
        .map((m) => m.user_id as string)
        .filter(Boolean),
    ),
  ].slice(0, MAX_RAIL_PARTICIPANTS);
  if (!participantIds.includes(viewerId)) participantIds.push(viewerId);

  return {
    ok: true,
    ctx: {
      threadId,
      threadType: (thread as any).thread_type ?? "direct",
      tripId: (thread as any).trip_id ?? null,
      circleOwnerId: (thread as any).circle_owner_id ?? null, title: (thread as any).title ?? null,
      participantIds,
    },
  };
}

// ── GET /api/threads/:threadId/shared-context ────────────────────────────────

router.get(
  "/threads/:threadId/shared-context",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const loaded = await loadThreadContext(client, threadId, user.id);
    if (!loaded.ok) {
      sendError(res, loaded.code, loaded.message);
      return;
    }

    const result = await buildSharedContextProjection(client, {
      conversationId: threadId,
      viewerId: user.id,
      participantIds: loaded.ctx.participantIds,
    });

    if (result.problems.length > 0) {
      log.warn(
        { threadId, problems: result.problems },
        "shared-context resolved with failed reads",
      );
    }

    res.status(200).json({
      sharedContext: result.projection,
      railMode: railModeFor(result.projection),
      collapsedSummary: collapsedSummary(result.projection),
      // A rail built on a failed read is INCOMPLETE, and says so, rather than
      // presenting an empty rail as the truthful answer "nothing is shared".
      incomplete: result.problems.length > 0,
      refusedCount: result.refusals.length, cancellations: result.cancellations, // census-telegraph T264: shared events this viewer attended that were cancelled — the id and the word, beside the projection
    });
  }),
);

// ── GET /api/threads/:threadId/conversation-header ───────────────────────────

interface HeaderParticipant {
  userId: string;
  /**
   * §4's hard rule: AVAILABLE is not ONLINE, not NEARBY and not SHARING
   * LOCATION. These three fields are read from three different stores with
   * three different consents and are never merged into one flag.
   */
  availability: {
    enabled: boolean;
    state: string | null;
    intents: string[];
    expiresAt: string | null;
  };
  safePresence: {
    /** Coarse, consented, never coordinates. */
    label: string | null;
    venue: string | null;
    checkedIn: boolean;
    stale: boolean;
    expiresAt: string | null;
  } | null;
  /**
   * WHO this is, as the server presents a person to someone else (census-telegraph
   * T295, §45c): the handle, the avatar, and a NAME only when they chose to show
   * it (`profile_privacy_settings.show_real_name`, lib/publicIdentity.ts — the
   * rule GET /me/threads applies). The DM header read `profiles` directly and
   * showed `name` whatever that choice was. Null when profiles could not be read:
   * a failed read discloses nothing and the header shows the thread title alone.
   */
  identity: { handle: string | null; name: string | null; avatarUrl: string | null } | null;
}

router.get(
  "/threads/:threadId/conversation-header",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const loaded = await loadThreadContext(client, threadId, user.id);
    if (!loaded.ok) {
      sendError(res, loaded.code, loaded.message);
      return;
    }
    const ctx = loaded.ctx;
    const others = ctx.participantIds.filter((p) => p !== user.id);

    // ── the block, EITHER way: read first, because it governs every axis ──────
    // (re-verification 4, §45d.3; verification of a58aa01d3f, finding 1, §45f.)
    // A blocked person cannot read the blocker's profile at all
    // (`profiles_select`), so NOTHING about the other person crosses a block on
    // this header: not who they are, and not whether they are free. `null` = a
    // block read failed, and every per-person axis then withholds for every
    // participant — "could not check" is not "no block".
    let blocked: ReadonlySet<string> | null = new Set<string>();
    let profileRows: Array<Record<string, unknown>> | null = [];
    if (others.length > 0) {
      const [profilesRes, iBlockedRes, blockedMeRes] = await Promise.all([
        client.from("profiles").select("id, handle, username, name, display_name, full_name, avatar_url, is_private").in("id", others),
        readBlockExclusions(client, user.id, { among: others }), // census-telegraph T220: the shared reader — BOTH directions over `others`, through the same (user) client, chunked
        null, // `blockedMeRes`: the inbound direction is read inside the shared reader above; the slot keeps the line §45d.3 cites (:262) as it was
      ]);
      if (!iBlockedRes.ok) {
        log.warn({ threadId, message: iBlockedRes.reason }, "block state unreadable; the header shows no identity and no availability");
        blocked = null;
      } else {
        // Every counter-party of a block row between the viewer and the others,
        // either way — what the two maps that stood here collected. A thrown read,
        // a non-list answer or a row naming no counter-party is now `ok: false`.
        blocked = iBlockedRes.ids; void blockedMeRes;
      }
      if (profilesRes.error) {
        log.warn({ threadId, message: profilesRes.error.message }, "header identities unreadable; header shows the thread title alone");
        profileRows = null;
      } else {
        profileRows = (profilesRes.data ?? []) as Array<Record<string, unknown>>;
      }
    }

    // ── availability (§4, the AVAILABLE axis) ──────────────────────────────────
    const windowsEnabled = await isFlagEnabled(client, OPEN_TO_PLANS_FLAG); const invisibleOwners = windowsEnabled ? await availabilityWithheldOwners(others) : new Set<string>(); // §4.3 invisible mode; null = unreadable, and every window is withheld

    const participants: HeaderParticipant[] = []; const viewerOnTrip = windowsEnabled && ctx.threadType === "trip" && await confirmedOnTripNow(client, ctx.tripId, user.id);
    for (const other of others) {
      let state: string | null = null;
      let intents: string[] = [];
      let expiresAt: string | null = null;
      // Never across a block, either way, and never while the block state is unknown.
      if (windowsEnabled && blocked !== null && !blocked.has(other) && invisibleOwners !== null && !invisibleOwners.has(other)) {
        // §4.3 "Availability expires automatically and revokes across Telegraph,
        // Discovery and Compass" — expiry is re-evaluated HERE, on the read, by
        // the same predicate Passport uses. A stalled sweep cannot leave a stale
        // window rendering as current on this surface.
        const relationship = await windowRelationshipFor(client, ctx.threadType === "circle" || (viewerOnTrip && await confirmedOnTripNow(client, ctx.tripId, other)), user.id, other);
        const windows = await projectPublicWindows(client, other, relationship);
        const active = windows[0] ?? null;
        if (active) {
          state =
            active.socialAvailability ??
            (active.openToPlans ? "open" : "not_open");
          intents = active.intents ?? [];
          expiresAt = active.expiresAt ?? active.endAt ?? null;
        }
      }
      participants.push({
        userId: other,
        availability: { enabled: windowsEnabled, state, intents, expiresAt },
        safePresence: null,
        identity: null,
      });
    }

    // ── identity (census-telegraph T295, §45c; re-verification 4, §45d) ───────
    // The server's projection of each other participant, so the client never
    // reads `profiles` for the header. It applies the rule the client's old read
    // got from `profiles_select`, because this read uses the service client: a
    // profile is shown when no block stands EITHER WAY and it is not private, or
    // when no block stands and the two are friends. Every input fails CLOSED — an
    // unreadable block read withholds every identity, an unreadable friendship
    // read withholds the private ones. Names follow show_real_name; a failed
    // privacy read hides every name (nameVisibilitySet fails closed).
    if (others.length > 0 && blocked !== null && profileRows !== null) {
      const blockedIds = blocked;
      const privateIds = profileRows
        .filter((r) => r.is_private === true && !blockedIds.has(String(r.id)))
        .map((r) => String(r.id));
      let friends: Set<string> | null = new Set();
      if (privateIds.length > 0) {
        const [{ data: asA, error: asAErr }, { data: asB, error: asBErr }] = await Promise.all([
          client.from("user_friendships").select("user_b").eq("user_a", user.id).in("user_b", privateIds),
          client.from("user_friendships").select("user_a").eq("user_b", user.id).in("user_a", privateIds),
        ]);
        friends = asAErr || asBErr ? null : new Set<string>([
          ...((asA ?? []) as Array<{ user_b?: unknown }>).map((r) => String(r.user_b)),
          ...((asB ?? []) as Array<{ user_a?: unknown }>).map((r) => String(r.user_a)),
        ]);
      }
      const nameAllowed = await nameVisibilitySet(client, others);
      const byId = new Map<string, Record<string, unknown>>();
      for (const row of profileRows) byId.set(String(row.id), row);
      for (const p of participants) {
        const row = byId.get(p.userId);
        if (!row || blockedIds.has(p.userId)) continue;
        if (row.is_private === true && !(friends?.has(p.userId) ?? false)) continue;
        p.identity = {
          handle: resolveHandle(row),
          name: presentedName(row, nameAllowed.has(p.userId)),
          avatarUrl: typeof row.avatar_url === "string" ? row.avatar_url : null,
        };
      }
    }

    // ── safe presence (§2.2, the SAFE PRESENCE axis) ───────────────────────────
    // Only inside the thread's own canonical context, only through the existing
    // consent guard, and never `needs_help`.
    const contextType: "trip" | "event" | null = ctx.tripId ? "trip" : null;
    const contextId = ctx.tripId;
    if (contextType && contextId && others.length > 0) {
      const access = await canViewCirclePresenceBatch(
        client,
        user.id,
        others,
        contextType,
        contextId,
      );
      const visible = others.filter((o) => access.get(o)?.allowed === true);
      if (visible.length > 0) {
        const { data: presence, error: pErr } = await client
          .from("circle_presence")
          .select(
            "user_id, status, status_label, approximate_label, venue_label, checked_in, is_stale, expires_at, last_seen_at, updated_at",
          )
          .eq("context_type", contextType)
          .eq("context_id", contextId)
          .in("user_id", visible);
        if (pErr) {
          log.warn(
            { threadId, message: pErr.message },
            "circle_presence read failed; header omits safe presence",
          );
        } else {
          const byUser = new Map<string, any>();
          for (const row of (presence ?? []) as any[])
            byUser.set(row.user_id as string, row);
          for (const p of participants) {
            const row = byUser.get(p.userId);
            if (!row || row.status === "paused" || circlePresenceExpired(row)) continue; // whoever is paused has stopped sharing
            // As in the circle's own list: what the person chose to show there, and no place whose time is over.
            const shaped = shapePresence({ userId: p.userId, avatarUrl: null, displayName: "", username: "" }, withoutEndedPlace(row),
              access.get(p.userId)?.visibilityMode ?? "status_only", Boolean(row.is_stale || access.get(p.userId)?.isStale), { type: contextType, id: contextId });
            p.safePresence = {
              label: shaped.statusLabel ?? shaped.approximateLabel,
              venue: shaped.venueLabel,
              checkedIn: shaped.venueLabel !== null, // the app writes "At …" before the words
              stale: shaped.isStale,
              expiresAt: circlePresenceExpiresAt(row),
            };
          }
        }
      }
    }

    res.status(200).json({
      threadId,
      threadType: ctx.threadType,
      participants,
      availabilityEnabled: windowsEnabled, ...await threadBelongsTo(client, ctx, user.id), // its name, and the trip, circle or event it belongs to
    });
  }),
);

/**
 * The §7 relationship an availability window's audience policy is tested
 * against, for ONE other participant of this thread (verification of
 * a58aa01d3f, finding 1). It used to be `follower` for every direct-thread
 * counterpart, so a followers-only window reached someone who does not follow
 * its owner.
 *
 *   trip / circle  `crew`: in a trip's chat only while both are on the trip now.
 *   direct         `follower` only when the viewer FOLLOWS the window's owner:
 *                  the edge `canMessage` reads for a recipient's own "followers"
 *                  setting (`senderFollowsRecipient` — "a follower of the
 *                  recipient is someone whose following_id = recipient.id",
 *                  lib/messagingPermissions.ts). Otherwise `public`, which
 *                  admits public windows only.
 *
 * FAIL-CLOSED: `canMessage` observes each read's error, and an unreadable
 * follow edge — or a block or settings read, which empty the whole context —
 * reads as "not a follower". That under-reads someone else's availability
 * rather than over-reading it. Logged; the header has no degraded field.
 */
async function windowRelationshipFor(
  client: SupabaseClient,
  sameCrew: boolean,
  viewerId: string,
  ownerId: string,
): Promise<ViewerRelationship> {
  if (sameCrew) return "crew";
  const verdict = await canMessage(client, viewerId, ownerId);
  if (verdict.degraded === true || verdict.reason === "unavailable") {
    log.warn({ ownerId, reason: verdict.reason ?? null }, "follow edge not established; availability read as public only");
  }
  // Lead ruling D-103: a followers window is the MUTUAL follows' (viewer = sender, owner = recipient).
  return windowRelationshipFromEdges({ viewerFollowsOwner: verdict.relationship_context.senderFollowsRecipient, ownerFollowsViewer: verdict.relationship_context.recipientFollowsSender }); // D-103 + L3
}

// ── GET /api/threads/:threadId/discover-together ────────────────────

/** How far ahead "what could we do" looks, when the caller names no window. */
export const DISCOVER_TOGETHER_DEFAULT_HOURS = 12;
/** The furthest ahead it will look. */
export const DISCOVER_TOGETHER_MAX_HOURS = 72;

/** One thing the conversation could do, and WHY it is in the set. */
interface Opportunity {
  objectId: string;
  objectType: string;
  title: string;
  startsAt: string | null;
  endsAt: string | null;
  orderBand: string;
  /**
   * The three inputs §20's Discovery row names, per item, so a client can say
   * why rather than presenting a ranked list nobody can question. `availability`
   * is false when nobody's availability was readable — which is NOT the same as
   * nobody being free, and `availabilityEntitled` below says which it was.
   */
  admittedBy: { context: true; time: boolean; availability: boolean };
  /** Members whose live availability overlaps the window. Never a status label. */
  availableParticipantIds: string[];
}

/**
 * §20 Discovery — "Discover Together; shared opportunity set from availability,
 * time and context".
 *
 * census-telegraph T266: "Sharing a discovery card is not 'Discover Together'.
 * No shared opportunity set exists; Telegraph reads neither availability nor
 * time context."
 *
 * ── WHAT THIS IS, AND THE HALF IT IS NOT ───────────────────────────────
 * It is a SET, intersected from the three inputs the row names, and each item
 * carries which of the three admitted it. The set is drawn from the
 * conversation's own §3 shared context — the trips, plans, events, bookings and
 * want-to-do items these people already share — and NOT from Discovery's
 * candidate corpus. Ranking and proximity belong to another surface and this
 * route does not reach into them; a reader who requires the Discovery corpus
 * should read T266 as unbuilt rather than partial.
 *
 * ── AVAILABILITY IS READ ONLY WHERE SOMETHING ALREADY ENTITLES IT ──────────
 * A person's availability is theirs. This route invents no new entitlement: it
 * reads other members' quick availability only on a TRIP thread, and only after
 * re-verifying a CURRENT place on the trip for the viewer AND for each other
 * member — which is exactly the gate `GET /api/trips/:tripId/availability`
 * already runs for the same data. The double check is the point, and it is
 * T262's: the thread roster and the trip roster are not written in one
 * transaction (T319), so a removed crew member is on the roster until a sync
 * runs, and trusting the roster would leak their availability to a trip they
 * have left.
 *
 * On a direct or circle thread the availability input is simply ABSENT and the
 * response says `availabilityEntitled: false`. Building a new gate for those
 * shapes is a privacy decision, not a coding one, and it is not this route's to
 * take.
 *
 * ── EXPIRY IS RE-EVALUATED HERE ───────────────────────────────────
 * §4.3: "Availability expires automatically and revokes across Telegraph,
 * Discovery and Compass." A row past its `expires_at` is dropped on this read
 * as well as being swept, so a stalled sweep cannot put a stale FREE NOW into
 * an opportunity set. Both halves, deliberately — the sweep is what makes the
 * event fire, this is what makes the answer right.
 *
 * ── THE DAY FRAME IS UTC AND SAYS SO ───────────────────────────────
 * The window is an explicit number of hours from now, stated in the response,
 * rather than "tonight" — census T423 records that this tree cannot compute a
 * destination-local day, and a surface that implied one would be wrong for
 * exactly the travellers it is for.
 */
router.get(
  "/threads/:threadId/discover-together",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const hoursRaw = Number.parseInt(String(req.query.hours ?? ""), 10);
    const hours =
      Number.isFinite(hoursRaw) && hoursRaw > 0 && hoursRaw <= DISCOVER_TOGETHER_MAX_HOURS
        ? hoursRaw
        : DISCOVER_TOGETHER_DEFAULT_HOURS;

    const loaded = await loadThreadContext(client, threadId, user.id);
    if (!loaded.ok) {
      sendError(res, loaded.code, loaded.message);
      return;
    }
    const ctx = loaded.ctx;
    const others = ctx.participantIds.filter((p) => p !== user.id);

    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const windowEnds = new Date(nowMs + hours * 3600_000);

    // ── input 1: CONTEXT ───────────────────────────────────────
    const context = await buildSharedContextProjection(client, {
      conversationId: threadId,
      viewerId: user.id,
      participantIds: ctx.participantIds,
      now: nowDate,
    });
    const problems = [...context.problems];

    // ── input 2: AVAILABILITY ─────────────────────────────────
    let availabilityEntitled = false;
    let availableParticipantIds: string[] = [];

    if (ctx.tripId && others.length > 0 && others.length <= MAX_RAIL_PARTICIPANTS) {
      try {
      const viewerIsCrew = await isLiveTripMember(client, ctx.tripId, user.id);
      if (viewerIsCrew) {
        const crew: string[] = [];
        for (const other of others) {
          // Re-verified per member. See the header: the thread roster is not
          // the trip roster, and the difference is somebody who has left.
          if (await isLiveTripMember(client, ctx.tripId, other)) crew.push(other);
        }
        const [blocks, hidden] = await Promise.all([readBlockExclusions(client, user.id, { among: crew }), availabilityWithheldOwners(crew)]); if (!blocks.ok || hidden === null) throw new Error("blocks or paused sharing could not be read"); availabilityEntitled = true; // nobody across a block and nobody who paused sharing is named as free
        const subjects = [user.id, ...crew.filter((id) => !isExcluded(blocks, id) && !hidden.has(id))];
        const { data: quick, error: qErr } = await client
          .from("quick_availability_status")
          .select("user_id, status, expires_at")
          .in("user_id", subjects);
        if (qErr) {
          // NOT an empty availability set. "Nobody is free" and "we could not
          // look" are different answers, and only one of them should stop a
          // group making a plan.
          log.warn({ threadId, message: qErr.message }, "discover-together availability read failed");
          problems.push({ resolver: "quickAvailability", message: qErr.message ?? "read failed" });
          availabilityEntitled = false;
        } else {
          const nowIso = nowDate.toISOString();
          availableParticipantIds = ((quick as any[]) ?? [])
            // §4.3 re-evaluated on the read, and `busy` is not availability.
            .filter((r) => String(r.expires_at ?? "") > nowIso && String(r.status) !== "busy")
            .map((r) => String(r.user_id))
            .sort();
        }
      }
      } catch (err) {
        // `requireTripMember` THROWS on an unreadable `trip_members` rather
        // than returning false, and §17.1 records what happens when that throw
        // is turned into "not a member": a whole crew is evicted. It is not
        // turned into that here, and it is not turned into a 500 either — the
        // context half of this answer is still correct and still useful. The
        // availability half is dropped, which is the FAIL-CLOSED direction, and
        // the response reports that it could not be established.
        log.warn({ threadId, err }, "discover-together crew re-verification unavailable");
        availabilityEntitled = false;
        availableParticipantIds = [];
        problems.push({ resolver: "tripCrew", message: "crew membership unreadable" });
      }
    }

    // ── input 3: TIME, and the intersection ──────────────────────────
    const candidates = [
      ...context.projection.now,
      ...context.projection.upcoming,
      ...context.projection.unresolved,
    ];
    const opportunities: Opportunity[] = [];
    for (const item of candidates) {
      const startsMs = item.startsAt ? Date.parse(item.startsAt) : NaN;
      const endsMs = item.endsAt ? Date.parse(item.endsAt) : NaN;
      // An UNRESOLVED item — a want-to-do with no date — is in the set and its
      // `time` flag is false. Dropping it would make "discover together" mean
      // "things already scheduled", which is the opposite of the request.
      const inWindow = Number.isFinite(startsMs)
        ? startsMs <= windowEnds.getTime() && (Number.isFinite(endsMs) ? endsMs >= nowMs : startsMs >= nowMs - 3600_000)
        : false;
      const timed = Number.isFinite(startsMs);
      if (timed && !inWindow) continue; if (String(item.status ?? "").toLowerCase() === "cancelled") continue; // census-telegraph T132/T263: a cancelled object is news the rail promotes, never an opportunity
      opportunities.push({
        objectId: item.objectId,
        objectType: item.objectType,
        title: item.title,
        startsAt: item.startsAt ?? null,
        endsAt: item.endsAt ?? null,
        orderBand: item.orderBand,
        admittedBy: {
          context: true,
          time: inWindow,
          availability: availabilityEntitled && availableParticipantIds.length > 1,
        },
        availableParticipantIds,
      });
    }

    res.status(200).json({
      threadId,
      generatedAt: nowDate.toISOString(),
      opportunities,
      /**
       * The three inputs, each reported with whether it actually contributed.
       * An opportunity set whose availability input was never readable looks
       * identical to one where nobody is free unless the answer says which.
       */
      inputs: {
        context: { items: candidates.length, incomplete: context.problems.length > 0 },
        time: { from: nowDate.toISOString(), to: windowEnds.toISOString(), hours, frame: "UTC" },
        availability: {
          entitled: availabilityEntitled,
          /** Why not, when not — so a client does not render "nobody is free". */
          reason: availabilityEntitled
            ? null
            : ctx.tripId
              ? "not_accepted_crew_or_unreadable"
              : "no_entitlement_on_this_thread_type",
          availableParticipantIds,
        },
      },
      /** The opportunity set is the conversation's own shared context, not Discovery's corpus. */
      source: "SHARED_CONTEXT",
      incomplete: problems.length > 0,
    });
  }),
);

// ── GET /api/threads/:threadId/trip-context ──────────────────────────────────

/** How many plan items one trip-context read will scan. */
export const TRIP_CONTEXT_SCAN_LIMIT = 400;

/**
 * The plan-item fields this surface returns. Deliberately NOT `lat` / `lng`.
 *
 * `trip_plan_items.lat` carries a comment saying it is "Public-safe latitude …
 * Always null when location_is_private=true", and that is a rule about the
 * TRIPS surface. This is a CONVERSATION surface: a crew thread answers "what
 * are we doing today", and no answer to that question needs coordinates. Not
 * selecting them is stronger than stripping them, because there is then no
 * branch that could stop stripping.
 */
const TRIP_CONTEXT_COLUMNS =
  "id, trip_id, title, category, status, day_date, starts_at, ends_at, location_name, city, country, sort_order, removed_at, source_type, source_id, creator_id, location_is_private, privacy_scope"; // census-trips §81/§85 (verifier R1, 1867c97df) and §90 (TR116): the columns the owner-only rule decides on

interface TripContextItem {
  id: string;
  title: string;
  category: string;
  status: string;
  dayDate: string | null;
  startsAt: string | null;
  endsAt: string | null;
  locationName: string | null;
  city: string | null;
  country: string | null;
}

function toContextItem(r: any): TripContextItem {
  return {
    id: String(r.id),
    title: (r.title as string) ?? "Plan item",
    category: (r.category as string) ?? "activity",
    status: (r.status as string) ?? "tentative",
    dayDate: (r.day_date as string) ?? null,
    startsAt: (r.starts_at as string) ?? null,
    endsAt: (r.ends_at as string) ?? null,
    locationName: (r.location_name as string) ?? null,
    city: (r.city as string) ?? null,
    country: (r.country as string) ?? null,
  };
}

/** What an item is ordered by: its start among the shown hours, which is its moment where that is known, else the start of its day. */
function itemInstant(r: any, time?: ItemTime): number | null {
  const starts: number | null = time?.order ?? storedMs(r.starts_at);
  if (starts !== null) return starts;
  if (typeof r.day_date === "string" && r.day_date.length >= 10) {
    const d = Date.parse(`${r.day_date.slice(0, 10)}T00:00:00.000Z`);
    return Number.isNaN(d) ? null : d;
  }
  return null;
}

/**
 * §20 Trips — "crew threads, shared Trip cards, **today/next context**,
 * membership authorization, Trip Kernel commands".
 *
 * census-telegraph T262 scored this two of five and named today/next context as
 * one of the three missing. This is that context, read from `trip_plan_items`
 * — Trips' own canonical table — and written by nothing here.
 *
 * ── THE SECOND GATE, AND WHY IT IS NOT REDUNDANT ────────────────────────────
 * Thread membership is checked first, as everywhere else in this file. Then
 * ACCEPTED TRIP membership is checked again, against `trip_members`. That is
 * not belt-and-braces: census-telegraph T319 records that the trip-membership
 * write and the thread-membership write are NOT one transaction, so between a
 * removal and the next `syncTripChatMembers` run a removed member is still on
 * the thread roster. Reading the trip's plan through the thread in that window
 * would be exactly the divergence T319 measures, arriving through a new door.
 *
 * ── "TODAY" IS UTC, AND THIS SAYS SO ────────────────────────────────────────
 * §30A.14 asks for destination/user timezone semantics and census T423 records
 * that Telegraph does not have them. This endpoint therefore states its own
 * frame in the response (`dayFrame: "UTC"`) rather than implying a local one it
 * cannot compute. A traveller two hours ahead of UTC sees the right items on
 * the wrong side of midnight, and the field is how a client knows that.
 */
router.get(
  "/threads/:threadId/trip-context",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const loaded = await loadThreadContext(client, threadId, user.id);
    if (!loaded.ok) {
      sendError(res, loaded.code, loaded.message);
      return;
    }

    const tripId = loaded.ctx.tripId;
    if (loaded.ctx.threadType !== "trip" || !tripId) {
      // NOT APPLICABLE is a different answer from "the plan is empty", and a
      // client that cannot tell them apart will render "nothing planned today"
      // over a direct message.
      res.status(200).json({
        threadId,
        applicable: false,
        tripId: null,
        reason:
          "This conversation is not a trip crew thread, so it has no trip plan to show. " +
          "§20's today/next context is a Trips integration and belongs to threads a trip owns.",
        today: [],
        next: null,
      });
      return;
    }

    // The second gate — see the header.
    // An invitation that nobody answered is stored as accepted too, with the
    // role `invited`, and the record of an ended trip counts while it is over.
    let onTrip: boolean;
    try {
      onTrip = await isAcceptedTripMember(client, tripId, user.id);
    } catch (err) {
      log.error({ threadId, tripId, err }, "trip membership read failed");
      sendError(res, "db_error", "Could not verify your membership of this trip");
      return;
    }

    if (!onTrip) {
      sendError(res, "forbidden", "You are not an accepted member of this trip");
      return;
    }

    const { data, error } = await client
      .from("trip_plan_items")
      .select(TRIP_CONTEXT_COLUMNS)
      .eq("trip_id", tripId)
      .is("removed_at", null)
      .limit(TRIP_CONTEXT_SCAN_LIMIT);
    if (error) {
      // An unreadable plan is not an empty day. Answering `today: []` here
      // would tell a crew they have nothing on.
      log.error({ threadId, tripId, message: error.message }, "trip plan read failed");
      sendError(res, "db_error", "Could not read this trip's plan");
      return;
    }
    const times = await planTimesById(getServiceClient() ?? client, tripId, data as any[]);
    // Lead ruling D-65: another member's private item is a slot here — no title,
    // location name, town or country (verifier R1 on 1867c97df: this door served
    // them). An unreadable grant list withholds every private item but the viewer's own.
    const access = await planItemAccessFor(getServiceClient() ?? client, tripId, user.id);
    const rows = withholdDecidedPlanItems(((data as any[]) ?? []).filter((r) => r.removed_at == null && !isSomebodyElsesLayover(r, user.id)), access); if (!rows) { sendError(res, "degraded_unavailable", "Could not read this trip's plan"); return; }
    const now = new Date();
    const todayKey = now.toISOString().slice(0, 10);

    const withInstant = rows
      .map((r) => ({ row: r, time: times.get(String(r.id)), at: itemInstant(r, times.get(String(r.id))) }))
      .sort((a, b) => (a.at ?? Number.MAX_SAFE_INTEGER) - (b.at ?? Number.MAX_SAFE_INTEGER));

    const isToday = (e: { row: any; time?: ItemTime; at: number | null }) => {
      const day = e.row.day_date || e.time?.kind !== "moment" ? e.time?.day : null; if (day) { // an hour that is no moment stands on the day it names
        return day === todayKey;
      }
      return e.at !== null && new Date(e.at).toISOString().slice(0, 10) === todayKey;
    };

    const today = withInstant.filter(isToday).map((e) => toContextItem(e.row));
    // A plan without an hour begins with its day. One whose hour nobody can place is not left out while it may still begin.
    const later = withInstant.filter((e) => !isToday(e)).map((e) => ({ ...e, starts_at: e.row.starts_at ?? (e.at === null ? null : new Date(e.at).toISOString()), plan_time: e.row.starts_at && !isLayoverRow(e.row) ? e.time : undefined })); // the times of a layover are true instants, as stored
    const found = nextShown(later, now.getTime());
    const next = found && toContextItem(found.row);

    res.status(200).json({
      threadId,
      applicable: true,
      tripId,
      generatedAt: now.toISOString(),
      today,
      next,
      /** §30A.14 / census T423 — stated, not implied. See the header. */
      dayFrame: "UTC",
      /**
       * Stated in the response because it is a guarantee and not an accident:
       * this surface does not select `lat` / `lng` from `trip_plan_items`, so
       * there is no branch that could stop stripping them.
       */
      coordinatesReturned: false,
      scanned: rows.length,
      truncated: rows.length >= TRIP_CONTEXT_SCAN_LIMIT,
    });
  }),
);

export default router;
