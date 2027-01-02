/**
 * calls/callSignaling — realtime + push signaling and privacy-safe analytics
 * for the calling system.
 *
 * - Realtime events ride the existing Telegraph SSE/broadcast bus
 *   (publishToUsers is cross-instance safe via the broadcast hook).
 * - The incoming-call push goes through NotificationService/NotificationRouter
 *   (template `call.incoming`) and respects call_preferences.
 * - Analytics are operational only: event name + call/context type. No call
 *   content, no transcripts, nothing about what was said (spec §21).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { publishToUsers } from "../telegraphEvents";
import { logger } from "../logger";
import { nameVisibleFor, presentedName } from "../publicIdentity"; import { whoMayHearOfEvent } from "../eventViewAccess.js";
import { retainedAccessOf } from "../tripRetainedRecordGuard";
import { getFullCallPreferences } from "./callGatewayAdapter";
import { makeCallStore, type StoredCallSession } from "./callStoreAdapter";
import { applyEvent, endAcrossBlock, type CallStore, type EndedAcrossBlock, type RoomAdminPort } from "./callReconciler";
import type { CallSession } from "./callTypes";

export type CallSignalType =
  | "call.incoming"
  | "call.accepted"
  | "call.declined"
  | "call.canceled"
  | "call.ended"
  | "call.missed"
  | "call.group_started"
  | "call.group_ended"
  | "call.room_updated"     // raise-hand / roster changes in event rooms
  | "call.role_changed"     // promote/demote — target refreshes its grant
  | "call.removed_from_room";

/** Public DTO shape shared with the mobile client. */
export function sessionDto(s: CallSession): Record<string, unknown> {
  return {
    id: s.id,
    callType: s.callType,
    contextType: s.contextType,
    contextId: s.contextId,
    threadId: s.threadId,
    startedBy: s.startedBy,
    status: s.status,
    startedAt: s.startedAt,
    connectedAt: s.connectedAt,
    endedAt: s.endedAt,
  };
}

export function publishCallEvent(
  type: CallSignalType,
  userIds: string[],
  session: CallSession,
  extra: Record<string, unknown> = {},
): void {
  publishToUsers(userIds, {
    type,
    threadId: session.threadId,
    payload: { callId: session.id, session: sessionDto(session), ...extra },
  });
}

/** Caller identity for the incoming-call banner, honoring the name-privacy rule. */
export async function callerIdentity(
  sc: SupabaseClient,
  callerId: string,
): Promise<{ id: string; name: string | null; avatarUrl: string | null; handle: string | null }> {
  try {
    const { data } = await sc
      .from("profiles")
      .select("id, username, display_name, name, avatar_url")
      .eq("id", callerId)
      .maybeSingle();
    const row = data as any;
    if (!row) return { id: callerId, name: null, avatarUrl: null, handle: null };
    const allowed = await nameVisibleFor(sc, callerId);
    return {
      id: callerId,
      name: presentedName(row, allowed),
      avatarUrl: row.avatar_url ?? null,
      handle: row.username ?? null,
    };
  } catch {
    return { id: callerId, name: null, avatarUrl: null, handle: null };
  }
}

// ── Incoming-call push (testable seam) ───────────────────────────────────────

export interface IncomingPushDeps {
  getPrefs: typeof getFullCallPreferences;
  /** Creates the notification row and routes it to push channels. */
  notify: (sc: SupabaseClient, input: {
    userId: string;
    eventType: "call.incoming";
    sourceType: "call";
    sourceId: string;
    /** The caller, so a late retry can see that the callee has since blocked them. */
    actorId: string;
    params: Record<string, string>;
  }) => Promise<void>;
}

const defaultPushDeps: IncomingPushDeps = {
  getPrefs: getFullCallPreferences,
  async notify(sc, input) {
    const { NotificationService } = await import("../../services/notifications/NotificationService.js");
    const { NotificationRouter } = await import("../../services/notifications/NotificationRouter.js");
    const ns = new NotificationService(sc);
    const nr = new NotificationRouter(sc);
    const row = await ns.create(input);
    if (row) await nr.route(row);
  },
};

let testPushDeps: IncomingPushDeps | null = null;
/** Test-only: inject fakes for the preference lookup + notification pipeline. */
export function _setTestPushDeps(d: IncomingPushDeps | null): void { testPushDeps = d; }

/**
 * Deliver the incoming-call push to the callee, respecting
 * call_preferences.incoming_call_notifications.
 * Returns true when the push was sent, false when the preference disabled it.
 */
