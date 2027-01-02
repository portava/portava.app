/**
 * calls/callReconciler — keeps call_sessions truthful when clients can't.
 *
 * Two inputs, one truth:
 *  1. Verified LiveKit webhook events (room_finished / participant_joined /
 *     participant_left) reconcile session + participant state.
 *  2. A periodic sweep expires overdue rings, enforces the 4-hour cap, and
 *     heals ghost `active` sessions whose rooms no longer exist.
 *
 * All operations are IDEMPOTENT: duplicate webhook delivery and overlapping
 * sweeps cannot corrupt state (addendum B). Storage is a port so this logic
 * is unit-testable without a database.
 */
import { isTerminal, transition, ringExpired, maxDurationReached, type CallEvent } from './callStateMachine';
import { CALL_CONFIG, type CallSession, type CallParticipant } from './callTypes'; import { logger } from '../logger';

export interface CallStore {
  getSessionByRoom(roomName: string): Promise<(CallSession & { roomName: string }) | null>;
  getSession(callId: string): Promise<(CallSession & { roomName: string }) | null>;
  /** Persist a status change + patch. MUST be a compare-and-set on the old
   *  status so concurrent reconciliation can't double-apply. Returns false
   *  when the session was no longer in `fromStatus` (treat as already done). */
  applyTransition(callId: string, fromStatus: CallSession['status'], toStatus: CallSession['status'],
    patch: { connectedAt?: string; endedAt?: string }, onlyIfEmpty?: boolean): Promise<boolean>;
  markParticipantJoined(callId: string, userId: string, atIso: string): Promise<void>;
  markParticipantLeft(callId: string, userId: string, atIso: string, joinId?: string | null): Promise<void>;
  getParticipants?(callId: string): Promise<CallParticipant[]>;
  getParticipant?(callId: string, userId: string): Promise<CallParticipant | null>;
  /** Everybody a moderator removed from these calls (for sweeps). */ listRemovedParticipants?(callIds: string[]): Promise<Array<{ callId: string; userId: string }>>;
  /** Which of these people are on the trip now, and not only in its record. Throws when that could not be read: unread is not "not on it". */
  readTripPlaces?(tripId: string, userIds: string[]): Promise<Set<string>>; /** The same for the voice room of an event, by the rule that lets somebody join it. */ readEventPlaces?(eventId: string, userIds: string[]): Promise<Set<string>>; /** Whether either of the two blocked the other, by the rule that refuses a join. Throws when that could not be read. */ readBlockBetween?(userA: string, userB: string): Promise<boolean>;
  listOpenSessions(): Promise<Array<CallSession & { roomName: string }>>; /** Which of these rooms belong to a call that is over. Throws when that could not be read. */ listEndedRooms?(roomNames: string[]): Promise<string[]>;
  /** Write the contextual system message for a terminal outcome (spec §17). */
  writeCallHistoryMessage(session: CallSession & { roomName: string }): Promise<void>;
}

export interface RoomAdminPort {
  endRoom(roomName: string): Promise<void>;
  listPublisherIds?(roomName: string): Promise<string[]>;
  removeParticipant?(roomName: string, userId: string): Promise<void>; revokeParticipantPublish?(roomName: string, userId: string): Promise<void>; listParticipantIds?(roomName: string): Promise<string[]>;
  /**
   * Ghost healing probe: does the LiveKit room still exist? Optional — when
   * absent (or when it throws) the sweep skips ghost healing rather than
   * guessing; the 4h cap remains the hard backstop.
   */
  roomExists?(roomName: string): Promise<boolean>;
  /**
   * Batched ghost healing probe: ALL room names LiveKit currently knows about,
   * fetched with ONE API call. When present, the sweep prefers this over
   * per-room `roomExists` probes so a tick costs O(1) LiveKit calls no matter
   * how many calls are live (see docs/calling-load-review.md). Same fail-closed
   * contract: if it throws, ghost healing is skipped for the whole sweep.
   */
  listRoomNames?(): Promise<Set<string>>;
}

/**
 * Apply one event to one session.
 *
 * RETURNS WHETHER THIS CALL ACTUALLY MOVED THE SESSION. Both early exits below
 * — an illegal transition and a lost compare-and-set — are silent no-ops, and
 * returning `void` made them indistinguishable from a transition that applied.
 * Callers that announce the outcome (publishing `call.ended`, emitting
 * analytics) were therefore announcing transitions they did not perform: a
 * `call.ended` with `reason: "blocked"` broadcast for a call that ended
 * moments earlier by other means, and a duplicate `ended` row in analytics.
 * Every existing caller ignores the return value, so this widening is additive.
 */
