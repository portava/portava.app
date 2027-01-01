/**
 * calls/callStoreAdapter — CallStore port over the call tables.
 *
 * - Status transitions are compare-and-set (`UPDATE … WHERE status = from`)
 *   so concurrent reconciliation cannot double-apply.
 * - Terminal outcomes write the contextual call-history system message into
 *   the associated Telegraph conversation using the foundation's
 *   callHistoryLine() formatter (mirrors emitBookingMilestone).
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { errorText } from "../logger.js";
import { isAcceptedMembership } from "../http.js"; import { retainedAccessOf } from "../tripRetainedRecordGuard.js";
import type { CallStore } from "./callReconciler"; import { makeCallGateway, readEventPlaces } from "./callGatewayAdapter.js";
import { callHistoryLine, groupCallEndLine, isTerminal } from "./callStateMachine";
import type { CallModerationAction, CallParticipant, CallSession, CallStatus } from "./callTypes";

export type StoredCallSession = CallSession & { roomName: string };

export function mapSessionRow(r: any): StoredCallSession {
  return {
    id: r.id,
    callType: r.call_type,
    contextType: r.context_type,
    contextId: r.context_id,
    threadId: r.thread_id ?? null,
    startedBy: r.started_by,
    status: r.status,
    startedAt: r.started_at,
    connectedAt: r.connected_at ?? null,
    endedAt: r.ended_at ?? null,
    roomName: r.room_name,
  };
}

export function mapParticipantRow(r: any): CallParticipant {
  return {
    callId: r.call_id,
    userId: r.user_id,
    role: r.role,
    status: r.status,
    invitedAt: r.invited_at ?? null,
    joinedAt: r.joined_at ?? null,
    joinId: r.join_id ?? null,
    joinIdRequired: r.join_id_required === true,
    leftAt: r.left_at ?? null,
    handRaisedAt: r.hand_raised_at ?? null,
  };
}

const SESSION_COLS =
  "id, call_type, context_type, context_id, thread_id, room_name, started_by, status, started_at, connected_at, ended_at";

export interface CallStoreEx extends CallStore {
  createSession(input: {
    callType: CallSession["callType"];
    contextType: CallSession["contextType"];
    contextId: string;
    threadId: string | null;
    roomName: string;
    startedBy: string;
    participants: Array<{ userId: string; role: CallParticipant["role"]; status: CallParticipant["status"] }>;
  }): Promise<StoredCallSession>;
  getParticipants(callId: string): Promise<CallParticipant[]>;
  getParticipant(callId: string, userId: string): Promise<CallParticipant | null>;
  admitGroup(callId: string, userId: string, joinId: string, role: CallParticipant["role"],
    observed: CallParticipant | undefined, versioned: boolean): Promise<"joined" | "removed_from_room" | "room_terminated" | "changed">;
  setParticipantStatus(callId: string, userId: string, status: CallParticipant["status"]): Promise<void>;
  /** Most recent open (ringing|active) session the user participates in. */
  findActiveSessionForUser(userId: string): Promise<StoredCallSession | null>;
  /** Open DIRECT sessions where both users are participants (block force-end). */
  findOpenDirectSessionsBetween(userA: string, userB: string): Promise<StoredCallSession[]>;
  /**
   * The open (ringing|active) group room for a context, if one exists.
   * Concurrent-start resolution: a second "start" lands in this room.
   */
  findOpenGroupSession(
    contextType: "trip_crew" | "event",
    contextId: string,
  ): Promise<StoredCallSession | null>;
  /** Event rooms: promote/demote — the role drives publish grants. */
  setParticipantRole(callId: string, userId: string, role: CallParticipant["role"]): Promise<void>;
  /** Event rooms: raise-hand state (null clears). */
  setHandRaised(callId: string, userId: string, raised: boolean, expectedRole: CallParticipant["role"]): Promise<void>;
  /** Whether that person already has such an audit entry in this call: a retried removal writes only a missing one. */ hasModerationAction(callId: string, targetId: string, action: CallModerationAction): Promise<boolean>;
  logModerationAction(entry: {
    callId: string;
    actorId: string;
    targetId: string | null;
    action: CallModerationAction;
  }): Promise<void>;
}

/**
 * Resolve the trip's group chat thread (thread_type='trip'). Read-only —
 * thread creation stays with chatSync; a missing thread just means no
 * system message target.
 */
/**
 * Thrown by createSession when the DB's one-open-group-room-per-context
 * unique index rejects a concurrent group start — the caller must re-fetch
 * the winning open room and join it instead.
 */