export async function deliverIncomingCallPush(
  sc: SupabaseClient,
  calleeId: string,
  session: CallSession,
  callerLabel: string,
): Promise<boolean> {
  const deps = testPushDeps ?? defaultPushDeps;
  const prefs = await deps.getPrefs(sc, calleeId);
  if (!prefs.incomingCallNotifications) return false;
  await deps.notify(sc, {
    userId: calleeId,
    eventType: "call.incoming",
    sourceType: "call",
    sourceId: session.id,
    actorId: session.startedBy,
    params: {
      actor: callerLabel,
      callKind: session.callType === "video" ? "video call" : "call",
      threadId: session.threadId ?? "",
    },
  });
  return true;
}

/**
 * Fire-and-forget incoming-call push to the callee, respecting
 * call_preferences.incoming_call_notifications. Never fails the request.
 */
export function sendIncomingCallPush(
  sc: SupabaseClient,
  calleeId: string,
  session: CallSession,
  callerLabel: string,
): void {
  void deliverIncomingCallPush(sc, calleeId, session, callerLabel).catch((err) => {
    logger.warn({ err }, "incoming-call push failed (non-critical)");
  });
}

// ── Crew (trip_crew group room) signaling ────────────────────────────────────

/** Who is on the trip now (owner/co_host/member/viewer, accepted). A place given back as the record of an ended trip is not. */
export async function getCrewMemberIds(sc: SupabaseClient, tripId: string): Promise<string[]> {
  try {
    const { data } = await sc
      .from("trip_members")
      .select("user_id, role, status, permissions")
      .eq("trip_id", tripId);
    const acceptedRoles = new Set(["owner", "co_host", "member", "viewer"]);
    return ((data as any[]) ?? [])
      .filter((r) => acceptedRoles.has(r.role) && (r.status == null || r.status === "accepted") && retainedAccessOf(r) !== "retained_record_only")
      .map((r) => r.user_id as string);
  } catch {
    return [];
  }
}

export interface CrewAnnounceDeps {
  getPrefs: typeof getFullCallPreferences;
  notify: (sc: SupabaseClient, input: {
    userId: string;
    eventType: "call.crew_started";
    sourceType: "call";
    sourceId: string;
    params: Record<string, string>;
  }) => Promise<void>;
}

const defaultCrewDeps: CrewAnnounceDeps = {
  getPrefs: getFullCallPreferences,
  async notify(sc, input) {
    const { NotificationService } = await import("../../services/notifications/NotificationService.js");
    const { NotificationRouter } = await import("../../services/notifications/NotificationRouter.js");
    const ns = new NotificationService(sc);
    const nr = new NotificationRouter(sc);
    const row = await ns.create(input);
    if (row) await nr.route(row);
  },
};

let testCrewDeps: CrewAnnounceDeps | null = null;
/** Test-only: inject fakes for the crew-start notification pipeline. */
export function _setTestCrewDeps(d: CrewAnnounceDeps | null): void { testCrewDeps = d; }

/**
 * Announce a newly opened Crew Call (spec Phase 4):
 *  - realtime `call.group_started` to every active crew member (presence is
 *    visible only inside the crew),
 *  - "«Name» started a Crew Call." system message in the trip conversation,
 *  - ONE restrained push per member (never per join, never a ring),
 *    respecting call_preferences.incoming_call_notifications.
 * Best-effort: failures are logged, never fail the start request.
 */
export async function announceCrewCallStarted(
  sc: SupabaseClient,
  session: CallSession,
  starterId: string,
): Promise<void> {
  const deps = testCrewDeps ?? defaultCrewDeps;
  const tripId = session.contextId;
  const memberIds = await getCrewMemberIds(sc, tripId);

  publishCallEvent("call.group_started", memberIds, session);

  // System message in the crew's group conversation.
  try {
    const { resolveTripThreadId } = await import("./callStoreAdapter.js");
    const threadId = await resolveTripThreadId(sc, tripId);
    if (threadId) {
      const starter = await callerIdentity(sc, starterId);
      const label = starter.name ?? (starter.handle ? `@${starter.handle}` : "A crew member");
      await sc.from("messages").insert({
        thread_id: threadId,
        sender_id: starterId,
        body: `${label} started a Crew Call.`,
        msg_type: "system",
        subtype: "call_started",
      });
    }
  } catch (err) {
    logger.warn({ err }, "crew-call start system message failed (non-critical)");
  }

  // One restrained notification per member, excluding the starter.
  let tripTitle = "";
  try {
    const { data: trip } = await sc.from("trips").select("title").eq("id", tripId).maybeSingle();
    tripTitle = (trip as any)?.title ?? "";
  } catch { /* title is cosmetic */ }

  await Promise.allSettled(
    memberIds
      .filter((uid) => uid !== starterId)
      .map(async (uid) => {
        const prefs = await deps.getPrefs(sc, uid);
        if (!prefs.incomingCallNotifications) return;
        await deps.notify(sc, {
          userId: uid,
          eventType: "call.crew_started",
          sourceType: "call",
          sourceId: session.id,
          params: { tripId, tripTitle },
        });
      }),
  );
}