export async function applyEvent(
  store: CallStore, admin: RoomAdminPort,
  session: CallSession & { roomName: string },
  event: CallEvent, nowIso: string, onlyIfEmpty = false,
): Promise<boolean> {
  const result = transition(session, event, nowIso);
  if (!result.ok) return false; // illegal for current state → duplicate/no-op
  const applied = await store.applyTransition(session.id, session.status, result.status, result.patch, onlyIfEmpty);
  if (!applied) return false;   // lost the CAS race → someone else already did it
  if (result.terminateRoom) {
    await admin.endRoom(session.roomName).catch(() => { /* teardown retried by sweep */ });
  }
  if (result.status !== 'active') {
    await store.writeCallHistoryMessage({ ...session, status: result.status, endedAt: nowIso }).catch(() => {});
  }
  return true;
}

// ── Webhook entry point ──────────────────────────────────────────────────────

export async function reconcileWebhookEvent(
  store: CallStore, admin: RoomAdminPort,
  evt: { event: string; room?: { name?: string }; participant?: { identity?: string; attributes?: Record<string,string>; permission?: { canPublish?: boolean } } },
  nowIso: string,
): Promise<EndedAcrossBlock | void> {
  const roomName = evt.room?.name;
  if (!roomName) return;
  const session = await store.getSessionByRoom(roomName);
  if (!session) return; // not one of ours (or already purged) — ignore

  switch (evt.event) {
    case 'participant_joined': {
      const userId = evt.participant?.identity; if (isTerminal(session.status)) return admin.endRoom(roomName); // a token outlives its call, and a join opens the room again
      // Group admission belongs to the authorized HTTP request. Media signals
      // can be duplicated or delayed well beyond a voluntary leave or a kick.
      if (session.callType === 'group_voice') {
        if (!userId) return;
        const row = await store.getParticipant?.(session.id, userId);
        // A token outlives the place on the trip or at the event it was given for. An unread place throws, and the provider sends the signal again.
        const readPlaces = placesIn(store, session), noPlace = !!readPlaces && !(await readPlaces([userId])).has(userId);
        if (row?.status === 'removed' || noPlace) {
          if (!admin.removeParticipant) throw new Error('Room removal unavailable');
          await admin.removeParticipant(roomName, userId);
        } else if (row?.role === 'listener' && evt.participant?.permission?.canPublish) await admin.revokeParticipantPublish?.(roomName, userId); // a speaker's token outlives the demotion
        return;
      }
      let unread: unknown; const ended = await endAcrossBlock(store, admin, session, nowIso).catch((err) => { unread = err; return null; }); if (ended) return ended;
      if (userId) await store.markParticipantJoined(session.id, userId, nowIso);
      // A direct call only becomes `active` when someone OTHER than the caller
      // joins. The caller's client joins the room immediately after starting
      // the call, and that self-join must not consume the `ringing` state —
      // otherwise ring-timeout sweeps (which only sweep `ringing`) can never
      // mark the call missed, and the callee's DECLINE (invalid from `active`)
      // is stranded.
      const isDirect = session.callType === 'voice' || session.callType === 'video';
      if (!isDirect || (userId && userId !== session.startedBy)) await applyEvent(store, admin, session, { type: 'CONNECTED' }, nowIso);
      if (unread) throw unread; // the join stands, and the provider sends the signal again
      return;
    }
    case 'participant_left': {
      const userId = evt.participant?.identity;
      if (userId) {
        const joinId = evt.participant?.attributes?.portavaJoin ?? null;
        await store.markParticipantLeft(session.id, userId, nowIso, session.callType === 'group_voice' ? joinId : undefined);
      }
      return; // room emptiness is handled by room_finished / the sweep
    }
    case 'room_finished': {
      await applyEvent(store, admin, session, { type: 'ROOM_FINISHED' }, nowIso, session.callType === 'group_voice'); // a late event must not end a room people rejoined; the sweep ends one that is really gone
      return;
    }
    default:
      return; // unknown/newer event names are safe no-ops (version drift)
  }
}

// ── Periodic sweep (ring expiry, duration cap, ghost healing) ────────────────