export class GroupRoomConflictError extends Error {
  constructor() { super("open group room already exists for this context"); this.name = "GroupRoomConflictError"; }
}

export async function resolveTripThreadId(
  sc: SupabaseClient,
  tripId: string,
): Promise<string | null> {
  try {
    const { data } = await sc
      .from("message_threads")
      .select("id")
      .eq("trip_id", tripId)
      .eq("thread_type", "trip")
      .maybeSingle();
    return (data as any)?.id ?? null;
  } catch {
    return null;
  }
}

export function makeCallStore(sc: SupabaseClient): CallStoreEx {
  return {
    async createSession(input) {
      const { data, error } = await sc
        .from("call_sessions")
        .insert({
          call_type: input.callType,
          context_type: input.contextType,
          context_id: input.contextId,
          thread_id: input.threadId,
          room_name: input.roomName,
          started_by: input.startedBy,
          status: "ringing",
        })
        .select(SESSION_COLS)
        .single();
      if (error || !data) {
        // 23505 on the partial unique index = a concurrent group start won.
        if ((error as any)?.code === "23505" || /duplicate key/i.test(error?.message ?? "")) {
          throw new GroupRoomConflictError();
        }
        throw new Error(`createSession failed: ${error?.message ?? "no row"}`);
      }
      const session = mapSessionRow(data);
      if (input.participants.length > 0) {
        const { error: pErr } = await sc.from("call_participants").insert(
          input.participants.map((p) => ({
            call_id: session.id,
            user_id: p.userId,
            role: p.role,
            status: p.status,
          })),
        );
        if (pErr) {
          // A session without its participants is unusable — surface loudly.
          await sc.from("call_sessions").delete().eq("id", session.id);
          throw new Error(`createSession participants failed: ${pErr.message}`);
        }
      }
      return session;
    },

    async getSession(callId) {
      const { data, error } = await sc.from("call_sessions").select(SESSION_COLS).eq("id", callId).maybeSingle(); if (error) throw new RoomReadUnavailable();
      return data ? mapSessionRow(data) : null;
    },

    async getSessionByRoom(roomName) {
      const { data, error } = await sc
        .from("call_sessions")
        .select(SESSION_COLS)
        .eq("room_name", roomName)
        .maybeSingle();
      if (error) throw new RoomReadUnavailable();
      return data ? mapSessionRow(data) : null;
    },

    async applyTransition(callId, fromStatus, toStatus, patch, onlyIfEmpty) {
      if (onlyIfEmpty) {
        if (fromStatus !== "active" || toStatus !== "ended" || !patch.endedAt) return false;
        const {data,error} = await sc.rpc("end_empty_group_call", {p_call: callId, p_ended:patch.endedAt});
        if (error || typeof data !== "boolean") throw new RoomReadUnavailable(undefined, error);
        return data;
      }
      const update: Record<string, unknown> = {
        status: toStatus,
        updated_at: new Date().toISOString(),
      };
      if (patch.connectedAt) update.connected_at = patch.connectedAt;
      if (patch.endedAt) update.ended_at = patch.endedAt;
      const { data, error } = await sc
        .from("call_sessions")
        .update(update)
        .eq("id", callId)
        .eq("status", fromStatus) // compare-and-set
        .select("id");
      if (error) throw new Error(`applyTransition failed: ${error.message}`);
      return ((data as any[]) ?? []).length > 0;
    },

    async markParticipantJoined(callId, userId, atIso) {
      // "left"/"missed" are re-joinable (group rooms allow rejoin); "removed"
      // and "declined" are NOT — a removed participant must never resurface.
      await sc
        .from("call_participants")
        .update({ status: "joined", joined_at: atIso })
        .eq("call_id", callId)
        .eq("user_id", userId)
        .in("status", ["invited", "ringing", "joined", "left", "missed"]);
    },

    async markParticipantLeft(callId, userId, atIso, joinId) {
      let update = sc.from("call_participants")
        .update({ status: "left", left_at: atIso, hand_raised_at: null })
        .eq("call_id", callId).eq("user_id", userId).eq("status", "joined");
      if (joinId !== undefined) update = joinId === null ? update.is("join_id", null) : update.eq("join_id", joinId);
      const { error } = await update;
      if (error) throw new RoomReadUnavailable();
    },

    async listOpenSessions() {
      // THE SWEEPER'S ONLY INPUT. supabase-js RESOLVES on a database error, so
      // an unbound `.error` here handed the sweep an EMPTY list — and an empty
      // list is exactly what "there is nothing stale to do" looks like. The
      // sweep then returned { missed: 0, capped: 0, ghosted: 0 }, the scheduler
      // logged nothing (it only logs when a counter is non-zero) and its
      // `.catch()` never fired because nothing was thrown. So an unreadable
      // `call_sessions` presented as a clean pass, indefinitely: overdue rings
      // never flipped to `missed`, calls never hit the 4-hour cap, and ghost
      // sessions were never healed — while the sweeper reported success.
      //
      // Throwing is what makes the difference observable. applyTransition in
      // this same file already sets that precedent, and the scheduler's
      // existing `.catch()` becomes live code instead of dead code.
      const { data, error } = await sc
        .from("call_sessions")
        .select(SESSION_COLS)
        .in("status", ["ringing", "active"]);
      if (error) throw new Error(`listOpenSessions failed: ${error.message}`);
      return (((data as any[]) ?? [])).map(mapSessionRow);
    },

    async writeCallHistoryMessage(session) {
      // Group crew rooms: the summary line goes into the trip's group
      // conversation ("Crew Call ended · 38 min · 7 participants").
      if (!session.threadId && session.contextType === "trip_crew") {
        if (session.status !== "ended") return; // no line for failed/canceled rooms
        try {
          const threadId = await resolveTripThreadId(sc, session.contextId);
          if (!threadId) return;
          const { count, error: countError } = await sc
            .from("call_participants")
            .select("user_id", { count: "exact", head: true })
            .eq("call_id", session.id)
            .not("joined_at", "is", null);
          if (countError) {
            console.warn("call history participant count failed (non-critical):", errorText(countError));
          }
          const { error: insError } = await sc.from("messages").insert({
            thread_id: threadId,
            sender_id: session.startedBy,
            body: groupCallEndLine(session, count ?? 0),
            msg_type: "system",
            subtype: "call_ended",
          });
          if (insError) {
            console.warn("call history write failed (non-critical):", errorText(insError));
          }
        } catch (err) {
          /* non-critical — never fail room teardown on a history write */
          console.warn("call history write threw (non-critical):", errorText(err));
        }
        return;
      }
      // Contextual history lives in the Telegraph conversation; sessions
      // without a thread (e.g. event rooms) simply have no history line.
      if (!session.threadId) return;
      const { error: histError } = await sc.from("messages").insert({
        thread_id: session.threadId,
        sender_id: session.startedBy,
        body: callHistoryLine(session),
        msg_type: "system",
        subtype: `call_${session.status}`,
      });
      if (histError) {
        /* non-critical — never fail call teardown on a history write */
        console.warn("call history write failed (non-critical):", errorText(histError));
      }
    },

    async getParticipant(callId, userId) {
      const {data,error} = await sc.from("call_participants")
        .select("call_id, user_id, role, status, invited_at, joined_at, left_at, hand_raised_at, join_id, join_id_required")
        .eq("call_id",callId).eq("user_id",userId).maybeSingle();
      if (error) throw new RoomReadUnavailable();
      return data ? mapParticipantRow(data) : null;
    },

    async getParticipants(callId) {
      const { data, error } = await sc
        .from("call_participants")
        .select("call_id, user_id, role, status, invited_at, joined_at, left_at, hand_raised_at, join_id, join_id_required")
        .eq("call_id", callId);
      if (error || !Array.isArray(data)) throw new RoomReadUnavailable();
      return data.map(mapParticipantRow);
    },

    async admitGroup(callId, userId, joinId, role, observed, versioned) {
      const { data, error } = await sc.rpc("admit_group_call", {
        p_call: callId, p_user: userId, p_join: joinId, p_role: role,
        p_seen_status: observed?.status ?? null, p_seen_role: observed?.role ?? null,
        p_seen_join: observed?.joinId ?? null, p_versioned: versioned,
      });
      if (error || !["joined","removed_from_room","room_terminated","changed"].includes(data))
        throw new RoomReadUnavailable(undefined, error);
      return data;
    },

    async setParticipantStatus(callId, userId, status) {
      if (status === "removed") {
        const { data, error } = await sc.from("call_participants")
          .update({ status, hand_raised_at: null })
          // The route already observed a joined target. A concurrent voluntary
          // departure cannot make that participant eligible to rejoin.
          .eq("call_id", callId).eq("user_id", userId).in("status", ["joined","left"])
          .in("role", ["speaker", "listener", "participant"])
          .select("user_id, status").single();
        if (error || data?.user_id !== userId || data.status !== status) throw new Error("Room removal unconfirmed");
        return;
      }
      await sc
        .from("call_participants")
        .update({ status })
        .eq("call_id", callId)
        .eq("user_id", userId);
    },

    async findActiveSessionForUser(userId) {
      // Voluntary leave permits explicit re-entry, never automatic restoration.
      const { data: parts, error: partsError } = await sc
        .from("call_participants")
        .select("call_id")
        .eq("user_id", userId)
        .in("status", ["joined", "ringing", "invited"]);
      if (partsError || !Array.isArray(parts)) throw new Error("Active call participation unavailable");
      const callIds = [...new Set((((parts as any[]) ?? [])).map((p) => p.call_id))];
      if (callIds.length === 0) return null;
      const { data, error } = await sc
        .from("call_sessions")
        .select(SESSION_COLS)
        .in("id", callIds)
        .in("status", ["ringing", "active"])
        .order("started_at", { ascending: false })
        .limit(1);
      if (error || !Array.isArray(data)) throw new Error("Active call lookup unavailable");
      const row = ((data as any[]) ?? [])[0];
      return row ? mapSessionRow(row) : null;
    },

    async findOpenDirectSessionsBetween(userA, userB) {
      // THIS READ DECIDES WHICH LIVE CALLS A BLOCK TEARS DOWN. It is the only
      // input to forceEndDirectCallsBetween, so an empty answer means "these two
      // are not on a call" and the block hook does nothing at all. supabase-js
      // resolves on a database error, so an unreadable `call_sessions` or
      // `call_participants` produced exactly that empty answer — A BLOCKS B
      // MID-CALL AND THE CALL KEEPS RUNNING, with the enclosing try/catch
      // (which cannot fire on a resolved error) reporting nothing.
      //
      // A safety teardown may not be skipped on a guess. Both reads are observed
      // and throw, so the caller learns the teardown did NOT happen.
      const { data: sessions, error: sessionsErr } = await sc
        .from("call_sessions")
        .select(SESSION_COLS)
        .in("status", ["ringing", "active"])
        .in("context_type", ["telegraph_dm", "rent_a_buddy"]);
      if (sessionsErr) throw new RoomReadUnavailable(`findOpenDirectSessionsBetween sessions read failed: ${sessionsErr.message}`);
      const open = (((sessions as any[]) ?? [])).map(mapSessionRow);
      if (open.length === 0) return [];
      const { data: parts, error: partsErr } = await sc
        .from("call_participants")
        .select("call_id, user_id")
        .in("call_id", open.map((s) => s.id))
        .in("user_id", [userA, userB]);
      if (partsErr) throw new RoomReadUnavailable(`findOpenDirectSessionsBetween participants read failed: ${partsErr.message}`);
      const byCall = new Map<string, Set<string>>();
      for (const p of (parts as any[]) ?? []) {
        if (!byCall.has(p.call_id)) byCall.set(p.call_id, new Set());
        byCall.get(p.call_id)!.add(p.user_id);
      }
      return open.filter((s) => (byCall.get(s.id)?.size ?? 0) === 2);
    },

    async setParticipantRole(callId, userId, role) {
      const { data, error } = await sc.from("call_participants")
        .update({ role, hand_raised_at: null })
        .eq("call_id", callId).eq("user_id", userId).eq("status", "joined")
        .in("role", ["speaker", "listener", "participant"])
        .select("user_id, role").single();
      if (error || data?.user_id !== userId || data.role !== role) throw new Error("Room role unconfirmed");
    },

    async setHandRaised(callId, userId, raised, expectedRole) {
      const { data, error } = await sc.from("call_participants")
        .update({ hand_raised_at: raised ? new Date().toISOString() : null })
        .eq("call_id", callId).eq("user_id", userId).eq("status", "joined").eq("role", expectedRole)
        .select("user_id, hand_raised_at").single();
      if (error || data?.user_id !== userId || (raised ? !data.hand_raised_at : data.hand_raised_at !== null))
        throw new Error("Hand update unconfirmed");
    },

    hasModerationAction: (callId, targetId, action) => readModerationAction(sc, callId, targetId, action), listRemovedParticipants: (callIds) => readRemovedParticipants(sc, callIds), readTripPlaces: (tripId, userIds) => readTripPlaces(sc, tripId, userIds), readEventPlaces: (eventId, userIds) => readEventPlaces(sc, eventId, userIds), readBlockBetween: (userA, userB) => readBlockBetween(sc, userA, userB), listEndedRooms: (roomNames) => readEndedRooms(sc, roomNames), async logModerationAction(entry) {
      const { error } = await sc.from("call_moderation_actions").insert({
        call_id: entry.callId,
        actor_id: entry.actorId,
        target_id: entry.targetId,
        action: entry.action,
      });
      // Audit writes must be loud: a moderation action without its audit
      // entry is a spec violation, so surface the failure to the route.
      if (error) throw new Error(`logModerationAction failed: ${error.message}`);
    },

    async findOpenGroupSession(contextType, contextId) {
      const { data, error } = await sc
        .from("call_sessions")
        .select(SESSION_COLS)
        .eq("context_type", contextType)
        .eq("context_id", contextId)
        .in("status", ["ringing", "active"])
        .order("started_at", { ascending: false })
        .limit(1);
      if (error || !Array.isArray(data)) throw new RoomReadUnavailable();
      return data.length ? mapSessionRow(data[0]) : null;
    },
  };
}