/** Realtime `call.group_ended` to the crew so Start/Join surfaces refresh. */
export function announceCrewCallEnded(sc: SupabaseClient, session: CallSession): void {
  void getCrewMemberIds(sc, session.contextId)
    .then((ids) => publishCallEvent("call.group_ended", ids, session))
    .catch((err) => logger.warn({ err }, "crew-call ended announce failed (non-critical)"));
}

// ── Event voice-room signaling ───────────────────────────────────────────────

/**
 * The event-context audience: host + event staff + going/maybe RSVPs. Room
 * presence is visible only within this set (never public listening).
 */
export async function getEventAudienceIds(sc: SupabaseClient, eventId: string): Promise<string[]> {
  try {
    const ids = new Set<string>();
    const { data: ev } = await sc.from("events").select("host_id").eq("id", eventId).maybeSingle();
    if ((ev as any)?.host_id) ids.add((ev as any).host_id);
    const { data: staff } = await sc
      .from("event_roles")
      .select("user_id")
      .eq("event_id", eventId)
      .in("role", ["co_host", "moderator"]);
    for (const r of (staff as any[]) ?? []) ids.add(r.user_id);
    const { data: rsvps } = await sc
      .from("event_rsvps")
      .select("user_id, status")
      .eq("event_id", eventId)
      .in("status", ["going", "maybe"]);
    for (const r of (rsvps as any[]) ?? []) ids.add(r.user_id);
    return [...await whoMayHearOfEvent(sc, eventId, [...ids])]; // an answer stays after a block with the host, and opens nothing then
  } catch {
    return [];
  }
}

export interface EventAnnounceDeps {
  getPrefs: typeof getFullCallPreferences;
  notify: (sc: SupabaseClient, input: {
    userId: string;
    eventType: "call.event_room_started";
    sourceType: "call";
    sourceId: string;
    params: Record<string, string>;
  }) => Promise<void>;
}

const defaultEventDeps: EventAnnounceDeps = {
  getPrefs: getFullCallPreferences,
  async notify(sc, input) {
    const { NotificationService } = await import("../../services/notifications/NotificationService.js");
    const { NotificationRouter } = await import("../../services/notifications/NotificationRouter.js");
    const ns = new NotificationService(sc);
    const nr = new NotificationRouter(sc);
    const row = await ns.create(input);
    if (row) await nr.route(row);
  },
};

let testEventDeps: EventAnnounceDeps | null = null;
/** Test-only: inject fakes for the event-room start notification pipeline. */
export function _setTestEventDeps(d: EventAnnounceDeps | null): void { testEventDeps = d; }

/**
 * Announce a newly opened Event Voice Room (spec Phase 5):
 *  - realtime `call.group_started` to the event audience only,
 *  - ONE restrained "«Event name» has a live voice room." notification per
 *    eligible member (never per join), respecting
 *    call_preferences.incoming_call_notifications.
 * Best-effort: failures are logged, never fail the start request.
 */
export async function announceEventRoomStarted(
  sc: SupabaseClient,
  session: CallSession,
  starterId: string,
): Promise<void> {
  const deps = testEventDeps ?? defaultEventDeps;
  const eventId = session.contextId;
  const audience = await getEventAudienceIds(sc, eventId);

  publishCallEvent("call.group_started", audience, session);

  let eventTitle = "";
  try {
    const { data: ev } = await sc.from("events").select("title").eq("id", eventId).maybeSingle();
    eventTitle = (ev as any)?.title ?? "";
  } catch { /* title is cosmetic */ }

  await Promise.allSettled(
    audience
      .filter((uid) => uid !== starterId)
      .map(async (uid) => {
        const prefs = await deps.getPrefs(sc, uid);
        if (!prefs.incomingCallNotifications) return;
        await deps.notify(sc, {
          userId: uid,
          eventType: "call.event_room_started",
          sourceType: "call",
          sourceId: session.id,
          params: { eventId, eventTitle },
        });
      }),
  );
}