export async function sweepOpenSessions(
  store: CallStore, admin: RoomAdminPort, nowMs: number,
): Promise<{ missed: number; capped: number; ghosted: number }> {
  const nowIso = new Date(nowMs).toISOString();
  let missed = 0, capped = 0, ghosted = 0;
  const open = await store.listOpenSessions(); const liveGroups: typeof open = [];

  // Batched room probe: ONE listRoomNames call per sweep, shared by ghost healing
  // (active sessions past the grace window only) and by closeEndedRooms, which
  // needs it on every sweep of the real store. `null` = probe unavailable
  // or failed → fail closed, no ghost healing this tick (4h cap backstops).
  let liveRooms: Set<string> | null | undefined; // undefined = not fetched yet
  const getLiveRooms = async (): Promise<Set<string> | null> => {
    if (liveRooms !== undefined) return liveRooms;
    if (!admin.listRoomNames) return (liveRooms = null);
    try {
      liveRooms = await admin.listRoomNames();
    } catch {
      liveRooms = null; // probe failure must never end a live call
    }
    return liveRooms;
  };

  for (const session of open) {
    if (ringExpired(session, nowMs)) {
      await applyEvent(store, admin, session, { type: 'RING_TIMEOUT' }, nowIso);
      missed++;
    } else if (maxDurationReached(session, nowMs)) {
      await applyEvent(store, admin, session, { type: 'MAX_DURATION' }, nowIso);
      capped++;
    } else if (await isGhostActiveSession(admin, session, nowMs, getLiveRooms)) {
      // Ghost healing: active session, dead room (client killed / room
      // reaped without a webhook reaching us). ROOM_FINISHED semantics —
      // the room is already gone, so no re-termination attempt.
      await applyEvent(store, admin, session, { type: 'ROOM_FINISHED' }, nowIso);
      ghosted++;
    } else if (session.callType === 'group_voice' && session.status === 'active') liveGroups.push(session);
  }
  await disconnectRemoved(store, admin, liveGroups);
  await disconnectWithoutPlace(store, admin, liveGroups);
  await reconcileListeners(store, admin, liveGroups); await closeEndedRooms(store, admin, getLiveRooms);
  return { missed, capped, ghosted };
}

/**
 * True when an `active` session past the grace window has a room LiveKit no
 * longer knows about. Fails CLOSED to "not a ghost": no probe, probe error,
 * or a still-live room all leave the session alone (4h cap is the backstop).
 */
async function isGhostActiveSession(
  admin: RoomAdminPort,
  session: CallSession & { roomName: string },
  nowMs: number,
  getLiveRooms: () => Promise<Set<string> | null>,
): Promise<boolean> {
  if (session.status !== 'active') return false;
  const anchor = new Date(session.connectedAt ?? session.startedAt).getTime();
  if (!Number.isFinite(anchor) || nowMs - anchor < CALL_CONFIG.GHOST_ACTIVE_GRACE_MS) return false;
  // Preferred: batched diff against the single listRoomNames snapshot.
  if (admin.listRoomNames) {
    const live = await getLiveRooms();
    return live !== null && !live.has(session.roomName);
  }
  // Fallback: per-room probe (small deployments / legacy admin ports).
  if (!admin.roomExists) return false;
  try {
    return !(await admin.roomExists(session.roomName));
  } catch {
    return false; // probe failure must never end a live call
  }
}

/**
 * A removal whose remote half failed leaves the person connected with a 'removed' row. Removal is final (4339 admits nobody
 * back), so each sweep disconnects whoever is still in the room. The provider is asked only about rooms with such a row.
 */
async function disconnectRemoved(
  store: CallStore, admin: RoomAdminPort, sessions: Array<CallSession & { roomName: string }>,
): Promise<void> {
  if (!store.listRemovedParticipants || !admin.listParticipantIds || !admin.removeParticipant || sessions.length === 0) return;
  try {
    const removed = await store.listRemovedParticipants(sessions.map((s) => s.id));
    for (const session of sessions) {
      const gone = removed.filter((r) => r.callId === session.id).map((r) => r.userId);
      if (gone.length === 0) continue;
      try {
        const present = new Set(await admin.listParticipantIds(session.roomName));
        for (const userId of gone) {
          if (!present.has(userId)) continue;
          try {
            await admin.removeParticipant(session.roomName, userId);
          } catch (err) {
            logger.warn({ err, callId: session.id }, 'participant removal failed; retrying next sweep');
          }
        }
      } catch (err) {
        logger.warn({ err, callId: session.id }, 'removed call participants not disconnected; the next sweep tries again');
      }
    }
  } catch (err) {
    logger.warn({ err }, 'removed call participants could not be read; the next sweep tries again');
  }
}

/**
 * Somebody whose place on the trip or at the event ended does not stay in its call, whatever their seat says: they may have
 * connected afterwards with a token they already held. The seat is not `removed`, so a real return can join again. The provider
 * is asked only about a room with such a seat, and nobody is disconnected while the places cannot be read.
 */