export type { CallStatus };

// A missing roster or room read must never authorize a second start or
// turn a failed participant read into a reported count of zero.
class RoomReadUnavailable extends Error {
  readonly code = "degraded_unavailable";
  readonly status = 503;
  constructor(message = "Call status is temporarily unavailable.", cause?: unknown) { super(message, cause ? { cause } : undefined); }
}

async function readModerationAction(sc: SupabaseClient, callId: string, targetId: string, action: CallModerationAction): Promise<boolean> {
  const { data, error } = await sc.from("call_moderation_actions").select("id")
    .eq("call_id", callId).eq("target_id", targetId).eq("action", action).limit(1);
  if (error || !Array.isArray(data)) throw new RoomReadUnavailable();
  return data.length > 0;
}

async function readRemovedParticipants(sc: SupabaseClient, callIds: string[]): Promise<Array<{ callId: string; userId: string }>> {
  const { data, error } = await sc.from("call_participants").select("call_id, user_id").in("call_id", callIds).eq("status", "removed");
  if (error || !Array.isArray(data)) throw new RoomReadUnavailable();
  return data.map((r: any) => ({ callId: r.call_id, userId: r.user_id }));
}

/** The rule of isLiveTripMember, for several people at once: a place that is only the record of an ended trip is none. Throws when it could not be read. */
async function readTripPlaces(sc: SupabaseClient, tripId: string, userIds: string[]): Promise<Set<string>> {
  const [members, trip] = await Promise.all([
    sc.from("trip_members").select("user_id, role, status, permissions").eq("trip_id", tripId).in("user_id", userIds),
    sc.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
  ]);
  if (members.error || !Array.isArray(members.data) || trip.error) throw new RoomReadUnavailable();
  const rows = members.data as Array<{ user_id: string; role: string; status: string | null; permissions?: unknown }>;
  const places = new Set(rows.filter((r) => isAcceptedMembership(r) && retainedAccessOf(r) !== "retained_record_only").map((r) => r.user_id));
  const owner = (trip.data as { owner_id?: string | null } | null)?.owner_id;
  if (owner && userIds.includes(owner) && !rows.some((r) => r.user_id === owner)) places.add(owner);
  return places;
}