/** Realtime `call.group_ended` to the event audience so entry states refresh. */
export function announceEventRoomEnded(sc: SupabaseClient, session: CallSession): void {
  void getEventAudienceIds(sc, session.contextId)
    .then((ids) => publishCallEvent("call.group_ended", ids, session))
    .catch((err) => logger.warn({ err }, "event-room ended announce failed (non-critical)"));
}

/**
 * Compute call duration in milliseconds from session timestamps.
 * Returns null when the call never connected (missed, declined, canceled, failed).
 * Exported for unit tests.
 */
export function computeCallDurationMs(
  session: Pick<CallSession, "connectedAt" | "endedAt">,
): number | null {
  if (!session.connectedAt || !session.endedAt) return null;
  const ms = Date.parse(session.endedAt) - Date.parse(session.connectedAt);
  return ms >= 0 ? ms : null;
}

/** Privacy-safe operational analytics — event + type metadata only, no content. */
export function emitCallAnalytics(
  type: "started" | "answered" | "declined" | "missed" | "ended" | "failed",
  session: Pick<CallSession, "id" | "callType" | "contextType" | "connectedAt" | "endedAt">,
): void {
  const durationMs = computeCallDurationMs(session);
  logger.info(
    {
      event: "call_analytics",
      analyticsType: type,
      callId: session.id,
      callType: session.callType,
      contextType: session.contextType,
      durationMs,
    },
    "call analytics",
  );
}

/**
 * Force-end any open direct call between two users (block hook). Terminates the
 * LiveKit room server-side and notifies both parties. Never throws — the block
 * itself has already been written and must not be rolled back by a teardown
 * failure — but it no longer fails QUIETLY.
 *
 * ── WHY THE LOG LEVEL CHANGED ───────────────────────────────────────────────
 * "non-critical" was wrong. This is what ends a call in progress when one
 * participant blocks the other; if it fails, the blocker stays until the next sweep
 * on a live audio/video connection with the person they just blocked. Until
 * `findOpenDirectSessionsBetween` began observing its `.error`, the commonest
 * failure could not even reach this catch: supabase-js resolves on a database
 * error, so an unreadable table returned an empty session list, the loop ran
 * zero times, and this function returned success having ended nothing.
 *
 * ── WHY THE ANNOUNCEMENTS MOVED INSIDE THE `applied` CHECK ──────────────────
 * `applyEvent` no-ops when the transition is illegal or when it loses the CAS
 * race, and its result was being discarded. Both parties were then told
 * `call.ended` — and analytics got a second `ended` row —
 * for a call this code did not end. Announce only what was actually applied.
 */
export async function forceEndDirectCallsBetween(
  sc: SupabaseClient,
  admin: RoomAdminPort,
  userA: string,
  userB: string,
): Promise<void> {
  try {
    const store = makeCallStore(sc);
    const sessions = await store.findOpenDirectSessionsBetween(userA, userB);
    const nowIso = new Date().toISOString();
    for (const session of sessions) {
      const applied = await applyEvent(store, admin, session, { type: "END" }, nowIso);
      if (!applied) continue;
      announceEndAcrossBlock({ session: { ...session, status: session.status === "ringing" ? "canceled" : "ended", endedAt: nowIso }, userIds: [userA, userB] });
    }
  } catch (err) {
    logger.error(
      { err, userA, userB },
      "block hook could not end calls between these users — a blocked call may still be live",
    );
  }
}

/** Both are told what a hang-up tells them, and no reason: a block is not told. */
export function announceEndAcrossBlock({ session, userIds }: EndedAcrossBlock): void {
  publishCallEvent(session.status === "canceled" ? "call.canceled" : "call.ended", userIds, session);
  logger.info({ callId: session.id, reason: "blocked" }, "call ended by a block");
  emitCallAnalytics("ended", session); // the session after its end, so endedAt is populated
}

/** The sweep's half of the block hook: ends the open calls across a block that the hook did not end. Never throws. */
export async function endCallsAcrossBlocks(store: CallStore, admin: RoomAdminPort, open: StoredCallSession[], nowIso: string): Promise<void> {
  for (const session of open) {
    try {
      const ended = await endAcrossBlock(store, admin, session, nowIso);
      if (ended) announceEndAcrossBlock(ended);
    } catch (err) {
      logger.warn({ err, callId: session.id }, "a call was not checked for a block, or not ended; the next sweep tries again");
    }
  }
}