async function disconnectWithoutPlace(
  store: CallStore, admin: RoomAdminPort, sessions: Array<CallSession & { roomName: string }>,
): Promise<void> {
  if (!store.getParticipants || !admin.listParticipantIds || !admin.removeParticipant) return;
  for (const session of sessions) {
    const readPlaces = placesIn(store, session); if (!readPlaces) continue;
    try {
      const seats = (await store.getParticipants(session.id)).filter((p) => p.status !== 'removed').map((p) => p.userId);
      if (seats.length === 0) continue;
      const places = await readPlaces(seats), gone = seats.filter((id) => !places.has(id));
      if (gone.length === 0) continue;
      const present = new Set(await admin.listParticipantIds(session.roomName));
      for (const userId of gone) {
        if (!present.has(userId)) continue;
        try {
          // Unlike a final removal, such an exit can be reversed while the
          // provider lists the room or earlier disconnects are in flight.
          if ((await readPlaces([userId])).has(userId)) continue;
          await admin.removeParticipant(session.roomName, userId);
        } catch (err) {
          logger.warn({ err, callId: session.id }, 'place check or disconnect failed; retrying next sweep');
        }
      }
    } catch (err) {
      logger.warn({ err, callId: session.id }, 'people without a place on the trip or at the event were not disconnected; the next sweep tries again');
    }
  }
}

/** Reads who may still be in this room. Null for a call that is held to neither a trip nor an event. */
function placesIn(store: CallStore, { contextType, contextId }: CallSession): ((userIds: string[]) => Promise<Set<string>>) | null {
  if (contextType === 'trip_crew' && store.readTripPlaces) return (ids) => store.readTripPlaces!(contextId, ids);
  if (contextType === 'event' && store.readEventPlaces) return (ids) => store.readEventPlaces!(contextId, ids);
  return null;
}

// A demotion may commit while the provider is unavailable. No new join event
// is guaranteed, so retry only listeners who still have publishing permission.
async function reconcileListeners(
  store: CallStore, admin: RoomAdminPort, sessions: Array<CallSession & { roomName: string }>,
): Promise<void> {
  if (!store.getParticipants || !store.getParticipant || !admin.listPublisherIds || !admin.revokeParticipantPublish) return;
  for (const session of sessions) {
    try {
      const members = await store.getParticipants(session.id);
      const listeners = members.filter(row => row.role === 'listener' && row.status === 'joined');
      if (!listeners.length) continue;
      const publishers = new Set(await admin.listPublisherIds(session.roomName));
      for (const { userId } of listeners) {
        if (!publishers.has(userId)) continue;
        try {
          // A promotion may have happened during the provider round trip.
          const current = await store.getParticipant(session.id, userId);
          if (current?.role === 'listener' && current.status === 'joined') {
            await admin.revokeParticipantPublish(session.roomName, userId);
          }
        } catch (err) {
          logger.warn({ err, callId: session.id }, 'listener permission update failed; retrying next sweep');
        }
      }
    } catch (err) {
      logger.warn({ err, callId: session.id }, 'listener permission read failed; retrying next sweep');
    }
  }
}

/**
 * A call can end while the provider cannot close its room, and the people in it still hear each other. Each sweep closes the
 * rooms that are up although their call is over. The provider's own list bounds this: a room is asked for until it is gone.
 */
async function closeEndedRooms(store: CallStore, admin: RoomAdminPort, getLiveRooms: () => Promise<Set<string> | null>): Promise<void> {
  if (!store.listEndedRooms) return;
  const up = await getLiveRooms();
  if (!up || up.size === 0) return;
  try {
    for (const roomName of await store.listEndedRooms([...up])) {
      await admin.endRoom(roomName).catch((err) => logger.warn({ err }, 'the room of a call that is over was not closed; the next sweep tries again'));
    }
  } catch (err) {
    logger.warn({ err }, 'the rooms of calls that are over could not be read; the next sweep tries again');
  }
}

/** A direct call that ended because one of its two people blocked the other, as it is after that. */
export interface EndedAcrossBlock { session: CallSession & { roomName: string }; userIds: string[] }

/**
 * Ends an open direct call whose two people are blocked, by the rule that refuses them a join. Null when it was not ended here.
 * Throws when the two or the block could not be read: an unread block ends nobody's call.
 */
export async function endAcrossBlock(
  store: CallStore, admin: RoomAdminPort, session: CallSession & { roomName: string }, nowIso: string,
): Promise<EndedAcrossBlock | null> {
  if (session.callType === 'group_voice' || !store.getParticipants || !store.readBlockBetween) return null;
  const userIds = [...new Set([session.startedBy, ...(await store.getParticipants(session.id)).map((p) => p.userId)])];
  if (userIds.length !== 2 || !(await store.readBlockBetween(userIds[0]!, userIds[1]!))) return null;
  if (!(await applyEvent(store, admin, session, { type: 'END' }, nowIso))) return null;
  return { session: { ...session, status: session.status === 'ringing' ? 'canceled' : 'ended', endedAt: nowIso }, userIds };
}