/** Which of these rooms belong to a call that is over; one that belongs to no call here is not named. Throws when it could not be read. */
async function readEndedRooms(sc: SupabaseClient, roomNames: string[]): Promise<string[]> {
  const ended: string[] = [];
  for (let i = 0; i < roomNames.length; i += 100) {
    const { data, error } = await sc.from("call_sessions").select("room_name, status").in("room_name", roomNames.slice(i, i + 100));
    if (error || !Array.isArray(data)) throw new RoomReadUnavailable();
    ended.push(...data.filter((r: any) => isTerminal(r.status)).map((r: any) => r.room_name as string));
  }
  return ended;
}

/** The block rule of the join route. Throws when it could not be read. */
async function readBlockBetween(sc: SupabaseClient, userA: string, userB: string): Promise<boolean> {
  const blocked = await makeCallGateway(sc).isBlockedEither(userA, userB);
  if (blocked === "unreadable") throw new RoomReadUnavailable();
  return blocked;
}

/**
 * Is this database without the function, or not allowed to use it? Then it did
 * nothing for sure, and nobody else can be admitted or have the room closed by
 * it either. A timeout or a lost connection says neither: it may have run.
 *
 * PGRST202 and 42883: no such function. SCHEMA_MISSING: the receipts of this
 * database do not have its migration (lib/capability/v2SchemaCapability.ts).
 */
export function isGroupFunctionUnavailable(error: unknown, name: "admit_group_call" | "end_empty_group_call"): boolean {
  const failure = (error instanceof RoomReadUnavailable ? error.cause : error) as { code?: unknown; message?: unknown } | null | undefined;
  return ["PGRST202", "42883", "SCHEMA_MISSING"].includes(String(failure?.code))
    || String(failure?.message).includes("permission denied for function " + name);
}
